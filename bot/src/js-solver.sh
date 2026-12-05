#!/bin/sh
# yt-dlp runs this instead of plain `node` to solve YouTube's JS challenge.
# Each solver run takes 150-230 MB, and overlapping jobs used to start several at
# once and push the 1 GB container over its limit. flock lets only one run at a
# time (each takes a second or two); the others wait in line, up to 2 minutes.
if command -v flock >/dev/null 2>&1; then
  exec flock -w 120 "${TMPDIR:-/tmp}/media-licker-js-solver.lock" node "$@"
fi
exec node "$@"
