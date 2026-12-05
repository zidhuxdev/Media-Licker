import type { FormatCatalog, MediaJob, ProbeInfo, QueueMetrics } from "./types";

const API_BASE = (import.meta.env.VITE_API_BASE || "").replace(/\/+$/, "");

const CLIENT_ID_KEY = "media_licker_client_id";

export function getClientId(): string {
  let id = localStorage.getItem(CLIENT_ID_KEY);
  if (!id) {
    id =
      typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
        ? `web:${crypto.randomUUID()}`
        : `web:${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;
    localStorage.setItem(CLIENT_ID_KEY, id);
  }
  return id;
}

export function apiUrl(path: string): string {
  if (!path.startsWith("/")) return `${API_BASE}/${path}`;
  return `${API_BASE}${path}`;
}

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  headers.set("x-client-id", getClientId());
  if (init?.body && !headers.has("content-type")) {
    headers.set("content-type", "application/json");
  }

  const res = await fetch(apiUrl(path), { ...init, headers });
  const data = (await res.json().catch(() => ({}))) as T & { ok?: boolean; error?: string };
  if (!res.ok || data.ok === false) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data;
}

export async function fetchFormats(): Promise<FormatCatalog> {
  const res = await requestJson<{ catalog: FormatCatalog }>("/api/formats");
  return res.catalog;
}

export async function probeMediaUrl(url: string, signal?: AbortSignal): Promise<ProbeInfo> {
  const res = await requestJson<{ info: ProbeInfo }>("/api/probe", {
    method: "POST",
    body: JSON.stringify({ url }),
    signal,
  });
  return res.info;
}

export async function createDownloadJob(payload: {
  url: string;
  downloadType: string;
  codec: string;
  format: string;
  quality: string;
  audioTags: string;
  formatId?: string | null;
  info?: ProbeInfo | null;
}): Promise<MediaJob> {
  const res = await requestJson<{ job: MediaJob }>("/api/jobs", {
    method: "POST",
    body: JSON.stringify({
      ...payload,
      ownerId: getClientId(),
      source: "web",
      target: "web",
    }),
  });
  return res.job;
}

export async function fetchJobs(): Promise<{ jobs: MediaJob[]; metrics: QueueMetrics }> {
  const ownerId = encodeURIComponent(getClientId());
  return requestJson<{ jobs: MediaJob[]; metrics: QueueMetrics }>(`/api/jobs?ownerId=${ownerId}`);
}

export async function cancelDownloadJob(jobId: string): Promise<MediaJob> {
  const res = await requestJson<{ job: MediaJob }>(`/api/jobs/${encodeURIComponent(jobId)}/cancel`, {
    method: "POST",
  });
  return res.job;
}

export async function deleteDownloadJob(jobId: string): Promise<void> {
  await requestJson(`/api/jobs/${encodeURIComponent(jobId)}`, { method: "DELETE" });
}

export async function releaseJobTempFile(jobId: string): Promise<void> {
  await requestJson(`/api/jobs/${encodeURIComponent(jobId)}/release`, { method: "POST" });
}
