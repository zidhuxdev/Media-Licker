const RESET = "\x1b[0m";
const BOLD = "\x1b[1m";
const DIM = "\x1b[2m";

// Brand palette matched to bot/web/public/logo-dark.svg & styles.css
const BLUE_STOPS = [
  [154, 171, 255], // #9aabff soft periwinkle
  [74, 99, 240],   // #4a63f0 royal accent blue
  [36, 56, 200],   // #2438c8 deep cobalt
];

const SPINNER_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

/** True when ANSI truecolor output should be emitted to `stream`. */
export function supportsColor(stream = process.stdout, env = process.env) {
  if (env.NO_COLOR !== undefined && env.NO_COLOR !== "") return false;
  if (env.FORCE_COLOR !== undefined && env.FORCE_COLOR !== "0") return true;
  return Boolean(stream?.isTTY);
}

function fgRgb(r, g, b) {
  return `\x1b[38;2;${r};${g};${b}m`;
}

/** Style text with a single RGB foreground color when supported. */
export function colorRgb(text, [r, g, b], { bold = false, dim = false, color = supportsColor() } = {}) {
  if (!color) return text;
  const prefix = `${bold ? BOLD : ""}${dim ? DIM : ""}${fgRgb(r, g, b)}`;
  return `${prefix}${text}${RESET}`;
}

function interpolateStops(t, stops) {
  if (stops.length === 1) return stops[0];
  const scaled = Math.max(0, Math.min(1, t)) * (stops.length - 1);
  const idx = Math.min(stops.length - 2, Math.floor(scaled));
  const localT = scaled - idx;
  const a = stops[idx];
  const b = stops[idx + 1];
  return [
    Math.round(a[0] + (b[0] - a[0]) * localT),
    Math.round(a[1] + (b[1] - a[1]) * localT),
    Math.round(a[2] + (b[2] - a[2]) * localT),
  ];
}

/** Render a smooth horizontal gradient across `text` using Media Licker's blue stops. */
export function gradientBlue(text, { bold = false, color = supportsColor(), stops = BLUE_STOPS } = {}) {
  if (!color || !text) return text;
  const chars = Array.from(text);
  const len = Math.max(1, chars.length - 1);
  let out = bold ? BOLD : "";
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    if (ch === " " || ch === "\n" || ch === "\r") {
      out += ch;
      continue;
    }
    const [r, g, b] = interpolateStops(i / len, stops);
    out += `${fgRgb(r, g, b)}${ch}`;
  }
  return `${out}${RESET}`;
}

/** Create an inline terminal spinner that clears itself cleanly on success/failure. */
export function createStepSpinner(label) {
  const interactive = Boolean(process.stdout.isTTY);
  const color = supportsColor();
  let frameIdx = 0;
  let timer = null;

  if (interactive) {
    const render = () => {
      const frame = colorRgb(SPINNER_FRAMES[frameIdx % SPINNER_FRAMES.length], BLUE_STOPS[0], {
        bold: true,
        color,
      });
      const text = colorRgb(label, [196, 206, 255], { color });
      process.stdout.write(`\r\x1b[2K  ${frame} ${text}`);
      frameIdx += 1;
    };
    render();
    timer = setInterval(render, 80);
    timer.unref?.();
  }

  const stop = (symbol, msg, rgbColor) => {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
    const badge = colorRgb(symbol, rgbColor, { bold: true, color });
    const line = `  ${badge} ${msg}`;
    if (interactive) {
      process.stdout.write(`\r\x1b[2K${line}\n`);
    } else {
      console.log(line);
    }
  };

  return {
    succeed(msg = label) {
      stop("✓", colorRgb(msg, [224, 231, 255], { color }), [110, 231, 183]);
    },
    warn(msg = label) {
      stop("!", colorRgb(msg, [253, 230, 138], { color }), [251, 191, 36]);
    },
    fail(msg = label) {
      stop("✗", colorRgb(msg, [254, 202, 202], { color }), [248, 113, 113]);
    },
  };
}

