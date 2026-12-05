export interface CatalogOption {
  id: string;
  text: string;
  hint?: string;
}

export interface CatalogChoice<T = CatalogOption> {
  default: string;
  options: T[];
}

export interface FormatOption extends CatalogOption {
  quality?: CatalogChoice;
  tags?: boolean;
}

export interface DownloadTypeOption extends CatalogOption {
  codec?: CatalogChoice;
  format: CatalogChoice<FormatOption>;
  audio_tags?: CatalogChoice;
}

export interface FormatCatalog {
  download_type: CatalogChoice<DownloadTypeOption>;
}

export interface ProbedQualityOption {
  id: string;
  label: string;
  tag: string;
  fps: number | null;
  size: string;
  sizeBytes: number | null;
  formatId?: string | null;
  downloadType: string;
  format: string;
  quality: string;
}

export interface ProbeInfo {
  id: string;
  title: string;
  uploader: string | null;
  duration: number | null;
  thumbnail: string | null;
  extractor: string;
  webpageUrl: string;
  width: number | null;
  height: number | null;
  maxHeight: number | null;
  availableHeights: number[];
  sizes: Record<string, string>;
  qualities: ProbedQualityOption[];
}

export interface JobSelection {
  downloadType: string;
  codec: string;
  format: string;
  quality: string;
  audioTags: string;
}

export type JobStatus =
  | "queued"
  | "probing"
  | "downloading"
  | "postprocessing"
  | "uploading"
  | "completed"
  | "error"
  | "canceled";

export interface MediaJob {
  id: string;
  url: string;
  source: string;
  ownerId: string;
  target: string;
  selection: JobSelection;
  status: JobStatus;
  title: string;
  uploader: string | null;
  thumbnail: string | null;
  extractor: string | null;
  duration: number | null;
  percent: number | null;
  downloadedBytes: number | null;
  totalBytes: number | null;
  speedBytesPerSec: number | null;
  etaSeconds: number | null;
  filename: string | null;
  fileSize: number | null;
  fileSizeLabel: string | null;
  mimeType: string | null;
  width: number;
  height: number;
  downloadUrl: string | null;
  r2Key: string | null;
  error: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface QueueMetrics {
  activeCount: number;
  concurrency: number;
  downloading: number;
  queued: number;
  completed: number;
  failed: number;
  totalSpeed: number;
  totalJobs: number;
}
