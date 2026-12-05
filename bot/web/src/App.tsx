import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  apiUrl,
  cancelDownloadJob,
  createDownloadJob,
  getClientId,
  probeMediaUrl,
  releaseJobTempFile,
} from "./api";
import { multiThreadDownload, triggerDirectSave, type TransferProgress } from "./chunk-downloader";
import type { MediaJob, ProbeInfo, ProbedQualityOption } from "./types";

interface PresetMode {
  id: string;
  label: string;
  heading: string;
  placeholder: string;
  downloadType: string;
  format: string;
  quality: string;
  shortTag: string;
}

const PRESET_MODES: PresetMode[] = [
  {
    id: "youtube",
    label: "YouTube",
    heading: "Extract Video & Audio",
    placeholder: "Paste any YouTube or media link here",
    downloadType: "video",
    format: "mp4",
    quality: "best",
    shortTag: "YT",
  },
  {
    id: "mp4",
    label: "Video MP4",
    heading: "Direct MP4 Extractor",
    placeholder: "Paste link to inspect streams up to 4K",
    downloadType: "video",
    format: "mp4",
    quality: "best",
    shortTag: "MP4",
  },
  {
    id: "1080",
    label: "1080p Full HD",
    heading: "1080p H.264 MP4",
    placeholder: "Paste link for 1080p Full HD MP4",
    downloadType: "video",
    format: "mp4",
    quality: "1080",
    shortTag: "HD",
  },
  {
    id: "mp3",
    label: "Audio MP3",
    heading: "320kbps MP3 Audio",
    placeholder: "Paste link to extract tagged MP3 audio",
    downloadType: "audio",
    format: "mp3",
    quality: "best",
    shortTag: "MP3",
  },
  {
    id: "tiktok",
    label: "TikTok",
    heading: "TikTok Video Saver",
    placeholder: "Paste your TikTok clip link here",
    downloadType: "video",
    format: "mp4",
    quality: "best",
    shortTag: "TT",
  },
  {
    id: "instagram",
    label: "Instagram",
    heading: "Instagram Reels & Video",
    placeholder: "Paste Instagram Reel or post link here",
    downloadType: "video",
    format: "mp4",
    quality: "best",
    shortTag: "IG",
  },
  {
    id: "x",
    label: "X / Twitter",
    heading: "X / Twitter Video",
    placeholder: "Paste X (Twitter) post link here",
    downloadType: "video",
    format: "mp4",
    quality: "best",
    shortTag: "X",
  },
  {
    id: "thumb",
    label: "Thumbnail",
    heading: "Cover Art & Thumbnail",
    placeholder: "Paste link to grab full-res JPG cover",
    downloadType: "thumbnail",
    format: "jpg",
    quality: "best",
    shortTag: "JPG",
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
  return (
    <svg width={size} height={size} viewBox="0 0 28 28" fill="none" aria-hidden="true">
      <path d="M2 18L12.5 8V15L2 22V18Z" fill="currentColor" />
      <path d="M26 18L15.5 8V15L26 22V18Z" fill="currentColor" />
    </svg>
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

function IconSun() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41" />
    </svg>
  );
}

function IconMoon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" />
    </svg>
  );
}

/* ── /download Page Component ───────────────────────────────────────────── */
interface DownloadRouteParams {
  url: string;
  downloadType: string;
  format: string;
  quality: string;
}

function parseRouteFromLocation(): DownloadRouteParams | null {
  if (window.location.pathname !== "/download") return null;
  const sp = new URLSearchParams(window.location.search);
  const url = sp.get("url") || "";
  if (!isValidHttpUrl(url)) return null;
  return {
    url,
    downloadType: sp.get("type") || "video",
    format: sp.get("format") || "mp4",
    quality: sp.get("quality") || "best",
  };
}

