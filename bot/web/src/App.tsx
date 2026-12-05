import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  apiUrl,
  cancelDownloadJob,
  createDownloadJob,
  createLickLink,
  getClientId,
  probeMediaUrl,
  releaseJobTempFile,
  resolveLickLink,
} from "./api";
import {
  DEFAULT_CONNECTIONS,
  multiThreadDownload,
  triggerDirectSave,
  type TransferProgress,
} from "./chunk-downloader";
import type { MediaJob, ProbeInfo, ProbedQualityOption } from "./types";

/* One form for every link: the download page then lists every quality the
   source offers (video, audio and thumbnail), so no category picker is needed. */

/* ── Landing page content ─────────────────────────────────────────────── */
const STEPS = [
  { n: "01", title: "Paste a link", copy: "From YouTube, TikTok, Instagram, X or any of 1,000+ sites." },
  { n: "02", title: "Pick a quality", copy: "See every resolution the source really has, with its exact file size." },
  { n: "03", title: "Save it", copy: "The file downloads straight to your device, and resumes by itself if your connection drops." },
];

const FORMATS = [
  { tag: "WEBM", title: "4K & 2K video", spec: "2160p · 1440p", copy: "Native VP9 + Opus, served as-is with no re-encoding." },
  { tag: "MP4", title: "Full HD video", spec: "1080p and below", copy: "H.264 + AAC with faststart, so it plays on iPhone, Mac and Windows." },
  { tag: "MP3", title: "Audio only", spec: "320 kbps", copy: "High-bitrate MP3 with title tags and cover art built in." },
  { tag: "JPG", title: "Thumbnail", spec: "Full resolution", copy: "The original cover image, ready for a playlist or a post." },
];

const PLATFORMS = [
  "YouTube",
  "YouTube Shorts",
  "TikTok",
  "Instagram Reels",
  "X / Twitter",
  "Facebook",
  "Vimeo",
  "Reddit",
  "SoundCloud",
  "Twitch clips",
  "Dailymotion",
];

const FAQS = [
  {
    q: "Is Media Licker free?",
    a: "Yes. There is no account or sign-up, and the whole project is open source under the MIT license.",
  },
  {
    q: "What is the highest quality I can get?",
    a: "Up to 4K (2160p) when the source has it. You only ever see the qualities a video actually offers.",
  },
  {
    q: "Why does it sometimes take a while?",
    a: "Before listing qualities, the server reads every stream and measures exact file sizes. Long or 4K videos, and some sites, simply take longer.",
  },
  {
    q: "Do you keep my files?",
    a: "No. Files are prepared temporarily for your download and deleted right after it finishes.",
  },
  {
    q: "Which sites are supported?",
    a: "Anything yt-dlp supports, which is more than 1,000 sites. Private, members-only or age-restricted posts may not be available.",
  },
  {
    q: "Can I host my own copy?",
    a: "Yes. The repository has a step-by-step guide for Cloudflare Pages, Workers and Railway, plus an optional Telegram bot.",
  },
];

