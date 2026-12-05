import { createReadStream } from "node:fs";
import { Readable } from "node:stream";
import { log } from "./logger.js";

/**
 * Streams a finished media file from the Node container directly into the
 * Cloudflare Worker's internal R2 upload endpoint without buffering in memory.
 * Returns { key, downloadUrl } when R2 upload succeeds, or null if R2 is not configured.
 */
export async function uploadFileToR2(config, { jobId, filePath, filename, mimeType, size }) {
  if (!config.r2UploadEndpoint) return null;

  const safeName = encodeURIComponent(filename || `${jobId}.mp4`);
  const key = `jobs/${jobId}/${safeName}`;
  const targetUrl = `${config.r2UploadEndpoint}/${encodeURIComponent(key)}`;

  const headers = {
    "content-type": mimeType || "application/octet-stream",
    "content-length": String(size),
    "x-media-filename": safeName,
  };
  if (config.internalApiSecret) {
    headers["x-internal-secret"] = config.internalApiSecret;
  }

  const nodeStream = createReadStream(filePath);
  const webStream = Readable.toWeb(nodeStream);

  const res = await fetch(targetUrl, {
    method: "PUT",
    headers,
    body: webStream,
    duplex: "half",
  });

  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`R2 upload failed (${res.status}): ${body.slice(0, 200)}`);
  }

  const data = await res.json().catch(() => ({}));
  log("info", "uploaded file to R2", { jobId, key, size });
  return {
    key,
    downloadPath: data.downloadPath || `/api/files/${encodeURIComponent(key)}`,
  };
}