function DownloadPage({
  params,
  onBack,
}: {
  params: DownloadRouteParams;
  onBack: () => void;
}) {
  const [probeInfo, setProbeInfo] = useState<ProbeInfo | null>(null);
  const [probing, setProbing] = useState(true);
  const [probeError, setProbeError] = useState<string | null>(null);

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
        threads: 6,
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

    probeMediaUrl(params.url, probeAc.signal)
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
  }, [params.url]);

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
        const created = await createDownloadJob({
          url: params.url,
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
    [params.url, probeInfo, startMultiThreadSave, clearCachedBlob],
  );

  const title = probeInfo?.title || job?.title || params.url;
  const thumb = probeInfo?.thumbnail || job?.thumbnail;
  const duration = probeInfo?.duration ?? job?.duration ?? null;
  const extractor = probeInfo?.extractor || job?.extractor;

  const isDownloading = Boolean(selectedQualityId && (job || !downloadError));
  let stageLabel = "Starting 16-thread yt-dlp extraction…";
  let overallPercent = 8;

  if (downloadError) {
    stageLabel = "Download stopped";
    overallPercent = 0;
  } else if (savedNotice || transfer?.phase === "done") {
    stageLabel = "Downloaded automatically to your device";
    overallPercent = 100;
  } else if (transfer) {
    stageLabel = `Direct 6-thread transfer (${transfer.activeThreads || 6} threads)…`;
    overallPercent = 70 + Math.round(transfer.percent * 0.3);
  } else if (job?.status === "postprocessing") {
    stageLabel = "Muxing stream inside yt-dlp…";
    overallPercent = 68;
  } else if (job?.status === "downloading") {
    const p = job.percent ?? 0;
    stageLabel = `Downloading via yt-dlp (${Math.round(p)}%)…`;
    overallPercent = Math.max(10, Math.round(p * 0.65));
  } else if (job?.status === "completed") {
    stageLabel = "Launching 6-thread direct download…";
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
        <span className="mono" style={{ fontSize: "12px", color: "var(--text-muted)" }}>
          Max 4K · Single-pass yt-dlp + 6-thread Range
        </span>
      </div>

      <div className="dl-card">
        <div className="dl-media-row">
          <div className="dl-thumb-box">
            {thumb ? <img src={thumb} alt={title} /> : <span>{probing ? "Inspecting…" : "No thumbnail"}</span>}
          </div>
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
        </div>

        {probing && (
          <div className="probe-loading">
            Loading supported qualities and exact stream sizes…
          </div>
        )}

        {probeError && (
          <div className="error-banner" style={{ marginBottom: "18px" }}>
            {probeError}{" "}
            <button
              type="button"
              className="back-btn"
              style={{ marginLeft: "10px", padding: "3px 10px" }}
              onClick={loadProbe}
            >
              Retry
            </button>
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

/* ── Theme Persistence ──────────────────────────────────────────────────── */
type ThemeMode = "light" | "dark";

function readInitialTheme(): ThemeMode {
  try {
    const saved = localStorage.getItem("media_licker_theme");
    if (saved === "dark" || saved === "light") return saved;
  } catch {
    // ignore
  }
  return "light";
}

/* ── Root Application ───────────────────────────────────────────────────── */
export function App() {
  const [theme, setTheme] = useState<ThemeMode>(() => readInitialTheme());
  const [routeParams, setRouteParams] = useState<DownloadRouteParams | null>(() =>
    parseRouteFromLocation(),
  );
  const [selectedPreset, setSelectedPreset] = useState<PresetMode>(PRESET_MODES[0]);
  const [urlInput, setUrlInput] = useState("");
  const [inputError, setInputError] = useState<string | null>(null);
  const urlInputRef = useRef<HTMLInputElement | null>(null);
  const autoLaunchTimerRef = useRef<number | null>(null);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      localStorage.setItem("media_licker_theme", theme);
    } catch {
      // ignore
    }
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute("content", theme === "dark" ? "#111110" : "#f6f4ef");
  }, [theme]);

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

  const navigateToDownload = useCallback((next: DownloadRouteParams) => {
    if (autoLaunchTimerRef.current) {
      clearTimeout(autoLaunchTimerRef.current);
      autoLaunchTimerRef.current = null;
    }
    const sp = new URLSearchParams({
      url: next.url,
      type: next.downloadType,
      format: next.format,
      quality: next.quality,
    });
    window.history.pushState({}, "", `/download?${sp.toString()}`);
    setRouteParams(next);
  }, []);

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
      navigateToDownload({
        url: trimmed,
        downloadType: selectedPreset.downloadType,
        format: selectedPreset.format,
        quality: selectedPreset.quality,
      });
    },
    [navigateToDownload, selectedPreset],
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
              <BrandMark size={24} />
            </span>
            <span>Media Licker</span>
          </a>

          <nav className="nav-links" aria-label="Platforms">
            {["youtube", "instagram", "tiktok", "x", "mp3"].map((id) => {
              const mode = PRESET_MODES.find((m) => m.id === id)!;
              return (
                <button
                  key={id}
                  type="button"
                  className={`nav-link ${!routeParams && selectedPreset.id === id ? "active" : ""}`}
                  onClick={() => {
                    setSelectedPreset(mode);
                    if (routeParams) navigateHome();
                    else urlInputRef.current?.focus();
                  }}
                >
                  {mode.label}
                </button>
              );
            })}

            <button
              type="button"
              className="theme-toggle mono"
              aria-label={theme === "dark" ? "Switch to light mode" : "Switch to dark mode"}
              onClick={() => setTheme((prev) => (prev === "dark" ? "light" : "dark"))}
            >
              {theme === "dark" ? <IconSun /> : <IconMoon />}
              <span>{theme === "dark" ? "Light" : "Dark"}</span>
            </button>
          </nav>
        </div>
      </header>

      <main className="main-container">
        {routeParams ? (
          <DownloadPage params={routeParams} onBack={navigateHome} />
        ) : (
          <>
            <section className="hero-sheet">
              <div className="hero-kicker-row mono">
                <span className="hero-kicker-dot" />
                <span>yt-dlp · ffmpeg · 6-thread direct range</span>
              </div>

              <h1 className="hero-title">{selectedPreset.heading}</h1>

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
                      placeholder={selectedPreset.placeholder}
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
                  <button type="submit" className="download-cta">
                    let&apos;s lick
                  </button>
                </div>
              </form>

              {inputError && <div className="error-banner">{inputError}</div>}
            </section>

            <section className="presets-row" aria-label="Format presets">
              {PRESET_MODES.map((mode) => (
                <button
                  key={mode.id}
                  type="button"
                  className={`preset-pill ${selectedPreset.id === mode.id ? "active" : ""}`}
                  onClick={() => {
                    setSelectedPreset(mode);
                    urlInputRef.current?.focus();
                  }}
                >
                  <span className="preset-code">{mode.shortTag}</span>
                  <span>{mode.label}</span>
                </button>
              ))}
            </section>

            <section className="stamps-section" aria-label="How Media Licker works">
              <div className="stamps-header">
                <h2 className="stamps-heading">How it saves</h2>
                <span className="stamps-meta mono">1,000+ supported sites · zero server cache</span>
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
                      <h3 className="stamp-title">Direct six-thread save.</h3>
                      <p className="stamp-copy">
                        Streams HTTP Range chunks directly to your device and removes temp files right after.
                      </p>
                    </div>
                  </div>
                  <div className="stamp-art">
                    <StampArtTerraces />
                  </div>
                </article>
              </div>
            </section>
          </>
        )}
      </main>

      <footer className="footer">
        Media Licker · Open source by{" "}
        <a href="https://github.com/zidhuxdev/Media-Licker" target="_blank" rel="noreferrer">
          zidhuxd
        </a>{" "}
        · yt-dlp, FFmpeg, Cloudflare Pages &amp; Workers, Railway
      </footer>
    </div>
  );
}
