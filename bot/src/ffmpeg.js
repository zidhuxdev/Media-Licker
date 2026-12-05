import { spawn } from "node:child_process";
import { availableParallelism } from "node:os";
import { stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { log } from "./logger.js";

/**
 * Encoder threads. "-threads 0" makes ffmpeg start one thread per CPU it can see, and
 * on shared hosts (Railway) that is the whole machine, which can exhaust the
 * container's memory and get ffmpeg killed. Cap it; FFMPEG_THREADS overrides.
 */
export const FFMPEG_THREADS = String(
  Math.max(1, Number(process.env.FFMPEG_THREADS) || Math.min(availableParallelism(), 4)),
);

/** Turn ffmpeg's stderr into a short, readable error (no progress lines). */
export function summarizeFfmpegError(stderr, { bin = "ffmpeg", code = null, signal = null } = {}) {
  if (signal) {
    return `${bin} was stopped by the system (${signal}), most likely out of memory.`;
  }
  const lines = String(stderr || "")
    .split(/[\r\n]+/)
    .map((l) => l.trim())
    .filter(Boolean)
    .filter((l) => !/^(frame|size)=|^(handler_name|vendor_id|encoder|creation_time|major_brand|minor_version|compatible_brands|Duration|Stream #|Metadata:|Input #|Output #|Press \[q\])/i.test(l));
  const useful = lines.slice(-2).join(" ").slice(0, 300);
  return useful || `${bin} failed with exit code ${code}.`;
}

function killTree(child) {
  if (!child?.pid) return;
  try {
    if (process.platform !== "win32") {
      process.kill(-child.pid, "SIGKILL");
      return;
    }
  } catch {
    // ignore
  }
  try {
    child.kill("SIGKILL");
  } catch {
    // ignore
  }
}

function runCommand(bin, args, { timeoutMs = 600_000, signal, captureStdout = false } = {}) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error("Cancelled."));
      return;
    }

    const child = spawn(bin, args, {
      stdio: ["ignore", captureStdout ? "pipe" : "ignore", "pipe"],
      detached: process.platform !== "win32",
    });

    let stdout = "";
    let stderr = "";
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

    const timer = setTimeout(() => fail(new Error(`${bin} timed out.`)), timeoutMs);
    const onAbort = () => fail(new Error("Cancelled."));
    signal?.addEventListener("abort", onAbort, { once: true });

    if (captureStdout && child.stdout) {
      child.stdout.on("data", (b) => {
        stdout += b.toString("utf8");
      });
    }
    child.stderr.on("data", (b) => {
      stderr += b.toString("utf8");
    });
    child.on("error", fail);
    child.on("close", (code, exitSignal) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (code === 0) {
        resolve(stdout);
      } else {
        const name = String(bin).split("/").pop();
        const msg = summarizeFfmpegError(stderr, { bin: name, code, signal: exitSignal });
        log("warn", "command failed", { bin: name, code, signal: exitSignal, tail: stderr.slice(-600) });
        reject(new Error(msg));
      }
    });
  });
}

/**
 * Probe video & audio stream metadata including true display dimensions (accounting for rotation).
 */
export async function probeVideo(ffprobePath, filePath, { signal } = {}) {
  try {
    const out = await runCommand(
      ffprobePath || "ffprobe",
      [
        "-v", "error",
        "-show_entries", "format=duration",
        "-show_entries", "stream=codec_type,codec_name,pix_fmt,width,height,side_data_list",
        "-show_entries", "stream_tags=rotate",
        "-of", "json",
        filePath,
      ],
      { timeoutMs: 15_000, signal, captureStdout: true },
    );

    const parsed = JSON.parse(out);
    const streams = parsed.streams || [];
    const vStream = streams.find((s) => s.codec_type === "video");
    const aStream = streams.find((s) => s.codec_type === "audio");

    let rotation = 0;
    const tagRotate = Number(vStream?.tags?.rotate ?? 0);
    if (tagRotate) {
      rotation = tagRotate;
    } else {
      for (const sd of vStream?.side_data_list ?? []) {
        if (sd.side_data_type === "Display Matrix" && sd.rotation != null) {
          rotation = -sd.rotation;
          break;
        }
      }
    }

    let width = Number(vStream?.width || 0);
    let height = Number(vStream?.height || 0);
    const absRot = Math.abs(rotation) % 360;
    if (absRot === 90 || absRot === 270) {
      [width, height] = [height, width];
    }

    const duration = Number(parsed.format?.duration || 0);

    return {
      vcodec: String(vStream?.codec_name || "").toLowerCase(),
      acodec: String(aStream?.codec_name || "").toLowerCase(),
      pixFmt: String(vStream?.pix_fmt || "").toLowerCase(),
      width,
      height,
      rotation,
      duration: Number.isFinite(duration) ? duration : 0,
    };
  } catch (err) {
    if (/Cancelled/i.test(err.message)) throw err;
    log("warn", "ffprobe failed — proceeding with defaults", { err: err.message });
    return { vcodec: "", acodec: "", pixFmt: "", width: 0, height: 0, rotation: 0, duration: 0 };
  }
}

