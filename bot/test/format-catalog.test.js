import assert from "node:assert/strict";
import test from "node:test";
import { buildFormatSelector, buildYtDlpArgs } from "../src/dl-formats.js";
import { buildAvailableQualities } from "../src/downloader.js";
import { getPublicCatalog, InvalidOptionError, resolveSelection } from "../src/format-catalog.js";

test("format catalog exposes video, audio, and thumbnail options", () => {
  const cat = getPublicCatalog();
  const ids = cat.download_type.options.map((o) => o.id);
  assert.deepEqual(ids, ["video", "audio", "thumbnail"]);
});

test("resolveSelection validates choices and supports Telegram audio shorthand", () => {
  const audio = resolveSelection({ quality: "audio" });
  assert.equal(audio.downloadType, "audio");
  assert.equal(audio.format, "mp3");

  const video = resolveSelection({ downloadType: "video", codec: "h264", format: "mp4", quality: "720" });
  assert.equal(video.quality, "720");
  assert.equal(video.codec, "h264");

  assert.throws(() => resolveSelection({ downloadType: "bogus" }), InvalidOptionError);
  assert.throws(() => resolveSelection({ downloadType: "video", quality: "9999" }), InvalidOptionError);
});

test("buildFormatSelector and buildYtDlpArgs construct expected yt-dlp options", () => {
  const sel = resolveSelection({ downloadType: "video", format: "ios", quality: "1080" });
  const fmt = buildFormatSelector(sel);
  assert.match(fmt, /\[height<=1080\]/);
  assert.match(fmt, /h264\|avc1/);

  const args = buildYtDlpArgs(sel, "/tmp/out.%(ext)s", "https://example.com/v");
  assert.ok(args.includes("--merge-output-format"));
  assert.ok(args.includes("--remux-video"));
  assert.ok(args.includes("mp4"));
  assert.ok(args.includes("Merger+ffmpeg:-movflags +faststart"));
  assert.ok(args.includes("VideoRemuxer+ffmpeg:-movflags +faststart"));

  const audioSel = resolveSelection({ downloadType: "audio", format: "mp3", quality: "192" });
  const audioArgs = buildYtDlpArgs(audioSel, "/tmp/out.%(ext)s", "https://example.com/v");
  assert.ok(audioArgs.includes("-x"));
  assert.ok(audioArgs.includes("--embed-thumbnail"));
});

test("buildAvailableQualities caps at 4K, matches widescreen aspect ratios, and prefers direct https", () => {
  const hdOnly = buildAvailableQualities({
    duration: 100,
    formats: [
      { format_id: "137", protocol: "https", vcodec: "avc1", acodec: "none", width: 1920, height: 1080, filesize: 38000000 },
      { format_id: "270", protocol: "m3u8", vcodec: "avc1", acodec: "none", width: 1920, height: 1080, filesize_approx: 65000000 },
      { format_id: "136", protocol: "https", vcodec: "avc1", acodec: "none", width: 1280, height: 720, filesize: 15000000 },
      { format_id: "140", protocol: "https", ext: "m4a", vcodec: "none", acodec: "mp4a", filesize: 3000000 },
    ],
  });
  assert.deepEqual(
    hdOnly.qualities.map((q) => q.id),
    ["1080", "720", "audio"],
  );
  assert.equal(hdOnly.qualities[0].formatId, "137+140");
  assert.equal(hdOnly.qualities[0].sizeBytes, 41000000);

  const cinemascope4k = buildAvailableQualities({
    duration: 100,
    formats: [
      { format_id: "313", protocol: "https", ext: "webm", vcodec: "vp9", acodec: "none", width: 3840, height: 1608, filesize: 165000000 },
      { format_id: "271", protocol: "https", ext: "webm", vcodec: "vp9", acodec: "none", width: 2560, height: 1072, filesize: 52000000 },
      { format_id: "137", protocol: "https", ext: "mp4", vcodec: "avc1", acodec: "none", width: 1920, height: 804, filesize: 36000000 },
      { format_id: "140", protocol: "https", ext: "m4a", vcodec: "none", acodec: "mp4a", filesize: 3000000 },
      { format_id: "251", protocol: "https", ext: "webm", vcodec: "none", acodec: "opus", filesize: 2900000 },
    ],
  });
  assert.deepEqual(
    cinemascope4k.qualities.map((q) => q.id),
    ["2160", "1440", "1080", "audio"],
  );
  assert.equal(cinemascope4k.qualities[0].format, "webm");
  assert.equal(cinemascope4k.qualities[0].formatId, "313+251");
  assert.equal(cinemascope4k.qualities[2].format, "mp4");
  assert.equal(cinemascope4k.qualities[2].formatId, "137+140");
  assert.equal(cinemascope4k.maxHeight, 2160);
});
