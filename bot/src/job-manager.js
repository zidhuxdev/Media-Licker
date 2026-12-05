import { randomBytes } from "node:crypto";
import { EventEmitter } from "node:events";
import { cleanupDir, downloadMedia, formatSize, probe } from "./downloader.js";
import { resolveSelection } from "./format-catalog.js";
import { log } from "./logger.js";
import { guardKilledRecently } from "./memory-guard.js";
import { assertSafeUrl } from "./url-guard.js";

export function cleanUserError(err) {
  const msg = String(err?.message || err || "Unknown error");
  if (/Cancelled/i.test(msg)) return "Download cancelled.";
  if (/timed out/i.test(msg)) return "Download timed out. Try 480p or a shorter clip.";
  if (/Unsupported URL|No video formats|No video/i.test(msg)) {
    return "No downloadable media found at that link or the site is unsupported.";
  }
  if (/HTTP Error 429|Too Many Requests|rate-?limit reached/i.test(msg)) {
    const site = /\[Instagram\]/i.test(msg) ? "Instagram" : "This site";
    return `${site} is limiting requests from our server right now. Wait a minute and try again.`;
  }
  if (/HTTP Error 410|410: Gone/i.test(msg)) {
    return "Video stream expired or was removed (410: Gone). Refresh cookies if configured.";
  }
  if (/confirm you'?re not a bot|bot detection/i.test(msg)) {
    return "Bot check triggered by the platform. Fresh cookies or a PO token provider may be required.";
  }
  if (/Private video/i.test(msg)) {
    return "This video is private. Cookies from an authorized account are required.";
  }
  if (/Sign in|login|authentication/i.test(msg)) {
    return "This media requires sign-in. Configure cookies to access it.";
  }
  if (/age-restricted|age/i.test(msg) && /confirm|sign in|gate/i.test(msg)) {
    return "Age-gated content. Configure cookies from a logged-in browser.";
  }
  if (/(^|\s)frame=\s*\d+|handler_name\s*:|was stopped by the system/i.test(msg)) {
    return "Converting the video failed on our server. Please try again, or pick a lower quality.";
  }
  return msg.slice(0, 360);
}

/**
 * MeTube-inspired JobManager:
 * - Bounded concurrency worker pool
 * - Per-job state machine: queued -> probing -> downloading -> postprocessing -> uploading -> completed|error|canceled
 * - Real-time event stream for Web SSE and Telegram progress edits
 * - Automatic TTL cleanup of temp files & old job records
 */
