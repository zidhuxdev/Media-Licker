# Media Licker

Dual-interface (**Web UI + Telegram Bot**) media downloader powered by **yt-dlp**, **ffmpeg**, and **Cloudflare** (**Pages + Workers + Containers + Durable Objects + R2**).

Paste almost any link → inspect formats & estimated sizes → pick quality → download fast.

---

## Architecture (Inspired by MeTube, Built for Cloudflare)

| Layer | Technology | Role |
|---|---|---|
| **Web Frontend** | React 19 + TypeScript + Vite (`web/`) | Mobile-first dark studio UI hosted on **Cloudflare Pages** with live SSE progress, speed, ETA, and one-click download |
| **Edge API & Bot Gateway** | Cloudflare Workers + Durable Objects (`worker/`) | Sliding-window rate limiting (`EdgeGuard` SQLite DO), edge SSRF validation, Telegram webhook verification (`timingSafeEqual`), R2 streaming |
| **Downloader Runtime** | Node.js 22 + `yt-dlp` + `ffmpeg` (`src/`, `Dockerfile`) | Hosted on **Cloudflare Containers** (`MediaContainer` DO). Runs MeTube-inspired `format-catalog`, `dl-formats`, `url-guard`, `job-manager`, and size-fitting `ffmpeg` pipeline |
| **Large File Storage** | Cloudflare R2 (`MEDIA_BUCKET`) | Streams finished files from Container to R2 without buffering in Worker memory; serves HTTP `Range` downloads and >50 MB Telegram links |

---

## Project Structure

```text
bot/
├── Dockerfile                # Node 22 + Python3 + ffmpeg + yt-dlp + bgutil-ytdlp-pot-provider
├── wrangler.jsonc            # Worker + Container DO + EdgeGuard DO + R2 configuration
├── package.json              # Root scripts (start, dev, test, build:web, deploy:worker, deploy:web)
├── env.example               # Sanitized environment variable template
├── src/
│   ├── index.js              # HTTP API + optional Telegram bot bootstrap + cookies setup
│   ├── config.js             # Validated config loader
│   ├── format-catalog.js     # Single source of truth for types, codecs, formats, qualities
│   ├── dl-formats.js         # Maps catalog selections to yt-dlp selectors & postprocessors
│   ├── url-guard.js          # Multi-layer SSRF guard (IPv4/IPv6/NAT64/mapped + DNS fail-closed)
│   ├── rate-limit.js         # Bounded sliding-window rate limiter
│   ├── ytdlp.js              # Process-group spawn + structured stdout/stderr progress parser
│   ├── ffmpeg.js             # Abortable remux, H.264/yuv420p compat, duration-aware 49 MB fit
│   ├── downloader.js         # Probe + download orchestration + filename sanitization
│   ├── job-manager.js        # MeTube-inspired queue, concurrency control, SSE emitter, TTL GC
│   ├── r2-bridge.js          # Streams finished files to Worker R2 upload endpoint
│   ├── api-routes.js         # Shared REST + SSE + Range file streaming router
│   ├── server.js             # HTTP server + static SPA fallback for local/Docker standalone
│   ├── bot.js                # Telegram bot wired directly onto JobManager + FormatCatalog + R2
│   ├── emoji.js              # Telegram custom emoji markup helpers
│   ├── gramjs-uploader.js    # Optional MTProto 2 GB Telegram uploader
│   └── logger.js             # Structured JSON logging
├── worker/
│   ├── package.json
│   ├── tsconfig.json
│   └── src/
│       ├── index.ts          # Worker edge gateway (CORS, rate limit, SSRF, R2, /api/telegram)
│       ├── container-do.ts   # Container-enabled Durable Object (ctx.container lifecycle)
│       ├── edge-guard-do.ts  # SQLite-backed Durable Object rate limiter
│       ├── url-guard.ts      # Edge SSRF validation
│       └── secrets.d.ts      # Runtime secret declarations
├── web/
│   ├── package.json
│   ├── index.html
│   ├── vite.config.ts
│   └── src/
│       ├── App.tsx           # Media Licker Web UI
│       ├── api.ts            # Typed API + SSE client
│       ├── types.ts          # Shared frontend interfaces
│       └── styles.css        # Studio UI styles
└── test/                     # Automated unit & integration tests
```

---

## Local Development

Requires **Node.js >= 20**, **`yt-dlp`**, and **`ffmpeg`** on `PATH`.

```bash
# 1. Install dependencies
npm install
npm --prefix web install
npm --prefix worker install

# 2. Configure optional Telegram bot / cookies
cp env.example .env

# 3. Start backend API + Telegram bot (port 8080)
npm run dev

# 4. In another terminal, start the Media Licker Web UI (port 5173, proxies /api -> 8080)
npm run dev:web
```

### Run Automated Tests & Checks

```bash
npm test
npm run build:web
npm run typecheck:worker
```

---

## Full Cloudflare Deployment Guide

### Prerequisites

1. A Cloudflare account with **Workers Paid** plan (required for **Cloudflare Containers** & Durable Objects).
2. **Docker** running locally (`docker info` succeeds) so `wrangler deploy` can build and push the container image.
3. Authenticated Wrangler CLI (`npx wrangler login`).

