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
  color: string;
  bg: string;
  shortTag: string;
}

const PRESET_MODES: PresetMode[] = [
  {
    id: "youtube",
    label: "YouTube",
    heading: "YouTube Video Downloader",
    placeholder: "Paste your YouTube or video link here",
    downloadType: "video",
    format: "mp4",
    quality: "best",
    color: "#ff0000",
    bg: "#fee2e2",
    shortTag: "YT",
  },
  {
    id: "mp4",
    label: "Video MP4",
    heading: "Video MP4 Downloader",
    placeholder: "Paste your video link here (any quality up to 4K)",
    downloadType: "video",
    format: "mp4",
    quality: "best",
    color: "#dc2626",
    bg: "#fee2e2",
    shortTag: "MP4",
  },
  {
    id: "1080",
    label: "1080p Full HD",
    heading: "1080p Full HD Downloader",
    placeholder: "Paste link for 1080p Full HD MP4",
    downloadType: "video",
    format: "mp4",
    quality: "1080",
    color: "#2563eb",
    bg: "#dbeafe",
    shortTag: "HD",
  },
  {
    id: "mp3",
    label: "Audio MP3",
    heading: "Audio MP3 Extractor",
    placeholder: "Paste video or music link to extract 320kbps MP3",
    downloadType: "audio",
    format: "mp3",
    quality: "best",
    color: "#66b821",
    bg: "#dcfce7",
    shortTag: "MP3",
  },
  {
    id: "tiktok",
    label: "TikTok",
    heading: "TikTok Video Downloader",
    placeholder: "Paste your TikTok video link here",
    downloadType: "video",
    format: "mp4",
    quality: "best",
    color: "#111827",
    bg: "#e5e7eb",
    shortTag: "TT",
  },
  {
    id: "instagram",
    label: "Instagram",
    heading: "Instagram Reels & Video Downloader",
    placeholder: "Paste Instagram Reel, post, or story link here",
    downloadType: "video",
    format: "mp4",
    quality: "best",
    color: "#db2777",
    bg: "#fce7f3",
    shortTag: "IG",
  },
  {
    id: "x",
    label: "X / Twitter",
    heading: "X / Twitter Video Downloader",
    placeholder: "Paste X (Twitter) post link here",
    downloadType: "video",
    format: "mp4",
    quality: "best",
    color: "#0f172a",
    bg: "#e2e8f0",
    shortTag: "X",
  },
  {
    id: "thumb",
    label: "Thumbnail JPG",
    heading: "HD Thumbnail Downloader",
    placeholder: "Paste video link to grab full-res JPG thumbnail",
    downloadType: "thumbnail",
    format: "jpg",
    quality: "best",
    color: "#d97706",
    bg: "#fef3c7",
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
            // File is now safely in the user's browser; free backend temp file immediately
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

  // Load quality database + sizes ONLY on open (no auto-download)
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
    [params.url, probeInfo, startMultiThreadSave],
  );

  const title = probeInfo?.title || job?.title || params.url;
  const thumb = probeInfo?.thumbnail || job?.thumbnail;
  const duration = probeInfo?.duration ?? job?.duration ?? null;
  const extractor = probeInfo?.extractor || job?.extractor;

  const isDownloading = Boolean(selectedQualityId && (job || !downloadError));
  let stageLabel = "Starting 16-thread yt-dlp fetch…";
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
          Max 4K · Quality-first multi-thread
        </span>
      </div>

      <div className="dl-card">
        <div className="dl-media-row">
          <div className="dl-thumb-box">
            {thumb ? <img src={thumb} alt={title} /> : <span>{probing ? "Inspecting link…" : "No thumbnail"}</span>}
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
            Loading supported qualities &amp; file sizes…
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
                          style={{ height: "36px", padding: "0 14px" }}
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
                      <div className="progress-head" style={{ marginBottom: "8px", fontSize: "13px" }}>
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

function IconSun() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41" />
    </svg>
  );
}

function IconMoon() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
      <path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" />
    </svg>
  );
}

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
    if (meta) meta.setAttribute("content", theme === "dark" ? "#0c0d10" : "#ffffff");
  }, [theme]);

  useEffect(() => {
    const onPop = () => setRouteParams(parseRouteFromLocation());
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  // Auto-focus URL input whenever the home page opens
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
    const nextPath = `/download?${sp.toString()}`;
    window.history.pushState({}, "", nextPath);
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
        setInputError("Please paste a valid http:// or https:// video or audio link.");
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
            <span className="logo-badge">
              <img src="/favicon.svg" alt="" width="20" height="20" />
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
              className="theme-toggle"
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
            <section className="hero-center">
              <h1 className="hero-title">{selectedPreset.heading}</h1>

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
                        className="clear-input"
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
                    Download
                  </button>
                </div>
              </form>

              <p className="hero-subline">
                Paste a link or press Enter to load supported qualities (up to 4K) and file sizes.
              </p>

              {inputError && <div className="error-banner">{inputError}</div>}
            </section>

            <section className="tiles-grid" aria-label="Quick presets">
              {PRESET_MODES.map((mode) => (
                <button
                  key={mode.id}
                  type="button"
                  className={`tile-btn ${selectedPreset.id === mode.id ? "active" : ""}`}
                  onClick={() => {
                    setSelectedPreset(mode);
                    urlInputRef.current?.focus();
                  }}
                >
                  <span
                    className="tile-icon mono"
                    style={{ background: mode.bg, color: mode.color, fontSize: "10px", fontWeight: 700 }}
                  >
                    {mode.shortTag}
                  </span>
                  <span>{mode.label}</span>
                </button>
              ))}
            </section>

            <section className="how-section">
              <span className="how-tag">Fast Multi-Thread Pipeline</span>
              <div className="how-grid">
                <div className="how-step">
                  <strong>1. Paste any link</strong>
                  YouTube, TikTok, Instagram, X, Reddit, Vimeo, Twitch, and 1,000+ supported sites.
                </div>
                <div className="how-step">
                  <strong>2. Pick quality &amp; size</strong>
                  Only supported resolutions (up to 4K) and exact sizes are shown before downloading.
                </div>
                <div className="how-step">
                  <strong>3. Auto-save to device</strong>
                  Finished media downloads over 6 parallel Range threads from Cloudflare R2 and saves automatically.
                </div>
              </div>
            </section>
          </>
        )}
      </main>

      <footer className="footer">
        Media Licker · Powered by yt-dlp, ffmpeg, Cloudflare Pages, Workers &amp; R2
      </footer>
    </div>
  );
}
