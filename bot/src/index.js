import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import http from "node:http";
import { writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createBot } from "./bot.js";
import { loadConfig } from "./config.js";
import { initGramJs } from "./gramjs-uploader.js";
import { createJobManager } from "./job-manager.js";
import { log } from "./logger.js";
import { startMemoryGuard } from "./memory-guard.js";
import { createServer } from "./server.js";

const config = loadConfig({ requireBotToken: false });

// Auto-start bundled bgutil PO Token server if present and BGUTIL_POT_URL is unset.
// Its JS heap is capped so a runaway token run crashes only this helper (restarted
// below) instead of pushing the whole container over its memory limit.
const BGUTIL_ENTRY = "/opt/bgutil/build/main.js";
const BGUTIL_HEAP_MB = Number(process.env.BGUTIL_HEAP_MB) || 256;
let bgutilRestarts = 0;
let bgutilProc = null;
let shuttingDown = false;
function startBgutil() {
  if (shuttingDown) return;
  const proc = spawn(
    process.execPath,
    [`--max-old-space-size=${BGUTIL_HEAP_MB}`, BGUTIL_ENTRY, "--host", "127.0.0.1", "--port", "4416"],
    { stdio: ["ignore", "pipe", "pipe"] },
  );
  bgutilProc = proc;
  proc.stdout?.on("data", (d) => {
    const line = d.toString("utf8").trim();
    // never write the tokens themselves into the logs
    if (line && !/poToken|IntegrityToken/i.test(line)) log("info", "bgutil", { msg: line.slice(0, 200) });
  });
  proc.stderr?.on("data", (d) => {
    const line = d.toString("utf8").trim();
    if (line) log("warn", "bgutil", { msg: line.slice(0, 200) });
  });
  proc.on("exit", (code, signal) => {
    bgutilProc = null;
    if (shuttingDown) return;
    bgutilRestarts += 1;
    const delay = Math.min(30_000, 1000 * 2 ** Math.min(bgutilRestarts - 1, 5));
    log("warn", "bgutil exited — restarting", { code, signal, inMs: delay });
    setTimeout(startBgutil, delay).unref?.();
  });
  // a run that stays up for a while resets the backoff
  setTimeout(() => {
    if (proc.exitCode === null) bgutilRestarts = 0;
  }, 60_000).unref?.();
}
if (!config.bgutilPotUrl && existsSync(BGUTIL_ENTRY)) {
  startBgutil();
  config.bgutilPotUrl = "http://127.0.0.1:4416";
  log("info", "started local bgutil PO token provider", { url: config.bgutilPotUrl });
}

startMemoryGuard();

if (config.cookiesB64 && !config.cookiesFile) {
  const path = join(tmpdir(), "media-licker-cookies.txt");
  const raw = config.cookiesB64.trim();
  const content =
    raw.includes("Netscape") || raw.includes("# HTTP Cookie") || raw.includes("\t")
      ? Buffer.from(raw, "utf8")
      : Buffer.from(raw.replace(/\s+/g, ""), "base64");
  await writeFile(path, content, { mode: 0o600 });
  config.cookiesFile = path;
  const str = content.toString("utf8");
  log("info", "wrote cookies from COOKIES_B64", {
    bytes: content.length,
    hasYouTubeCookies: str.includes("youtube.com") || str.includes(".google.com"),
  });
}

const jobManager = createJobManager(config);

let bot = null;
if (config.token) {
  await initGramJs(config);
  bot = createBot(config, jobManager);
  bot.telegram.options.apiRoot = config.apiRoot;
  bot.telegram.options.agent = config.apiRoot.startsWith("http://")
    ? new http.Agent({ keepAlive: true })
    : config.httpsAgent;
  bot.telegram.options.webhookReply = false;
} else {
  log("info", "BOT_TOKEN not set — running Media Licker in Web/API-only mode");
}

const server = createServer({ config, jobManager, bot });

server.listen(config.port, "0.0.0.0", () => {
  log("info", "Media Licker server listening", {
    port: config.port,
    telegramEnabled: Boolean(bot),
    r2Enabled: Boolean(config.r2UploadEndpoint),
  });
});

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function startTelegram() {
  if (!bot) return;
  let me;
  for (let attempt = 1; attempt <= 6; attempt++) {
    try {
      me = await bot.telegram.getMe();
      log("info", "telegram connected", { username: me.username, id: me.id });
      break;
    } catch (err) {
      log("error", "telegram getMe failed", { attempt, err: err.message });
      if (attempt === 6) throw err;
      await sleep(Math.min(20_000, 1500 * 2 ** (attempt - 1)));
    }
  }

  await bot.telegram
    .setMyCommands([
      { command: "start", description: "Start Media Licker" },
      { command: "help", description: "How it works" },
      { command: "audio", description: "Extract MP3 from a link" },
      { command: "queue", description: "Show active & queued jobs" },
      { command: "id", description: "Show your Telegram id" },
      { command: "cancel", description: "Stop active downloads" },
    ])
    .catch((err) => log("warn", "setMyCommands skipped", { err: err.message }));

  if (config.webhookUrl) {
    const hook = `${config.webhookUrl.replace(/\/$/, "")}/telegram`;
    const opts = config.webhookSecret ? { secret_token: config.webhookSecret } : {};
    await bot.telegram.setWebhook(hook, opts);
    log("info", "telegram webhook active", { hook, username: me.username });
  } else {
    await bot.telegram.deleteWebhook({ drop_pending_updates: true });
    bot.launch({ dropPendingUpdates: true });
    log("info", "telegram polling active", { username: me.username });
  }
}

if (bot) {
  startTelegram().catch((err) => {
    log("error", "telegram startup failed — API remains healthy", { err: err.message });
  });
}

function shutdown(signal) {
  log("info", "shutdown", { signal });
  shuttingDown = true;
  jobManager.destroy();
  try {
    bgutilProc?.kill("SIGTERM");
  } catch {
    // ignore
  }
  try {
    bot?.stop(signal);
  } catch {
    // not launched in polling mode
  }
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(1), 8000).unref();
}

process.once("SIGINT", () => shutdown("SIGINT"));
process.once("SIGTERM", () => shutdown("SIGTERM"));