export function printHeader() {
  const color = supportsColor();
  const title = gradientBlue("MEDIA LICKER", { bold: true, color });
  const credit = colorRgb("by @zidhuxd", [142, 160, 255], { color });
  const rule = gradientBlue("─".repeat(48), { color });
  console.log("");
  console.log(`  ${title}  ${colorRgb("·", [90, 106, 190], { color })}  ${credit}`);
  console.log(`  ${rule}`);
}

export function logStepOk(msg) {
  const color = supportsColor();
  const badge = colorRgb("✓", [110, 231, 183], { bold: true, color });
  console.log(`  ${badge} ${colorRgb(msg, [224, 231, 255], { color })}`);
}

export function logStepWarn(msg) {
  const color = supportsColor();
  const badge = colorRgb("!", [251, 191, 36], { bold: true, color });
  console.warn(`  ${badge} ${colorRgb(msg, [253, 230, 138], { color })}`);
}

export function logStepInfo(msg) {
  const color = supportsColor();
  const badge = colorRgb("•", BLUE_STOPS[0], { bold: true, color });
  console.log(`  ${badge} ${colorRgb(msg, [180, 194, 255], { color })}`);
}

export function printServerBanner({ url, autoOpened, telegramEnabled = false }) {
  const color = supportsColor();
  const innerWidth = 52;
  const pad = (visibleLen) => " ".repeat(Math.max(0, innerWidth - visibleLen));
  const top = gradientBlue(`╭${"─".repeat(innerWidth)}╮`, { color });
  const bot = gradientBlue(`╰${"─".repeat(innerWidth)}╯`, { color });
  const barL = colorRgb("│", BLUE_STOPS[0], { color });
  const barR = colorRgb("│", BLUE_STOPS[1], { color });

  const line = (rawText, renderedText) =>
    `  ${barL}  ${renderedText}${pad(rawText.length + 2)}${barR}`;

  const titleRaw = "MEDIA LICKER  ·  Local Web Server";
  const titleStyled = `${gradientBlue("MEDIA LICKER", { bold: true, color })}  ${colorRgb("·", BLUE_STOPS[0], { color })}  ${colorRgb("Local Web Server", [224, 231, 255], { bold: true, color })}`;

  const devRaw = "Developer : @zidhuxd";
  const devStyled = `${colorRgb("Developer :", [142, 160, 255], { color })} ${colorRgb("@zidhuxd", [255, 255, 255], { bold: true, color })}`;

  const urlRaw = `Web App   : ${url}`;
  const urlStyled = `${colorRgb("Web App   :", [142, 160, 255], { color })} ${colorRgb(url, [154, 171, 255], { bold: true, color })}`;

  const statusText = autoOpened ? "Ready (opened in browser)" : "Ready";
  const statusRaw = `Status    : ${statusText}`;
  const statusStyled = `${colorRgb("Status    :", [142, 160, 255], { color })} ${colorRgb(statusText, [110, 231, 183], { color })}`;

  const modeText = telegramEnabled ? "Web + Telegram Bot" : "Web Downloader";
  const modeRaw = `Mode      : ${modeText}`;
  const modeStyled = `${colorRgb("Mode      :", [142, 160, 255], { color })} ${colorRgb(modeText, [212, 220, 255], { color })}`;

  const stopRaw = "Stop      : Ctrl+C";
  const stopStyled = `${colorRgb("Stop      :", [142, 160, 255], { color })} ${colorRgb("Ctrl+C", [170, 178, 214], { dim: true, color })}`;

  console.log("");
  console.log(`  ${top}`);
  console.log(line(titleRaw, titleStyled));
  console.log(line(devRaw, devStyled));
  console.log(line(urlRaw, urlStyled));
  console.log(line(modeRaw, modeStyled));
  console.log(line(statusRaw, statusStyled));
  console.log(line(stopRaw, stopStyled));
  console.log(`  ${bot}`);
  console.log("");
}
