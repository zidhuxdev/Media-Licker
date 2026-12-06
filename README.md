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
- **Resumable Parallel Downloads:** The finished file comes down over 4 parallel HTTP `206` byte-range connections (measured fastest for this setup: 12.5 MB/s vs 8.4 MB/s single). Each piece is checked, retried with backoff, resumed from its last byte, and cut and retried if it stalls, with live progress, speed, and automatic device save (`cache-control: no-store`, immediate post-transfer server temp cleanup).
- **Clean Studio UI:** One link box, paste-to-open `/lick/{id}` pages that hide the link and expire after 10 minutes, a dark glass design that works on phones, and inline per-row progress controls.
- **Dual Web + Telegram Bot:** Shared `JobManager` engine supporting Telegram Bot API webhooks (49 MB auto-fit) or optional Local Bot API / GramJS MTProto for up to 2 GB uploads.
- **Built-in Security & Reliability:** Multi-layer SSRF guard (IPv4, IPv6, NAT64, CGNAT, fail-closed DNS), Durable Object sliding-window rate limiting (`EdgeGuard`), timing-safe internal secrets, and bundled `bgutil` PO token provider support.

---

## Run it on your computer

All you need is **[Node.js 20+](https://nodejs.org)** and **Git**. Clone the repo, enter `bot`, and run one command:

```bash
git clone https://github.com/zidhuxdev/Media-Licker.git
cd Media-Licker/bot
npm run local
```

`npm run local` takes care of everything automatically:
- Installs all Node.js packages for the server and web app (if not already installed).
- Downloads and installs **`yt-dlp`** (and installs **`ffmpeg`** if missing and supported on your system) if not already installed.
- Builds the web UI and starts your local web server in the same terminal window at **http://localhost:8080**, then opens it automatically in your browser.

<details>
<summary><b>Useful options</b>: keep in terminal without auto-opening, custom port, or hot-reload dev mode</summary>

- **Print the URL without opening a browser window:** `npm run local -- --no-open`
- **Use a custom port:** `npm run local -- --port 3000`
- **Frontend + backend live-reload dev mode** (runs both in one window and opens `http://localhost:5173`): `npm run local -- --dev`
- **Install dependencies & tools only** (without starting the server): `npm run setup`

</details>

> The Telegram bot is optional. To turn it on, copy `env.example` to `.env`, put your bot token from [@BotFather](https://t.me/BotFather) in `BOT_TOKEN`, and run `npm run local`.

---

## Put it online

Follow the short [deployment guide](./bot/README.md#put-it-online): the downloader runs on **Railway**, and the website and API run on **Cloudflare** (free plan works).

---

## Contributing & Security

- Read [`CONTRIBUTING.md`](./CONTRIBUTING.md) before opening a pull request.
- Report security vulnerabilities via [`SECURITY.md`](./SECURITY.md).
- Media Licker is intended for downloading media you have the rights or permission to access.

---

## License

Licensed under the [MIT License](./LICENSE) by **zidhuxd**.
