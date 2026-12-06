import dns from "node:dns";
import { existsSync } from "node:fs";
import https from "node:https";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const LOCAL_TOOLS_DIR = resolve(fileURLToPath(new URL("../.tools", import.meta.url)));

function defaultToolPath(name) {
  const exe = process.platform === "win32" ? `${name}.exe` : name;
  const localPath = join(LOCAL_TOOLS_DIR, exe);
  return existsSync(localPath) ? localPath : name;
}

dns.setDefaultResultOrder("ipv4first");

function num(name, fallback) {
  const raw = process.env[name];
  if (raw == null || raw === "") return fallback;
  const n = Number(raw);
  return Number.isFinite(n) ? n : fallback;
}

function bool(name, fallback = false) {
  const raw = process.env[name];
  if (raw == null || raw === "") return fallback;
  return /^(1|true|yes|on)$/i.test(raw.trim());
}

function list(name) {
  const raw = process.env[name];
  if (!raw) return [];
  return raw
    .split(/[, ]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** Strip quotes, trailing semicolons, and a leading "bot" prefix. */
export function sanitizeToken(raw) {
  let t = String(raw ?? "")
    .replace(/^\uFEFF/, "")
    .trim();
  t = t.replace(/[;\s]+$/g, "").trim();
  t = t.replace(/^['"`]+|['"`]+$/g, "").trim();
  t = t.replace(/[;\s]+$/g, "").trim();
  t = t.replace(/^bot/i, "").trim();
  t = t.replace(/\s+/g, "");
  return t;
}

const TOKEN_RE = /^\d{5,}:[A-Za-z0-9_-]{20,}$/;

export function loadConfig({ requireBotToken = false } = {}) {
  const rawToken = process.env.BOT_TOKEN;
  const token = rawToken ? sanitizeToken(rawToken) : "";

  if (requireBotToken && !token) {
    throw new Error(
      "BOT_TOKEN is missing. Create a bot with @BotFather and set BOT_TOKEN in your environment.",
    );
  }
  if (token && !TOKEN_RE.test(token)) {
    const hint = token.includes(":") ? token.split(":")[0] : token.slice(0, 8);
    throw new Error(
      `BOT_TOKEN is invalid (prefix "${hint}", ${token.length} chars). Expected format 123456789:AAH...`,
    );
  }

  const port = num("PORT", 8080);
  const webhookUrlRaw = (process.env.WEBHOOK_URL || process.env.RAILWAY_PUBLIC_DOMAIN || "")
    .trim()
    .replace(/[;\s]+$/g, "")
    .replace(/\/$/, "");
  const webhookUrl =
    webhookUrlRaw.length === 0
      ? ""
      : webhookUrlRaw.startsWith("http")
        ? webhookUrlRaw
        : `https://${webhookUrlRaw}`;

  const apiRoot = (process.env.TELEGRAM_API_ROOT || "https://api.telegram.org")
    .trim()
    .replace(/\/$/, "");
  const isLocalBotApi = apiRoot !== "https://api.telegram.org";

  let bgutilPotUrl = (process.env.BGUTIL_POT_URL || "").trim();
  if (bgutilPotUrl === "true" || bgutilPotUrl === "1") {
    bgutilPotUrl = "http://127.0.0.1:4416";
  } else if (
    bgutilPotUrl &&
    !bgutilPotUrl.startsWith("http://") &&
    !bgutilPotUrl.startsWith("https://")
  ) {
    bgutilPotUrl = `http://${bgutilPotUrl}`;
  }
  bgutilPotUrl = bgutilPotUrl.replace(/\/+$/, "");

  const tgApiId = process.env.TG_API_ID?.trim() || "";
  const tgApiHash = process.env.TG_API_HASH?.trim() || "";
  const tgSession = process.env.TG_SESSION?.trim() || "";
  const hasMtProto = Boolean(tgApiId && tgApiHash && tgSession);

  return {
    appName: "Media Licker",
    token,
    port,
    webhookUrl,
    webhookSecret: process.env.TELEGRAM_WEBHOOK_SECRET?.trim() || "",
    apiRoot,
    isLocalBotApi,
    bgutilPotUrl,
    httpsAgent: new https.Agent({ family: 4, keepAlive: true }),
    allowedUserIds: list("ALLOWED_USER_IDS").map((id) => String(id)),
    // Telegram upload cap: ~1900 MB when Custom Bot API or MTProto is configured, else 49 MB
    maxFileMb: num("MAX_FILE_MB", isLocalBotApi || hasMtProto ? 1900 : 49),
    // Web download cap (MB) — defaults to 2048 MB (2 GB)
    maxWebFileMb: num("MAX_WEB_FILE_MB", 2048),
    maxDurationSec: num("MAX_DURATION_SEC", 3600),
    concurrency: Math.max(1, num("CONCURRENCY", 3)),
    downloadTimeoutMs: num("DOWNLOAD_TIMEOUT_MS", 300_000),
    jobTtlMs: num("JOB_TTL_MS", 60 * 60 * 1000),
    tempFileTtlMs: num("TEMP_FILE_TTL_MS", 5 * 60 * 1000),
    rateLimitWindowMs: num("RATE_LIMIT_WINDOW_MS", 60_000),
    rateLimitMax: num("RATE_LIMIT_MAX", 20),
    ytdlpPath: process.env.YTDLP_PATH?.trim() || defaultToolPath("yt-dlp"),
    ffmpegPath: process.env.FFMPEG_PATH?.trim() || defaultToolPath("ffmpeg"),
    ffprobePath: process.env.FFPROBE_PATH?.trim() || defaultToolPath("ffprobe"),
    cookiesFile: process.env.COOKIES_FILE?.trim() || "",
    cookiesB64: process.env.COOKIES_B64?.trim() || "",
    extraYtdlpArgs: process.env.EXTRA_YTDLP_ARGS?.trim() || "",
    allowPrivateAddresses: bool("ALLOW_PRIVATE_ADDRESSES", false),
    userAgent: process.env.USER_AGENT?.trim() || "",
    // Optional proxy for yt-dlp (e.g. a residential proxy when a site blocks the server IP)
    proxyUrl: process.env.PROXY_URL?.trim() || "",
    // Shared API & Cloudflare integration
    publicBaseUrl: (process.env.PUBLIC_BASE_URL || "").trim().replace(/\/+$/, ""),
    internalApiSecret: process.env.INTERNAL_API_SECRET?.trim() || "",
    requireInternalSecret: bool("REQUIRE_INTERNAL_SECRET", false),
    r2UploadEndpoint: (process.env.R2_UPLOAD_ENDPOINT || "").trim().replace(/\/+$/, ""),
    corsOrigins: list("CORS_ORIGINS"),
    serveStaticWeb: bool("SERVE_STATIC_WEB", true),
    // MTProto / GramJS user-client credentials for 2 GB Telegram uploads
    tgApiId,
    tgApiHash,
    tgSession,
  };
}
