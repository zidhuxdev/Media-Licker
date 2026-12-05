import { MediaContainer } from "./container-do";
import { EdgeGuard } from "./edge-guard-do";
import { validateEdgeUrl } from "./url-guard";

export { MediaContainer, EdgeGuard };

async function timingSafeCompare(provided: string, expected: string): Promise<boolean> {
  const enc = new TextEncoder();
  const [a, b] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(provided)),
    crypto.subtle.digest("SHA-256", enc.encode(expected)),
  ]);
  return crypto.subtle.timingSafeEqual(a, b);
}

function corsHeaders(request: Request, env: Env): Headers {
  const headers = new Headers();
  const origin = request.headers.get("origin");
  if (!origin) return headers;

  const allowedRaw = (env.CORS_ORIGINS || "*").trim();
  const allowedList = allowedRaw.split(/[, ]+/).filter(Boolean);
  const allowOrigin =
    allowedList.includes("*") || allowedList.includes(origin) ? (allowedList.includes("*") ? "*" : origin) : "";

  if (allowOrigin) {
    headers.set("access-control-allow-origin", allowOrigin);
    headers.set("access-control-allow-methods", "GET, HEAD, POST, PUT, DELETE, OPTIONS");
    headers.set("access-control-allow-headers", "content-type, range, x-client-id, x-internal-secret");
    headers.set(
      "access-control-expose-headers",
      "accept-ranges, content-disposition, content-length, content-range",
    );
  }
  return headers;
}

function withCors(response: Response, request: Request, env: Env): Response {
  const cors = corsHeaders(request, env);
  if ([...cors.keys()].length === 0) return response;
  const next = new Response(response.body, response);
  cors.forEach((v, k) => next.headers.set(k, v));
  return next;
}

function jsonError(status: number, error: string, request: Request, env: Env, extra: Record<string, string> = {}): Response {
  const res = Response.json({ ok: false, error }, { status, headers: extra });
  return withCors(res, request, env);
}

function forwardToBackend(request: Request, env: Env): Promise<Response> {
  // Workers Free / Tunnel mode: proxy to external or cloudflared-tunnelled Node backend
  if (env.BACKEND_ORIGIN) {
    const incoming = new URL(request.url);
    const origin = env.BACKEND_ORIGIN.replace(/\/+$/, "");
    const targetUrl = `${origin}${incoming.pathname}${incoming.search}`;
    const headers = new Headers(request.headers);
    if (env.INTERNAL_API_SECRET) {
      headers.set("x-internal-secret", env.INTERNAL_API_SECRET);
    }
    return fetch(targetUrl, {
      method: request.method,
      headers,
      body: request.method === "GET" || request.method === "HEAD" ? undefined : request.body,
    });
  }

  if (!env.MEDIA_CONTAINER) {
    return Promise.resolve(
      Response.json(
        { ok: false, error: "Neither MEDIA_CONTAINER nor BACKEND_ORIGIN is configured." },
        { status: 503 },
      ),
    );
  }
  // Singleton coordinator keeps shared Web + Telegram job state consistent across requests
  const id = env.MEDIA_CONTAINER.idFromName("media-licker-primary");
  return env.MEDIA_CONTAINER.get(id).fetch(request);
}

async function checkEdgeRateLimit(request: Request, env: Env): Promise<{ allowed: boolean; retryAfterSec: number }> {
  const ip = request.headers.get("cf-connecting-ip") || "unknown";
  const windowMs = Number(env.RATE_LIMIT_WINDOW_MS || 60_000);
  const maxHits = Number(env.RATE_LIMIT_MAX || 20);
  const guardId = env.EDGE_GUARD.idFromName(`rl:${ip}`);
  const stub = env.EDGE_GUARD.get(guardId);
  return stub.checkRateLimit(ip, windowMs, maxHits);
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const pathname = url.pathname;

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders(request, env) });
    }

    try {
      // ── Edge Health Check ─────────────────────────────────────────────────
      if (request.method === "GET" && (pathname === "/health" || pathname === "/api/health")) {
        const backendRes = await forwardToBackend(request, env).catch(() => null);
        const backendHealth = backendRes?.ok ? await backendRes.json().catch(() => null) : null;
        return withCors(
          Response.json({
            ok: true,
            edge: "cloudflare-workers",
            mode: env.BACKEND_ORIGIN ? "direct-origin-proxy" : "container",
            r2Configured: false,
            containerReady: Boolean(backendHealth),
            container: backendHealth,
          }),
          request,
          env,
        );
      }

      // ── Direct File Download Stream (bypass R2 cache/storage) ─────────────
      if ((request.method === "GET" || request.method === "HEAD") && pathname.startsWith("/api/files/")) {
        const res = await forwardToBackend(request, env);
        return withCors(res, request, env);
      }

      // ── Telegram Webhook (Edge Secret Verification) ───────────────────────
      if (request.method === "POST" && (pathname === "/telegram" || pathname === "/api/telegram")) {
        if (env.TELEGRAM_WEBHOOK_SECRET) {
          const provided = request.headers.get("x-telegram-bot-api-secret-token") || "";
          const ok = await timingSafeCompare(provided, env.TELEGRAM_WEBHOOK_SECRET);
          if (!ok) {
            return jsonError(401, "Invalid Telegram webhook secret.", request, env);
          }
        }
        return await forwardToBackend(request, env);
      }

      // ── Edge Rate Limit + SSRF Pre-check for Probe & Job Creation ─────────
      if (
        request.method === "POST" &&
        (pathname === "/api/probe" || pathname === "/api/jobs" || pathname === "/api/links")
      ) {
        const rate = await checkEdgeRateLimit(request, env);
        if (!rate.allowed) {
          return jsonError(429, "Rate limit exceeded. Retry shortly.", request, env, {
            "retry-after": String(rate.retryAfterSec),
          });
        }

        const rawBody = await request.text();
        let parsed: Record<string, unknown>;
        try {
          parsed = rawBody ? (JSON.parse(rawBody) as Record<string, unknown>) : {};
        } catch {
          return jsonError(400, "Invalid JSON payload.", request, env);
        }

        const urlCheck = validateEdgeUrl(parsed.url);
        if (!urlCheck.ok) {
          return jsonError(400, urlCheck.error, request, env);
        }

        const forwardReq = new Request(request.url, {
          method: request.method,
          headers: request.headers,
          body: rawBody,
        });
        const res = await forwardToBackend(forwardReq, env);
        return withCors(res, request, env);
      }

      // ── Delete Job ────────────────────────────────────────────────────────
      const deleteMatch = pathname.match(/^\/api\/jobs\/([a-zA-Z0-9_-]+)$/);
      if (request.method === "DELETE" && deleteMatch) {
        const res = await forwardToBackend(request, env);
        return withCors(res, request, env);
      }

      // ── Proxy remaining /api/* routes (including SSE /api/events) ─────────
      if (pathname.startsWith("/api/")) {
        const res = await forwardToBackend(request, env);
        return withCors(res, request, env);
      }

      return jsonError(404, "Route not found.", request, env);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error(JSON.stringify({ message: "worker unhandled error", path: pathname, error: message }));
      return jsonError(500, "Internal edge error.", request, env);
    }
  },
} satisfies ExportedHandler<Env>;
