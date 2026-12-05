import assert from "node:assert/strict";
import test from "node:test";
import { loadConfig, sanitizeToken } from "../src/config.js";

test("sanitizeToken strips quotes, semicolons, and bot prefix", () => {
  assert.equal(sanitizeToken(' "bot123456:ABCDefGhIjKlMnOpQrStUvWxYz"; '), "123456:ABCDefGhIjKlMnOpQrStUvWxYz");
});

test("loadConfig succeeds without BOT_TOKEN in web/api mode and computes isLocalBotApi", () => {
  const prevToken = process.env.BOT_TOKEN;
  const prevRoot = process.env.TELEGRAM_API_ROOT;
  delete process.env.BOT_TOKEN;
  delete process.env.TELEGRAM_API_ROOT;

  try {
    const cfg = loadConfig({ requireBotToken: false });
    assert.equal(cfg.isLocalBotApi, false);
    assert.equal(cfg.maxFileMb, 49);

    process.env.TELEGRAM_API_ROOT = "http://localhost:8081";
    const localCfg = loadConfig({ requireBotToken: false });
    assert.equal(localCfg.isLocalBotApi, true);
    assert.equal(localCfg.maxFileMb, 1900);
  } finally {
    if (prevToken !== undefined) process.env.BOT_TOKEN = prevToken;
    else delete process.env.BOT_TOKEN;
    if (prevRoot !== undefined) process.env.TELEGRAM_API_ROOT = prevRoot;
    else delete process.env.TELEGRAM_API_ROOT;
  }
});

test("loadConfig throws when requireBotToken is true and BOT_TOKEN is missing", () => {
  const prev = process.env.BOT_TOKEN;
  delete process.env.BOT_TOKEN;
  try {
    assert.throws(() => loadConfig({ requireBotToken: true }), /BOT_TOKEN is missing/);
  } finally {
    if (prev !== undefined) process.env.BOT_TOKEN = prev;
  }
});
