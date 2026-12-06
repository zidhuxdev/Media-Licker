import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import {
  canAutoOpenBrowser,
  findFreePort,
  getYtdlpDownloadInfo,
  hasInstalledPackages,
  loadDotEnv,
  needsWebBuild,
  parseCliArgs,
  parseEnvContent,
} from "../scripts/local-lib.js";
import { colorRgb, gradientBlue, supportsColor } from "../scripts/term-ui.js";

test("parseCliArgs parses local runner flags and ports", () => {
  assert.deepEqual(parseCliArgs([]), {
    setupOnly: false,
    noOpen: false,
    dev: false,
    verbose: false,
    help: false,
    port: null,
  });

  assert.deepEqual(
    parseCliArgs(["--no-open", "--dev", "--verbose", "--port=9090"]),
    {
      setupOnly: false,
      noOpen: true,
      dev: true,
      verbose: true,
      help: false,
      port: 9090,
    },
  );

  assert.deepEqual(
    parseCliArgs(["--setup-only", "--port", "4000", "-h"]),
    {
      setupOnly: true,
      noOpen: false,
      dev: false,
      verbose: false,
      help: true,
      port: 4000,
    },
  );
});

test("parseEnvContent and loadDotEnv preserve existing environment values", () => {
  const parsed = parseEnvContent(`
# comment
PORT=9000
export BOT_TOKEN="123456:token"
EMPTY=
SINGLE='hello world'
`);
  assert.equal(parsed.PORT, "9000");
  assert.equal(parsed.BOT_TOKEN, "123456:token");
  assert.equal(parsed.EMPTY, "");
  assert.equal(parsed.SINGLE, "hello world");

  const dir = mkdtempSync(path.join(tmpdir(), "ml-env-"));
  try {
    const envPath = path.join(dir, ".env");
    writeFileSync(envPath, "PORT=9999\nNEW_VAR=abc\n");
    const target = { PORT: "8080" };
    assert.equal(loadDotEnv(envPath, target), true);
    assert.equal(target.PORT, "8080");
    assert.equal(target.NEW_VAR, "abc");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("hasInstalledPackages checks required dependencies in node_modules", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "ml-pkgs-"));
  try {
    writeFileSync(
      path.join(dir, "package.json"),
      JSON.stringify({
        dependencies: { telegraf: "^4.0.0" },
        devDependencies: { vite: "^6.0.0" },
      }),
    );
    assert.equal(hasInstalledPackages(dir), false);

    mkdirSync(path.join(dir, "node_modules", "telegraf"), { recursive: true });
    writeFileSync(path.join(dir, "node_modules", "telegraf", "package.json"), "{}");
    assert.equal(hasInstalledPackages(dir), true);
    assert.equal(hasInstalledPackages(dir, { includeDev: true }), false);

    mkdirSync(path.join(dir, "node_modules", "vite"), { recursive: true });
    writeFileSync(path.join(dir, "node_modules", "vite", "package.json"), "{}");
    assert.equal(hasInstalledPackages(dir, { includeDev: true }), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("needsWebBuild detects missing or stale web/dist builds", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "ml-web-"));
  try {
    mkdirSync(path.join(dir, "src"), { recursive: true });
    const srcFile = path.join(dir, "src", "App.tsx");
    writeFileSync(srcFile, "export default function App() {}");
    assert.equal(needsWebBuild(dir), true);

    mkdirSync(path.join(dir, "dist", "assets"), { recursive: true });
    const distFile = path.join(dir, "dist", "index.html");
    writeFileSync(distFile, "<html></html>");
    const tOld = new Date(Date.now() - 10_000);
    const tNew = new Date(Date.now() - 2_000);
    utimesSync(srcFile, tOld, tOld);
    utimesSync(distFile, tNew, tNew);
    assert.equal(needsWebBuild(dir), false);

    const tNewer = new Date(Date.now() + 2_000);
    utimesSync(srcFile, tNewer, tNewer);
    assert.equal(needsWebBuild(dir), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("getYtdlpDownloadInfo returns platform-specific standalone binary URLs", () => {
  assert.equal(getYtdlpDownloadInfo("win32", "x64").assetName, "yt-dlp.exe");
  assert.equal(getYtdlpDownloadInfo("darwin", "arm64").assetName, "yt-dlp_macos");
  assert.equal(getYtdlpDownloadInfo("linux", "x64").assetName, "yt-dlp_linux");
  assert.equal(getYtdlpDownloadInfo("linux", "arm64").assetName, "yt-dlp_linux_aarch64");
});

test("findFreePort skips occupied ports or rejects in strict mode", async () => {
  const blocker = net.createServer();
  await new Promise((r) => blocker.listen(0, "127.0.0.1", r));
  const { port: busyPort } = blocker.address();
  try {
    const picked = await findFreePort(busyPort, { strict: false });
    assert.notEqual(picked, busyPort);
    assert.ok(picked > busyPort);

    await assert.rejects(() => findFreePort(busyPort, { strict: true }), /already in use/);
  } finally {
    await new Promise((r) => blocker.close(r));
  }
});

test("canAutoOpenBrowser respects NO_OPEN, CI, and headless Linux", () => {
  assert.equal(canAutoOpenBrowser({}, "darwin"), true);
  assert.equal(canAutoOpenBrowser({ NO_OPEN: "1" }, "darwin"), false);
  assert.equal(canAutoOpenBrowser({ CI: "true" }, "win32"), false);
  assert.equal(canAutoOpenBrowser({}, "linux"), false);
  assert.equal(canAutoOpenBrowser({ DISPLAY: ":0" }, "linux"), true);
});

test("term-ui gradientBlue and colorRgb respect color settings", () => {
  assert.equal(supportsColor({ isTTY: true }, { NO_COLOR: "1" }), false);
  assert.equal(supportsColor({ isTTY: false }, { FORCE_COLOR: "1" }), true);
  assert.equal(gradientBlue("MEDIA LICKER", { color: false }), "MEDIA LICKER");
  const styled = gradientBlue("MEDIA LICKER", { bold: true, color: true });
  assert.match(styled, /\x1b\[38;2;\d+;\d+;\d+m/);
  assert.ok(styled.endsWith("\x1b[0m"));
  assert.equal(colorRgb("ok", [110, 231, 183], { color: false }), "ok");
});
