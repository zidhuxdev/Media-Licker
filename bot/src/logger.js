const LEVELS = { debug: 10, info: 20, warn: 30, error: 40, none: 100 };

const configuredLevel =
  LEVELS[(process.env.LOG_LEVEL || "info").trim().toLowerCase()] ?? LEVELS.info;

export function log(level, msg, extra = {}) {
  const rank = LEVELS[level] ?? LEVELS.info;
  if (rank < configuredLevel) return;
  const line = {
    ts: new Date().toISOString(),
    level,
    msg,
    ...extra,
  };
  const out = level === "error" ? console.error : console.log;
  out(JSON.stringify(line));
}
