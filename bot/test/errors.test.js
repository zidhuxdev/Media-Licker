import assert from "node:assert/strict";
import test from "node:test";
import { cleanUserError } from "../src/job-manager.js";

test("cleanUserError explains Instagram 429 rate limits", () => {
  const raw =
    "ERROR: [Instagram] DgkZCT8zHFs: Unable to download webpage: HTTP Error 429: Too Many Requests (caused by <HTTPError 429: Too Many Requests>)";
  assert.equal(
    cleanUserError(new Error(raw)),
    "Instagram is limiting requests from our server right now. Wait a minute and try again.",
  );
});

test("cleanUserError explains rate limits from other sites", () => {
  assert.match(cleanUserError(new Error("ERROR: [TikTok] x: HTTP Error 429: Too Many Requests")), /^This site is limiting/);
});

test("ffmpeg progress output never reaches the user as an error", async () => {
  const { summarizeFfmpegError } = await import("../src/ffmpeg.js");
  const raw =
    "      handler_name    : SoundHandler\n      vendor_id       : [0][0][0][0]\nframe=    1 fps=0.0 q=0.0 size=       0kB time=00:00:00.46\rframe=   30 fps=0.0 q=0.0";
  assert.match(summarizeFfmpegError(raw, { signal: "SIGKILL" }), /stopped by the system \(SIGKILL\)/);
  assert.equal(summarizeFfmpegError(raw, { code: 1 }), "ffmpeg failed with exit code 1.");
  assert.match(cleanUserError(new Error(raw)), /^Converting the video failed/);
});
