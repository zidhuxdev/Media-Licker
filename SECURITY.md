# Security Policy

## Reporting a Vulnerability

If you discover a security vulnerability in **Media Licker** (such as an SSRF bypass, secret exposure, or command injection vector), please **do not** open a public issue with exploit details.

Instead, contact the maintainer **zidhuxd** directly via GitHub security advisories or private repository contact.

## Built-in Protections

- **SSRF Protection:** All incoming URLs are validated at both the Cloudflare Worker edge and Node.js backend (`bot/src/url-guard.js`) against private, loopback, link-local, CGNAT, IPv4-mapped IPv6, and NAT64 addresses using fail-closed DNS resolution.
- **Origin Lock-Down:** `REQUIRE_INTERNAL_SECRET=true` ensures `/api/*` endpoints on the backend only accept authenticated requests from the Cloudflare Worker (`x-internal-secret`).
- **Rate Limiting:** Bounded sliding-window rate limiting runs on both the Cloudflare Edge (`EdgeGuard` Durable Object) and the Node.js API router.
