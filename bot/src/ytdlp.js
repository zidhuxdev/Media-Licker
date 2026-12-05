import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

const MAX_RETAINED_WARNINGS = 6;

// yt-dlp runs Node to solve YouTube's JS challenge (150-230 MB per run). On Linux it
// goes through a wrapper that lets only one run at a time, and its heap is capped so
// one bad player script fails its own job instead of filling the container's memory.
const JS_SOLVER = fileURLToPath(new URL("./js-solver.sh", import.meta.url));
const JS_RUNTIME = process.platform === "linux" && existsSync(JS_SOLVER) ? `node:${JS_SOLVER}` : "node";

const YTDLP_ENV = {
  ...process.env,
  NODE_OPTIONS: `--max-old-space-size=${Number(process.env.YTDLP_NODE_HEAP_MB) || 384}`,
};

function killTree(child) {
  if (!child?.pid) return;
  try {
    if (process.platform !== "win32") {
      process.kill(-child.pid, "SIGKILL");
      return;
    }
  } catch {
    // Fallback to direct kill if process group already exited
  }
  try {
    child.kill("SIGKILL");
  } catch {
    // Process already exited
  }
}

function parseNumericField(raw) {
  if (!raw || raw === "NA" || raw === "None" || raw === "unknown") return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

/**
 * Parse structured ML_PROG lines or fallback `[download] XX%` lines.
 */
export function parseProgressLine(line) {
  if (!line) return null;
  if (line.startsWith("ML_PROG|")) {
    const [, status, dlRaw, totalRaw, estRaw, speedRaw, etaRaw] = line.split("|");
    const downloadedBytes = parseNumericField(dlRaw);
    const totalBytes = parseNumericField(totalRaw) ?? parseNumericField(estRaw);
    const speedBytesPerSec = parseNumericField(speedRaw);
    const etaSeconds = parseNumericField(etaRaw);
    let percent = null;
    if (downloadedBytes != null && totalBytes && totalBytes > 0) {
      percent = Math.min(100, Math.max(0, Math.round((downloadedBytes / totalBytes) * 1000) / 10));
    } else if (status === "finished") {
      percent = 100;
    }
    return {
      phase: status === "finished" ? "postprocessing" : "downloading",
      percent,
      downloadedBytes,
      totalBytes,
      speedBytesPerSec,
      etaSeconds,
    };
  }

  const pctMatch = line.match(/\[download\]\s+(\d+(?:\.\d+)?)%/);
  if (pctMatch) {
    return {
      phase: "downloading",
      percent: Number(pctMatch[1]),
      downloadedBytes: null,
      totalBytes: null,
      speedBytesPerSec: null,
      etaSeconds: null,
    };
  }

  if (/^\[(Merger|ExtractAudio|VideoConvertor|EmbedThumbnail|Metadata)\]/i.test(line)) {
    return {
      phase: "postprocessing",
      percent: 99,
      downloadedBytes: null,
      totalBytes: null,
      speedBytesPerSec: null,
      etaSeconds: null,
    };
  }

  return null;
}

export function spawnYtDlp(
  config,
  args,
  { timeoutMs, onProgress, onLine, signal, includeProgressTemplate = false } = {},
) {
  const extra = config.extraYtdlpArgs ? config.extraYtdlpArgs.split(/\s+/).filter(Boolean) : [];

  const fullArgs = [
    "--no-playlist",
    "--no-color",
    "--newline",
    "--restrict-filenames",
    "--no-mtime",
    "--no-part",
    "--ppa",
    "ffmpeg_i:-threads 0",
    "--js-runtimes",
    JS_RUNTIME,
    ...(config.bgutilPotUrl
      ? ["--extractor-args", `youtubepot-bgutilhttp:base_url=${config.bgutilPotUrl}`]
      : []),
    "--concurrent-fragments",
    "16",
    "--buffer-size",
    "64K",
    "--http-chunk-size",
    "10M",
    "--socket-timeout",
    "20",
    "--retries",
    "8",
    "--fragment-retries",
    "12",
    "--file-access-retries",
    "5",
    "--retry-sleep",
    "linear=1::2",
    "--abort-on-unavailable-fragment",
    ...(includeProgressTemplate
      ? [
          "--progress",
          "--progress-template",
          "download:ML_PROG|%(progress.status)s|%(progress.downloaded_bytes)s|%(progress.total_bytes)s|%(progress.total_bytes_estimate)s|%(progress.speed)s|%(progress.eta)s",
        ]
      : ["--no-warnings"]),
    ...(config.userAgent ? ["--user-agent", config.userAgent] : []),
    ...(config.proxyUrl ? ["--proxy", config.proxyUrl] : []),
    ...extra,
    ...args,
  ];

  if (config.cookiesFile) {
    fullArgs.unshift("--cookies", config.cookiesFile);
  }

  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error("Cancelled."));
      return;
    }

    const child = spawn(config.ytdlpPath, fullArgs, {
      stdio: ["ignore", "pipe", "pipe"],
      detached: process.platform !== "win32",
      env: YTDLP_ENV,
    });

    let stdout = "";
    let stderr = "";
    let stdoutLineBuf = "";
    let stderrLineBuf = "";
    const warnings = [];
    let settled = false;

    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    };

    const fail = (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      killTree(child);
      reject(err);
    };

    const timer = setTimeout(() => {
      fail(new Error("Download timed out."));
    }, timeoutMs ?? config.downloadTimeoutMs);

    const onAbort = () => {
      fail(new Error("Cancelled."));
    };
    signal?.addEventListener("abort", onAbort, { once: true });

    const processLine = (rawLine, isStderr) => {
      const line = rawLine.trim();
      if (!line) return;
      onLine?.(line, isStderr);
      if (isStderr && /^WARNING:/i.test(line) && !warnings.includes(line)) {
        if (warnings.length >= MAX_RETAINED_WARNINGS) warnings.shift();
        warnings.push(line);
      }
      const prog = parseProgressLine(line);
      if (prog) onProgress?.(prog);
    };

    child.stdout.on("data", (buf) => {
      const chunk = buf.toString("utf8");
      stdout += chunk;
      stdoutLineBuf += chunk;
      const lines = stdoutLineBuf.split(/\r?\n/);
      stdoutLineBuf = lines.pop() ?? "";
      for (const l of lines) processLine(l, false);
    });

    child.stderr.on("data", (buf) => {
      const chunk = buf.toString("utf8");
      stderr += chunk;
      stderrLineBuf += chunk;
      const lines = stderrLineBuf.split(/\r?\n/);
      stderrLineBuf = lines.pop() ?? "";
      for (const l of lines) processLine(l, true);
    });

    child.on("error", (err) => {
      fail(err);
    });

    child.on("close", (code) => {
      if (stdoutLineBuf) processLine(stdoutLineBuf, false);
      if (stderrLineBuf) processLine(stderrLineBuf, true);
      if (settled) return;
      settled = true;
      cleanup();

      if (code === 0) {
        resolve({ stdout, stderr, warnings });
        return;
      }
      const errLines = stderr
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => l && !l.startsWith("ML_PROG|"));
      const tail = errLines.slice(-4).join("\n");
      const warnCtx = warnings.length ? `${warnings.slice(-2).join("\n")}\n` : "";
      reject(new Error(`${warnCtx}${tail || `yt-dlp exited with code ${code}`}`.trim()));
    });
  });
}
