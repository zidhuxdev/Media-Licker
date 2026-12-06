#!/usr/bin/env node
import { spawn } from "node:child_process";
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
  runCmdAsync,
  runNpmAsync,
  spawnNpm,
  waitForHttpReady,
} from "./local-lib.js";
import {
  createStepSpinner,
  logStepOk,
  logStepWarn,
  printHeader,
  printServerBanner,
} from "./term-ui.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const BOT_DIR = resolve(__dirname, "..");
const WEB_DIR = join(BOT_DIR, "web");
const TOOLS_DIR = join(BOT_DIR, ".tools");

function printHelp() {
  printHeader();
  console.log(`
  Usage:
    npm run local                Install missing tools/packages & start local web server
    npm run local -- --no-open   Start server without auto-opening browser
    npm run local -- --port N    Serve on a specific port (default: 8080)
    npm run local -- --dev       Run backend + Vite hot-reload dev server in one window
    npm run local -- --verbose   Show full npm/build/server logs
    npm run setup                Install dependencies & tools only (without starting server)
`);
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

async function runWithSpinner(label, doneLabel, fn) {
  const spinner = createStepSpinner(label);
  try {
    const res = await fn();
    spinner.succeed(doneLabel);
    return res;
  } catch (err) {
    spinner.fail(`${label} failed`);
    throw err;
  }
}

async function installYtdlpFallback(verbose) {
  if (process.platform === "darwin" && probeExecutable("brew", ["--version"]).ok) {
    const res = await runCmdAsync("brew", ["install", "--quiet", "yt-dlp"], { verbose });
    if (res.status === 0) return true;
  }
  if (process.platform === "win32" && probeExecutable("winget", ["--version"]).ok) {
    const res = await runCmdAsync(
      "winget",
      ["install", "--silent", "--accept-package-agreements", "--accept-source-agreements", "-e", "--id", "yt-dlp.yt-dlp"],
      { verbose },
    );
    if (res.status === 0) return true;
  }
  if (probeExecutable("pipx", ["--version"]).ok) {
    const res = await runCmdAsync("pipx", ["install", "yt-dlp"], { verbose });
    if (res.status === 0) return true;
  }
  if (probeExecutable("python3", ["-m", "pip", "--version"]).ok) {
    const res = await runCmdAsync("python3", ["-m", "pip", "install", "--quiet", "--user", "-U", "yt-dlp"], {
      verbose,
    });
    if (res.status === 0) return true;
  }
  return false;
}

async function ensureYtdlp(verbose) {
  const existing = resolveBinary("YTDLP_PATH", "yt-dlp");
  if (existing) {
    logStepOk(`yt-dlp ready (${existing.version || existing.path})`);
    return existing.path;
  }

  const info = getYtdlpDownloadInfo();
  const dest = join(TOOLS_DIR, info.filename);
  const spinner = createStepSpinner(`Installing yt-dlp (${info.assetName})...`);
  try {
    await downloadFile(info.url, dest);
    const check = probeExecutable(dest, ["--version"]);
    if (check.ok) {
      spinner.succeed(`yt-dlp installed (${check.version})`);
      return dest;
    }
  } catch (err) {
    if (verbose) logStepWarn(`Direct yt-dlp download failed (${err.message})`);
  }

  if (await installYtdlpFallback(verbose)) {
    const after = resolveBinary("YTDLP_PATH", "yt-dlp");
    if (after) {
      spinner.succeed(`yt-dlp installed (${after.version})`);
      return after.path;
    }
  }

  spinner.fail("Could not install yt-dlp");
  throw new Error(
    "Could not install yt-dlp automatically. Please install yt-dlp (https://github.com/yt-dlp/yt-dlp#installation) and re-run `npm run local`.",
  );
}

async function tryInstallFfmpeg(verbose) {
  if (process.platform === "darwin" && probeExecutable("brew", ["--version"]).ok) {
    const res = await runCmdAsync("brew", ["install", "--quiet", "ffmpeg"], { verbose });
    return res.status === 0;
  }
  if (process.platform === "win32" && probeExecutable("winget", ["--version"]).ok) {
    const res = await runCmdAsync(
      "winget",
      ["install", "--silent", "--accept-package-agreements", "--accept-source-agreements", "-e", "--id", "Gyan.FFmpeg"],
      { verbose },
    );
    return res.status === 0;
  }
  if (process.platform === "linux") {
    const isRoot = typeof process.getuid === "function" && process.getuid() === 0;
    const prefix = isRoot ? [] : probeExecutable("sudo", ["-n", "true"]).ok ? ["sudo", "-n"] : null;
    if (prefix) {
      const runPkg = async (cmd, args) => {
        const bin = prefix[0] || cmd;
        const full = prefix.length ? [...prefix.slice(1), cmd, ...args] : args;
        return (await runCmdAsync(bin, full, { verbose })).status === 0;
      };

      if (probeExecutable("apt-get", ["--version"]).ok) {
        if ((await runPkg("apt-get", ["update", "-qq"])) && (await runPkg("apt-get", ["install", "-y", "-qq", "ffmpeg"]))) {
          return true;
        }
      } else if (probeExecutable("dnf", ["--version"]).ok) {
        if (await runPkg("dnf", ["install", "-y", "-q", "ffmpeg"])) return true;
      } else if (probeExecutable("pacman", ["--version"]).ok) {
        if (await runPkg("pacman", ["-S", "--noconfirm", "ffmpeg"])) return true;
      }
    }
  }
  return false;
}

async function ensureFfmpeg(verbose) {
  let ffmpeg = resolveBinary("FFMPEG_PATH", "ffmpeg", ["-version"]);
  let ffprobe = resolveBinary("FFPROBE_PATH", "ffprobe", ["-version"]);

  if (!ffmpeg) {
    const spinner = createStepSpinner("Installing ffmpeg...");
    const installed = await tryInstallFfmpeg(verbose);
    if (installed) {
      ffmpeg = resolveBinary("FFMPEG_PATH", "ffmpeg", ["-version"]);
      ffprobe = resolveBinary("FFPROBE_PATH", "ffprobe", ["-version"]);
    }
    if (ffmpeg) {
      spinner.succeed(`ffmpeg installed (${ffmpeg.version.split(" ").slice(0, 3).join(" ") || ffmpeg.path})`);
    } else {
      const hint =
        process.platform === "darwin"
          ? "brew install ffmpeg"
          : process.platform === "win32"
            ? "winget install Gyan.FFmpeg"
            : "sudo apt install ffmpeg";
      spinner.warn(`ffmpeg not found — MP3/MP4 merging needs it (${hint})`);
    }
  } else {
    logStepOk(`ffmpeg ready (${ffmpeg.version.split(" ").slice(0, 3).join(" ") || ffmpeg.path})`);
  }

  return {
    ffmpegPath: ffmpeg?.path || null,
    ffprobePath: ffprobe?.path || null,
  };
}

async function ensureNpmDependencies(verbose) {
  const npmFlags = verbose ? ["install"] : ["install", "--no-audit", "--no-fund", "--loglevel=error"];

  if (!hasInstalledPackages(BOT_DIR)) {
    await runWithSpinner("Installing bot packages...", "Bot packages installed", async () => {
      const res = await runNpmAsync(npmFlags, BOT_DIR, { verbose });
      if (res.status !== 0) {
        throw new Error(res.output || "Failed to install bot npm packages.");
      }
    });
  } else {
    logStepOk("Bot packages ready");
  }

  if (!hasInstalledPackages(WEB_DIR, { includeDev: true })) {
    const webFlags = verbose
      ? ["--prefix", "web", "install"]
      : ["--prefix", "web", "install", "--no-audit", "--no-fund", "--loglevel=error"];
    await runWithSpinner("Installing web packages...", "Web packages installed", async () => {
      const res = await runNpmAsync(webFlags, BOT_DIR, { verbose });
      if (res.status !== 0) {
        throw new Error(res.output || "Failed to install web npm packages.");
      }
    });
  } else {
    logStepOk("Web packages ready");
  }
}

async function ensureWebBuilt(verbose) {
  if (!needsWebBuild(WEB_DIR)) {
    logStepOk("Web UI ready");
    return;
  }
  await runWithSpinner("Building web UI...", "Web UI built", async () => {
    const args = verbose
      ? ["--prefix", "web", "run", "build"]
      : ["--silent", "--prefix", "web", "run", "build"];
    const res = await runNpmAsync(args, BOT_DIR, { verbose });
    if (res.status !== 0) {
      throw new Error(res.output || "Failed to build the web UI.");
    }
  });
}

function buildChildEnv({ port, ytdlpPath, ffmpegPath, ffprobePath, serveStaticWeb, verbose }) {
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
    LOG_LEVEL: process.env.LOG_LEVEL || (verbose ? "info" : "warn"),
  };
  if (ytdlpPath && ytdlpPath !== "yt-dlp") env.YTDLP_PATH = ytdlpPath;
  if (ffmpegPath && ffmpegPath !== "ffmpeg") env.FFMPEG_PATH = ffmpegPath;
  if (ffprobePath && ffprobePath !== "ffprobe") env.FFPROBE_PATH = ffprobePath;
  return env;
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

  printHeader();
  loadDotEnv(join(BOT_DIR, ".env"));

  await ensureNpmDependencies(opts.verbose);
  const ytdlpPath = await ensureYtdlp(opts.verbose);
  const { ffmpegPath, ffprobePath } = await ensureFfmpeg(opts.verbose);

  if (opts.setupOnly) {
    await ensureWebBuilt(opts.verbose);
    logStepOk("Setup complete! Run `npm run local` to start Media Licker.");
    return;
  }

  const explicitPort = opts.port ?? (process.env.PORT ? Number(process.env.PORT) : null);
  const desiredPort = explicitPort || 8080;
  const telegramEnabled = Boolean(process.env.BOT_TOKEN?.trim());

  if (opts.dev) {
    const apiPort = await findFreePort(8080, { strict: false });
    const webPort = await findFreePort(explicitPort || 5173, { strict: Boolean(explicitPort) });

    const spinner = createStepSpinner(`Starting dev server (:${webPort})...`);
    const apiEnv = buildChildEnv({
      port: apiPort,
      ytdlpPath,
      ffmpegPath,
      ffprobePath,
      serveStaticWeb: false,
      verbose: opts.verbose,
    });
    const apiChild = spawn(process.execPath, ["--watch", "src/index.js"], {
      cwd: BOT_DIR,
      env: apiEnv,
      stdio: opts.verbose ? "inherit" : ["ignore", "ignore", "inherit"],
    });

    const webChild = spawnNpm(
      ["--silent", "--prefix", "web", "run", "dev", "--", "--port", String(webPort)],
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
      spinner.succeed("Dev server ready");
      const shouldOpen = !opts.noOpen && canAutoOpenBrowser();
      const opened = shouldOpen ? openBrowser(appUrl) : false;
      printServerBanner({ url: appUrl, autoOpened: opened, telegramEnabled });
    } else {
      spinner.fail("Dev server failed to start");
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

  await ensureWebBuilt(opts.verbose);

  const port = await findFreePort(desiredPort, { strict: Boolean(explicitPort) });
  if (port !== desiredPort) {
    logStepWarn(`Port ${desiredPort} is busy — using port ${port} instead`);
  }

  const spinner = createStepSpinner(`Starting web server on http://localhost:${port}...`);
  const env = buildChildEnv({
    port,
    ytdlpPath,
    ffmpegPath,
    ffprobePath,
    serveStaticWeb: true,
    verbose: opts.verbose,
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
    spinner.succeed(`Web server listening on port ${port}`);
    const appUrl = `http://localhost:${port}`;
    const shouldOpen = !opts.noOpen && canAutoOpenBrowser();
    const opened = shouldOpen ? openBrowser(appUrl) : false;
    printServerBanner({ url: appUrl, autoOpened: opened, telegramEnabled });
  } else {
    spinner.fail("Web server failed to start");
  }

  const exitCode = await new Promise((resolveExit) => {
    child.once("exit", (code) => resolveExit(code ?? 0));
  });
  process.exit(exitCode);
}

main().catch((err) => {
  console.error(`\n  [media-licker] Error: ${err?.message || err}`);
  process.exit(1);
});
