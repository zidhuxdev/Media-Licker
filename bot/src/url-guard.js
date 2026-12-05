import { isIP } from "node:net";
import dns from "node:dns/promises";

const URL_RE = /https?:\/\/[^\s<>"'`]+/gi;

const BLOCKED_HOSTS = new Set([
  "localhost",
  "0.0.0.0",
  "metadata.google.internal",
  "metadata.goog",
  "instance-data",
]);

function stripTrailing(raw) {
  return raw.replace(/[),.;!?]+$/g, "");
}

export function extractUrl(text) {
  if (!text || typeof text !== "string") return null;
  const match = text.match(URL_RE);
  if (!match) return null;
  try {
    return new URL(stripTrailing(match[0]));
  } catch {
    return null;
  }
}

function ipv4ToInt(ip) {
  return ip.split(".").reduce((acc, oct) => (acc << 8) + Number(oct), 0) >>> 0;
}

function inCidr4(ipInt, baseIp, prefix) {
  const mask = prefix === 0 ? 0 : (~0 << (32 - prefix)) >>> 0;
  return (ipInt & mask) === (ipv4ToInt(baseIp) & mask);
}

function isPrivateIpv4(ip) {
  const n = ipv4ToInt(ip);
  return (
    inCidr4(n, "0.0.0.0", 8) ||       // "This" network
    inCidr4(n, "10.0.0.0", 8) ||      // RFC1918
    inCidr4(n, "100.64.0.0", 10) ||   // CGNAT (RFC 6598)
    inCidr4(n, "127.0.0.0", 8) ||     // Loopback
    inCidr4(n, "169.254.0.0", 16) ||  // Link-local / Cloud metadata
    inCidr4(n, "172.16.0.0", 12) ||   // RFC1918
    inCidr4(n, "192.0.0.0", 24) ||    // IETF Protocol Assignments
    inCidr4(n, "192.0.2.0", 24) ||    // TEST-NET-1
    inCidr4(n, "192.168.0.0", 16) ||  // RFC1918
    inCidr4(n, "198.18.0.0", 15) ||   // Benchmarking
    inCidr4(n, "198.51.100.0", 24) || // TEST-NET-2
    inCidr4(n, "203.0.113.0", 24) ||  // TEST-NET-3
    inCidr4(n, "224.0.0.0", 4) ||     // Multicast
    inCidr4(n, "240.0.0.0", 4)        // Reserved / Broadcast
  );
}

/**
 * Expand an IPv6 literal into 8 16-bit integer groups.
 * Handles IPv4-embedded suffixes (e.g. ::ffff:127.0.0.1) and :: compression.
 */
function parseIpv6Groups(raw) {
  let addr = raw.toLowerCase().split("%")[0];
  if (addr.includes(".")) {
    const lastColon = addr.lastIndexOf(":");
    const ipv4Part = addr.slice(lastColon + 1);
    if (isIP(ipv4Part) !== 4) return null;
    const octets = ipv4Part.split(".").map(Number);
    const hi = ((octets[0] << 8) | octets[1]).toString(16);
    const lo = ((octets[2] << 8) | octets[3]).toString(16);
    addr = `${addr.slice(0, lastColon + 1)}${hi}:${lo}`;
  }
  const halves = addr.split("::");
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(":").filter(Boolean) : [];
  const right = halves[1] ? halves[1].split(":").filter(Boolean) : [];
  const missing = 8 - (left.length + right.length);
  if (missing < 0 || (halves.length === 1 && missing !== 0)) return null;
  const groups = [
    ...left.map((g) => parseInt(g, 16)),
    ...Array(missing).fill(0),
    ...right.map((g) => parseInt(g, 16)),
  ];
  if (groups.length !== 8 || groups.some((n) => Number.isNaN(n) || n < 0 || n > 0xffff)) {
    return null;
  }
  return groups;
}

