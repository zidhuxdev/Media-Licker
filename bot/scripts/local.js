#!/usr/bin/env node
import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  canAutoOpenBrowser,
  downloadFile,
  findFreePort,
  getExtraBinaryCandidates,
  getYtdlpDownloadInfo,
  hasInstalledPackages,
  loadDotEnv,
  needsWebBuild,
  openBrowser,
  parseCliArgs,
  probeExecutable,
  runNpm,
  spawnNpm,
  waitForHttpReady,
} from "./local-lib.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const BOT_DIR = resolve(__dirname, "..");
const WEB_DIR = join(BOT_DIR, "web");
const TOOLS_DIR = join(BOT_DIR, ".tools");

function printHelp() {
  console.log(`
Media Licker — Local Runner

Usage:
  npm run local              Install missing tools/packages & start local web server
  npm run local -- --no-open Start local web server without auto-opening browser
  npm run local -- --port N  Serve on a specific port (default: 8080)
  npm run local -- --dev     Run backend + Vite hot-reload dev server in one window
  npm run setup              Install dependencies & tools only (without starting server)
`);
}

function logStep(msg) {
  console.log(`\n[media-licker] ${msg}`);
}

function logOk(msg) {
  console.log(`[media-licker] ✓ ${msg}`);
}

function logWarn(msg) {
  console.warn(`[media-licker] ! ${msg}`);
}

function resolveBinary(envVarName, binName, probeArgs = ["--version"]) {
  const configured = process.env[envVarName]?.trim();
  const candidates = [
    configured || null,
    binName,
    ...getExtraBinaryCandidates(binName, TOOLS_DIR),
  ].filter(Boolean);

  for (const candidate of candidates) {
    const res = probeExecutable(candidate, probeArgs);
    if (res.ok) return { path: candidate, version: res.version };
  }
  return null;
}

function installYtdlpFallback() {
  if (process.platform === "darwin" && probeExecutable("brew", ["--version"]).ok) {
    logStep("Trying Homebrew install for yt-dlp...");
    const res = spawnSync("brew", ["install", "yt-dlp"], { stdio: "inherit" });
    if (res.status === 0) return true;
  }
  if (process.platform === "win32" && probeExecutable("winget", ["--version"]).ok) {
    logStep("Trying winget install for yt-dlp...");
    const res = spawnSync(
      "winget",
      ["install", "--accept-package-agreements", "--accept-source-agreements", "-e", "--id", "yt-dlp.yt-dlp"],
      { stdio: "inherit" },
    );
    if (res.status === 0) return true;
  }
  if (probeExecutable("pipx", ["--version"]).ok) {
    logStep("Trying pipx install for yt-dlp...");
    const res = spawnSync("pipx", ["install", "yt-dlp"], { stdio: "inherit" });
    if (res.status === 0) return true;
  }
  if (probeExecutable("python3", ["-m", "pip", "--version"]).ok) {
    logStep("Trying pip user install for yt-dlp...");
    const res = spawnSync("python3", ["-m", "pip", "install", "--user", "-U", "yt-dlp"], {
      stdio: "inherit",
    });
    if (res.status === 0) return true;
  }
  return false;
}

async function ensureYtdlp() {
  const existing = resolveBinary("YTDLP_PATH", "yt-dlp");
  if (existing) {
    logOk(`yt-dlp ready (${existing.version || existing.path})`);
    return existing.path;
  }

  const info = getYtdlpDownloadInfo();
  const dest = join(TOOLS_DIR, info.filename);
  logStep(`yt-dlp not found — downloading ${info.assetName} to ${dest}...`);
  try {
    await downloadFile(info.url, dest);
    const check = probeExecutable(dest, ["--version"]);
    if (check.ok) {
      logOk(`yt-dlp installed (${check.version})`);
      return dest;
    }
  } catch (err) {
    logWarn(`Direct yt-dlp download failed (${err.message}). Trying package manager fallback...`);
  }

  if (installYtdlpFallback()) {
    const after = resolveBinary("YTDLP_PATH", "yt-dlp");
    if (after) {
      logOk(`yt-dlp installed (${after.version})`);
      return after.path;
    }
  }

  throw new Error(
    "Could not install yt-dlp automatically. Please install yt-dlp (https://github.com/yt-dlp/yt-dlp#installation) and re-run `npm run local`.",
  );
}

