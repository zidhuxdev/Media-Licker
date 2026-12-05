import assert from "node:assert/strict";
import test from "node:test";
import { computeFitPlan } from "../src/ffmpeg.js";
import { parseProgressLine } from "../src/ytdlp.js";

test("parseProgressLine parses ML_PROG, fallback percentage, and postprocessing", () => {
  const p = parseProgressLine("ML_PROG|downloading|5242880|10485760|NA|1048576|5");
  assert.equal(p.phase, "downloading");
  assert.equal(p.percent, 50);
  assert.equal(p.downloadedBytes, 5242880);
  assert.equal(p.totalBytes, 10485760);
  assert.equal(p.speedBytesPerSec, 1048576);
  assert.equal(p.etaSeconds, 5);

  const fb = parseProgressLine("[download]  73.4% of ~ 12.00MiB at 2.10MiB/s ETA 00:02");
  assert.equal(fb.percent, 73.4);

  const merge = parseProgressLine("[Merger] Merging formats into \"video.mp4\"");
  assert.equal(merge.phase, "postprocessing");
});

test("computeFitPlan calculates target bitrate and downscales long videos for Telegram cap", () => {
  const maxBytes = 49 * 1024 * 1024;
  const shortPlan = computeFitPlan(60, maxBytes, 1080);
  assert.equal(shortPlan.scaleHeight, null);
  assert.ok(shortPlan.videoKbps > 4000);

  const longPlan = computeFitPlan(1800, maxBytes, 1080);
  assert.equal(longPlan.scaleHeight, 360);
  assert.ok(longPlan.videoKbps >= 140);
});