function groupsToIpv4(hi, lo) {
  return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
}

export function isPrivateIp(rawIp) {
  const ip = String(rawIp || "").replace(/^\[|\]$/g, "").trim();
  const ver = isIP(ip);
  if (ver === 4) return isPrivateIpv4(ip);
  if (ver !== 6) return true; // Fail closed on unparseable IP

  const g = parseIpv6Groups(ip);
  if (!g) return true;

  const isZeroPrefix = g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0;
  // :: (unspecified) or ::1 (loopback)
  if (isZeroPrefix && g[5] === 0 && g[6] === 0 && (g[7] === 0 || g[7] === 1)) return true;
  // IPv4-mapped ::ffff:0:0/96
  if (isZeroPrefix && g[5] === 0xffff) return isPrivateIpv4(groupsToIpv4(g[6], g[7]));
  // IPv4-compatible ::/96
  if (isZeroPrefix && g[5] === 0) return isPrivateIpv4(groupsToIpv4(g[6], g[7]));
  // NAT64 well-known prefix 64:ff9b::/96
  if (g[0] === 0x0064 && g[1] === 0xff9b && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0) {
    return isPrivateIpv4(groupsToIpv4(g[6], g[7]));
  }
  // ULA fc00::/7
  if ((g[0] & 0xfe00) === 0xfc00) return true;
  // Link-local fe80::/10
  if ((g[0] & 0xffc0) === 0xfe80) return true;
  // Multicast ff00::/8
  if ((g[0] & 0xff00) === 0xff00) return true;
  // 6to4 2002::/16 — check embedded IPv4 in g[1], g[2]
  if (g[0] === 0x2002) return isPrivateIpv4(groupsToIpv4(g[1], g[2]));

  return false;
}

export class UnsafeUrlError extends Error {
  constructor(message) {
    super(message);
    this.name = "UnsafeUrlError";
    this.statusCode = 400;
  }
}

/**
 * Multi-layer SSRF guard inspired by MeTube's url_guard.py.
 * Validates protocol, hostnames, IPv4/IPv6/tunnelled literals, and DNS results (fail-closed).
 */
export async function assertSafeUrl(rawInput, { allowPrivate = false } = {}) {
  let url;
  if (rawInput instanceof URL) {
    url = rawInput;
  } else {
    const trimmed = String(rawInput ?? "").trim();
    if (!trimmed) throw new UnsafeUrlError("Please provide a media URL.");
    try {
      url = new URL(trimmed);
    } catch {
      throw new UnsafeUrlError("Invalid URL format. Include http:// or https://.");
    }
  }

  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new UnsafeUrlError("Only http:// and https:// links are allowed.");
  }

  if (url.username || url.password) {
    throw new UnsafeUrlError("URLs with embedded credentials are not allowed.");
  }

  const host = url.hostname.replace(/^\[|\]$/g, "").replace(/\.+$/, "").toLowerCase();
  if (!host) {
    throw new UnsafeUrlError("URL is missing a hostname.");
  }

  if (allowPrivate) {
    return url.href;
  }

  if (
    BLOCKED_HOSTS.has(host) ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal")
  ) {
    throw new UnsafeUrlError(`Refusing to fetch internal host "${host}".`);
  }

  if (isIP(host)) {
    if (isPrivateIp(host)) {
      throw new UnsafeUrlError(`Refusing to fetch private IP "${host}".`);
    }
    return url.href;
  }

  let records;
  try {
    records = await dns.lookup(host, { all: true });
  } catch {
    throw new UnsafeUrlError(`Could not resolve host "${host}".`);
  }

  if (!records || records.length === 0) {
    throw new UnsafeUrlError(`Could not resolve host "${host}".`);
  }

  for (const rec of records) {
    if (isPrivateIp(rec.address)) {
      throw new UnsafeUrlError(`Refusing to fetch private address for host "${host}".`);
    }
  }

  return url.href;
}