### Step 1: Create the R2 Bucket & Auto-Expiry Rule

```bash
npx wrangler r2 bucket create media-licker-files

# Optional: auto-delete temporary downloaded files after 1 day
npx wrangler r2 bucket lifecycle add media-licker-files expire-24h "jobs/" --expire-days 1
```

### Step 2: Configure Worker Secrets

Generate two strong random secrets (for internal Container→R2 streaming and Telegram webhook verification):

```bash
openssl rand -hex 32   # use as INTERNAL_API_SECRET
openssl rand -hex 32   # use as TELEGRAM_WEBHOOK_SECRET
```

Set secrets on the Worker:

```bash
npx wrangler secret put INTERNAL_API_SECRET
npx wrangler secret put BOT_TOKEN
npx wrangler secret put TELEGRAM_WEBHOOK_SECRET

# Public URL of your Worker (e.g. https://media-licker-api.<your-subdomain>.workers.dev)
npx wrangler secret put PUBLIC_BASE_URL
npx wrangler secret put R2_UPLOAD_ENDPOINT   # https://media-licker-api.<your-subdomain>.workers.dev/api/internal/r2-upload
npx wrangler secret put WEBHOOK_URL          # https://media-licker-api.<your-subdomain>.workers.dev

# Optional: restrict Telegram bot to specific user IDs (comma-separated)
npx wrangler secret put ALLOWED_USER_IDS

# Optional: base64-encoded Netscape cookies.txt for Instagram / age-gated YouTube
# base64 -i cookies.txt | tr -d '\n'
npx wrangler secret put COOKIES_B64
```

### Step 3: Deploy the Worker

Choose the mode matching your Cloudflare plan:

- **Option A — Workers Paid + Cloudflare Containers** (requires Docker running locally):
  ```bash
  npm run deploy:worker
  ```
- **Option B — Railway (Server) + Cloudflare Workers Free + Pages + R2** (recommended if on Workers Free / no local Docker):
  1. Deploy this `bot/` directory to **Railway** (picks up `Dockerfile` + `railway.toml` automatically, or run `railway login && railway init && railway up`).
  2. Set Railway variables:
     - `BOT_TOKEN=<your-bot-token>`
     - `TELEGRAM_WEBHOOK_SECRET=<random-32-byte-hex>`
     - `INTERNAL_API_SECRET=<random-32-byte-hex>`
     - `REQUIRE_INTERNAL_SECRET=true`
     - `PUBLIC_BASE_URL=https://media-licker-api.<your-subdomain>.workers.dev`
     - `R2_UPLOAD_ENDPOINT=https://media-licker-api.<your-subdomain>.workers.dev/api/internal/r2-upload`
     - `WEBHOOK_URL=https://media-licker-api.<your-subdomain>.workers.dev`
  3. Generate a public domain in Railway (e.g. `https://media-licker-server.up.railway.app`), then wire the Cloudflare Worker to it:
     ```bash
     npx wrangler secret put BACKEND_ORIGIN --config wrangler.free.jsonc          # https://media-licker-server.up.railway.app
     npx wrangler secret put INTERNAL_API_SECRET --config wrangler.free.jsonc     # same secret as Railway
     npx wrangler secret put TELEGRAM_WEBHOOK_SECRET --config wrangler.free.jsonc # same secret as Railway
     npm run deploy:worker:free
     ```

Verify the edge & container health check:

```bash
curl https://media-licker-api.<your-subdomain>.workers.dev/api/health
```

### Step 4: Deploy the Media Licker Frontend to Cloudflare Pages

Build the React app pointed at your deployed Worker API and deploy to Pages:

```bash
VITE_API_BASE=https://media-licker-api.<your-subdomain>.workers.dev npm run build:web
npx wrangler pages deploy web/dist --project-name media-licker
```

Lock down CORS on the Worker to your Pages domain (optional, recommended):

```bash
npx wrangler secret put CORS_ORIGINS   # e.g. https://media-licker.pages.dev
```

### Step 5: Verify Telegram Webhook

When the container boots with `BOT_TOKEN`, `WEBHOOK_URL`, and `TELEGRAM_WEBHOOK_SECRET`, it automatically calls `setWebhook` on `https://<WEBHOOK_URL>/telegram` with `secret_token`. You can also verify or set it manually:

```bash
curl "https://api.telegram.org/bot<BOT_TOKEN>/getWebhookInfo"
```

---

## Telegram Bot Commands

| Command | Action |
|---|---|
| `/start` | Welcome card & persistent reply keyboard |
| `/help` | Quick usage guide |
| `/audio <url>` | Instant MP3 extraction with embedded cover & tags |
| `/queue` | Show active & queued downloads |
| `/cancel` | Abort active downloads and clear queue |
| `/id` | Print your Telegram numeric user ID |

Files `<= 49 MB` are sent directly in Telegram chat. Files larger than `49 MB` (when `PUBLIC_BASE_URL` + R2 are configured) are stored in Cloudflare R2 and delivered with an instant download button (or sent inline up to 2 GB if `TELEGRAM_API_ROOT` / MTProto is configured).
