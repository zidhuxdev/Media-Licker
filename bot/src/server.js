import { createReadStream, existsSync } from "node:fs";
import { stat } from "node:fs/promises";
import http from "node:http";
import { extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { createApiRouter } from "./api-routes.js";
import { log } from "./logger.js";

const __dirname = resolve(fileURLToPath(new URL(".", import.meta.url)));
const WEB_DIST_DIR = resolve(__dirname, "..", "web", "dist");

const STATIC_MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
};

async function serveStatic(req, res) {
  if (!existsSync(WEB_DIST_DIR)) return false;
  const parsed = new URL(req.url || "/", "http://localhost");
  let rel = decodeURIComponent(parsed.pathname).replace(/^\/+/, "");
  if (!rel) rel = "index.html";

  let target = resolve(WEB_DIST_DIR, rel);
  if (target !== WEB_DIST_DIR && !target.startsWith(WEB_DIST_DIR + sep)) {
    res.writeHead(403);
    res.end("forbidden");
    return true;
  }

  let fileExists = false;
  try {
    const s = await stat(target);
    fileExists = s.isFile();
  } catch {
    fileExists = false;
  }

  if (!fileExists) {
    // SPA fallback for client-side routes
    target = join(WEB_DIST_DIR, "index.html");
    if (!existsSync(target)) return false;
  }

  const ext = extname(target).toLowerCase();
  res.writeHead(200, {
    "content-type": STATIC_MIME[ext] || "application/octet-stream",
    "cache-control": ext === ".html" ? "no-cache" : "public, max-age=31536000, immutable",
  });
  createReadStream(target).pipe(res);
  return true;
}

export function createServer({ config, jobManager, bot }) {
  const apiRouter = createApiRouter({ config, jobManager, bot });

  return http.createServer(async (req, res) => {
    try {
      const handled = await apiRouter(req, res);
      if (handled) return;

      if (config.serveStaticWeb && req.method === "GET") {
        const served = await serveStatic(req, res);
        if (served) return;
      }

      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: false, error: "Not found" }));
    } catch (err) {
      log("error", "unhandled HTTP error", { err: err.message, url: req.url });
      if (!res.headersSent) {
        res.writeHead(500, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: false, error: "Internal server error" }));
      }
    }
  });
}
