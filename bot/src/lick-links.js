import { randomBytes } from "node:crypto";

/**
 * Short-lived /lick/{id} links: the pasted media URL stays on the server and the
 * browser address bar only shows a random id. Each link expires after `ttlMs`.
 */
export const LICK_LINK_TTL_MS = 10 * 60 * 1000;
export const LICK_ID_PATTERN = /^[A-Za-z0-9_-]{10}$/;

export function createLickLinkStore({ ttlMs = LICK_LINK_TTL_MS, maxLinks = 20_000, now = () => Date.now() } = {}) {
  const links = new Map(); // id -> { url, expiresAt }

  function sweep() {
    const t = now();
    for (const [id, link] of links) {
      if (link.expiresAt <= t) links.delete(id);
    }
  }

  const timer = setInterval(sweep, 60_000);
  timer.unref?.();

  function newId() {
    // 10 url-safe characters ≈ 60 bits of randomness
    return randomBytes(8).toString("base64url").slice(0, 10);
  }

  return {
    create(url) {
      if (links.size >= maxLinks) sweep();
      if (links.size >= maxLinks) {
        // drop the oldest link (Map keeps insertion order)
        links.delete(links.keys().next().value);
      }
      let id = newId();
      while (links.has(id)) id = newId();
      const expiresAt = now() + ttlMs;
      links.set(id, { url, expiresAt });
      return { id, expiresAt };
    },

    get(id) {
      if (!LICK_ID_PATTERN.test(String(id || ""))) return null;
      const link = links.get(id);
      if (!link) return null;
      if (link.expiresAt <= now()) {
        links.delete(id);
        return null;
      }
      return { url: link.url, expiresAt: link.expiresAt };
    },

    size() {
      return links.size;
    },

    close() {
      clearInterval(timer);
    },
  };
}
