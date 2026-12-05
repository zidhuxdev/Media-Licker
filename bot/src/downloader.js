import { mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { buildYtDlpArgs } from "./dl-formats.js";
import { ensureCompatibleVideo, probeVideo } from "./ffmpeg.js";
import { resolveSelection } from "./format-catalog.js";
import { log } from "./logger.js";
import { spawnYtDlp } from "./ytdlp.js";

const MIME_BY_EXT = {
  mp4: "video/mp4",
  mkv: "video/x-matroska",
  webm: "video/webm",
  mov: "video/quicktime",
  mp3: "audio/mpeg",
  m4a: "audio/mp4",
  opus: "audio/opus",
  ogg: "audio/ogg",
  flac: "audio/flac",
  wav: "audio/wav",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
};

export function formatDuration(sec) {
  if (sec == null || !Number.isFinite(Number(sec))) return "unknown";
  const s = Math.max(0, Math.round(Number(sec)));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  if (h) return `${h}:${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`;
  return `${m}:${String(r).padStart(2, "0")}`;
}

export function formatSize(bytes) {
  if (!bytes || !Number.isFinite(bytes) || bytes <= 0) return "";
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function sanitizeFilename(title, ext) {
  const clean = String(title || "media")
    .replace(/[\\/:*?"<>|\x00-\x1f]+/g, "_")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 96) || "media";
  return ext ? `${clean}.${ext}` : clean;
}

const VIDEO_TIERS = [
  { id: "2160", label: "4K Ultra HD", tag: "2160p", minLong: 3600, maxLong: 99999 },
  { id: "1440", label: "2K QHD", tag: "1440p", minLong: 2400, maxLong: 3599 },
  { id: "1080", label: "Full HD", tag: "1080p", minLong: 1800, maxLong: 2399 },
  { id: "720", label: "HD", tag: "720p", minLong: 1200, maxLong: 1799 },
  { id: "480", label: "SD", tag: "480p", minLong: 800, maxLong: 1199 },
  { id: "360", label: "Compact", tag: "360p", minLong: 580, maxLong: 799 },
];

function isDirectProtocol(f) {
  const proto = String(f?.protocol || "").toLowerCase();
  return !proto.includes("m3u8") && !proto.includes("hls");
}

function getFormatSizeBytes(f, duration) {
  if (!f) return null;
  if (f.filesize && f.filesize > 0) return f.filesize;
  if (f.filesize_approx && f.filesize_approx > 0) return f.filesize_approx;
  const bitrate = f.tbr || (f.vbr || 0) + (f.abr || 0);
  if (bitrate && bitrate > 0 && duration > 0) {
    return Math.round(((bitrate * 1000) / 8) * duration);
  }
  return null;
}

/**
 * Normalize resolution by long edge (width/height max) so 16:9 (1920x1080),
 * 2.39:1 cinemascope (1920x804, 3840x1608), and 9:16 vertical (1080x1920)
 * all map accurately to their true quality tier.
 */
function effectiveLongEdge(f) {
  const h = Number(f?.height || 0);
  const w = Number(f?.width || 0);
  if (w > 0 && h > 0) return Math.max(w, h);
  if (h > 0) return Math.round((h * 16) / 9);
  return 0;
}

function scoreVideoFormat(f) {
  const direct = isDirectProtocol(f) ? 1 : 0;
  const hasExact = f.filesize && f.filesize > 0 ? 1 : 0;
  const vcodec = String(f.vcodec || "").toLowerCase();
  const codecRank = /^avc1|h264/.test(vcodec)
    ? 3
    : /^vp0?9/.test(vcodec)
      ? 2
      : /^av0?1/.test(vcodec)
        ? 1
        : 0;
  return { direct, hasExact, codecRank, tbr: Number(f.tbr || 0) };
}

function compareVideoFormats(a, b) {
  const sa = scoreVideoFormat(a);
  const sb = scoreVideoFormat(b);
  return (
    sb.direct - sa.direct ||
    sb.hasExact - sa.hasExact ||
    sb.codecRank - sa.codecRank ||
    sb.tbr - sa.tbr
  );
}

/**
 * Build the exact supported quality options (capped at 4K / 2160p), exact
 * format_id selectors, and matching file sizes from yt-dlp's format table.
 */
export function buildAvailableQualities(info) {
  if (!info) return { qualities: [], sizes: {}, availableHeights: [], maxHeight: null };

  const formats = Array.isArray(info.formats) ? info.formats : [];
  const duration = Number(info.duration) || 0;

  // Separate direct AAC/M4A (for MP4) and Opus/WebM (for 2K/4K WebM) audio streams
  const audioOnly = formats.filter(
    (f) => f.vcodec === "none" && f.acodec && f.acodec !== "none",
  );
  const rankAudio = (preferWebm) => (a, b) => {
    const aDirect = isDirectProtocol(a) ? 1 : 0;
    const bDirect = isDirectProtocol(b) ? 1 : 0;
    const aMatch = preferWebm
      ? a.ext === "webm" || /opus/i.test(a.acodec || "") ? 1 : 0
      : a.ext === "m4a" || /^mp4a|aac/i.test(a.acodec || "") ? 1 : 0;
    const bMatch = preferWebm
      ? b.ext === "webm" || /opus/i.test(b.acodec || "") ? 1 : 0
      : b.ext === "m4a" || /^mp4a|aac/i.test(b.acodec || "") ? 1 : 0;
    return bDirect - aDirect || bMatch - aMatch || (b.abr || b.tbr || 0) - (a.abr || a.tbr || 0);
  };
  const bestMp4Audio = [...audioOnly].sort(rankAudio(false))[0] || null;
  const bestWebmAudio = [...audioOnly].sort(rankAudio(true))[0] || bestMp4Audio;
  const mp4AudioBytes = bestMp4Audio ? getFormatSizeBytes(bestMp4Audio, duration) : null;
  const webmAudioBytes = bestWebmAudio ? getFormatSizeBytes(bestWebmAudio, duration) : mp4AudioBytes;
  const audioBytes = mp4AudioBytes ?? webmAudioBytes;

  const videoStreams = formats.filter(
    (f) => f.vcodec && f.vcodec !== "none" && (f.height || f.width),
  );

  const qualities = [];
  const sizes = {};
  const availableHeights = [];

  for (const tier of VIDEO_TIERS) {
    let pool = videoStreams.filter((f) => {
      const long = effectiveLongEdge(f);
      if (tier.id === "2160") {
        return long >= 3600 && long <= 4200;
      }
      return long >= tier.minLong && long <= tier.maxLong;
    });

    // If source only has >4K (e.g. 8K without explicit 4K stream), cap to 2160p
    if (tier.id === "2160" && pool.length === 0) {
      const ultraPool = videoStreams.filter((f) => effectiveLongEdge(f) >= 3600);
      if (ultraPool.length > 0) pool = ultraPool;
    }

    if (pool.length === 0) continue;

    const sorted = [...pool].sort(compareVideoFormats);
    const bestF = sorted[0];
    const vBytes = getFormatSizeBytes(bestF, duration);
    const isMuxed = bestF.acodec && bestF.acodec !== "none";
    const vcodecStr = String(bestF.vcodec || "");
    const isH264Mp4 = /^(avc1|h264)/i.test(vcodecStr) || (!vcodecStr && bestF.ext === "mp4");
    // WEBM only when the matching audio is WEBM-safe (Opus/Vorbis). Instagram, for example,
    // serves VP9 video in MP4 with AAC audio, which cannot be merged into a WEBM file.
    const webmAudioOk = Boolean(
      bestWebmAudio && (bestWebmAudio.ext === "webm" || /opus|vorbis/i.test(bestWebmAudio.acodec || "")),
    );
    const vp9Like = bestF.ext === "webm" || /^vp0?9/i.test(vcodecStr);
    const isWebm = !isH264Mp4 && vp9Like && (isMuxed ? bestF.ext === "webm" : webmAudioOk);
    const tierFormat = isH264Mp4 || (!isWebm && bestF.ext === "mp4") ? "mp4" : isWebm ? "webm" : "any";
    const pairedAudio = isWebm ? bestWebmAudio : bestMp4Audio;
    const pairedAudioBytes = isWebm ? webmAudioBytes : mp4AudioBytes;
    const totalBytes = vBytes ? (isMuxed ? vBytes : vBytes + (pairedAudioBytes || 0)) : null;
    const sizeText = formatSize(totalBytes) || "Est. auto";

    const formatId = bestF.format_id
      ? isMuxed || !pairedAudio?.format_id
        ? String(bestF.format_id)
        : `${bestF.format_id}+${pairedAudio.format_id}`
      : null;

    availableHeights.push(Number(tier.id));
    sizes[tier.id] = formatSize(totalBytes);
    qualities.push({
      id: tier.id,
      label: tier.label,
      tag: tier.tag,
      fps: bestF.fps && Number(bestF.fps) >= 48 ? Math.round(Number(bestF.fps)) : null,
      size: sizeText,
      sizeBytes: totalBytes,
      formatId,
      downloadType: "video",
      format: tierFormat,
      quality: tier.id,
    });
  }

  // Fallback for sites/direct files with no resolution metadata in formats[]
  if (qualities.length === 0) {
    const rawBytes =
      info.filesize || info.filesize_approx || getFormatSizeBytes(formats[0], duration);
    const fallbackSize = formatSize(rawBytes) || "Est. auto";
    sizes.best = formatSize(rawBytes);
    qualities.push({
      id: "best",
      label: "Original Video",
      tag: info.height ? `${Math.min(2160, Number(info.height))}p` : "MP4",
      fps: null,
      size: fallbackSize,
      sizeBytes: rawBytes || null,
      formatId: formats[0]?.format_id ? String(formats[0].format_id) : null,
      downloadType: "video",
      format: "mp4",
      quality: "2160",
    });
  } else {
    sizes.best = sizes[String(availableHeights[0])] || "";
  }

  // Estimate MP3 VBR0 (~245 kbps + embedded cover) accurately to match transcoded output
  const mp3Bytes =
    duration > 0
      ? Math.round(((245 * 1000) / 8) * duration) + 150_000
      : audioBytes;
  sizes.audio = formatSize(mp3Bytes);
  qualities.push({
    id: "audio",
    label: "MP3 Audio",
    tag: "320kbps",
    fps: null,
    size: formatSize(mp3Bytes) || "Est. auto",
    sizeBytes: mp3Bytes,
    formatId: null,
    downloadType: "audio",
    format: "mp3",
    quality: "best",
  });

  const maxHeight =
    availableHeights[0] || (info.height ? Math.min(2160, Number(info.height)) : null);
  return { qualities, sizes, availableHeights, maxHeight };
}

export function estimateQualitySizes(info) {
  return buildAvailableQualities(info).sizes;
}

const RATE_LIMITED = /HTTP Error 429|Too Many Requests|rate-?limit reached|Please wait a few minutes/i;
const CLOUDFLARE_CHALLENGE = /Cloudflare anti-bot challenge|generic:impersonate/i;

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function runWithFallbacks(config, fn) {
  try {
    return await fn(config, []);
  } catch (err) {
    const msg = String(err?.message || "");
    if (CLOUDFLARE_CHALLENGE.test(msg)) {
      log("warn", "Cloudflare challenge on generic extractor — retrying with browser impersonation", {
        err: msg.slice(0, 200),
      });
      return await fn(config, ["--extractor-args", "generic:impersonate"]);
    }
    if (RATE_LIMITED.test(msg)) {
      // Instagram and others return 429 to server IPs; one slower retry as a real browser often passes
      log("warn", "site rate-limited the server (429) — retrying once as Chrome after a short wait", {
        err: msg.slice(0, 200),
        hasCookies: Boolean(config.cookiesFile),
        hasProxy: Boolean(config.proxyUrl),
      });
      await wait(2500);
      return await fn(config, ["--impersonate", "chrome", "--sleep-requests", "1"]);
    }
    if (
      config.cookiesFile &&
      /HTTP Error 410|410: Gone|HTTP Error 403|403: Forbidden/i.test(msg)
    ) {
      log("warn", "yt-dlp failed with cookies (expired session) — retrying without cookies", {
        err: msg,
      });
      return await fn({ ...config, cookiesFile: "" }, []);
    }
    if (/Requested format is not available/i.test(msg)) {
      log("warn", "yt-dlp format unavailable — retrying with web_safari/mweb/tv clients", {
        hasCookies: Boolean(config.cookiesFile),
      });
      try {
        return await fn(config, [
          "--extractor-args",
          "youtube:player_client=web_safari,mweb,tv,web",
        ]);
      } catch (retryErr) {
        if (config.cookiesFile) {
          log("warn", "cookie format retry failed — retrying without cookies");
          return await fn({ ...config, cookiesFile: "" }, []);
        }
        throw retryErr;
      }
    }
    if (/confirm you'?re not a bot|Sign in to confirm/i.test(msg)) {
      log("warn", "YouTube bot check on default clients — retrying with mweb/tv/android_vr fallback", {
        hasPot: Boolean(config.bgutilPotUrl),
      });
      return await fn(config, ["--extractor-args", "youtube:player_client=mweb,tv,android_vr,web_embedded"]);
    }
    throw err;
  }
}

export async function probe(config, url, { signal } = {}) {
  const res = await runWithFallbacks(config, (cfg, extraFlags) =>
    spawnYtDlp(cfg, [...extraFlags, "--dump-single-json", "--skip-download", "--", url], {
      timeoutMs: 45_000,
      signal,
    }),
  );

  const info = JSON.parse(res.stdout);
  if (info.is_live) {
    throw new Error("Live streams are not supported.");
  }
  if (info.duration && info.duration > config.maxDurationSec) {
    throw new Error(
      `That clip is ${formatDuration(info.duration)} — max allowed is ${formatDuration(config.maxDurationSec)}.`,
    );
  }

  const qualitySummary = buildAvailableQualities(info);

  return {
    id: String(info.id || ""),
    title: String(info.title || info.fulltitle || "Untitled").slice(0, 200),
    uploader: typeof info.uploader === "string" ? info.uploader.slice(0, 120) : null,
    duration: info.duration ?? null,
    thumbnail: typeof info.thumbnail === "string" ? info.thumbnail : null,
    extractor: String(info.extractor_key || info.extractor || "web"),
    webpageUrl: info.webpage_url || url,
    width: info.width ?? null,
    height: info.height ?? null,
    maxHeight: qualitySummary.maxHeight,
    availableHeights: qualitySummary.availableHeights,
    sizes: qualitySummary.sizes,
    qualities: qualitySummary.qualities,
  };
}

async function pickOutputFile(dir, downloadType) {
  const names = await readdir(dir);
  const candidates = [];
  for (const name of names) {
    if (name.endsWith(".part") || name.endsWith(".ytdl")) continue;
    const fullPath = join(dir, name);
    const s = await stat(fullPath);
    if (!s.isFile() || s.size === 0) continue;
    candidates.push({ path: fullPath, name, size: s.size, mtime: s.mtimeMs });
  }
  if (!candidates.length) {
    throw new Error("yt-dlp produced no output file.");
  }
  if (downloadType === "thumbnail") {
    const img = candidates.find((c) => /\.(jpe?g|png|webp)$/i.test(c.name));
    if (img) return img.path;
  }
  // Prefer media files over leftover .jpg/.webp thumbnails when downloading video/audio
  const media = candidates.filter((c) => !/\.(jpe?g|png|webp|vtt|srt)$/i.test(c.name));
  const pool = media.length ? media : candidates;
  pool.sort((a, b) => b.size - a.size || b.mtime - a.mtime);
  return pool[0].path;
}

export async function downloadMedia(
  config,
  {
    url,
    selection: rawSelection,
    quality,
    titleHint,
    onProgress,
    signal,
    target = "web", // "telegram" | "web"
    isMtProto = false,
    isLocalBotApi = false,
  },
) {
  const selection =
    rawSelection || resolveSelection({ quality: quality || "best", downloadType: "video" });

  const dir = await mkdtemp(join(tmpdir(), "media-licker-"));
  const isTelegram = target === "telegram";
  const isHighLimit = !isTelegram || isMtProto || isLocalBotApi || Boolean(config.isLocalBotApi);
  const maxBytes = Math.floor(
    (isTelegram ? config.maxFileMb : config.maxWebFileMb) * 1024 * 1024,
  );

  const outputTemplate = join(dir, "%(title).80s-%(id)s.%(ext)s");
  const args = buildYtDlpArgs(selection, outputTemplate, url);

  let lastEmitAt = 0;
  let lastPct = -1;

  try {
    await runWithFallbacks(config, (cfg, extraFlags) =>
      spawnYtDlp(cfg, [...extraFlags, ...args], {
        signal,
        includeProgressTemplate: true,
        onProgress: (prog) => {
          const now = Date.now();
          const pct = prog.percent ?? lastPct;
          const pctDelta = Math.abs(pct - lastPct);
          if (prog.phase === "postprocessing" || pct >= 99 || pctDelta >= 1 || now - lastEmitAt >= 400) {
            lastEmitAt = now;
            lastPct = pct;
            onProgress?.(prog);
          }
        },
      }),
    );

    const raw = await pickOutputFile(dir, selection.downloadType);
    let ready = raw;
    let videoWidth = 0;
    let videoHeight = 0;

    // Web downloads normally finish inside yt-dlp. The one exception: an MP4 whose video is
    // not H.264 (Instagram serves VP9 in MP4), which iPhone Photos, Files and QuickTime
    // cannot play. Those are converted to H.264 so "MP4" always means "plays everywhere".
    const wantsPlayableMp4 =
      !isTelegram &&
      selection.downloadType === "video" &&
      (selection.format === "mp4" || selection.format === "ios") &&
      /\.mp4$/i.test(raw);
    if (wantsPlayableMp4) {
      const rawProbe = await probeVideo(config.ffprobePath, raw, { signal });
      if (rawProbe.vcodec && rawProbe.vcodec !== "h264") {
        log("info", "web MP4 is not H.264 — converting so it plays on iPhone", {
          fromCodec: rawProbe.vcodec,
          height: rawProbe.height,
          duration: rawProbe.duration,
        });
        onProgress?.({ phase: "postprocessing", percent: 99 });
        // isHighLimit: false keeps quality-based CRF 20 instead of matching the VP9 file size,
        // which would look softer in H.264. maxBytes: 0 means no size cap.
        try {
          const result = await ensureCompatibleVideo(config, raw, {
            maxBytes: 0,
            isHighLimit: false,
            forceH264: true,
            signal,
          });
          ready = result.path;
          videoWidth = result.width || 0;
          videoHeight = result.height || 0;
        } catch (err) {
          if (/Cancelled/i.test(err.message)) throw err;
          // Better a file that plays on most devices than no file at all
          log("warn", "iPhone conversion failed — sending the original file instead", {
            err: err.message,
          });
        }
      }
    }

    // Telegram uploads always enforce H.264 + the 49 MB fit check.
    if (isTelegram && selection.downloadType === "video") {
      onProgress?.({ phase: "postprocessing", percent: 99 });
      const result = await ensureCompatibleVideo(config, raw, {
        maxBytes,
        isHighLimit,
        forceH264: true,
        signal,
      });
      ready = result.path;
      videoWidth = result.width || 0;
      videoHeight = result.height || 0;
    }

    const s = await stat(ready);
    const ext = ready.split(".").pop()?.toLowerCase() || "mp4";
    const kind =
      selection.downloadType === "thumbnail"
        ? "image"
        : selection.downloadType === "audio" || ["mp3", "m4a", "opus", "flac", "wav"].includes(ext)
          ? "audio"
          : "video";

    const rawStem = basename(ready).replace(/\.[^.]+$/, "");
    const filename = sanitizeFilename(titleHint || rawStem, ext);

    return {
      path: ready,
      dir,
      filename,
      size: s.size,
      ext,
      kind,
      mimeType: MIME_BY_EXT[ext] || "application/octet-stream",
      width: videoWidth,
      height: videoHeight,
      exceedsTelegramCap: isTelegram && !isHighLimit && s.size > maxBytes,
    };
  } catch (err) {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
    throw err;
  }
}

export async function cleanupDir(dir) {
  if (!dir) return;
  await rm(dir, { recursive: true, force: true }).catch(() => {});
}
