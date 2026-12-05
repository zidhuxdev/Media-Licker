import assert from "node:assert/strict";
import test from "node:test";
import { guardKilledRecently, startMemoryGuard } from "../src/memory-guard.js";

const MB = 1024 * 1024;
const proc = (pid, mb, label) => ({ pid, rss: mb * MB, label, cmd: "" });

test("kills only the biggest helper when memory nears the limit", () => {
  const killed = [];
  let procs = [proc(1, 150, "node index.js"), proc(40, 120, "yt-dlp")];
  const guard = startMemoryGuard({
    limitBytes: 1024 * MB,
    intervalMs: 60_000,
    list: () => procs,
    kill: (pid) => killed.push(pid),
    selfPid: 1,
  });
  guard.tick();
  assert.deepEqual(killed, [], "nothing killed at 270 MB");

  procs = [proc(77, 700, "node"), proc(1, 150, "node index.js"), proc(40, 120, "yt-dlp")];
  guard.tick();
  assert.deepEqual(killed, [77], "the runaway process is killed, not the server");
  assert.equal(guardKilledRecently(), true);
  guard.stop();
});

test("never kills the server itself or an innocent job", () => {
  const killed = [];
  const guard = startMemoryGuard({
    limitBytes: 1024 * MB,
    intervalMs: 60_000,
    list: () => [proc(1, 800, "node index.js"), proc(40, 150, "ffmpeg")],
    kill: (pid) => killed.push(pid),
    selfPid: 1,
  });
  guard.tick();
  assert.deepEqual(killed, []);
  guard.stop();
});