function tryInstallFfmpeg() {
  if (process.platform === "darwin" && probeExecutable("brew", ["--version"]).ok) {
    logStep("ffmpeg not found — installing via Homebrew (`brew install ffmpeg`)...");
    return spawnSync("brew", ["install", "ffmpeg"], { stdio: "inherit" }).status === 0;
  }
  if (process.platform === "win32" && probeExecutable("winget", ["--version"]).ok) {
    logStep("ffmpeg not found — installing via winget (`Gyan.FFmpeg`)...");
    return (
      spawnSync(
        "winget",
        ["install", "--accept-package-agreements", "--accept-source-agreements", "-e", "--id", "Gyan.FFmpeg"],
        { stdio: "inherit" },
      ).status === 0
    );
  }
  if (process.platform === "linux") {
    const isRoot = typeof process.getuid === "function" && process.getuid() === 0;
    const prefix = isRoot ? [] : probeExecutable("sudo", ["-n", "true"]).ok ? ["sudo", "-n"] : null;
    if (prefix) {
      const runPkg = (cmd, args) =>
        spawnSync(prefix[0] || cmd, prefix.length ? [...prefix.slice(1), cmd, ...args] : args, {
          stdio: "inherit",
        }).status === 0;

      if (probeExecutable("apt-get", ["--version"]).ok) {
        logStep("ffmpeg not found — installing via apt-get...");
        if (runPkg("apt-get", ["update"]) && runPkg("apt-get", ["install", "-y", "ffmpeg"])) return true;
      } else if (probeExecutable("dnf", ["--version"]).ok) {
        logStep("ffmpeg not found — installing via dnf...");
        if (runPkg("dnf", ["install", "-y", "ffmpeg"])) return true;
      } else if (probeExecutable("pacman", ["--version"]).ok) {
        logStep("ffmpeg not found — installing via pacman...");
        if (runPkg("pacman", ["-S", "--noconfirm", "ffmpeg"])) return true;
      }
    }
  }
  return false;
}

function ensureFfmpeg() {
  let ffmpeg = resolveBinary("FFMPEG_PATH", "ffmpeg", ["-version"]);
  let ffprobe = resolveBinary("FFPROBE_PATH", "ffprobe", ["-version"]);

  if (!ffmpeg) {
    if (tryInstallFfmpeg()) {
      ffmpeg = resolveBinary("FFMPEG_PATH", "ffmpeg", ["-version"]);
      ffprobe = resolveBinary("FFPROBE_PATH", "ffprobe", ["-version"]);
    }
  }

  if (ffmpeg) {
    logOk(`ffmpeg ready (${ffmpeg.version.split(" ").slice(0, 3).join(" ") || ffmpeg.path})`);
  } else {
    const hint =
      process.platform === "darwin"
        ? "brew install ffmpeg"
        : process.platform === "win32"
          ? "winget install Gyan.FFmpeg"
          : "sudo apt install ffmpeg";
    logWarn(
      `ffmpeg not found — MP3 extraction and MP4 merging may fail until installed (${hint}).`,
    );
  }

  return {
    ffmpegPath: ffmpeg?.path || null,
    ffprobePath: ffprobe?.path || null,
  };
}

function ensureNpmDependencies() {
  if (!hasInstalledPackages(BOT_DIR)) {
    logStep("Installing bot npm packages...");
    const res = runNpm(["install"], BOT_DIR);
    if (res.status !== 0) throw new Error("Failed to install bot npm packages.");
    logOk("Bot npm packages installed");
  } else {
    logOk("Bot npm packages already installed");
  }

  if (!hasInstalledPackages(WEB_DIR, { includeDev: true })) {
    logStep("Installing web npm packages...");
    const res = runNpm(["--prefix", "web", "install"], BOT_DIR);
    if (res.status !== 0) throw new Error("Failed to install web npm packages.");
    logOk("Web npm packages installed");
  } else {
    logOk("Web npm packages already installed");
  }
}

function ensureWebBuilt() {
  if (!needsWebBuild(WEB_DIR)) {
    logOk("Web UI already built");
    return;
  }
  logStep("Building web UI...");
  const res = runNpm(["--prefix", "web", "run", "build"], BOT_DIR);
  if (res.status !== 0) throw new Error("Failed to build the web UI.");
  logOk("Web UI built");
}

function buildChildEnv({ port, ytdlpPath, ffmpegPath, ffprobePath, serveStaticWeb }) {
  const pathParts = [TOOLS_DIR];
  for (const binPath of [ytdlpPath, ffmpegPath, ffprobePath]) {
    if (binPath && (binPath.includes("/") || binPath.includes("\\"))) {
      pathParts.push(dirname(binPath));
    }
  }
  if (process.env.PATH) pathParts.push(process.env.PATH);

  const env = {
    ...process.env,
    PATH: pathParts.join(delimiter),
    PORT: String(port),
    SERVE_STATIC_WEB: serveStaticWeb ? "true" : "false",
  };
  if (ytdlpPath && ytdlpPath !== "yt-dlp") env.YTDLP_PATH = ytdlpPath;
  if (ffmpegPath && ffmpegPath !== "ffmpeg") env.FFMPEG_PATH = ffmpegPath;
  if (ffprobePath && ffprobePath !== "ffprobe") env.FFPROBE_PATH = ffprobePath;
  return env;
}

