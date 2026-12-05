import assert from "node:assert/strict";
import test from "node:test";
import { loadConfig } from "../src/config.js";
import { createJobManager } from "../src/job-manager.js";
import { createLickLinkStore, LICK_ID_PATTERN } from "../src/lick-links.js";
import { createServer } from "../src/server.js";

test("lick links resolve for 10 minutes, then expire", () => {
  let t = 1_000_000;
  const store = createLickLinkStore({ now: () => t });
  try {
    const { id, expiresAt } = store.create("https://example.com/v");
    assert.match(id, LICK_ID_PATTERN);
    assert.equal(expiresAt, t + 10 * 60 * 1000);
    t += 9 * 60 * 1000;
    assert.equal(store.get(id)?.url, "https://example.com/v");
    t += 60 * 1000;
    assert.equal(store.get(id), null);
    assert.equal(store.get("../../etc"), null);
  } finally {
    store.close();
  }
});

test("POST /api/links makes an id; GET resolves it; private hosts are refused", async () => {
  const config = { ...loadConfig({ requireBotToken: false }), serveStaticWeb: false };
  const jobManager = createJobManager(config);
  const server = createServer({ config, jobManager, bot: { handleUpdate: async () => {} } });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (url) =>
    fetch(`${base}/api/links`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ url }),
    });
  try {
    const created = await post("https://www.youtube.com/watch?v=dQw4w9WgXcQ");
    assert.equal(created.status, 201);
    const { id } = await created.json();
    assert.match(id, LICK_ID_PATTERN);

    const resolved = await (await fetch(`${base}/api/links/${id}`)).json();
    assert.equal(resolved.url, "https://www.youtube.com/watch?v=dQw4w9WgXcQ");

    const missing = await fetch(`${base}/api/links/AAAAAAAAAA`);
    assert.equal(missing.status, 404);
    assert.match((await missing.json()).error, /expired/);

    assert.equal((await post("http://127.0.0.1:8080/secret")).status, 400);
  } finally {
    jobManager.destroy();
    await new Promise((resolve) => server.close(resolve));
  }
});
