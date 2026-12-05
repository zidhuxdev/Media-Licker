<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="bot/web/public/logo-dark.svg">
    <source media="(prefers-color-scheme: light)" srcset="bot/web/public/logo-light.svg">
    <img alt="Media Licker" src="bot/web/public/logo-light.svg" width="420">
  </picture>
</p>

[![License: MIT](https://img.shields.io/badge/License-MIT-22c55e.svg)](./LICENSE)
[![Node.js 20+](https://img.shields.io/badge/Node.js-20%2B-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![React 19](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black)](https://react.dev/)
[![Cloudflare Pages & Workers](https://img.shields.io/badge/Cloudflare-Pages%20%26%20Workers-F38020?logo=cloudflare&logoColor=white)](https://workers.cloudflare.com/)
[![Railway](https://img.shields.io/badge/Backend-Railway-0B0D0E?logo=railway&logoColor=white)](https://railway.com/)
[![yt-dlp](https://img.shields.io/badge/Powered%20by-yt--dlp%20%2B%20FFmpeg-FF0000)](https://github.com/yt-dlp/yt-dlp)

**Media Licker** is a fast, open-source, dual-interface (**Web App + Telegram Bot**) video and audio downloader powered by **`yt-dlp`**, **`FFmpeg`**, **Cloudflare Pages & Workers**, and **Railway**.

- **Live Web App:** [licker.zidhuxd.com](https://licker.zidhuxd.com)
- **Author:** [zidhuxd](https://github.com/zidhuxdev)

---

## Key Features

- **Quality-First Probe (Up to 4K / 2160p):** Paste any supported URL to inspect available resolutions (`2160p`, `1440p`, `1080p`, `720p`, `480p`, `360p`), MP3 audio (`320kbps`), and thumbnail with accurate file sizes before downloading.
- **Single-Pass `yt-dlp` Extraction:**
  - Enforces strict **H.264 + AAC + `+faststart` MP4** compatibility inside `yt-dlp` extraction for `1080p` and below (and native H.264 sources) so files play smoothly on macOS QuickTime, iOS, Safari, and Windows.
  - Serves native **VP9 + Opus WEBM** for `2K 1440p` and `4K 2160p` streams with zero slow server-side CPU re-encoding.
- **6-Thread Direct HTTP Range Downloads:** Splits completed media files into 6 concurrent HTTP `206 Partial Content` byte-range streams with live inline progress, speed, and automatic device save (`cache-control: no-store`, immediate post-transfer server temp cleanup).
- **Clean Studio UI:** Auto-focused URL bar, instant paste navigation (`/download?url=...`), Light & Dark (black/white) theme toggle, and inline per-row progress controls.
- **Dual Web + Telegram Bot:** Shared `JobManager` engine supporting Telegram Bot API webhooks (49 MB auto-fit) or optional Local Bot API / GramJS MTProto for up to 2 GB uploads.
- **Built-in Security & Reliability:** Multi-layer SSRF guard (IPv4, IPv6, NAT64, CGNAT, fail-closed DNS), Durable Object sliding-window rate limiting (`EdgeGuard`), timing-safe internal secrets, and bundled `bgutil` PO token provider support.

---

## Architecture

```mermaid
flowchart LR
  User["Browser / Telegram"] --> Pages["Cloudflare Pages (React + Vite)"]
  Pages -->|"/api/probe, /api/jobs, /api/events"| Worker["Cloudflare Worker + EdgeGuard DO"]
  Worker -->|"x-internal-secret"| Backend["Railway Node.js + yt-dlp + FFmpeg + bgutil"]
  Backend -->|"HTTP 206 Range (no-store)"| User
```

| Component | Stack | Location |
|---|---|---|
| **Web Frontend** | React 19, TypeScript, Vite | [`bot/web/`](./bot/web) |
| **Edge API Gateway** | Cloudflare Workers + Durable Objects | [`bot/worker/`](./bot/worker) |
| **Downloader & Bot** | Node.js 22, `yt-dlp`, `FFmpeg`, Telegraf | [`bot/src/`](./bot/src) |
| **Test Suite** | `node --test` | [`bot/test/`](./bot/test) |

---

## Quick Start (Local Development)

Prerequisites: **Node.js >= 20**, **`yt-dlp`**, and **`ffmpeg`** available on `PATH`.

```bash
cd bot

# 1. Install dependencies
npm install
npm --prefix web install
npm --prefix worker install

# 2. Configure environment (optional for Web-only mode)
cp env.example .env

# 3. Start the Node.js API server (http://127.0.0.1:8080)
npm run dev

# 4. In another terminal, start the Web UI (http://127.0.0.1:5173)
npm run dev:web
```

### Run Tests & Checks

```bash
cd bot
npm test
npm run typecheck:worker
npm run build:web
```

---

## Deployment

See the full step-by-step deployment guide in [`bot/README.md`](./bot/README.md) covering:
- **Railway** backend (`Dockerfile` with Node 22 + `yt-dlp[default,curl-cffi]` + `FFmpeg` + `bgutil-ytdlp-pot-provider`)
- **Cloudflare Workers** (`wrangler.free.jsonc` edge proxy + `EdgeGuard` rate limiter)
- **Cloudflare Pages** (`web/dist` static SPA deployment)

---

## Contributing & Security

- Read [`CONTRIBUTING.md`](./CONTRIBUTING.md) before opening a pull request.
- Report security vulnerabilities via [`SECURITY.md`](./SECURITY.md).
- Media Licker is intended for downloading media you have the rights or permission to access.

---

## License

Licensed under the [MIT License](./LICENSE) by **zidhuxd**.
