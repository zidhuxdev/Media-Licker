import { timingSafeEqual } from "node:crypto";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { getPublicCatalog, InvalidOptionError } from "./format-catalog.js";
import { cleanUserError } from "./job-manager.js";
import { createLickLinkStore } from "./lick-links.js";
import { log } from "./logger.js";
import { createRateLimiter } from "./rate-limit.js";
import { assertSafeUrl, UnsafeUrlError } from "./url-guard.js";

const MAX_JSON_BODY = 64 * 1024; // 64 KB cap for JSON API bodies

function json(res, statusCode, payload, extraHeaders = {}) {
  res.writeHead(statusCode, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    ...extraHeaders,
  });
  res.end(JSON.stringify(payload));
}

async function readJsonBody(req, maxBytes = MAX_JSON_BODY) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) {
      const err = new Error("Request body too large.");
      err.statusCode = 413;
      throw err;
    }
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    const err = new Error("Invalid JSON body.");
    err.statusCode = 400;
    throw err;
  }
}

function safeEqualString(a, b) {
  const ba = Buffer.from(String(a || ""), "utf8");
  const bb = Buffer.from(String(b || ""), "utf8");
  if (ba.length !== bb.length) return false;
  return timingSafeEqual(ba, bb);
}

function getClientIp(req) {
  const cf = req.headers["cf-connecting-ip"];
  if (typeof cf === "string" && cf.trim()) return cf.trim();
  const xff = req.headers["x-forwarded-for"];
  if (typeof xff === "string" && xff.trim()) return xff.split(",")[0].trim();
  return req.socket?.remoteAddress || "unknown";
}

function setCorsHeaders(req, res, config) {
  const origin = req.headers.origin;
  if (!origin) return;
  const allowed =
    !config.corsOrigins.length ||
    config.corsOrigins.includes("*") ||
    config.corsOrigins.includes(origin);
  if (allowed) {
    res.setHeader("access-control-allow-origin", config.corsOrigins.length ? origin : "*");
    res.setHeader("access-control-allow-methods", "GET, HEAD, POST, DELETE, OPTIONS");
    res.setHeader("access-control-allow-headers", "content-type, range, x-client-id, x-internal-secret");
    res.setHeader(
      "access-control-expose-headers",
      "accept-ranges, content-disposition, content-length, content-range",
    );
  }
}

function handleApiError(res, err) {
  if (err instanceof UnsafeUrlError || err instanceof InvalidOptionError || err.statusCode) {
    json(res, err.statusCode || 400, { ok: false, error: err.message });
    return;
  }
  const msg = String(err?.message || "Internal error");
  const isExtractorError =
    /not supported|max allowed|Unsupported URL|confirm you'?re not a bot|Sign in|Private video|age|HTTP Error/i.test(
      msg,
    );
  json(res, isExtractorError ? 422 : 500, { ok: false, error: cleanUserError(err) });
}