function printBanner(url, { autoOpened }) {
  const bar = "━".repeat(56);
  console.log(`\n${bar}`);
  console.log(`  Media Licker local web server is running!`);
  console.log(`  Open in browser : ${url}`);
  console.log(`  Health check    : ${url}/health`);
  if (autoOpened) {
    console.log(`  (Opened automatically in your browser — Ctrl+C to stop)`);
  } else {
    console.log(`  (Press Ctrl+C to stop)`);
  }
  console.log(`${bar}\n`);
}

function wireShutdown(children) {
  let stopping = false;
  const stopAll = (signal) => {
    if (stopping) return;
    stopping = true;
    for (const child of children) {
      if (child && child.exitCode === null) {
        try {
          child.kill(signal);
        } catch {
          // ignore
        }
      }
    }
  };
  process.once("SIGINT", () => stopAll("SIGINT"));
  process.once("SIGTERM", () => stopAll("SIGTERM"));
}

async function main() {
  const opts = parseCliArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    return;
  }

  loadDotEnv(join(BOT_DIR, ".env"));

  ensureNpmDependencies();
  const ytdlpPath = await ensureYtdlp();
  const { ffmpegPath, ffprobePath } = ensureFfmpeg();

  if (opts.setupOnly) {
    ensureWebBuilt();
    logOk("Setup complete! Run `npm run local` to start Media Licker.");
    return;
  }

  const explicitPort = opts.port ?? (process.env.PORT ? Number(process.env.PORT) : null);
  const desiredPort = explicitPort || 8080;

  if (opts.dev) {
    const apiPort = await findFreePort(8080, { strict: false });
    const webPort = await findFreePort(explicitPort || 5173, { strict: Boolean(explicitPort) });

    logStep(`Starting backend (:${apiPort}) + Vite dev server (:${webPort})...`);
    const apiEnv = buildChildEnv({
      port: apiPort,
      ytdlpPath,
      ffmpegPath,
      ffprobePath,
      serveStaticWeb: false,
    });
    const apiChild = spawn(process.execPath, ["--watch", "src/index.js"], {
      cwd: BOT_DIR,
      env: apiEnv,
      stdio: "inherit",
    });

    const webChild = spawnNpm(
      ["--prefix", "web", "run", "dev", "--", "--port", String(webPort)],
      BOT_DIR,
      { ...process.env, VITE_DEV_PROXY: `http://127.0.0.1:${apiPort}` },
    );

    wireShutdown([apiChild, webChild]);

    const apiReady = await waitForHttpReady(`http://127.0.0.1:${apiPort}/health`, {
      isChildAlive: () => apiChild.exitCode === null,
    });
    const webReady = await waitForHttpReady(`http://127.0.0.1:${webPort}/`, {
      isChildAlive: () => webChild.exitCode === null,
    });

    const appUrl = `http://localhost:${webPort}`;
    if (apiReady && webReady) {
      const shouldOpen = !opts.noOpen && canAutoOpenBrowser();
      const opened = shouldOpen ? openBrowser(appUrl) : false;
      printBanner(appUrl, { autoOpened: opened });
    }

    await new Promise((resolveExit) => {
      let remaining = 2;
      const onExit = (code) => {
        remaining -= 1;
        if (apiChild.exitCode === null) apiChild.kill("SIGTERM");
        if (webChild.exitCode === null) webChild.kill("SIGTERM");
        if (remaining === 0) resolveExit(code);
      };
      apiChild.once("exit", onExit);
      webChild.once("exit", onExit);
    });
    return;
  }

  ensureWebBuilt();

  const port = await findFreePort(desiredPort, { strict: Boolean(explicitPort) });
  if (port !== desiredPort) {
    logWarn(`Port ${desiredPort} is busy — using port ${port} instead.`);
  }

  logStep(`Starting Media Licker web server on http://localhost:${port}...`);
  const env = buildChildEnv({
    port,
    ytdlpPath,
    ffmpegPath,
    ffprobePath,
    serveStaticWeb: true,
  });

  const child = spawn(process.execPath, ["src/index.js"], {
    cwd: BOT_DIR,
    env,
    stdio: "inherit",
  });
  wireShutdown([child]);

  const ready = await waitForHttpReady(`http://127.0.0.1:${port}/health`, {
    isChildAlive: () => child.exitCode === null,
  });

  if (ready) {
    const appUrl = `http://localhost:${port}`;
    const shouldOpen = !opts.noOpen && canAutoOpenBrowser();
    const opened = shouldOpen ? openBrowser(appUrl) : false;
    printBanner(appUrl, { autoOpened: opened });
  }

  const exitCode = await new Promise((resolveExit) => {
    child.once("exit", (code) => resolveExit(code ?? 0));
  });
  process.exit(exitCode);
}

main().catch((err) => {
  console.error(`\n[media-licker] Error: ${err?.message || err}`);
  process.exit(1);
});
