import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  createWriteStream,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
} from "node:fs";
import net from "node:net";
import { join, resolve } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

const YTDLP_RELEASE_BASE = "https://github.com/yt-dlp/yt-dlp/releases/latest/download";

/** Parse CLI flags supported by `npm run local`. */
export function parseCliArgs(argv) {
  const opts = {
    setupOnly: false,
    noOpen: false,
    dev: false,
    verbose: false,
    help: false,
    port: null,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--setup-only") opts.setupOnly = true;
    else if (arg === "--no-open") opts.noOpen = true;
    else if (arg === "--dev") opts.dev = true;
    else if (arg === "--verbose" || arg === "-v") opts.verbose = true;
    else if (arg === "--help" || arg === "-h") opts.help = true;
    else if (arg.startsWith("--port=")) {
      const n = Number(arg.slice("--port=".length));
      if (Number.isInteger(n) && n > 0 && n <= 65535) opts.port = n;
    } else if (arg === "--port" && i + 1 < argv.length) {
      const n = Number(argv[++i]);
      if (Number.isInteger(n) && n > 0 && n <= 65535) opts.port = n;
    }
  }
  return opts;
}

/** Parse `.env` file contents into a plain key/value object. */
export function parseEnvContent(content) {
  const result = {};
  for (const rawLine of String(content || "").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).replace(/^export\s+/i, "").trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    let val = line.slice(eq + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    result[key] = val;
  }
  return result;
}

/** Load `.env` into targetEnv without overwriting variables already set. */
export function loadDotEnv(envPath, targetEnv = process.env) {
  if (!existsSync(envPath)) return false;
  const parsed = parseEnvContent(readFileSync(envPath, "utf8"));
  for (const [k, v] of Object.entries(parsed)) {
    if (targetEnv[k] === undefined) {
      targetEnv[k] = v;
    }
  }
  return true;
}

/** Return true when all required dependencies in package.json exist in node_modules. */
export function hasInstalledPackages(pkgDir, { includeDev = false } = {}) {
  const pkgPath = join(pkgDir, "package.json");
  if (!existsSync(pkgPath) || !existsSync(join(pkgDir, "node_modules"))) return false;
  const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
  const deps = {
    ...(pkg.dependencies || {}),
    ...(includeDev ? pkg.devDependencies || {} : {}),
  };
  for (const name of Object.keys(deps)) {
    const depPkg = join(pkgDir, "node_modules", ...name.split("/"), "package.json");
    if (!existsSync(depPkg)) return false;
  }
  return true;
}

function newestMtimeMs(targetPath) {
  if (!existsSync(targetPath)) return 0;
  const s = statSync(targetPath);
  if (!s.isDirectory()) return s.mtimeMs;
  let newest = 0;
  for (const entry of readdirSync(targetPath, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === "dist" || entry.name === "dist-ssr") {
      continue;
    }
    const childMtime = newestMtimeMs(join(targetPath, entry.name));
    if (childMtime > newest) newest = childMtime;
  }
  return newest;
}

/** Return true when `web/dist` is missing or older than the web source files. */
export function needsWebBuild(webDir) {
  const distIndex = join(webDir, "dist", "index.html");
  const distAssets = join(webDir, "dist", "assets");
  if (!existsSync(distIndex) || !existsSync(distAssets)) return true;

  const builtAt = statSync(distIndex).mtimeMs;
  const watchTargets = ["src", "public", "scripts", "index.html", "package.json", "vite.config.ts"];
  for (const rel of watchTargets) {
    if (newestMtimeMs(join(webDir, rel)) > builtAt) return true;
  }
  return false;
}

/** Return the official yt-dlp standalone release asset metadata for this OS/arch. */
export function getYtdlpDownloadInfo(platform = process.platform, arch = process.arch) {
  if (platform === "win32") {
    return {
      assetName: "yt-dlp.exe",
      filename: "yt-dlp.exe",
      url: `${YTDLP_RELEASE_BASE}/yt-dlp.exe`,
    };
  }
  if (platform === "darwin") {
    return {
      assetName: "yt-dlp_macos",
      filename: "yt-dlp",
      url: `${YTDLP_RELEASE_BASE}/yt-dlp_macos`,
    };
  }
  if (platform === "linux") {
    const assetName =
      arch === "arm64" ? "yt-dlp_linux_aarch64" : arch === "x64" ? "yt-dlp_linux" : "yt-dlp";
    return {
      assetName,
      filename: "yt-dlp",
      url: `${YTDLP_RELEASE_BASE}/${assetName}`,
    };
  }
  return {
    assetName: "yt-dlp",
    filename: "yt-dlp",
    url: `${YTDLP_RELEASE_BASE}/yt-dlp`,
  };
}

/** Test whether an executable runs cleanly and return its first output line. */
export function probeExecutable(bin, args = ["--version"], env = process.env) {
  if (!bin) return { ok: false, version: "" };
  try {
    const res = spawnSync(bin, args, {
      encoding: "utf8",
      env,
      timeout: 10_000,
      stdio: ["ignore", "pipe", "pipe"],
    });
    if (res.status === 0) {
      const firstLine = String(res.stdout || res.stderr || "").trim().split(/\r?\n/)[0] || "";
      return { ok: true, version: firstLine };
    }
  } catch {
    // binary unavailable or failed to spawn
  }
  return { ok: false, version: "" };
}

