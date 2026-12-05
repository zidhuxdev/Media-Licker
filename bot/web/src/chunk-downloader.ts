export interface TransferProgress {
  phase: "transferring" | "saving" | "done";
  loadedBytes: number;
  totalBytes: number;
  percent: number;
  speedBytesPerSec: number;
  activeThreads: number;
  /** chunk requests that were retried after a network error or stall */
  retries: number;
}

/* Measured on the live server: total speed tops out around 8–10 MB/s whatever the
   connection count (1 → 7.9, 4 → 9.9, 6 → 9.5, 12 → 8.8 MB/s on a 181 MB file).
   So we use 4 connections and spend the effort on never failing instead. */
export const DEFAULT_CONNECTIONS = 4;

const MAX_IN_MEMORY_BLOB_BYTES = 450 * 1024 * 1024; // above this the browser saves natively
const MIN_CHUNKED_SIZE_BYTES = 1024 * 1024; // small files finish faster in one request
// One big range per connection: every request pays ~0.8 s of latency through the
// Worker and a fresh TCP ramp-up, so small chunks were 4x slower (2.3 vs 9.9 MB/s).
// Retries resume from the last byte received, so big chunks cost nothing on errors.
const MIN_CHUNK_BYTES = 8 * 1024 * 1024;
const MAX_ATTEMPTS = 6; // per chunk
const STALL_MS = 15_000; // no bytes for this long → abort that request and retry
const PROGRESS_EVERY_MS = 120; // throttle UI updates
const SPEED_WINDOW_MS = 3_000; // speed shown is the last 3 s, not the whole-run average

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

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(t);
        reject(new DOMException("Aborted", "AbortError"));
      },
      { once: true },
    );
  });

/** The server ignored our Range header; the caller falls back to a native save. */
class RangeUnsupportedError extends Error {}

/**
 * Parallel HTTP Range downloader built to finish:
 * - the file is split into one large range per connection (min 8 MB each);
 * - every chunk is checked (206 + matching Content-Range), retried with backoff,
 *   and resumed from the last byte received, so a blip never restarts the file;
 * - a stalled request (no bytes for 15 s) is cut and retried;
 * - progress is throttled and speed is measured over the last few seconds.
 * If parallel transfer is impossible, it hands over to the browser's own download.
 */
