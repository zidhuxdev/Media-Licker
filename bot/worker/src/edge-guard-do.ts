import { DurableObject } from "cloudflare:workers";

/**
 * SQLite-backed Durable Object for edge sliding-window rate limiting.
 */
export class EdgeGuard extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.ctx.blockConcurrencyWhile(async () => {
      this.ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS rate_hits (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          key TEXT NOT NULL,
          ts INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_rate_key_ts ON rate_hits(key, ts);
      `);
    });
  }

  async checkRateLimit(
    key: string,
    windowMs: number,
    maxHits: number,
  ): Promise<{ allowed: boolean; retryAfterSec: number }> {
    const now = Date.now();
    const cutoff = now - windowMs;

    this.ctx.storage.sql.exec("DELETE FROM rate_hits WHERE ts < ?", cutoff);

    const rows = this.ctx.storage.sql
      .exec<{ cnt: number; oldest: number | null }>(
        "SELECT COUNT(*) AS cnt, MIN(ts) AS oldest FROM rate_hits WHERE key = ?",
        key,
      )
      .toArray();

    const cnt = Number(rows[0]?.cnt ?? 0);
    if (cnt >= maxHits) {
      const oldest = Number(rows[0]?.oldest ?? now);
      const retryAfterSec = Math.max(1, Math.ceil((oldest + windowMs - now) / 1000));
      return { allowed: false, retryAfterSec };
    }

    this.ctx.storage.sql.exec("INSERT INTO rate_hits (key, ts) VALUES (?, ?)", key, now);
    return { allowed: true, retryAfterSec: 0 };
  }
}