/** Run an async command, capturing output unless `verbose` is true. */
export function runCmdAsync(cmd, args, { cwd, env = process.env, verbose = false, shell = false } = {}) {
  return new Promise((resolveCmd) => {
    const child = spawn(cmd, args, {
      cwd,
      env,
      shell,
      stdio: verbose ? "inherit" : ["ignore", "pipe", "pipe"],
    });
    let output = "";
    if (!verbose) {
      child.stdout?.on("data", (d) => {
        output += d.toString("utf8");
      });
      child.stderr?.on("data", (d) => {
        output += d.toString("utf8");
      });
    }
    child.on("error", (err) => {
      resolveCmd({ status: 1, output: `${output}\n${err.message}`.trim() });
    });
    child.on("close", (code) => {
      resolveCmd({ status: code ?? 1, output: output.trim() });
    });
  });
}

/** Run npm asynchronously, quiet by default unless `verbose` is true. */
export function runNpmAsync(args, cwd, { verbose = false, env = process.env } = {}) {
  const npmExecPath = process.env.npm_execpath;
  if (npmExecPath && existsSync(npmExecPath)) {
    return runCmdAsync(process.execPath, [npmExecPath, ...args], { cwd, env, verbose });
  }
  const cmd = process.platform === "win32" ? "npm.cmd" : "npm";
  return runCmdAsync(cmd, args, {
    cwd,
    env,
    verbose,
    shell: process.platform === "win32",
  });
}

/** Spawn npm asynchronously (used for Vite dev mode). */
export function spawnNpm(args, cwd, env = process.env) {
  const npmExecPath = process.env.npm_execpath;
  if (npmExecPath && existsSync(npmExecPath)) {
    return spawn(process.execPath, [npmExecPath, ...args], {
      cwd,
      env,
      stdio: "inherit",
    });
  }
  const cmd = process.platform === "win32" ? "npm.cmd" : "npm";
  return spawn(cmd, args, {
    cwd,
    env,
    stdio: "inherit",
    shell: process.platform === "win32",
  });
}

/** Extra OS-specific binary paths (e.g. Windows WinGet Links) that may not be on current PATH yet. */
export function getExtraBinaryCandidates(name, toolsDir, platform = process.platform, env = process.env) {
  const exe = platform === "win32" ? `${name}.exe` : name;
  const candidates = [join(toolsDir, exe)];
  if (platform === "win32" && env.LOCALAPPDATA) {
    candidates.push(join(env.LOCALAPPDATA, "Microsoft", "WinGet", "Links", exe));
  }
  if (platform === "darwin") {
    candidates.push(`/opt/homebrew/bin/${name}`, `/usr/local/bin/${name}`);
  }
  return candidates;
}

/** Download a binary file atomically with redirect support. */
export async function downloadFile(url, destPath, { chmodMode = 0o755, timeoutMs = 120_000 } = {}) {
  mkdirSync(resolve(destPath, ".."), { recursive: true });
  const tmpPath = `${destPath}.tmp-${process.pid}`;
  try {
    const res = await fetch(url, {
      redirect: "follow",
      signal: AbortSignal.timeout(timeoutMs),
      headers: { "user-agent": "Media-Licker-Setup/1.0" },
    });
    if (!res.ok || !res.body) {
      throw new Error(`HTTP ${res.status} downloading ${url}`);
    }
    await pipeline(Readable.fromWeb(res.body), createWriteStream(tmpPath));
    if (process.platform !== "win32") {
      chmodSync(tmpPath, chmodMode);
    }
    renameSync(tmpPath, destPath);
  } catch (err) {
    rmSync(tmpPath, { force: true });
    throw err;
  }
}

function checkPortAvailable(port, host) {
  return new Promise((resolvePort) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", () => resolvePort(false));
    srv.listen(port, host, () => {
      srv.close(() => resolvePort(true));
    });
  });
}

/** Find an open TCP port starting at `startPort` (or fail if `strict` is true). */
export async function findFreePort(
  startPort,
  { host = "127.0.0.1", strict = false, maxAttempts = 20 } = {},
) {
  if (strict) {
    const ok = await checkPortAvailable(startPort, host);
    if (!ok) {
      throw new Error(`Port ${startPort} is already in use. Choose another with --port <number>.`);
    }
    return startPort;
  }
  for (let offset = 0; offset < maxAttempts; offset++) {
    const candidate = startPort + offset;
    if (await checkPortAvailable(candidate, host)) return candidate;
  }
  throw new Error(`No free port found between ${startPort} and ${startPort + maxAttempts - 1}.`);
}

/** Poll an HTTP endpoint until it returns a healthy status or timeout expires. */
export async function waitForHttpReady(
  url,
  { timeoutMs = 20_000, intervalMs = 150, isChildAlive = () => true } = {},
) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!isChildAlive()) return false;
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(1500) });
      if (res.ok) return true;
    } catch {
      // server still starting
    }
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  return false;
}

/** Decide whether auto-opening the browser is safe in the current environment. */
export function canAutoOpenBrowser(env = process.env, platform = process.platform) {
  if (env.NO_OPEN === "1" || /^(true|1|yes)$/i.test(env.CI || "")) return false;
  if (platform === "linux" && !env.DISPLAY && !env.WAYLAND_DISPLAY) return false;
  return true;
}

/** Open a URL in the user's default browser window without blocking the Node process. */
export function openBrowser(url, platform = process.platform) {
  try {
    let child;
    if (platform === "darwin") {
      child = spawn("open", [url], { detached: true, stdio: "ignore" });
    } else if (platform === "win32") {
      child = spawn("cmd", ["/c", "start", "", url], { detached: true, stdio: "ignore" });
    } else {
      child = spawn("xdg-open", [url], { detached: true, stdio: "ignore" });
    }
    child.on("error", () => {});
    child.unref();
    return true;
  } catch {
    return false;
  }
}
