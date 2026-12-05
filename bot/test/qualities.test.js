import assert from "node:assert/strict";
import test from "node:test";
import { buildAvailableQualities } from "../src/downloader.js";

const vp9 = (id, ext, height) => ({
  format_id: id, ext, width: Math.round((height * 9) / 16), height,
  vcodec: "vp09.00.40.08", acodec: "none", tbr: height,
});

test("Instagram VP9-in-MP4 with AAC audio is saved as MP4, not WEBM", () => {
  const info = {
    duration: 17,
    formats: [
      { format_id: "a", ext: "m4a", vcodec: "none", acodec: "mp4a.40.5", abr: 69 },
      vp9("v1080", "mp4", 1920),
    ],
  };
  const row = buildAvailableQualities(info).qualities.find((q) => q.downloadType === "video");
  assert.equal(row.format, "mp4");
  assert.equal(row.formatId, "v1080+a");
});

test("YouTube VP9 with Opus audio stays WEBM", () => {
  const info = {
    duration: 60,
    formats: [
      { format_id: "251", ext: "webm", vcodec: "none", acodec: "opus", abr: 130 },
      { format_id: "140", ext: "m4a", vcodec: "none", acodec: "mp4a.40.2", abr: 128 },
      vp9("313", "webm", 3840),
    ],
  };
  const row = buildAvailableQualities(info).qualities.find((q) => q.downloadType === "video");
  assert.equal(row.format, "webm");
  assert.equal(row.formatId, "313+251");
});