export async function multiThreadDownload({
  url,
  filename,
  mimeType = "application/octet-stream",
  knownSize = 0,
  threads = DEFAULT_CONNECTIONS,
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
  const doneDirect = (bytes: number) => {
    onProgress?.({
      phase: "done",
      loadedBytes: bytes,
      totalBytes: bytes,
      percent: 100,
      speedBytesPerSec: 0,
      activeThreads: 1,
      retries: 0,
    });
  };

  // 1. Size. Every request costs ~1–2 s before the first byte (browser → Worker →
  //    server), so when the job already told us the size we skip the probe and go
  //    straight to the chunks; the first chunk response proves ranges work.
  let totalBytes = Number(knownSize || 0);
  let rangesWork = totalBytes > 0;
  if (!rangesWork) try {
    const probeRes = await fetch(url, { headers: { Range: "bytes=0-0" }, signal });
    const total = Number((probeRes.headers.get("content-range") || "").match(/\/(\d+)$/)?.[1] || 0);
    rangesWork = probeRes.status === 206 && total > 0;
    if (rangesWork) totalBytes = total;
    await probeRes.body?.cancel().catch(() => {});
  } catch (err) {
    if ((err as Error).name === "AbortError") throw err;
  }

  // 2. Cases where one native browser download is the better choice
  if (!rangesWork || !totalBytes || totalBytes > MAX_IN_MEMORY_BLOB_BYTES) {
    triggerDirectSave(url, filename);
    doneDirect(totalBytes);
    return { method: "direct", totalBytes };
  }

  // 3. The chunk plan
  const chunks: Array<{ start: number; end: number; parts: Uint8Array[]; got: number }> = [];
  const chunkBytes =
    totalBytes < MIN_CHUNKED_SIZE_BYTES
      ? totalBytes
      : Math.max(MIN_CHUNK_BYTES, Math.ceil(totalBytes / Math.max(1, threads)));
  for (let start = 0; start < totalBytes; start += chunkBytes) {
    chunks.push({ start, end: Math.min(totalBytes, start + chunkBytes) - 1, parts: [], got: 0 });
  }

  let loadedBytes = 0;
  let retries = 0;
  let active = 0;
  let lastEmit = 0;
  const samples: Array<[number, number]> = []; // [time, loadedBytes]

  const emit = (phase: TransferProgress["phase"], force = false) => {
    const now = performance.now();
    if (!force && now - lastEmit < PROGRESS_EVERY_MS) return;
    lastEmit = now;
    samples.push([now, loadedBytes]);
    while (samples.length > 2 && now - samples[0][0] > SPEED_WINDOW_MS) samples.shift();
    const [t0, b0] = samples[0];
    const speed = now - t0 > 250 ? ((loadedBytes - b0) / (now - t0)) * 1000 : 0;
    onProgress?.({
      phase,
      loadedBytes,
      totalBytes,
      percent: Math.min(100, Math.round((loadedBytes / totalBytes) * 1000) / 10),
      speedBytesPerSec: Math.round(speed),
      activeThreads: active,
      retries,
    });
  };

  // 4. Fetch one chunk until it is complete (resuming after errors)
  const fetchChunk = async (chunk: (typeof chunks)[number]) => {
    for (let attempt = 1; ; attempt++) {
      const from = chunk.start + chunk.got;
      if (from > chunk.end) return;

      const ac = new AbortController();
      const onOuterAbort = () => ac.abort();
      signal?.addEventListener("abort", onOuterAbort, { once: true });
      let stallTimer = setTimeout(() => ac.abort(), STALL_MS);
      const bump = () => {
        clearTimeout(stallTimer);
        stallTimer = setTimeout(() => ac.abort(), STALL_MS);
      };

      try {
        const res = await fetch(url, {
          headers: { Range: `bytes=${from}-${chunk.end}` },
          signal: ac.signal,
          cache: "no-store",
        });
        const cr = (res.headers.get("content-range") || "").match(/bytes (\d+)-\d+\/(\d+)/);
        const startByte = Number(cr?.[1] ?? -1);
        const sizeOnServer = Number(cr?.[2] ?? -1);
        if (res.status === 200 || (res.status === 206 && (startByte !== from || sizeOnServer !== totalBytes))) {
          await res.body?.cancel().catch(() => {});
          throw new RangeUnsupportedError("Server ignored the byte range.");
        }
        if (res.status !== 206 || !res.body) {
          throw new Error(`Chunk request failed (${res.status})`);
        }

        const reader = res.body.getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!value?.byteLength) continue;
          bump();
          if (loadedBytes === 0) {
            // speed is measured from the first byte, not from the request wait
            samples.length = 0;
            samples.push([performance.now(), 0]);
          }
          // never keep more than the chunk asked for
          const room = chunk.end - chunk.start + 1 - chunk.got;
          const piece = value.byteLength > room ? value.subarray(0, room) : value;
          chunk.parts.push(piece);
          chunk.got += piece.byteLength;
          loadedBytes += piece.byteLength;
          emit("transferring");
        }
        if (chunk.start + chunk.got > chunk.end) return; // complete
        throw new Error("Connection closed early.");
      } catch (err) {
        if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
        if (err instanceof RangeUnsupportedError) throw err;
        if (attempt >= MAX_ATTEMPTS) throw err;
        retries += 1;
        emit("transferring", true);
        await sleep(Math.min(8_000, 400 * 2 ** (attempt - 1)) + Math.random() * 250, signal);
      } finally {
        clearTimeout(stallTimer);
        signal?.removeEventListener("abort", onOuterAbort);
      }
    }
  };

  // 5. A few connections pull chunks from a shared queue
  let next = 0;
  const connections = Math.max(1, Math.min(threads, chunks.length));
  emit("transferring", true);
  try {
    await Promise.all(
      Array.from({ length: connections }, async () => {
        while (next < chunks.length) {
          const chunk = chunks[next++];
          active += 1;
          try {
            await fetchChunk(chunk);
          } finally {
            active -= 1;
          }
        }
      }),
    );
  } catch (err) {
    if (err instanceof RangeUnsupportedError) {
      triggerDirectSave(url, filename);
      doneDirect(totalBytes);
      return { method: "direct", totalBytes };
    }
    throw err;
  }

  if (loadedBytes !== totalBytes) {
    throw new Error(`Transfer incomplete (${loadedBytes} of ${totalBytes} bytes).`);
  }

  // 6. Stitch (no extra copies: the received pieces go straight into the Blob)
  emit("saving", true);
  const blob = new Blob(
    chunks.flatMap((c) => c.parts as BlobPart[]),
    { type: mimeType },
  );
  const blobUrl = saveBlob(blob, filename);
  emit("done", true);
  return { method: "multi-thread", totalBytes, blobUrl };
}