function isValidHttpUrl(value: string): boolean {
  try {
    const u = new URL(value.trim());
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

function isCompleteMediaUrl(value: string): boolean {
  try {
    const u = new URL(value.trim());
    if (u.protocol !== "http:" && u.protocol !== "https:") return false;
    if (!u.hostname.includes(".")) return false;
    return u.pathname.length > 1 || u.search.length > 1;
  } catch {
    return false;
  }
}

function formatDuration(sec: number | null): string {
  if (sec == null || !Number.isFinite(sec)) return "";
  const s = Math.max(0, Math.round(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  return h
    ? `${h}:${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`
    : `${m}:${String(r).padStart(2, "0")}`;
}

/* What the loading overlay says as the wait grows, so a slow site never looks stuck. */
function probeMessage(seconds: number): string {
  if (seconds < 4) return "Inspecting your link…";
  if (seconds < 10) return "Reading the available qualities…";
  if (seconds < 20) return "Measuring exact file sizes…";
  if (seconds < 40) return "Some sites take a little longer…";
  return "Still working, hang tight…";
}

function formatBytes(bytes: number | null): string {
  if (!bytes || bytes <= 0) return "";
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function formatSpeed(bytesPerSec: number | null): string {
  if (!bytesPerSec || bytesPerSec <= 0) return "";
  if (bytesPerSec < 1024 * 1024) return `${Math.round(bytesPerSec / 1024)} KB/s`;
  return `${(bytesPerSec / (1024 * 1024)).toFixed(1)} MB/s`;
}

/* ── Bespoke Brand Geometric Mark & Woodblock Stamp Illustrations ───────── */
function BrandMark({ size = 22 }: { size?: number }) {
  // blue lips mark; the artwork is 740 x 520
  return (
    <img
      className="brand-mark"
      src="/logo-mark.svg"
      width={Math.round((size * 740) / 520)}
      height={size}
      alt=""
      aria-hidden="true"
      draggable={false}
    />
  );
}

function StampArtCoast() {
  return (
    <svg viewBox="0 0 320 164" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
      <rect width="320" height="164" fill="#d9e5df" />
      <path d="M0 78 Q80 62 160 76 T320 72 L320 164 L0 164 Z" fill="#8fb8b2" />
      <path d="M0 106 Q72 88 152 104 T320 98 L320 164 L0 164 Z" fill="#4f8389" />
      <path d="M18 118 Q64 70 112 114 T218 116 L248 164 L0 164 Z" fill="#6b9459" stroke="#18211b" strokeWidth="1.5" />
      <path d="M210 122 Q262 78 320 116 L320 164 L196 164 Z" fill="#527846" stroke="#18211b" strokeWidth="1.5" />
      <path d="M0 24 C74 34 150 28 242 8" stroke="#4f3728" strokeWidth="6" fill="none" strokeLinecap="round" />
      <path d="M68 28 C108 42 152 36 202 22" stroke="#3c6236" strokeWidth="4" fill="none" strokeLinecap="round" />
      <path d="M0 138 Q80 128 160 140 T320 134" stroke="#f5f3ec" strokeWidth="2" fill="none" opacity="0.7" />
    </svg>
  );
}

function StampArtSky() {
  return (
    <svg viewBox="0 0 320 164" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
      <rect width="320" height="164" fill="#3a6ea5" />
      <path d="M0 0 H126 C112 24 88 30 62 34 C94 46 112 66 84 82 C46 98 20 74 0 88 Z" fill="#ede8d8" stroke="#1b2638" strokeWidth="1.5" />
      <path d="M320 0 H188 C206 26 248 28 268 48 C236 62 222 86 260 98 C288 106 306 116 320 126 Z" fill="#ede8d8" stroke="#1b2638" strokeWidth="1.5" />
      <path d="M0 118 C60 98 110 134 176 114 C228 98 268 128 320 110 L320 164 L0 164 Z" fill="#e5dec9" stroke="#1b2638" strokeWidth="1.5" />
      <path d="M40 54 C110 64 180 46 252 60" stroke="#1b2638" strokeWidth="1.2" fill="none" strokeDasharray="6 4" opacity="0.45" />
    </svg>
  );
}

function StampArtTerraces() {
  return (
    <svg viewBox="0 0 320 164" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
      <rect width="320" height="164" fill="#c7d3b4" />
      <path d="M0 44 Q96 14 192 42 T320 34 L320 164 L0 164 Z" fill="#9fb27d" stroke="#1c2419" strokeWidth="1.4" />
      <path d="M0 78 Q84 52 178 78 T320 68 L320 164 L0 164 Z" fill="#82995d" stroke="#1c2419" strokeWidth="1.4" />
      <path d="M0 110 Q104 86 200 112 T320 100 L320 164 L0 164 Z" fill="#b7b46a" stroke="#1c2419" strokeWidth="1.4" />
      <path d="M0 138 Q92 120 184 142 T320 132 L320 164 L0 164 Z" fill="#637b45" stroke="#1c2419" strokeWidth="1.4" />
      <rect x="218" y="106" width="38" height="24" fill="#6d4c37" stroke="#1c2419" strokeWidth="1.5" />
      <polygon points="212,108 237,92 262,108" fill="#3a2b22" stroke="#1c2419" strokeWidth="1.5" />
    </svg>
  );
}

function IconGitHub() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M12 .5C5.65.5.5 5.65.5 12a11.5 11.5 0 0 0 7.86 10.92c.58.1.79-.25.79-.56v-2c-3.2.7-3.87-1.37-3.87-1.37-.53-1.33-1.28-1.69-1.28-1.69-1.05-.72.08-.7.08-.7 1.16.08 1.77 1.19 1.77 1.19 1.03 1.77 2.7 1.26 3.36.96.1-.75.4-1.26.73-1.55-2.56-.29-5.25-1.28-5.25-5.69 0-1.26.45-2.29 1.19-3.1-.12-.29-.52-1.46.11-3.05 0 0 .97-.31 3.17 1.18a11 11 0 0 1 5.77 0c2.2-1.49 3.17-1.18 3.17-1.18.63 1.59.23 2.76.11 3.05.74.81 1.19 1.84 1.19 3.1 0 4.42-2.7 5.4-5.27 5.68.41.36.78 1.06.78 2.14v3.17c0 .31.21.67.8.56A11.5 11.5 0 0 0 23.5 12C23.5 5.65 18.35.5 12 .5Z" />
    </svg>
  );
}

/* ── /lick/{id} Page Component ─────────────────────────────────────────────
   The address bar only shows a random id that expires after 10 minutes; the
   media URL is looked up from the server (or carried in history state). */
interface DownloadRouteParams {
  lickId: string;
  url?: string;
}

const LICK_PATH = /^\/lick\/([A-Za-z0-9_-]{10})\/?$/;

function parseRouteFromLocation(): DownloadRouteParams | null {
  const m = window.location.pathname.match(LICK_PATH);
  if (!m) return null;
  const state = window.history.state as { lickUrl?: unknown } | null;
  const url = typeof state?.lickUrl === "string" && isValidHttpUrl(state.lickUrl) ? state.lickUrl : undefined;
  return { lickId: m[1], url };
}

/** Old /download?url=... links: the media URL to move onto a /lick/{id} link. */
function legacyDownloadUrl(): string | null {
  if (window.location.pathname !== "/download") return null;
  const url = new URLSearchParams(window.location.search).get("url") || "";
  return isValidHttpUrl(url) ? url : null;
}

function DownloadPage({
  params,
  onBack,
}: {
  params: DownloadRouteParams;
  onBack: () => void;
}) {
  const [mediaUrl, setMediaUrl] = useState<string | null>(params.url ?? null);
  const [probeInfo, setProbeInfo] = useState<ProbeInfo | null>(null);
  const [probing, setProbing] = useState(true);
  const [probeError, setProbeError] = useState<string | null>(null);
  const [probeSeconds, setProbeSeconds] = useState(0);

  useEffect(() => {
    if (!probing) return;
    setProbeSeconds(0);
    const started = Date.now();
    const t = window.setInterval(() => {
      setProbeSeconds(Math.floor((Date.now() - started) / 1000));
    }, 1000);
    return () => clearInterval(t);
  }, [probing]);

  const [selectedQualityId, setSelectedQualityId] = useState<string | null>(null);
  const [job, setJob] = useState<MediaJob | null>(null);
  const [transfer, setTransfer] = useState<TransferProgress | null>(null);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState(false);

  const transferAbortRef = useRef<AbortController | null>(null);
  const streamCleanupRef = useRef<(() => void) | null>(null);
  const startedTransferJobIdRef = useRef<string | null>(null);
  const cachedBlobRef = useRef<{ jobId: string; url: string; filename: string } | null>(null);

  const clearCachedBlob = useCallback(() => {
    if (cachedBlobRef.current) {
      URL.revokeObjectURL(cachedBlobRef.current.url);
      cachedBlobRef.current = null;
    }
  }, []);

  const startMultiThreadSave = useCallback(
    (completedJob: MediaJob) => {
      if (!completedJob.downloadUrl) return;
      if (startedTransferJobIdRef.current === completedJob.id) return;
      startedTransferJobIdRef.current = completedJob.id;

      transferAbortRef.current?.abort();
      const ac = new AbortController();
      transferAbortRef.current = ac;

      const fullFileUrl = apiUrl(completedJob.downloadUrl);
      const filename = completedJob.filename || "media-licker.mp4";

      multiThreadDownload({
        url: fullFileUrl,
        filename,
        mimeType: completedJob.mimeType || "application/octet-stream",
        knownSize: completedJob.fileSize,
        threads: DEFAULT_CONNECTIONS,
        signal: ac.signal,
        onProgress: (prog) => {
          setTransfer(prog);
          if (prog.phase === "done") {
            setSavedNotice(true);
          }
        },
      })
        .then((res) => {
          if (res.blobUrl) {
            clearCachedBlob();
            cachedBlobRef.current = {
              jobId: completedJob.id,
              url: res.blobUrl,
              filename,
            };
            releaseJobTempFile(completedJob.id).catch(() => {});
          }
        })
        .catch((err) => {
          if ((err as Error).name === "AbortError") return;
          triggerDirectSave(fullFileUrl, filename);
          setSavedNotice(true);
        });
    },
    [clearCachedBlob],
  );

  // Probe available qualities & file sizes without auto-downloading
  const loadProbe = useCallback(() => {
    const probeAc = new AbortController();
    setProbing(true);
    setProbeError(null);
    setProbeInfo(null);

    (async () => {
      const url = mediaUrl ?? (await resolveLickLink(params.lickId, probeAc.signal));
      setMediaUrl(url);
      return probeMediaUrl(url, probeAc.signal);
    })()
      .then((info) => {
        setProbeInfo(info);
        setProbing(false);
      })
      .catch((err) => {
        if ((err as Error).name !== "AbortError") {
          setProbeError((err as Error).message || "Could not inspect link.");
          setProbing(false);
        }
      });

    return () => probeAc.abort();
    // mediaUrl is read once per load; resolving it must not re-trigger the probe
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params.lickId]);

  useEffect(() => {
    const cancelProbe = loadProbe();
    return () => {
      cancelProbe();
      streamCleanupRef.current?.();
      transferAbortRef.current?.abort();
      clearCachedBlob();
    };
  }, [loadProbe, clearCachedBlob]);

  const startQualityDownload = useCallback(
    async (opt: ProbedQualityOption) => {
      streamCleanupRef.current?.();
      transferAbortRef.current?.abort();
      clearCachedBlob();

      setSelectedQualityId(opt.id);
      setJob(null);
      setTransfer(null);
      setDownloadError(null);
      setSavedNotice(false);
      startedTransferJobIdRef.current = null;

      let active = true;
      let es: EventSource | null = null;
      let pollTimer: number | null = null;

      streamCleanupRef.current = () => {
        active = false;
        es?.close();
        if (pollTimer) clearInterval(pollTimer);
      };

      try {
        if (!mediaUrl) throw new Error("This link has expired. Paste it again to get a new one.");
        const created = await createDownloadJob({
          url: mediaUrl,
          downloadType: opt.downloadType,
          codec: "auto",
          format: opt.format,
          quality: opt.quality,
          audioTags: "with_cover",
          formatId: opt.formatId,
          info: probeInfo,
        });
        if (!active) return;
        setJob(created);

        const clientId = encodeURIComponent(getClientId());
        es = new EventSource(apiUrl(`/api/events?ownerId=${clientId}`));

        const handleJobUpdate = (incoming: MediaJob) => {
          if (incoming.id !== created.id || !active) return;
          setJob(incoming);
          if (incoming.status === "completed") {
            startMultiThreadSave(incoming);
          } else if (incoming.status === "error" || incoming.status === "canceled") {
            setDownloadError(incoming.error || "Download failed.");
          }
        };

        for (const evtName of ["added", "updated", "completed", "failed", "canceled"]) {
          es.addEventListener(evtName, (ev) => {
            const payload = JSON.parse((ev as MessageEvent).data) as { job?: MediaJob };
            if (payload.job) handleJobUpdate(payload.job);
          });
        }

        pollTimer = window.setInterval(async () => {
          try {
            const res = await fetch(apiUrl(`/api/jobs/${encodeURIComponent(created.id)}`));
            const data = (await res.json()) as { ok?: boolean; job?: MediaJob };
            if (data.ok && data.job) {
              handleJobUpdate(data.job);
              if (["completed", "error", "canceled"].includes(data.job.status) && pollTimer) {
                clearInterval(pollTimer);
              }
            }
          } catch {
            // ignore transient network blip
          }
        }, 1200);
      } catch (err) {
        if (active) setDownloadError((err as Error).message);
      }
    },
    [mediaUrl, probeInfo, startMultiThreadSave, clearCachedBlob],
  );

  const title = probeInfo?.title || job?.title || mediaUrl || "Your link";
  const thumb = probeInfo?.thumbnail || job?.thumbnail;
  const duration = probeInfo?.duration ?? job?.duration ?? null;
  const extractor = probeInfo?.extractor || job?.extractor;

  const isDownloading = Boolean(selectedQualityId && (job || !downloadError));
  let stageLabel = "Preparing your file…";
  let overallPercent = 8;

  if (downloadError) {
    stageLabel = "Download stopped";
    overallPercent = 0;
  } else if (savedNotice || transfer?.phase === "done") {
    stageLabel = "Downloaded automatically to your device";
    overallPercent = 100;
  } else if (transfer) {
    stageLabel =
      transfer.phase === "saving"
        ? "Saving to your device…"
        : transfer.retries > 0
          ? `Saving to your device… (recovered ${transfer.retries} dropped ${transfer.retries === 1 ? "piece" : "pieces"})`
          : "Saving to your device…";
    overallPercent = 70 + Math.round(transfer.percent * 0.3);
  } else if (job?.status === "postprocessing") {
    stageLabel = "Muxing stream inside yt-dlp…";
    overallPercent = 68;
  } else if (job?.status === "downloading") {
    const p = job.percent ?? 0;
    stageLabel = `Downloading via yt-dlp (${Math.round(p)}%)…`;
    overallPercent = Math.max(10, Math.round(p * 0.65));
  } else if (job?.status === "completed") {
    stageLabel = "Starting the transfer…";
    overallPercent = 70;
  }

  const qualityRows: ProbedQualityOption[] = probeInfo?.qualities
    ? [
        ...probeInfo.qualities,
        ...(probeInfo.thumbnail
          ? [
              {
                id: "thumbnail",
                label: "Thumbnail",
                tag: "JPG",
                fps: null,
                size: "Image",
                sizeBytes: null,
                downloadType: "thumbnail",
                format: "jpg",
                quality: "best",
              },
            ]
          : []),
      ]
    : [];

  return (
    <div className="dl-page">
      <div className="back-row">
        <button type="button" className="back-btn" onClick={onBack}>
          ← New link
        </button>
      </div>

      <div className={`dl-card ${probing ? "is-probing" : ""}`}>
        {probing && (
          <div className="probe-overlay">
            <div className="probe-panel" role="status" aria-live="polite">
              <span className="probe-spinner" aria-hidden="true" />
              <div className="probe-text">
                <span className="probe-msg">{probeMessage(probeSeconds)}</span>
                <span className="probe-time mono">{probeSeconds}s</span>
              </div>
              <span className="probe-bar" aria-hidden="true">
                <span />
              </span>
            </div>
          </div>
        )}
        <div className="dl-media-row">
          <div className="dl-thumb-box">
            {thumb ? (
              <img src={thumb} alt={title} />
            ) : probing ? (
              <span className="skel skel-fill" aria-hidden="true" />
            ) : (
              <span>No thumbnail</span>
            )}
          </div>
          {probing && !probeInfo ? (
            <div className="skel-head" aria-hidden="true">
              <span className="skel skel-line" style={{ width: "92%" }} />
              <span className="skel skel-line" style={{ width: "64%" }} />
              <div className="skel-pills">
                <span className="skel skel-pill" style={{ width: 64 }} />
                <span className="skel skel-pill" style={{ width: 48 }} />
                <span className="skel skel-pill" style={{ width: 88 }} />
              </div>
            </div>
          ) : (
            <div>
              <h2 className="dl-title">{title}</h2>
              <div className="dl-meta mono">
                {extractor && <span className="meta-pill">{extractor}</span>}
                {duration != null && <span className="meta-pill">{formatDuration(duration)}</span>}
                {probeInfo?.maxHeight && (
                  <span className="meta-pill">
                    Max {probeInfo.maxHeight >= 2160 ? "4K (2160p)" : `${probeInfo.maxHeight}p`}
                  </span>
                )}
              </div>
            </div>
          )}
        </div>

        {probing && (
          <>
            <div className="quality-list" aria-hidden="true">
              {[0, 1, 2, 3].map((i) => (
                <div className="quality-row skel-row" key={i}>
                  <div className="quality-row-top">
                    <div className="quality-row-info">
                      <span className="skel skel-label" style={{ width: [96, 84, 104, 72][i] }} />
                      <span className="skel skel-tag" />
                      <span className="skel skel-tag" style={{ width: 40 }} />
                    </div>
                    <div className="quality-row-right">
                      <span className="skel skel-size" />
                      <span className="skel skel-btn" />
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </>
        )}

        {probeError && (
          <div className="error-banner" style={{ marginBottom: "18px" }}>
            {probeError}{" "}
            {!/expired/i.test(probeError) && (
              <button
                type="button"
                className="back-btn"
                style={{ marginLeft: "10px", padding: "3px 10px" }}
                onClick={loadProbe}
              >
                Retry
              </button>
            )}
          </div>
        )}

        {!probing && qualityRows.length > 0 && (
          <div className="quality-list" aria-label="Available qualities">
            {qualityRows.map((opt) => {
              const isActive = selectedQualityId === opt.id;
              const isBusy =
                isActive &&
                !downloadError &&
                job?.status !== "completed" &&
                job?.status !== "error" &&
                job?.status !== "canceled";
              const isDone = isActive && job?.status === "completed" && Boolean(job.downloadUrl);
              const displaySize = isDone && job?.fileSizeLabel ? job.fileSizeLabel : opt.size;

              return (
                <div className={`quality-row ${isActive ? "active" : ""}`} key={opt.id}>
                  <div className="quality-row-top">
                    <div className="quality-row-info">
                      <span className="quality-row-label">{opt.label}</span>
                      <span
                        className={`quality-tag mono ${opt.id === "2160" ? "quality-tag-4k" : ""}`}
                      >
                        {opt.tag}
                        {opt.fps ? ` ${opt.fps}fps` : ""}
                      </span>
                      <span className="quality-tag mono">{opt.format.toUpperCase()}</span>
                    </div>

                    <div className="quality-row-right">
                      <span className="quality-size mono">{displaySize}</span>
                      {isDone && job?.downloadUrl ? (
                        <button
                          type="button"
                          className="btn-row-dl"
                          onClick={() => {
                            const cached = cachedBlobRef.current;
                            if (cached && cached.jobId === job.id) {
                              triggerDirectSave(cached.url, cached.filename);
                            } else if (job.downloadUrl) {
                              triggerDirectSave(
                                apiUrl(job.downloadUrl),
                                job.filename || "media-licker.mp4",
                              );
                            }
                          }}
                        >
                          {savedNotice ? "Save Again" : "Save File"}
                        </button>
                      ) : isBusy && job ? (
                        <button
                          type="button"
                          className="btn-cancel"
                          onClick={() => {
                            transferAbortRef.current?.abort();
                            cancelDownloadJob(job.id).catch(() => {});
                          }}
                        >
                          Cancel
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="btn-row-dl"
                          disabled={isBusy}
                          onClick={() => startQualityDownload(opt)}
                        >
                          {isBusy ? "Starting…" : "Download"}
                        </button>
                      )}
                    </div>
                  </div>

                  {isActive && isDownloading && (
                    <div className="quality-row-progress">
                      <div className="progress-head">
                        <span>{stageLabel}</span>
                        <span className="mono">{overallPercent}%</span>
                      </div>
                      <div className="progress-bar-track">
                        <div className="progress-bar-fill" style={{ width: `${overallPercent}%` }} />
                      </div>
                      <div className="progress-stats mono">
                        <span>
                          {transfer
                            ? `${formatBytes(transfer.loadedBytes)} / ${formatBytes(transfer.totalBytes)}`
                            : job?.totalBytes
                              ? `${formatBytes(job.downloadedBytes)} / ${formatBytes(job.totalBytes)}`
                              : "Connecting to media stream…"}
                        </span>
                        <span>
                          {transfer?.speedBytesPerSec
                            ? `${formatSpeed(transfer.speedBytesPerSec)}`
                            : job?.speedBytesPerSec
                              ? `${formatSpeed(job.speedBytesPerSec)}`
                              : ""}
                        </span>
                      </div>
                      {downloadError && (
                        <div className="error-banner" style={{ marginTop: "10px" }}>
                          {downloadError}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

/* ── Root Application ───────────────────────────────────────────────────── */
export function App() {
  const [routeParams, setRouteParams] = useState<DownloadRouteParams | null>(() =>
    parseRouteFromLocation(),
  );
  const [urlInput, setUrlInput] = useState("");
  const [inputError, setInputError] = useState<string | null>(null);
  const urlInputRef = useRef<HTMLInputElement | null>(null);
  const autoLaunchTimerRef = useRef<number | null>(null);

  useEffect(() => {
    const onPop = () => setRouteParams(parseRouteFromLocation());
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  useEffect(() => {
    if (!routeParams) {
      requestAnimationFrame(() => {
        urlInputRef.current?.focus();
      });
    }
  }, [routeParams]);

  useEffect(() => {
    return () => {
      if (autoLaunchTimerRef.current) clearTimeout(autoLaunchTimerRef.current);
    };
  }, []);

  const [launching, setLaunching] = useState(false);

  // Make a 10-minute /lick/{id} link, then open it. The media URL rides in history
  // state so the page needs no extra lookup; reloads and shared links resolve the id.
  const navigateToDownload = useCallback(async (url: string, { replace = false } = {}) => {
    if (autoLaunchTimerRef.current) {
      clearTimeout(autoLaunchTimerRef.current);
      autoLaunchTimerRef.current = null;
    }
    setLaunching(true);
    try {
      const { id } = await createLickLink(url);
      const state = { lickUrl: url };
      if (replace) window.history.replaceState(state, "", `/lick/${id}`);
      else window.history.pushState(state, "", `/lick/${id}`);
      setRouteParams({ lickId: id, url });
    } catch (err) {
      if (replace) window.history.replaceState({}, "", "/");
      setInputError((err as Error).message || "Could not open that link.");
    } finally {
      setLaunching(false);
    }
  }, []);

  // Old /download?url=... links move onto a /lick/{id} link
  useEffect(() => {
    const legacy = legacyDownloadUrl();
    if (legacy) void navigateToDownload(legacy, { replace: true });
  }, [navigateToDownload]);

  const navigateHome = useCallback(() => {
    if (autoLaunchTimerRef.current) {
      clearTimeout(autoLaunchTimerRef.current);
      autoLaunchTimerRef.current = null;
    }
    setUrlInput("");
    setInputError(null);
    window.history.pushState({}, "", "/");
    setRouteParams(null);
  }, []);

  const launchUrl = useCallback(
    (rawUrl: string) => {
      const trimmed = rawUrl.trim();
      if (!isValidHttpUrl(trimmed)) {
        setInputError("Please enter a valid http:// or https:// media link.");
        return;
      }
      setInputError(null);
      if (launching) return;
      void navigateToDownload(trimmed);
    },
    [navigateToDownload, launching],
  );

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    launchUrl(urlInput);
  };

  const handlePaste = (e: React.ClipboardEvent<HTMLInputElement>) => {
    const pasted = e.clipboardData.getData("text").trim();
    if (isValidHttpUrl(pasted)) {
      e.preventDefault();
      setUrlInput(pasted);
      setInputError(null);
      launchUrl(pasted);
    }
  };

  const handleInputChange = (val: string) => {
    setUrlInput(val);
    setInputError(null);
    if (autoLaunchTimerRef.current) clearTimeout(autoLaunchTimerRef.current);
    if (isCompleteMediaUrl(val)) {
      autoLaunchTimerRef.current = window.setTimeout(() => {
        launchUrl(val);
      }, 420);
    }
  };

  return (
    <div className="page-shell">
      <div className="pixel-accent-rail" aria-hidden="true" />

      <header className="header">
        <div className="header-inner">
          <a
            className="logo"
            href="/"
            onClick={(e) => {
              e.preventDefault();
              navigateHome();
            }}
          >
            <span className="logo-mark">
              <BrandMark size={26} />
            </span>
            <span className="logo-word">Media <span className="logo-accent">Licker</span></span>
          </a>

          <div className="nav-links">
            <a
              className="footer-btn"
              href="https://github.com/zidhuxdev/Media-Licker"
              target="_blank"
              rel="noreferrer"
            >
              <IconGitHub />
              <span>GitHub</span>
            </a>
          </div>
        </div>
      </header>

      <main className="main-container">
        {routeParams ? (
          <DownloadPage params={routeParams} onBack={navigateHome} />
        ) : (
          <>
            <section className="hero-sheet">
              <h1 className="hero-title">Extract Video &amp; Audio</h1>

              <p className="hero-subline">
                Paste a link to inspect supported streams up to 4K with exact file sizes before downloading
              </p>

              <form onSubmit={handleSubmit}>
                <div className="search-box">
                  <div className="search-input-wrap">
                    <input
                      ref={urlInputRef}
                      type="url"
                      className="search-input"
                      placeholder="Paste any video link"
                      value={urlInput}
                      onChange={(e) => handleInputChange(e.target.value)}
                      onPaste={handlePaste}
                      autoFocus
                      autoComplete="off"
                      spellCheck={false}
                    />
                    {urlInput && (
                      <button
                        type="button"
                        className="clear-input mono"
                        aria-label="Clear link"
                        onClick={() => {
                          if (autoLaunchTimerRef.current) clearTimeout(autoLaunchTimerRef.current);
                          setUrlInput("");
                          urlInputRef.current?.focus();
                        }}
                      >
                        ✕
                      </button>
                    )}
                  </div>
                  <button type="submit" className="download-cta" disabled={launching} aria-busy={launching}>
                    {launching ? "licking…" : <>let&apos;s lick</>}
                  </button>
                </div>
              </form>

              {inputError && <div className="error-banner">{inputError}</div>}
            </section>

            <section id="how" className="stamps-section" aria-label="How Media Licker works">
              <div className="stamps-header">
                <h2 className="stamps-heading">How it saves</h2>
                <span className="stamps-meta mono">1,000+ supported sites</span>
              </div>

              <div className="stamps-grid">
                <article className="stamp-card">
                  <div className="stamp-card-body">
                    <div className="stamp-top-bar">
                      <BrandMark />
                      <span className="stamp-num">01</span>
                    </div>
                    <div>
                      <h3 className="stamp-title">Quality-first inspection.</h3>
                      <p className="stamp-copy">
                        Loads only resolutions the source actually provides up to 4K with true byte sizes.
                      </p>
                    </div>
                  </div>
                  <div className="stamp-art">
                    <StampArtCoast />
                  </div>
                </article>

                <article className="stamp-card stamp-card-flipped">
                  <div className="stamp-art">
                    <StampArtSky />
                  </div>
                  <div className="stamp-card-body">
                    <div>
                      <h3 className="stamp-title">Single-pass extraction.</h3>
                      <p className="stamp-copy">
                        Strict H.264 + AAC faststart MP4s and native 2K/4K WEBM assembled inside yt-dlp.
                      </p>
                    </div>
                    <div className="stamp-top-bar">
                      <BrandMark />
                      <span className="stamp-num">02</span>
                    </div>
                  </div>
                </article>

                <article className="stamp-card">
                  <div className="stamp-card-body">
                    <div className="stamp-top-bar">
                      <BrandMark />
                      <span className="stamp-num">03</span>
                    </div>
                    <div>
                      <h3 className="stamp-title">Resumable direct save.</h3>
                      <p className="stamp-copy">
                        Pulls the file in checked pieces that retry on their own, then removes temp files right after.
                      </p>
                    </div>
                  </div>
                  <div className="stamp-art">
                    <StampArtTerraces />
                  </div>
                </article>
              </div>
            </section>

            <section id="steps" className="sec" aria-labelledby="steps-heading">
              <div className="stamps-header">
                <h2 className="stamps-heading" id="steps-heading">
                  Three steps
                </h2>
                <span className="stamps-meta mono">No sign-up needed</span>
              </div>
              <ol className="steps">
                {STEPS.map((st) => (
                  <li className="step" key={st.n}>
                    <span className="step-num mono">{st.n}</span>
                    <h3 className="step-title">{st.title}</h3>
                    <p className="step-copy">{st.copy}</p>
                  </li>
                ))}
              </ol>
            </section>

            <section id="formats" className="sec" aria-labelledby="formats-heading">
              <div className="stamps-header">
                <h2 className="stamps-heading" id="formats-heading">
                  What you can save
                </h2>
                <span className="stamps-meta mono">Pick per download</span>
              </div>
              <div className="formats">
                {FORMATS.map((f) => (
                  <article className="format-card" key={f.tag}>
                    <div className="format-top">
                      <span className="format-tag mono">{f.tag}</span>
                      <span className="format-spec mono">{f.spec}</span>
                    </div>
                    <h3 className="format-title">{f.title}</h3>
                    <p className="format-copy">{f.copy}</p>
                  </article>
                ))}
              </div>
            </section>

            <section id="sites" className="sec" aria-labelledby="sites-heading">
              <div className="stamps-header">
                <h2 className="stamps-heading" id="sites-heading">
                  Works with
                </h2>
                <span className="stamps-meta mono">Powered by yt-dlp</span>
              </div>
              <ul className="sites">
                {PLATFORMS.map((p) => (
                  <li className="site-chip" key={p}>
                    {p}
                  </li>
                ))}
                <li className="site-chip site-chip-more">+ 1,000 more</li>
              </ul>
            </section>

            <section id="faq" className="sec" aria-labelledby="faq-heading">
              <div className="stamps-header">
                <h2 className="stamps-heading" id="faq-heading">
                  Questions
                </h2>
              </div>
              <div className="faq">
                {FAQS.map((f) => (
                  <details className="faq-item" key={f.q}>
                    <summary className="faq-q">
                      <span>{f.q}</span>
                      <span className="faq-icon" aria-hidden="true" />
                    </summary>
                    <p className="faq-a">{f.a}</p>
                  </details>
                ))}
              </div>
            </section>

            <section className="sec oss-band" aria-labelledby="oss-heading">
              <div>
                <h2 className="oss-heading" id="oss-heading">
                  Open source. Yours to run.
                </h2>
                <p className="oss-copy">
                  MIT licensed. Self-host the web app and the Telegram bot on Cloudflare and Railway.
                </p>
              </div>
              <div className="oss-actions">
                <a
                  className="footer-btn"
                  href="https://github.com/zidhuxdev/Media-Licker"
                  target="_blank"
                  rel="noreferrer"
                >
                  <IconGitHub />
                  <span>View on GitHub</span>
                </a>
                <a
                  className="footer-btn"
                  href="https://github.com/zidhuxdev/Media-Licker/tree/main/bot#readme"
                  target="_blank"
                  rel="noreferrer"
                >
                  <span>Setup guide</span>
                </a>
              </div>
            </section>
          </>
        )}
      </main>

      <footer className="site-footer">
        <div className="site-footer-inner">
          <div className="site-footer-brand">
            <a
              className="logo"
              href="/"
              onClick={(e) => {
                e.preventDefault();
                navigateHome();
                window.scrollTo({ top: 0, behavior: "smooth" });
              }}
            >
              <span className="logo-mark">
                <BrandMark size={26} />
              </span>
              <span className="logo-word">Media <span className="logo-accent">Licker</span></span>
            </a>
            <p className="site-footer-tag">
              Paste a link, pick a quality, save it. Free and open source.
            </p>
            <a
              className="footer-btn"
              href="https://github.com/zidhuxdev/Media-Licker"
              target="_blank"
              rel="noreferrer"
            >
              <IconGitHub />
              <span>Star on GitHub</span>
            </a>
          </div>

          <nav className="site-footer-cols" aria-label="Footer">
            <div className="site-footer-col">
              <h3>Product</h3>
              <ul>
                <li><a href="/#how">How it works</a></li>
                <li><a href="/#formats">Formats</a></li>
                <li><a href="/#sites">Supported sites</a></li>
                <li><a href="/#faq">FAQ</a></li>
              </ul>
            </div>
            <div className="site-footer-col">
              <h3>Project</h3>
              <ul>
                <li>
                  <a href="https://github.com/zidhuxdev/Media-Licker" target="_blank" rel="noreferrer">Source code</a>
                </li>
                <li>
                  <a href="https://github.com/zidhuxdev/Media-Licker/tree/main/bot#readme" target="_blank" rel="noreferrer">Setup guide</a>
                </li>
                <li>
                  <a href="https://github.com/zidhuxdev/Media-Licker/issues" target="_blank" rel="noreferrer">Report an issue</a>
                </li>
              </ul>
            </div>
          </nav>
        </div>

        <div className="site-footer-bottom">
          <span>© {new Date().getFullYear()} Media Licker · MIT License</span>
          <a href="https://github.com/zidhuxdev" target="_blank" rel="noreferrer">
            Open source by zidhuxd
          </a>
        </div>
      </footer>
    </div>
  );
}
