export interface TransferProgress {
  phase: "transferring" | "saving" | "done";
  loadedBytes: number;
  totalBytes: number;
  percent: number;
  speedBytesPerSec: number;
  activeThreads: number;
}

const MAX_IN_MEMORY_BLOB_BYTES = 450 * 1024 * 1024; // 450 MB safety cap for in-browser Blob stitching
const MIN_CHUNKED_SIZE_BYTES = 512 * 1024; // Files < 512 KB finish faster in 1 request

export function triggerDirectSave(href: string, filename: string): void {
  const a = document.createElement("a");
  a.href = href;
  a.download = filename || "media";
  a.rel = "noopener";
  a.style.display = "none";
  document.body.appendChild(a);
  a.click();
  setTimeout(() => a.remove(), 2000);
}

function saveBlob(blob: Blob, filename: string): string {
  const objUrl = URL.createObjectURL(blob);
  triggerDirectSave(objUrl, filename);
  return objUrl;
}

/**
 * Multi-threaded HTTP Range downloader.
 * Splits direct yt-dlp output into parallel byte-range chunks, stitches into a Blob,
 * and auto-triggers browser save to the user's device.
 */
export async function multiThreadDownload({
  url,
  filename,
  mimeType = "application/octet-stream",
  knownSize = 0,
  threads = 6,
  onProgress,
  signal,
}: {
  url: string;
  filename: string;
  mimeType?: string;
  knownSize?: number | null;
  threads?: number;
  onProgress?: (p: TransferProgress) => void;
  signal?: AbortSignal;
}): Promise<{ method: "multi-thread" | "direct"; totalBytes: number; blobUrl?: string }> {
  // Probe Range support with a 1-byte GET
  const probeRes = await fetch(url, {
    headers: { Range: "bytes=0-0" },
    signal,
  });

  if (probeRes.status !== 206) {
    // Fallback to direct download if server didn't return 206 Partial Content
    if (probeRes.ok && knownSize && knownSize <= MAX_IN_MEMORY_BLOB_BYTES) {
      const blob = await probeRes.blob();
      const blobUrl = saveBlob(blob, filename);
      onProgress?.({
        phase: "done",
        loadedBytes: blob.size,
        totalBytes: blob.size,
        percent: 100,
        speedBytesPerSec: 0,
        activeThreads: 1,
      });
      return { method: "direct", totalBytes: blob.size, blobUrl };
    }
    triggerDirectSave(url, filename);
    onProgress?.({
      phase: "done",
      loadedBytes: knownSize || 0,
      totalBytes: knownSize || 0,
      percent: 100,
      speedBytesPerSec: 0,
      activeThreads: 1,
    });
    return { method: "direct", totalBytes: knownSize || 0 };
  }

  const contentRange = probeRes.headers.get("content-range") || "";
  const totalMatch = contentRange.match(/\/(\d+)$/);
  const totalBytes = totalMatch ? Number(totalMatch[1]) : Number(knownSize || 0);
  const firstByte = new Uint8Array(await probeRes.arrayBuffer());

  if (!totalBytes || totalBytes > MAX_IN_MEMORY_BLOB_BYTES || totalBytes < MIN_CHUNKED_SIZE_BYTES) {
    if (totalBytes < MIN_CHUNKED_SIZE_BYTES) {
      const fullRes = await fetch(url, { signal });
      const blob = await fullRes.blob();
      const blobUrl = saveBlob(blob, filename);
      onProgress?.({
        phase: "done",
        loadedBytes: blob.size,
        totalBytes: blob.size,
        percent: 100,
        speedBytesPerSec: 0,
        activeThreads: 1,
      });
      return { method: "direct", totalBytes: blob.size, blobUrl };
    }
    // Very large file (> 450 MB): let browser native stream manager save directly to disk
    triggerDirectSave(url, filename);
    onProgress?.({
      phase: "done",
      loadedBytes: totalBytes,
      totalBytes,
      percent: 100,
      speedBytesPerSec: 0,
      activeThreads: 1,
    });
    return { method: "direct", totalBytes };
  }

  // Partition [firstByte.byteLength .. totalBytes - 1] into chunks across `threads` concurrent workers
  const remainingBytes = Math.max(0, totalBytes - firstByte.byteLength);
  const targetChunks = Math.max(threads * 2, Math.min(32, Math.ceil(totalBytes / (2 * 1024 * 1024))));
  const chunkSize = Math.max(1, Math.ceil(remainingBytes / targetChunks));

  const ranges: Array<{ index: number; start: number; end: number }> = [];
  let cursor = firstByte.byteLength;
  let idx = 1;
  while (cursor < totalBytes) {
    const end = Math.min(totalBytes - 1, cursor + chunkSize - 1);
    ranges.push({ index: idx++, start: cursor, end });
    cursor = end + 1;
  }

  const parts: Uint8Array[] = new Array(ranges.length + 1);
  parts[0] = firstByte;

  let loadedBytes = firstByte.byteLength;
  const startedAt = performance.now();
  let queueIdx = 0;

  const emit = (phase: TransferProgress["phase"], activeThreads: number) => {
    const elapsedSec = Math.max(0.05, (performance.now() - startedAt) / 1000);
    onProgress?.({
      phase,
      loadedBytes,
      totalBytes,
      percent: Math.min(100, Math.round((loadedBytes / totalBytes) * 1000) / 10),
      speedBytesPerSec: Math.round(loadedBytes / elapsedSec),
      activeThreads,
    });
  };

  emit("transferring", Math.min(threads, ranges.length));

  const workerCount = Math.min(threads, ranges.length);
  const workers = Array.from({ length: workerCount }, async () => {
    while (queueIdx < ranges.length) {
      if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
      const job = ranges[queueIdx++];
      const res = await fetch(url, {
        headers: { Range: `bytes=${job.start}-${job.end}` },
        signal,
      });
      if (!res.ok) {
        throw new Error(`Chunk transfer failed (${res.status})`);
      }

      if (res.body) {
        const reader = res.body.getReader();
        const chunks: Uint8Array[] = [];
        let len = 0;
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value) {
            chunks.push(value);
            len += value.byteLength;
            loadedBytes += value.byteLength;
            emit("transferring", workerCount);
          }
        }
        const merged = new Uint8Array(len);
        let offset = 0;
        for (const c of chunks) {
          merged.set(c, offset);
          offset += c.byteLength;
        }
        parts[job.index] = merged;
      } else {
        const buf = new Uint8Array(await res.arrayBuffer());
        parts[job.index] = buf;
        loadedBytes += buf.byteLength;
        emit("transferring", workerCount);
      }
    }
  });

  await Promise.all(workers);

  emit("saving", 0);
  const blobParts: BlobPart[] = parts.map((chunk) => new Uint8Array(chunk));
  const blob = new Blob(blobParts, { type: mimeType });
  const blobUrl = saveBlob(blob, filename);

  emit("done", 0);
  return { method: "multi-thread", totalBytes, blobUrl };
}
