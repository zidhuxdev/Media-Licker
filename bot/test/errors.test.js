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
