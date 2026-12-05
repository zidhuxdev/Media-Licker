import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { loadConfig } from "../src/config.js";
import { createJobManager } from "../src/job-manager.js";
import { createServer } from "../src/server.js";

async function startTestServer(overrides = {}) {
  const config = {
    ...loadConfig({ requireBotToken: false }),
    port: 0,
    webhookSecret: "test-secret-123",
    rateLimitMax: 5,
    rateLimitWindowMs: 60_000,
    serveStaticWeb: false,
    ...overrides,
  };
  const jobManager = createJobManager(config);
  const fakeBot = {
    handleUpdate: async () => {},
  };
  const server = createServer({ config, jobManager, bot: fakeBot });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  return {
    baseUrl,
    jobManager,
    close: async () => {
      jobManager.destroy();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

test("API health, formats, SSRF rejection, webhook auth, and rate limiting", async () => {
  const srv = await startTestServer();
  try {
    // Health
    const health = await fetch(`${srv.baseUrl}/api/health`).then((r) => r.json());
    assert.equal(health.ok, true);
    assert.equal(health.service, "media-licker");

    // Format catalog
    const formats = await fetch(`${srv.baseUrl}/api/formats`).then((r) => r.json());
    assert.equal(formats.ok, true);
    assert.ok(Array.isArray(formats.catalog.download_type.options));

    // SSRF blocked
    const ssrf = await fetch(`${srv.baseUrl}/api/probe`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ url: "http://169.254.169.254/latest/meta-data/" }),
    });
    assert.equal(ssrf.status, 400);

    // Invalid option blocked
    const badOpt = await fetch(`${srv.baseUrl}/api/jobs`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ url: "https://example.com/video", downloadType: "invalid" }),
    });
    assert.equal(badOpt.status, 400);

    // Webhook rejects bad secret
    const badHook = await fetch(`${srv.baseUrl}/api/telegram`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-telegram-bot-api-secret-token": "wrong",
      },
      body: JSON.stringify({ update_id: 1 }),
    });
    assert.equal(badHook.status, 401);

    // Webhook accepts valid secret
    const okHook = await fetch(`${srv.baseUrl}/api/telegram`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-telegram-bot-api-secret-token": "test-secret-123",
      },
      body: JSON.stringify({ update_id: 2 }),
    });
    assert.equal(okHook.status, 200);

    // Rate limit triggers after 5 requests (we already sent 2 POST /api/probe|/api/jobs)
    for (let i = 0; i < 3; i++) {
      await fetch(`${srv.baseUrl}/api/jobs`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ url: "http://127.0.0.1/" }),
      });
    }
    const limited = await fetch(`${srv.baseUrl}/api/jobs`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ url: "https://example.com/" }),
    });
    assert.equal(limited.status, 429);
  } finally {
    await srv.close();
  }
});

test("requireInternalSecret blocks direct /api/* calls while keeping /health open", async () => {
  const srv = await startTestServer({
    internalApiSecret: "edge-secret-xyz",
    requireInternalSecret: true,
  });
  try {
    const health = await fetch(`${srv.baseUrl}/health`);
    assert.equal(health.status, 200);

    const blocked = await fetch(`${srv.baseUrl}/api/formats`);
    assert.equal(blocked.status, 401);

    const allowed = await fetch(`${srv.baseUrl}/api/formats`, {
      headers: { "x-internal-secret": "edge-secret-xyz" },
    });
    assert.equal(allowed.status, 200);
  } finally {
    await srv.close();
  }
});

test("direct /api/files/:id Range streaming (no-store) and /api/jobs/:id/release cleanup", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "ml-test-"));
  const filePath = path.join(dir, "sample.mp4");
  writeFileSync(filePath, "0123456789abcdef");

  let active = true;
  const fakeJobManager = {
    getMetrics: () => ({ activeCount: 0 }),
    beginFileStream(id) {
      if (id !== "job123" || !active) return null;
      return { path: filePath, filename: "sample.mp4", mimeType: "video/mp4", size: 16, dir, done() {} };
    },
    async releaseTempFile(id) {
      if (id !== "job123") return false;
      active = false;
      rmSync(dir, { recursive: true, force: true });
      return true;
    },
    destroy() {},
  };

  const config = { ...loadConfig({ requireBotToken: false }), port: 0, serveStaticWeb: false };
  const server = createServer({ config, jobManager: fakeJobManager, bot: null });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    const headRes = await fetch(`${baseUrl}/api/files/job123`, { method: "HEAD" });
    assert.equal(headRes.status, 200);
    assert.equal(headRes.headers.get("accept-ranges"), "bytes");
    assert.equal(headRes.headers.get("content-length"), "16");
    assert.equal(headRes.headers.get("cache-control"), "no-store, no-transform");

    const rangeRes = await fetch(`${baseUrl}/api/files/job123`, {
      headers: { Range: "bytes=4-9" },
    });
    assert.equal(rangeRes.status, 206);
    assert.equal(rangeRes.headers.get("content-range"), "bytes 4-9/16");
    assert.equal(rangeRes.headers.get("cache-control"), "no-store, no-transform");
    assert.equal(await rangeRes.text(), "456789");

    const relRes = await fetch(`${baseUrl}/api/jobs/job123/release`, { method: "POST" });
    assert.equal(relRes.status, 200);
    assert.equal(existsSync(dir), false);

    const afterRes = await fetch(`${baseUrl}/api/files/job123`);
    assert.equal(afterRes.status, 404);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    await new Promise((resolve) => server.close(resolve));
  }
});
