# Media Licker setup guide

Paste a link, pick a quality, save it. This folder has everything: the website (`web/`), the Cloudflare API (`worker/`) and the downloader with the optional Telegram bot (`src/`).

- [Run it on your computer](#run-it-on-your-computer)
- [Put it online](#put-it-online)
- [Telegram bot (optional)](#telegram-bot-optional)

---

## Run it on your computer

Only **[Node.js 20+](https://nodejs.org)** and **Git** are required. Clone the repo, enter `bot`, and run `npm run local`:

```bash
git clone https://github.com/zidhuxdev/Media-Licker.git
cd Media-Licker/bot
npm run local
```

`npm run local` automatically:
1. Installs any missing npm packages in `bot/` and `bot/web/`.
2. Installs **`yt-dlp`** (and **`ffmpeg`** when missing via Homebrew/winget/system package manager) if not already installed.
3. Builds the web app if needed, starts the web server in the same terminal window at **http://localhost:8080**, and automatically opens it in your browser.

Optional flags (run inside `bot/`):

- `npm run local -- --no-open` — start the server and show the URL in the terminal without opening a browser window.
- `npm run local -- --port 3000` — run on a custom port.
- `npm run local -- --dev` — run backend watch mode + Vite dev server together in one window and open `http://localhost:5173`.
- `npm run setup` — install packages, `yt-dlp`, `ffmpeg`, and build the web app without starting the server.

---

## Put it online

You need free accounts on **[Cloudflare](https://dash.cloudflare.com/sign-up)** and **[Railway](https://railway.com)**. Railway runs the downloader, Cloudflare runs the website and the API in front of it.

### 1. Log in and make a secret

```bash
npm --prefix worker install
npx wrangler login
openssl rand -hex 32
```

Copy the long random text from the last command. This is your **secret**; you'll paste it in two places.

### 2. Put the downloader on Railway

1. In Railway, click **New Project → Deploy from GitHub repo**, pick your copy of this repo and set the root directory to `bot`. Railway finds the `Dockerfile` by itself.
2. In the service's **Variables** tab, add:

   | Name | Value |
   |---|---|
   | `INTERNAL_API_SECRET` | your secret |
   | `REQUIRE_INTERNAL_SECRET` | `true` |

3. In **Settings → Networking**, click **Generate Domain**. Copy the address, for example `https://media-licker-server.up.railway.app`.

### 3. Put the API on Cloudflare

```bash
npx wrangler r2 bucket create media-licker-files
npx wrangler secret put BACKEND_ORIGIN --config wrangler.free.jsonc        # paste your Railway address
npx wrangler secret put INTERNAL_API_SECRET --config wrangler.free.jsonc   # paste your secret
npm run deploy:worker:free
```

The last command prints your API address, for example `https://media-licker-api.<you>.workers.dev`. Check it works:

```bash
curl https://media-licker-api.<you>.workers.dev/api/health
```

### 4. Put the website on Cloudflare

```bash
VITE_API_BASE=https://media-licker-api.<you>.workers.dev npm run deploy:web
```

Your site is live at `https://media-licker.pages.dev` (the name may differ if it's taken). 🎉

<details>
<summary><b>Extras</b>: custom domain, locking down the API, cookies, auto-cleanup</summary>

- **Custom domain:** in the Cloudflare dashboard open **Workers & Pages → media-licker → Custom domains**.
- **Only let your site use the API:** `npx wrangler secret put CORS_ORIGINS --config wrangler.free.jsonc` and enter your site address.
- **Instagram, or "HTTP Error 429":** Instagram blocks server addresses unless you're logged in. Log in to Instagram (and YouTube) in your browser with a spare account, export one `cookies.txt` for both sites, run `base64 -i cookies.txt | tr -d '\n'`, and save the result as the `COOKIES_B64` variable on Railway. Still blocked? Set `PROXY_URL` to a residential proxy.
- **Delete temporary files after a day:** `npx wrangler r2 bucket lifecycle add media-licker-files expire-24h "jobs/" --expire-days 1`
- **Workers Paid plan:** you can skip Railway and run the downloader in Cloudflare Containers with `npm run deploy:worker` (needs Docker running). Set the secrets with `npx wrangler secret put` and no `--config` flag.

All settings are listed with comments in [`env.example`](./env.example).

</details>

---

## Telegram bot (optional)

1. Make a bot with [@BotFather](https://t.me/BotFather) and copy its token.
2. Make a second secret with `openssl rand -hex 32`.
3. Add these variables on Railway (use your API address from step 3):

   | Name | Value |
   |---|---|
   | `BOT_TOKEN` | the token from BotFather |
   | `TELEGRAM_WEBHOOK_SECRET` | the second secret |
   | `WEBHOOK_URL` | `https://media-licker-api.<you>.workers.dev` |
   | `PUBLIC_BASE_URL` | `https://media-licker-api.<you>.workers.dev` |
   | `R2_UPLOAD_ENDPOINT` | `https://media-licker-api.<you>.workers.dev/api/internal/r2-upload` |

4. Give the API the same webhook secret, then redeploy it:

   ```bash
   npx wrangler secret put TELEGRAM_WEBHOOK_SECRET --config wrangler.free.jsonc
   npm run deploy:worker:free
   ```

The bot connects itself when Railway restarts. Running locally instead? Put `BOT_TOKEN` in a `.env` file (copy `env.example`) and run `npm run dev`.

| Command | What it does |
|---|---|
| `/start` | Welcome message and keyboard |
| `/help` | How to use it |
| `/audio <url>` | Get the audio as an MP3 |
| `/queue` | Show running and waiting downloads |
| `/cancel` | Stop downloads and clear the queue |
| `/id` | Show your Telegram user ID |

Files up to 49 MB arrive in the chat. Bigger files come as a download button.

---

## For contributors

```bash
npm test                 # unit and integration tests
npm run build:web        # build the website
npm run typecheck:worker # type-check the Cloudflare API
```

Read [`CONTRIBUTING.md`](../CONTRIBUTING.md) before opening a pull request.