export function createJobManager(config) {
  const emitter = new EventEmitter();
  emitter.setMaxListeners(200);

  const jobs = new Map();
  const pendingQueue = [];
  const controllers = new Map();
  let activeCount = 0;

  // Periodic TTL cleanup so memory and disk never grow unbounded
  const gcTimer = setInterval(() => {
    const now = Date.now();
    const tempTtl = config.tempFileTtlMs || 5 * 60 * 1000;
    for (const [id, job] of jobs) {
      const isTerminal =
        job.status === "completed" || job.status === "error" || job.status === "canceled";
      if (!isTerminal) continue;
      if (job._tempDir && (job._activeStreams || 0) === 0 && now - job.updatedAt > tempTtl) {
        cleanupDir(job._tempDir).catch(() => {});
        job._tempDir = null;
        job._filePath = null;
      }
      if (now - job.updatedAt > config.jobTtlMs) {
        if (job._tempDir && (job._activeStreams || 0) === 0) {
          cleanupDir(job._tempDir).catch(() => {});
        }
        jobs.delete(id);
        emitter.emit("deleted", id);
      }
    }
  }, Math.min(30_000, Math.max(10_000, Math.floor((config.tempFileTtlMs || 300_000) / 6))));
  gcTimer.unref?.();

  function toPublicJob(job) {
    return {
      id: job.id,
      url: job.url,
      source: job.source,
      ownerId: job.ownerId,
      target: job.target,
      selection: job.selection,
      status: job.status,
      title: job.title,
      uploader: job.uploader,
      thumbnail: job.thumbnail,
      extractor: job.extractor,
      duration: job.duration,
      percent: job.percent,
      downloadedBytes: job.downloadedBytes,
      totalBytes: job.totalBytes,
      speedBytesPerSec: job.speedBytesPerSec,
      etaSeconds: job.etaSeconds,
      filename: job.filename,
      fileSize: job.fileSize,
      fileSizeLabel: job.fileSize ? formatSize(job.fileSize) : null,
      mimeType: job.mimeType,
      width: job.width,
      height: job.height,
      exceedsTelegramCap: job.exceedsTelegramCap,
      downloadUrl: job.downloadUrl,
      r2Key: job.r2Key,
      error: job.error,
      createdAt: job.createdAt,
      updatedAt: job.updatedAt,
    };
  }

  function emitUpdate(job, eventName = "updated") {
    job.updatedAt = Date.now();
    const pub = toPublicJob(job);
    emitter.emit(eventName, pub);
    emitter.emit(`job:${job.id}`, { event: eventName, job: pub });
  }

  function pump() {
    while (activeCount < config.concurrency && pendingQueue.length > 0) {
      const jobId = pendingQueue.shift();
      const job = jobs.get(jobId);
      if (!job || job.status === "canceled") continue;
      activeCount += 1;
      executeJob(job)
        .catch((err) => {
          log("error", "unexpected job execution error", { jobId, err: err.message });
        })
        .finally(() => {
          activeCount -= 1;
          controllers.delete(jobId);
          pump();
        });
    }
  }

  async function executeJob(job) {
    const ac = new AbortController();
    controllers.set(job.id, ac);

    try {
      // Kick off metadata probe in parallel instead of blocking download start!
      let bgProbePromise = null;
      if (!job.title || job.title === job.url) {
        bgProbePromise = probe(config, job.url, { signal: ac.signal })
          .then((info) => {
            if (ac.signal.aborted) return;
            job.title = info.title;
            job.uploader = info.uploader;
            job.thumbnail = info.thumbnail;
            job.extractor = info.extractor;
            job.duration = info.duration;
            emitUpdate(job);
          })
          .catch(() => {
            // Non-fatal: yt-dlp download itself will still surface any real extraction error
          });
      }

      if (ac.signal.aborted) throw new Error("Cancelled.");

      job.status = "downloading";
      job.percent = 0;
      emitUpdate(job);

      const file = await downloadMedia(config, {
        url: job.url,
        selection: job.selection,
        titleHint: job.title !== job.url ? job.title : undefined,
        target: job.target,
        isMtProto: job.isMtProto,
        isLocalBotApi: config.isLocalBotApi,
        signal: ac.signal,
        onProgress: (prog) => {
          if (prog.phase === "postprocessing") {
            job.status = "postprocessing";
            job.percent = 99;
          } else {
            job.status = "downloading";
            if (prog.percent != null) job.percent = prog.percent;
            if (prog.downloadedBytes != null) job.downloadedBytes = prog.downloadedBytes;
            if (prog.totalBytes != null) job.totalBytes = prog.totalBytes;
            if (prog.speedBytesPerSec != null) job.speedBytesPerSec = prog.speedBytesPerSec;
            if (prog.etaSeconds != null) job.etaSeconds = prog.etaSeconds;
          }
          emitUpdate(job);
        },
      });

      if (bgProbePromise) await bgProbePromise;

      job._tempDir = file.dir;
      job._filePath = file.path;
      job.filename = file.filename;
      job.fileSize = file.size;
      job.mimeType = file.mimeType;
      job.width = file.width;
      job.height = file.height;
      job.exceedsTelegramCap = Boolean(file.exceedsTelegramCap);
      job.percent = 100;
      job.speedBytesPerSec = null;
      job.etaSeconds = 0;
      job.downloadUrl = `/api/files/${job.id}`;

      job.status = "completed";
      emitUpdate(job, "completed");
    } catch (err) {
      if (ac.signal.aborted || /Cancelled/i.test(err.message)) {
        job.status = "canceled";
        job.error = "Download cancelled.";
        emitUpdate(job, "canceled");
      } else {
        job.status = "error";
        job.error = guardKilledRecently()
          ? "Our server ran low on memory while working on this one. Please try again in a minute, or pick a lower quality."
          : cleanUserError(err);
        log("error", "job failed", { jobId: job.id, err: err.message });
        emitUpdate(job, "failed");
      }
      if (job._tempDir) {
        await cleanupDir(job._tempDir);
        job._tempDir = null;
        job._filePath = null;
      }
    }
  }

  return {
    async probeUrl(rawUrl) {
      const safeUrl = await assertSafeUrl(rawUrl, {
        allowPrivate: config.allowPrivateAddresses,
      });
      return probe(config, safeUrl);
    },

    async enqueue({
      url,
      selection: rawSelection,
      info = null,
      source = "web",
      ownerId = "anonymous",
      target = "web",
      isMtProto = false,
    }) {
      const safeUrl = await assertSafeUrl(url, {
        allowPrivate: config.allowPrivateAddresses,
      });
      const selection = resolveSelection(rawSelection);

      const id = randomBytes(6).toString("hex");
      const now = Date.now();
      const job = {
        id,
        url: safeUrl,
        source,
        ownerId: String(ownerId),
        target,
        isMtProto,
        selection,
        status: "queued",
        title: info?.title || safeUrl,
        uploader: info?.uploader || null,
        thumbnail: info?.thumbnail || null,
        extractor: info?.extractor || null,
        duration: info?.duration ?? null,
        percent: 0,
        downloadedBytes: null,
        totalBytes: null,
        speedBytesPerSec: null,
        etaSeconds: null,
        filename: null,
        fileSize: null,
        mimeType: null,
        width: 0,
        height: 0,
        exceedsTelegramCap: false,
        downloadUrl: null,
        r2Key: null,
        error: null,
        createdAt: now,
        updatedAt: now,
        _tempDir: null,
        _filePath: null,
        _activeStreams: 0,
        _releaseAfterStream: false,
      };

      jobs.set(id, job);
      pendingQueue.push(id);
      emitUpdate(job, "added");
      pump();
      return toPublicJob(job);
    },

    getJob(id) {
      const job = jobs.get(id);
      return job ? toPublicJob(job) : null;
    },

    getInternalFile(id) {
      const job = jobs.get(id);
      if (!job || !job._filePath) return null;
      return {
        path: job._filePath,
        filename: job.filename,
        mimeType: job.mimeType,
        size: job.fileSize,
        dir: job._tempDir,
      };
    },

    beginFileStream(id) {
      const job = jobs.get(id);
      if (!job || !job._filePath) return null;
      job._activeStreams = (job._activeStreams || 0) + 1;
      let closed = false;
      const done = () => {
        if (closed) return;
        closed = true;
        job._activeStreams = Math.max(0, (job._activeStreams || 1) - 1);
        if (job._activeStreams === 0 && job._releaseAfterStream && job._tempDir) {
          const dir = job._tempDir;
          job._tempDir = null;
          job._filePath = null;
          cleanupDir(dir).catch(() => {});
        }
      };
      return {
        path: job._filePath,
        filename: job.filename,
        mimeType: job.mimeType,
        size: job.fileSize,
        dir: job._tempDir,
        done,
      };
    },

    async releaseTempFile(id) {
      const job = jobs.get(id);
      if (!job) return false;
      if ((job._activeStreams || 0) > 0) {
        job._releaseAfterStream = true;
        return true;
      }
      if (job._tempDir) {
        const dir = job._tempDir;
        job._tempDir = null;
        job._filePath = null;
        await cleanupDir(dir);
      }
      return true;
    },

    listJobs({ ownerId } = {}) {
      const list = [];
      for (const job of jobs.values()) {
        if (ownerId && job.ownerId !== String(ownerId)) continue;
        list.push(toPublicJob(job));
      }
      list.sort((a, b) => b.createdAt - a.createdAt);
      return list;
    },

    cancelJob(id) {
      const job = jobs.get(id);
      if (!job) return null;
      const idx = pendingQueue.indexOf(id);
      if (idx !== -1) pendingQueue.splice(idx, 1);

      const ac = controllers.get(id);
      if (ac) {
        ac.abort();
      } else if (job.status === "queued" || job.status === "probing") {
        job.status = "canceled";
        job.error = "Download cancelled.";
        emitUpdate(job, "canceled");
      }
      return toPublicJob(job);
    },

    async deleteJob(id) {
      const job = jobs.get(id);
      if (!job) return false;
      this.cancelJob(id);
      if (job._tempDir) {
        await cleanupDir(job._tempDir);
      }
      jobs.delete(id);
      emitter.emit("deleted", id);
      return true;
    },

    getMetrics() {
      let downloading = 0;
      let queued = 0;
      let completed = 0;
      let failed = 0;
      let totalSpeed = 0;

      for (const job of jobs.values()) {
        if (job.status === "downloading" || job.status === "postprocessing" || job.status === "probing" || job.status === "uploading") {
          downloading += 1;
          if (job.speedBytesPerSec) totalSpeed += job.speedBytesPerSec;
        } else if (job.status === "queued") {
          queued += 1;
        } else if (job.status === "completed") {
          completed += 1;
        } else if (job.status === "error") {
          failed += 1;
        }
      }
      return {
        activeCount,
        concurrency: config.concurrency,
        downloading,
        queued,
        completed,
        failed,
        totalSpeed,
        totalJobs: jobs.size,
      };
    },

    subscribeJob(id, handler) {
      const key = `job:${id}`;
      emitter.on(key, handler);
      return () => emitter.off(key, handler);
    },

    subscribeAll(handler) {
      const onAdded = (job) => handler({ event: "added", job });
      const onUpdated = (job) => handler({ event: "updated", job });
      const onCompleted = (job) => handler({ event: "completed", job });
      const onFailed = (job) => handler({ event: "failed", job });
      const onCanceled = (job) => handler({ event: "canceled", job });
      const onDeleted = (id) => handler({ event: "deleted", id });

      emitter.on("added", onAdded);
      emitter.on("updated", onUpdated);
      emitter.on("completed", onCompleted);
      emitter.on("failed", onFailed);
      emitter.on("canceled", onCanceled);
      emitter.on("deleted", onDeleted);

      return () => {
        emitter.off("added", onAdded);
        emitter.off("updated", onUpdated);
        emitter.off("completed", onCompleted);
        emitter.off("failed", onFailed);
        emitter.off("canceled", onCanceled);
        emitter.off("deleted", onDeleted);
      };
    },

    destroy() {
      clearInterval(gcTimer);
      for (const ac of controllers.values()) ac.abort();
    },
  };
}
