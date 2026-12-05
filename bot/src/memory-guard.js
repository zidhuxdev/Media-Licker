import { readdirSync, readFileSync } from "node:fs";
import { basename } from "node:path";
import { log } from "./logger.js";

/**
 * Memory guard for small containers (Railway gives this service 1 GB).
 *
 * When the container goes over its limit the platform kills *everything*: every
 * running job, the Telegram bot and all files waiting to be downloaded. This guard
 * watches the memory of every process in the container and, before that happens,
 * kills only the single biggest helper process (yt-dlp, ffmpeg, a JS solver…), so
 * one job fails instead of the whole server. It also logs what was using the
 * memory, which the platform's silent restart never tells us.
 *
 * Linux only (reads /proc); on other systems it does nothing.
 */

const PAGE_SIZE = 4096;

let lastKillAt = 0;
/** True if the guard killed a process in the last `withinMs` (to explain the job error). */
export function guardKilledRecently(withinMs = 15_000) {
  return Date.now() - lastKillAt < withinMs;
}

function readLimitBytes() {
  const fromEnv = Number(process.env.MEMORY_LIMIT_MB);
  if (fromEnv > 0) return fromEnv * 1024 * 1024;
  for (const file of ["/sys/fs/cgroup/memory.max", "/sys/fs/cgroup/memory/memory.limit_in_bytes"]) {
    try {
      const n = Number(readFileSync(file, "utf8").trim());
      // "max" or a huge number means no cgroup limit; fall through to the default
      if (Number.isFinite(n) && n > 0 && n < 64 * 1024 ** 3) return n;
    } catch {
      // not available here
    }
  }
  return 1024 * 1024 * 1024;
}

/**
 * Memory a process really costs: PSS splits shared pages (the Python and Node
 * libraries every yt-dlp/node shares) between the processes using them, so the
 * total is not counted several times over. Falls back to RSS.
 */
function readMemoryBytes(pid) {
  try {
    const m = readFileSync(`/proc/${pid}/smaps_rollup`, "utf8").match(/^Pss:\s+(\d+) kB/m);
    if (m) return Number(m[1]) * 1024;
  } catch {
    // older kernels
  }
  const statm = readFileSync(`/proc/${pid}/statm`, "utf8").split(" ");
  return Number(statm[1]) * PAGE_SIZE;
}

/** Drop credentials from anything that looks like a URL (proxy, cookies…). */
function redact(text) {
  return text.replace(/\/\/[^/\s@]+@/g, "//***@");
}

export function listProcesses() {
  const out = [];
  let entries;
  try {
    entries = readdirSync("/proc");
  } catch {
    return out;
  }
  for (const name of entries) {
    if (!/^\d+$/.test(name)) continue;
    const pid = Number(name);
    try {
      const rss = readMemoryBytes(pid);
      if (!rss) continue;
      const argv = readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0").filter(Boolean);
      const exe = basename(argv[0] || "?");
      // python3 /usr/local/bin/yt-dlp → "yt-dlp"; node /opt/bgutil/… → "node bgutil"
      const script = argv[1] && !argv[1].startsWith("-") ? basename(argv[1]) : "";
      const label = /python/.test(exe) && script ? script : script ? `${exe} ${script}` : exe;
      out.push({ pid, rss, label, cmd: redact(argv.slice(1).join(" ")).slice(0, 140) });
    } catch {
      // process exited while we were reading it
    }
  }
  return out.sort((a, b) => b.rss - a.rss);
}

const mb = (bytes) => Math.round(bytes / 1024 / 1024);

export function startMemoryGuard({
  limitBytes = readLimitBytes(),
  warnRatio = Number(process.env.MEMORY_WARN_RATIO) || 0.65,
  killRatio = Number(process.env.MEMORY_KILL_RATIO) || 0.85,
  intervalMs = 1000,
  onKill,
  // injectable for tests
  list = listProcesses,
  kill = (pid) => process.kill(pid, "SIGKILL"),
  selfPid = process.pid,
} = {}) {
  if (process.platform !== "linux" && list === listProcesses) return { stop() {}, tick() {} };

  let lastWarnAt = 0;
  let lastSelfReportAt = 0;
  let peak = 0;

  const tick = () => {
    const procs = list();
    const total = procs.reduce((s, p) => s + p.rss, 0);
    if (total > peak) peak = total;
    const now = Date.now();
    const top = () => procs.slice(0, 5).map((p) => `${p.label}(${p.pid})=${mb(p.rss)}MB`).join(", ");

    if (total >= limitBytes * killRatio && now - lastKillAt > 3000 && now - lastSelfReportAt > 3000) {
      // Only kill when the biggest process is a helper: if this server itself is the
      // biggest, killing an innocent job would not help, so we just report it.
      const victim = procs[0] && procs[0].pid !== selfPid && procs[0].pid !== 1 ? procs[0] : null;
      if (!victim) {
        lastSelfReportAt = now;
        log("error", "memory guard: the server process itself is the biggest user", { totalMb: mb(total), top: top() });
      }
      if (victim) {
        lastKillAt = now;
        log("error", "memory guard: killing the biggest process to keep the server alive", {
          totalMb: mb(total),
          limitMb: mb(limitBytes),
          victim: `${victim.label}(${victim.pid})=${mb(victim.rss)}MB`,
          cmd: victim.cmd,
          top: top(),
        });
        try {
          kill(victim.pid);
          onKill?.(victim);
        } catch {
          // already gone
        }
        return;
      }
    }

    if (total >= limitBytes * warnRatio && now - lastWarnAt > 10_000) {
      lastWarnAt = now;
      log("warn", "memory high", { totalMb: mb(total), limitMb: mb(limitBytes), top: top() });
    }
  };

  const timer = setInterval(tick, intervalMs);
  timer.unref?.();
  log("info", "memory guard on", {
    limitMb: mb(limitBytes),
    killAtMb: mb(limitBytes * killRatio),
  });

  return {
    tick,
    stop() {
      clearInterval(timer);
    },
    peakMb: () => mb(peak),
  };
}