export function createApiRouter({ config, jobManager, bot, lickLinks = createLickLinkStore() }) {
  const limiter = createRateLimiter({
    windowMs: config.rateLimitWindowMs,
    max: config.rateLimitMax,
  });

  function enforceRateLimit(req, res) {
    // Internal calls from the Cloudflare Worker may carry a trusted secret
    if (
      config.internalApiSecret &&
      safeEqualString(req.headers["x-internal-secret"], config.internalApiSecret)
    ) {
      return true;
    }
    const clientIp = getClientIp(req);
    const check = limiter.check(clientIp);
    if (!check.allowed) {
      json(
        res,
        429,
        { ok: false, error: "Too many requests. Slow down and retry shortly." },
        { "retry-after": String(Math.ceil(check.retryAfterMs / 1000)) },
      );
      return false;
    }
    return true;
  }

  return async function handleRequest(req, res) {
    setCorsHeaders(req, res, config);

    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return true;
    }

    const parsed = new URL(req.url || "/", "http://localhost");
    const pathname = parsed.pathname;

    // ── Health & Metrics (always open for Railway/Container healthchecks) ─
    if (req.method === "GET" && (pathname === "/health" || pathname === "/api/health")) {
      json(res, 200, {
        ok: true,
        service: "media-licker",
        uptime: Math.round(process.uptime()),
        metrics: jobManager.getMetrics(),
      });
      return true;
    }

    // Optional lock-down: require x-internal-secret from Cloudflare Worker on all API routes
    if (config.requireInternalSecret && config.internalApiSecret && pathname.startsWith("/api/")) {
      if (!safeEqualString(req.headers["x-internal-secret"], config.internalApiSecret)) {
        json(res, 401, { ok: false, error: "Unauthorized origin access." });
        return true;
      }
    }

    // ── Telegram Webhook ──────────────────────────────────────────────────
    if (req.method === "POST" && (pathname === "/telegram" || pathname === "/api/telegram")) {
      if (!bot) {
        json(res, 503, { ok: false, error: "Telegram bot is not configured on this instance." });
        return true;
      }
      if (config.webhookSecret) {
        const provided = req.headers["x-telegram-bot-api-secret-token"];
        if (!safeEqualString(provided, config.webhookSecret)) {
          json(res, 401, { ok: false, error: "Invalid webhook secret." });
          return true;
        }
      }
      try {
        const update = await readJsonBody(req, 256 * 1024);
        await bot.handleUpdate(update);
        res.writeHead(200, { "content-type": "text/plain" });
        res.end("ok");
      } catch (err) {
        log("error", "telegram webhook failed", { err: err.message });
        json(res, err.statusCode || 500, { ok: false, error: "Webhook error" });
      }
      return true;
    }

    // ── Format Catalog ────────────────────────────────────────────────────
    if (req.method === "GET" && pathname === "/api/formats") {
      json(res, 200, { ok: true, catalog: getPublicCatalog() });
      return true;
    }

    // ── Short-lived /lick/{id} links (10 min) ─────────────────────────────
    if (req.method === "POST" && pathname === "/api/links") {
      if (!enforceRateLimit(req, res)) return true;
      try {
        const body = await readJsonBody(req);
        if (!body.url) {
          json(res, 400, { ok: false, error: "url is required." });
          return true;
        }
        const safeUrl = await assertSafeUrl(body.url, { allowPrivate: config.allowPrivateAddresses });
        const link = lickLinks.create(safeUrl);
        json(res, 201, { ok: true, id: link.id, expiresAt: link.expiresAt });
      } catch (err) {
        handleApiError(res, err);
      }
      return true;
    }

    const linkMatch = pathname.match(/^\/api\/links\/([A-Za-z0-9_-]+)$/);
    if (req.method === "GET" && linkMatch) {
      const link = lickLinks.get(linkMatch[1]);
      if (!link) {
        json(res, 404, { ok: false, error: "This link has expired. Paste it again to get a new one." });
        return true;
      }
      json(res, 200, { ok: true, url: link.url, expiresAt: link.expiresAt });
      return true;
    }

    // ── Probe Media URL ───────────────────────────────────────────────────
    if (req.method === "POST" && pathname === "/api/probe") {
      if (!enforceRateLimit(req, res)) return true;
      try {
        const body = await readJsonBody(req);
        if (!body.url) {
          json(res, 400, { ok: false, error: "url is required." });
          return true;
        }
        const info = await jobManager.probeUrl(body.url);
        json(res, 200, { ok: true, info });
      } catch (err) {
        handleApiError(res, err);
      }
      return true;
    }

    // ── Create Download Job ───────────────────────────────────────────────
    if (req.method === "POST" && pathname === "/api/jobs") {
      if (!enforceRateLimit(req, res)) return true;
      try {
        const body = await readJsonBody(req);
        if (!body.url) {
          json(res, 400, { ok: false, error: "url is required." });
          return true;
        }
        const ownerId =
          req.headers["x-client-id"] || body.ownerId || getClientIp(req);
        const job = await jobManager.enqueue({
          url: body.url,
          selection: {
            downloadType: body.downloadType || body.download_type,
            codec: body.codec,
            format: body.format,
            quality: body.quality,
            audioTags: body.audioTags || body.audio_tags,
            formatId: body.formatId || body.format_id,
          },
          info: body.info || null,
          source: body.source || "web",
          ownerId,
          target: body.target === "telegram" ? "telegram" : "web",
        });
        json(res, 202, { ok: true, job });
      } catch (err) {
        handleApiError(res, err);
      }
      return true;
    }

    // ── List Jobs ─────────────────────────────────────────────────────────
    if (req.method === "GET" && pathname === "/api/jobs") {
      const ownerId = parsed.searchParams.get("ownerId") || req.headers["x-client-id"] || undefined;
      const jobs = jobManager.listJobs({ ownerId });
      json(res, 200, { ok: true, jobs, metrics: jobManager.getMetrics() });
      return true;
    }

    // ── Global SSE Stream ─────────────────────────────────────────────────
    if (req.method === "GET" && pathname === "/api/events") {
      const ownerId = parsed.searchParams.get("ownerId") || undefined;
      res.writeHead(200, {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache, no-transform",
        connection: "keep-alive",
      });

      const sendEvent = (event, data) => {
        res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      };

      sendEvent("snapshot", {
        jobs: jobManager.listJobs({ ownerId }),
        metrics: jobManager.getMetrics(),
      });

      const unsub = jobManager.subscribeAll((payload) => {
        if (ownerId && payload.job && payload.job.ownerId !== ownerId) return;
        sendEvent(payload.event, payload);
      });

      const heartbeat = setInterval(() => {
        res.write(": ping\n\n");
      }, 15_000);
      heartbeat.unref?.();

      req.on("close", () => {
        clearInterval(heartbeat);
        unsub();
      });
      return true;
    }

    // ── Per-Job Routes: /api/jobs/:id[/events|/cancel|/release] ──────────
    const jobMatch = pathname.match(/^\/api\/jobs\/([a-zA-Z0-9_-]+)(?:\/(events|cancel|release))?$/);
    if (jobMatch) {
      const [, jobId, action] = jobMatch;

      if (req.method === "GET" && action === "events") {
        const job = jobManager.getJob(jobId);
        if (!job) {
          json(res, 404, { ok: false, error: "Job not found." });
          return true;
        }
        res.writeHead(200, {
          "content-type": "text/event-stream; charset=utf-8",
          "cache-control": "no-cache, no-transform",
          connection: "keep-alive",
        });
        const sendEvent = (event, data) => {
          res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
        };
        sendEvent("updated", { event: "updated", job });

        const unsub = jobManager.subscribeJob(jobId, (payload) => {
          sendEvent(payload.event, payload);
        });
        const heartbeat = setInterval(() => res.write(": ping\n\n"), 15_000);
        heartbeat.unref?.();
        req.on("close", () => {
          clearInterval(heartbeat);
          unsub();
        });
        return true;
      }

      if (req.method === "POST" && action === "cancel") {
        const job = jobManager.cancelJob(jobId);
        if (!job) {
          json(res, 404, { ok: false, error: "Job not found." });
          return true;
        }
        json(res, 200, { ok: true, job });
        return true;
      }

      if (req.method === "POST" && action === "release") {
        const released = await jobManager.releaseTempFile(jobId);
        if (!released) {
          json(res, 404, { ok: false, error: "Job not found." });
          return true;
        }
        json(res, 200, { ok: true, released: true });
        return true;
      }

      if (req.method === "GET" && !action) {
        const job = jobManager.getJob(jobId);
        if (!job) {
          json(res, 404, { ok: false, error: "Job not found." });
          return true;
        }
        json(res, 200, { ok: true, job });
        return true;
      }

      if (req.method === "DELETE" && !action) {
        const deleted = await jobManager.deleteJob(jobId);
        if (!deleted) {
          json(res, 404, { ok: false, error: "Job not found." });
          return true;
        }
        json(res, 200, { ok: true, deleted: true });
        return true;
      }
    }

    // ── Local File Download Stream (direct with Range support, no caching) ─
    const fileMatch = pathname.match(/^\/api\/files\/([a-zA-Z0-9_-]+)$/);
    if ((req.method === "GET" || req.method === "HEAD") && fileMatch) {
      const [, jobId] = fileMatch;
      const file = jobManager.beginFileStream(jobId);
      if (!file) {
        json(res, 404, { ok: false, error: "File not found or expired." });
        return true;
      }
      try {
        const s = await stat(file.path);
        const total = s.size;
        const range = req.headers.range;
        const asciiName = file.filename.replace(/[^\x20-\x7e]/g, "_");
        const encodedName = encodeURIComponent(file.filename);
        const disposition = `attachment; filename="${asciiName}"; filename*=UTF-8''${encodedName}`;

        if (req.method === "HEAD") {
          res.writeHead(200, {
            "content-type": file.mimeType,
            "content-length": String(total),
            "accept-ranges": "bytes",
            "cache-control": "no-store, no-transform",
            "content-disposition": disposition,
          });
          res.end();
          file.done();
          return true;
        }

        if (range) {
          const m = range.match(/bytes=(\d*)-(\d*)/);
          const start = m?.[1] ? Number(m[1]) : 0;
          const end = m?.[2] ? Math.min(total - 1, Number(m[2])) : total - 1;
          if (start >= total || start > end) {
            res.writeHead(416, { "content-range": `bytes */${total}` });
            res.end();
            file.done();
            return true;
          }
          res.writeHead(206, {
            "content-type": file.mimeType,
            "content-length": String(end - start + 1),
            "content-range": `bytes ${start}-${end}/${total}`,
            "accept-ranges": "bytes",
            "cache-control": "no-store, no-transform",
            "content-disposition": disposition,
          });
          const stream = createReadStream(file.path, { start, end });
          stream.on("error", () => file.done());
          stream.on("close", () => file.done());
          res.on("close", () => {
            stream.destroy();
            file.done();
          });
          stream.pipe(res);
          return true;
        }

        res.writeHead(200, {
          "content-type": file.mimeType,
          "content-length": String(total),
          "accept-ranges": "bytes",
          "cache-control": "no-store, no-transform",
          "content-disposition": disposition,
        });
        const stream = createReadStream(file.path);
        stream.on("error", () => file.done());
        stream.on("close", () => file.done());
        res.on("close", () => {
          stream.destroy();
          file.done();
        });
        stream.pipe(res);
        return true;
      } catch (err) {
        file.done();
        json(res, 404, { ok: false, error: "File unavailable." });
        return true;
      }
    }

    return false;
  };
}