/**
 * Compute target video kbps and optional max height to reliably fit a video inside maxBytes.
 */
export function computeFitPlan(durationSec, maxBytes, currentHeight = 0) {
  const safeBytes = maxBytes * 0.9; // 10% headroom for MP4 muxing overhead
  const audioKbps = durationSec > 600 ? 64 : 96;
  const totalKbps = Math.floor((safeBytes * 8) / Math.max(1, durationSec) / 1000);
  const videoKbps = Math.max(140, totalKbps - audioKbps);

  let scaleHeight = null;
  if (videoKbps < 300 && (!currentHeight || currentHeight > 480)) {
    scaleHeight = 480;
  }
  if (videoKbps < 190 && (!currentHeight || currentHeight > 360)) {
    scaleHeight = 360;
  }
  return { videoKbps, audioKbps, scaleHeight };
}

/**
 * Ensures video plays cleanly on target client (strict H.264/AAC/yuv420p/+faststart for Telegram/iOS,
 * or faststart remux / smart bitrate cap when exceeding maxBytes).
 */
export async function ensureCompatibleVideo(
  config,
  filePath,
  { maxBytes = 0, isHighLimit = true, forceH264 = false, signal } = {},
) {
  const ext = filePath.split(".").pop()?.toLowerCase() || "";
  const audioExt = new Set(["mp3", "m4a", "aac", "opus", "ogg", "wav", "flac"]);
  if (audioExt.has(ext)) return { path: filePath, width: 0, height: 0 };

  const dir = dirname(filePath);
  let work = filePath;

  const probe = await probeVideo(config.ffprobePath, filePath, { signal });
  const isH264 = probe.vcodec === "h264";
  const isAacOrNone = !probe.acodec || probe.acodec === "aac";
  const isYuv420 = !probe.pixFmt || probe.pixFmt === "yuv420p";
  const hasRot = probe.rotation !== 0;

  const needsTranscode =
    forceH264 && ((probe.vcodec !== "" && !isH264) || !isYuv420 || hasRot);

  if (needsTranscode) {
    const isUltraHd = Math.max(probe.width || 0, probe.height || 0) >= 2200;
    const preset = isUltraHd ? "superfast" : "veryfast";
    let rateControlArgs = ["-crf", "20"];

    if (isHighLimit && probe.duration > 1) {
      const rawStat = await stat(filePath).catch(() => null);
      if (rawStat?.size) {
        const estAudioBytes = probe.acodec ? 16_000 * probe.duration : 0;
        const targetVideoKbps = Math.round(
          (((rawStat.size * 0.96 - estAudioBytes) * 8) / probe.duration) / 1000,
        );
        if (targetVideoKbps >= 800) {
          rateControlArgs = [
            "-b:v", `${targetVideoKbps}k`,
            "-maxrate", `${Math.round(targetVideoKbps * 1.4)}k`,
            "-bufsize", `${Math.round(targetVideoKbps * 2)}k`,
          ];
        }
      }
    }

    const audioArgs = isAacOrNone ? ["-c:a", "copy"] : ["-c:a", "aac", "-b:a", "192k"];

    log("info", "transcoding video to H.264/yuv420p", {
      fromCodec: probe.vcodec || "unknown",
      fromPixFmt: probe.pixFmt || "unknown",
      rotation: probe.rotation,
      preset,
      rateControlArgs,
    });

    const transcoded = join(dir, `compat-${Date.now()}.mp4`);
    await runCommand(
      config.ffmpegPath,
      [
        "-y",
        "-threads", FFMPEG_THREADS,
        "-i", filePath,
        "-threads", FFMPEG_THREADS,
        "-c:v", "libx264",
        "-preset", preset,
        ...rateControlArgs,
        "-vf", "scale=trunc(iw/2)*2:trunc(ih/2)*2",
        "-pix_fmt", "yuv420p",
        "-metadata:s:v", "rotate=0",
        ...audioArgs,
        "-movflags", "+faststart",
        transcoded,
      ],
      { timeoutMs: 600_000, signal },
    );
    work = transcoded;
  } else if (forceH264 || ext === "mp4") {
    const faststarted = join(dir, `fast-${Date.now()}.mp4`);
    try {
      const audioArgs = isAacOrNone ? ["-c:a", "copy"] : ["-c:a", "aac", "-b:a", "192k"];
      await runCommand(
        config.ffmpegPath,
        ["-y", "-i", filePath, "-c:v", "copy", ...audioArgs, "-movflags", "+faststart", faststarted],
        { timeoutMs: 90_000, signal },
      );
      work = faststarted;
    } catch (err) {
      if (/Cancelled/i.test(err.message)) throw err;
      log("warn", "faststart remux skipped — keeping original", { err: err.message });
    }
  }

  const finalProbe = await probeVideo(config.ffprobePath, work, { signal });
  const finalWidth = finalProbe.width || probe.width || 0;
  const finalHeight = finalProbe.height || probe.height || 0;
  const duration = finalProbe.duration || probe.duration || 0;

  if (!maxBytes || isHighLimit) {
    return { path: work, width: finalWidth, height: finalHeight };
  }

  const info = await stat(work);
  if (info.size <= maxBytes) {
    return { path: work, width: finalWidth, height: finalHeight };
  }

  // Smart bitrate-constrained compression targeting maxBytes (fixes old CRF 32 blind compression)
  const effectiveDuration = duration > 0 ? duration : 120;
  const plan = computeFitPlan(effectiveDuration, maxBytes, finalHeight);
  log("info", "re-encoding with target bitrate to fit cap", {
    originalMb: (info.size / 1024 / 1024).toFixed(1),
    targetMb: (maxBytes / 1024 / 1024).toFixed(1),
    videoKbps: plan.videoKbps,
    audioKbps: plan.audioKbps,
    scaleHeight: plan.scaleHeight,
  });

  const vf = plan.scaleHeight
    ? `scale=-2:${plan.scaleHeight},scale=trunc(iw/2)*2:trunc(ih/2)*2`
    : "scale=trunc(iw/2)*2:trunc(ih/2)*2";

  const shrunk = join(dir, `fit-${Date.now()}.mp4`);
  await runCommand(
    config.ffmpegPath,
    [
      "-y",
      "-threads", FFMPEG_THREADS,
      "-i", work,
      "-threads", FFMPEG_THREADS,
      "-c:v", "libx264",
      "-preset", "veryfast",
      "-b:v", `${plan.videoKbps}k`,
      "-maxrate", `${Math.round(plan.videoKbps * 1.15)}k`,
      "-bufsize", `${Math.round(plan.videoKbps * 2)}k`,
      "-vf", vf,
      "-pix_fmt", "yuv420p",
      "-c:a", "aac",
      "-b:a", `${plan.audioKbps}k`,
      "-movflags", "+faststart",
      shrunk,
    ],
    { timeoutMs: 600_000, signal },
  );

  const shrunkStat = await stat(shrunk);
  if (shrunkStat.size === 0) {
    throw new Error("Compression produced an empty file.");
  }

  const shrunkProbe = await probeVideo(config.ffprobePath, shrunk, { signal });
  return {
    path: shrunk,
    width: shrunkProbe.width || finalWidth,
    height: shrunkProbe.height || finalHeight,
  };
}
