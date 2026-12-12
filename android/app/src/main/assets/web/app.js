"use strict";

/* The page is served by the app's own server on 127.0.0.1; this token proves a request is ours. */
const TOKEN = (location.hash.match(/t=([0-9a-f]+)/) || [])[1] || sessionStorage.getItem("ml-token") || "";
if (TOKEN) sessionStorage.setItem("ml-token", TOKEN);
history.replaceState(null, "", "/");

async function api(method, path, body) {
  const res = await fetch("/api/" + path, {
    method,
    headers: { "x-ml-token": TOKEN },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!data.ok) throw new Error(data.error && data.ok === false ? data.error : "Request failed.");
  return data;
}

const $ = (id) => document.getElementById(id);
function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === "class") node.className = v;
    else if (k.startsWith("on")) node.addEventListener(k.slice(2), v);
    else node.setAttribute(k, v);
  }
  node.append(...children.filter((c) => c !== null && c !== undefined && c !== false));
  return node;
}
function showError(id, message) {
  const node = $(id);
  node.textContent = message || "";
  node.hidden = !message;
}

/* ── Formatting ── */
function formatBytes(bytes) {
  if (!bytes || bytes <= 0) return "";
  if (bytes < 1048576) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  if (bytes < 1073741824) return `${(bytes / 1048576).toFixed(1)} MB`;
  return `${(bytes / 1073741824).toFixed(2)} GB`;
}
function formatDuration(sec) {
  if (sec == null || !Number.isFinite(sec)) return "";
  const s = Math.max(0, Math.round(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${r}` : `${m}:${r}`;
}

/* ── Quality list (same rules as bot/src/downloader.js) ── */
const TIERS = [
  { id: "2160", label: "4K Ultra HD", tag: "2160p", min: 3600, max: 99999 },
  { id: "1440", label: "2K QHD", tag: "1440p", min: 2400, max: 3599 },
  { id: "1080", label: "Full HD", tag: "1080p", min: 1800, max: 2399 },
  { id: "720", label: "HD", tag: "720p", min: 1200, max: 1799 },
  { id: "480", label: "SD", tag: "480p", min: 800, max: 1199 },
  { id: "360", label: "Compact", tag: "360p", min: 580, max: 799 },
];
const isDirect = (f) => !/m3u8|hls/i.test(f.protocol || "");
function sizeOf(f, duration) {
  if (!f) return null;
  if (f.filesize > 0) return f.filesize;
  if (f.filesize_approx > 0) return f.filesize_approx;
  const rate = f.tbr || (f.vbr || 0) + (f.abr || 0);
  return rate > 0 && duration > 0 ? Math.round(((rate * 1000) / 8) * duration) : null;
}
function longEdge(f) {
  const h = Number(f.height || 0);
  const w = Number(f.width || 0);
  if (w && h) return Math.max(w, h);
  return h ? Math.round((h * 16) / 9) : 0;
}
function videoRank(f) {
  const c = String(f.vcodec || "").toLowerCase();
  return [
    isDirect(f) ? 1 : 0,
    f.filesize > 0 ? 1 : 0,
    /^avc1|h264/.test(c) ? 3 : /^vp0?9/.test(c) ? 2 : /^av0?1/.test(c) ? 1 : 0,
    Number(f.tbr || 0),
  ];
}
function compareVideo(a, b) {
  const x = videoRank(a);
  const y = videoRank(b);
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return y[i] - x[i];
  return 0;
}

function buildQualities(info) {
  const formats = info.formats || [];
  const duration = Number(info.duration) || 0;
  const audioOnly = formats.filter((f) => f.vcodec === "none" && f.acodec && f.acodec !== "none");
  const bestAudio = (webm) =>
    [...audioOnly].sort((a, b) => {
      const match = (f) =>
        webm ? f.ext === "webm" || /opus/i.test(f.acodec) : f.ext === "m4a" || /^mp4a|aac/i.test(f.acodec);
      return (
        isDirect(b) - isDirect(a) || match(b) - match(a) || (b.abr || b.tbr || 0) - (a.abr || a.tbr || 0)
      );
    })[0] || null;
  const mp4Audio = bestAudio(false);
  const webmAudio = bestAudio(true) || mp4Audio;
  const streams = formats.filter((f) => f.vcodec && f.vcodec !== "none" && (f.height || f.width));

  const rows = [];
  for (const tier of TIERS) {
    let pool = streams.filter((f) => {
      const long = longEdge(f);
      return tier.id === "2160" ? long >= 3600 && long <= 4200 : long >= tier.min && long <= tier.max;
    });
    if (tier.id === "2160" && !pool.length) pool = streams.filter((f) => longEdge(f) >= 3600);
    if (!pool.length) continue;

    const best = [...pool].sort(compareVideo)[0];
    const muxed = best.acodec && best.acodec !== "none";
    const codec = String(best.vcodec || "");
    const h264 = /^(avc1|h264)/i.test(codec) || (!codec && best.ext === "mp4");
    const webmAudioOk = Boolean(webmAudio && (webmAudio.ext === "webm" || /opus|vorbis/i.test(webmAudio.acodec)));
    const vp9 = best.ext === "webm" || /^vp0?9/i.test(codec);
    const webm = !h264 && vp9 && (muxed ? best.ext === "webm" : webmAudioOk);
    const format = h264 || (!webm && best.ext === "mp4") ? "mp4" : webm ? "webm" : "any";
    const audio = webm ? webmAudio : mp4Audio;
    const video = sizeOf(best, duration);
    const total = video ? (muxed ? video : video + (sizeOf(audio, duration) || 0)) : null;

    rows.push({
      id: tier.id,
      label: tier.label,
      tag: tier.tag,
      fps: best.fps >= 48 ? Math.round(best.fps) : null,
      size: formatBytes(total),
      downloadType: "video",
      format,
      quality: tier.id,
      formatId: best.format_id ? (muxed || !audio?.format_id ? String(best.format_id) : `${best.format_id}+${audio.format_id}`) : null,
    });
  }

  if (!rows.length) {
    rows.push({
      id: "best",
      label: "Original Video",
      tag: info.height ? `${Math.min(2160, info.height)}p` : "Video",
      size: formatBytes(info.filesize || info.filesize_approx || sizeOf(formats[0], duration)),
      downloadType: "video",
      format: "mp4",
      quality: "2160",
      formatId: formats[0]?.format_id ? String(formats[0].format_id) : null,
    });
  }
  const maxHeight = rows[0].id !== "best" ? Number(rows[0].id) : info.height || null;

  rows.push({
    id: "audio",
    label: "MP3 Audio",
    tag: "Best",
    size: formatBytes(duration ? Math.round(30625 * duration) + 150000 : sizeOf(mp4Audio, duration)),
    downloadType: "audio",
    format: "mp3",
    quality: "best",
  });
  if (info.thumbnail) {
    rows.push({ id: "thumbnail", label: "Thumbnail", tag: "JPG", size: "Image", downloadType: "thumbnail", format: "jpg", quality: "best" });
  }
  return { rows, maxHeight };
}

/* ── Navigation ── */
const TABS = ["home", "saved", "about"];
const tabButtons = [...document.querySelectorAll("[data-tab]")];
const markTab = (index) => tabButtons.forEach((b, i) => b.classList.toggle("on", i === index));

/* The glass lens under the tabs: a spring that stretches with its speed and swells while held. */
const lens = (() => {
  const node = document.querySelector(".blob");
  const calm = matchMedia("(prefers-reduced-motion: reduce)");
  let x = 0, v = 0, target = 0, size = 1, sizeV = 0, held = false, frame = 0, last = 0;

  function draw() {
    const stretch = Math.min(Math.abs(v) * 0.035, 0.22);
    node.style.transform = `translateX(${x * 100}%) scale(${size + stretch}, ${size - stretch * 0.45})`;
  }
  function step(now) {
    let dt = Math.min((now - last) / 1000, 0.05);
    last = now;
    const grow = held ? 1.12 : 1;
    // small fixed steps keep the spring stable if a frame is late
    for (; dt > 0; dt -= 0.004) {
      const h = Math.min(dt, 0.004);
      v += ((held ? 900 : 380) * (target - x) - (held ? 52 : 28) * v) * h;
      x += v * h;
      sizeV += (500 * (grow - size) - 26 * sizeV) * h;
      size += sizeV * h;
    }
    const resting = Math.abs(target - x) < 0.001 && Math.abs(v) < 0.01 && Math.abs(grow - size) < 0.001 && Math.abs(sizeV) < 0.01;
    if (resting) [x, v, size, sizeV] = [target, 0, grow, 0];
    draw();
    frame = resting ? 0 : requestAnimationFrame(step);
  }
  function run() {
    if (calm.matches) {
      [x, v, size] = [target, 0, 1];
      draw();
    } else if (!frame) {
      last = performance.now();
      frame = requestAnimationFrame(step);
    }
  }
  return {
    go(index) { target = index; run(); },
    hold(on) { held = on; run(); },
    at: () => ({ x, v }),
  };
})();
let view = "";
function show(name) {
  if (view === name) return;
  // Screens slide in from the side their tab is on; a result rises from below.
  const from = TABS.indexOf(view);
  const to = TABS.indexOf(name);
  const main = $("main").style;
  main.setProperty("--enter-x", from >= 0 && to >= 0 ? `${to > from ? 28 : -28}px` : "0px");
  main.setProperty("--enter-y", from >= 0 && to >= 0 ? "0px" : "10px");
  view = name;
  for (const node of document.querySelectorAll(".view")) node.hidden = node.id !== `view-${name}`;
  $("tabs").hidden = name === "setup";
  const tab = name === "result" ? "home" : name;
  const index = TABS.indexOf(tab);
  if (index >= 0) {
    lens.go(index);
    markTab(index);
    for (const b of tabButtons) {
      if (b.dataset.tab === tab) b.setAttribute("aria-current", "page");
      else b.removeAttribute("aria-current");
    }
  }
  window.scrollTo(0, 0);
  if (name === "home") pollJobs();
  if (name === "saved") loadHistory();
  if (name === "about") loadVersions();
}
/* Android back button: returns true when the page used it. */
window.onBack = () => {
  if (view === "result" || view === "saved" || view === "about") {
    leaveResult();
    show("home");
    return true;
  }
  return false;
};

/* ── First launch ── */
let setupTimer = null;
function renderSetup(s) {
  $("parts").replaceChildren(
    ...s.parts.map((p) =>
      el("li", {}, el("span", {}, p.name, el("small", {}, p.from)), el("b", p.ok ? { class: "ok" } : {}, p.ok ? "Ready" : "Needed")),
    ),
  );
  const working = s.phase === "working";
  $("setup-progress").hidden = !working;
  $("setup-go").disabled = working;
  $("setup-go").textContent = working ? "Setting up…" : s.phase === "error" ? "Try again" : "Download and set up";
  showError("setup-error", s.phase === "error" ? s.error : "");
  const ratio = s.total > 0 ? Math.min(1, s.done / s.total) : 0;
  $("setup-step").textContent = s.step;
  $("setup-pct").textContent = s.total > 0 ? `${formatBytes(s.done) || "0 KB"} / ${formatBytes(s.total)}` : "";
  $("setup-fill").style.transform = `scaleX(${s.total > 0 ? ratio : 1})`;
  $("setup-fill").parentElement.classList.toggle("skeleton", working && !s.total);
  $("setup-size").textContent = `About ${Math.round(s.downloadSize / 1e6)} MB, once. ${formatBytes(s.freeBytes)} free on this phone.`;
}
async function pollSetup() {
  clearTimeout(setupTimer);
  const s = await api("GET", "setup");
  if (view === "setup") renderSetup(s);
  if (view === "about") renderVersions(s);
  if (s.phase === "working") setupTimer = setTimeout(pollSetup, 400);
  else if (s.ready && view === "setup") {
    show("home");
    takeShared();
  }
}
$("setup-go").addEventListener("click", async () => {
  await api("POST", "setup", {});
  pollSetup();
});

/* ── About ── */
let updating = false;
function renderVersions(s) {
  $("versions").textContent = `yt-dlp ${s.ytdlpVersion || "not installed"} · Python ${s.pythonVersion}`;
  const working = s.phase === "working";
  $("update").disabled = working;
  $("update").textContent = working ? s.step || "Updating…" : "Update yt-dlp";
  if (updating && !working) {
    updating = false;
    $("update-note").textContent = s.phase === "error" ? s.error : `Up to date: ${s.ytdlpVersion}.`;
  }
}
async function loadVersions() {
  renderVersions(await api("GET", "setup"));
}
$("update").addEventListener("click", async () => {
  try {
    await api("POST", "setup", { update: true });
    updating = true;
    pollSetup();
  } catch (err) {
    $("update-note").textContent = err.message;
  }
});
$("share-app").addEventListener("click", () => api("POST", "share-app", {}));
for (const b of document.querySelectorAll("[data-link]")) {
  b.addEventListener("click", () => api("POST", "open-url", { url: b.dataset.link }));
}

/* ── Link box ── */
function findLink(text) {
  const m = String(text || "").match(/https?:\/\/\S+/);
  if (!m) return null;
  try {
    return new URL(m[0]).hostname.includes(".") ? m[0] : null;
  } catch {
    return null;
  }
}
$("form").addEventListener("submit", (e) => {
  e.preventDefault();
  const url = findLink($("url").value);
  if (!url) return showError("home-error", "Please enter a valid http:// or https:// media link.");
  openLink(url);
});
$("url").addEventListener("paste", (e) => {
  const url = findLink(e.clipboardData.getData("text"));
  if (url) {
    e.preventDefault();
    openLink(url);
  }
});
$("url").addEventListener("input", () => showError("home-error", ""));
$("paste").addEventListener("click", async () => {
  const { text } = await api("GET", "clipboard");
  const url = findLink(text);
  if (url) openLink(url);
  else showError("home-error", "There is no link on your clipboard.");
});
$("back").addEventListener("click", () => window.onBack());
$("retry").addEventListener("click", () => openLink(current.url));

/* ── Qualities for one link ── */
const current = { url: "", info: null, rows: [], jobs: {}, token: 0 };
let probeTimer = null;

function probeMessage(s) {
  if (s < 4) return "Inspecting your link…";
  if (s < 10) return "Reading the available qualities…";
  if (s < 20) return "Measuring exact file sizes…";
  if (s < 40) return "Some sites take a little longer…";
  return "Still working, hang tight…";
}
function leaveResult() {
  current.token++;
  clearInterval(probeTimer);
  $("url").value = "";
}
async function openLink(url) {
  const token = ++current.token;
  Object.assign(current, { url, info: null, rows: [], jobs: {} });
  $("url").value = url;
  $("url").blur();
  showError("home-error", "");
  showError("result-error", "");
  $("retry").hidden = true;
  $("qualities").replaceChildren();
  $("pills").replaceChildren();
  $("title").textContent = url;
  $("thumb").className = "thumb skeleton";
  $("thumb").replaceChildren();
  $("probe").hidden = false;
  show("result");

  const started = Date.now();
  const tick = () => {
    const s = Math.floor((Date.now() - started) / 1000);
    $("probe-msg").textContent = probeMessage(s);
    $("probe-time").textContent = `${s}s`;
  };
  tick();
  clearInterval(probeTimer);
  probeTimer = setInterval(tick, 1000);

  try {
    const { info } = await api("POST", "probe", { url });
    if (token !== current.token) return;
    renderResult(info);
  } catch (err) {
    if (token !== current.token) return;
    $("thumb").className = "thumb";
    $("thumb").textContent = "No preview";
    showError("result-error", err.message);
    $("retry").hidden = false;
  }
  clearInterval(probeTimer);
  $("probe").hidden = true;
}

function renderResult(info) {
  current.info = info;
  const { rows, maxHeight } = buildQualities(info);
  current.rows = rows;
  $("title").textContent = info.title || "Untitled";
  $("thumb").className = "thumb";
  if (info.thumbnail) {
    const img = el("img", { src: info.thumbnail.replace(/^http:/, "https:"), alt: "" });
    img.addEventListener("error", () => ($("thumb").textContent = "No thumbnail"));
    $("thumb").replaceChildren(img);
  } else $("thumb").textContent = "No thumbnail";
  $("pills").replaceChildren(
    ...[info.extractor_key, formatDuration(info.duration), maxHeight && `Max ${maxHeight >= 2160 ? "4K (2160p)" : `${maxHeight}p`}`]
      .filter(Boolean)
      .map((t) => el("span", {}, t)),
  );
  $("qualities").replaceChildren(...rows.map(qualityRow));
}

function qualityRow(opt, i) {
  const action = el("button", { type: "button", class: "btn primary" }, "Download");
  const fill = el("i");
  const stage = el("span");
  const pct = el("span", { class: "mono" });
  const bytes = el("span");
  const speed = el("span");
  const error = el("p", { class: "error", hidden: "" });
  const progress = el(
    "div",
    { class: "progress", hidden: "" },
    el("div", { class: "progress-head" }, stage, pct),
    el("div", { class: "track" }, fill),
    el("div", { class: "stats mono" }, bytes, speed),
  );
  const node = el(
    "div",
    { class: "row" },
    el(
      "div",
      { class: "row-top" },
      el(
        "div",
        {},
        el("div", { class: "row-name" }, opt.label),
        el(
          "div",
          { class: "tags mono" },
          el("span", opt.id === "2160" ? { class: "k4" } : {}, opt.tag + (opt.fps ? ` ${opt.fps}fps` : "")),
          el("span", {}, opt.format === "any" ? "ORIGINAL" : opt.format.toUpperCase()),
          opt.size && el("span", { class: "size" }, opt.size),
        ),
      ),
      action,
    ),
    progress,
    error,
  );
  node.style.animationDelay = `${i * 45}ms`;

  opt.update = (job) => {
    const active = ["queued", "downloading", "postprocessing", "saving"].includes(job.status);
    node.classList.add("active");
    progress.hidden = job.status === "error" || job.status === "canceled";
    const v = jobView(job);
    stage.textContent = v.stage;
    pct.textContent = `${v.percent}%`;
    fill.style.transform = `scaleX(${v.percent / 100})`;
    bytes.textContent = v.bytes;
    speed.textContent = v.speed;
    error.textContent = job.error || "";
    error.hidden = job.status !== "error";
    action.disabled = false;
    action.className = active ? "btn danger" : "btn primary";
    action.textContent = active ? "Cancel" : job.status === "completed" ? "Open" : "Download";
    opt.job = job;
  };

  action.addEventListener("click", async () => {
    const job = opt.job;
    showError("result-error", "");
    try {
      if (job && ["queued", "downloading", "postprocessing", "saving"].includes(job.status)) {
        await api("POST", `jobs/${job.id}/cancel`);
        pollJobs();
      } else if (job?.status === "completed") {
        await api("POST", `history/${job.id}/open`);
      } else {
        action.disabled = true;
        const { job: created } = await api("POST", "jobs", {
          url: current.url,
          downloadType: opt.downloadType,
          format: opt.format,
          quality: opt.quality,
          formatId: opt.formatId || "",
          label: opt.downloadType === "video" ? `${opt.tag} ${opt.format === "any" ? "video" : opt.format.toUpperCase()}` : opt.label,
          title: current.info.title || "",
          thumbnail: (current.info.thumbnail || "").replace(/^http:/, "https:"),
        });
        current.jobs[opt.id] = created.id;
        opt.update(created);
        pollJobs();
      }
    } catch (err) {
      action.disabled = false;
      showError("result-error", err.message);
    }
  });
  return node;
}

/* ── Jobs ── */
function jobView(job) {
  const percent = job.status === "completed" ? 100 : Math.round(job.percent || 0);
  const stage = {
    queued: "Waiting for a free slot…",
    downloading: "Downloading…",
    postprocessing: "Merging on your phone…",
    saving: "Saving to Downloads…",
    completed: "Saved to Download/Media Licker",
    canceled: "Cancelled",
    error: "Download stopped",
  }[job.status];
  const running = job.status === "downloading";
  return {
    stage,
    percent,
    bytes: running && job.total ? `${formatBytes(job.downloaded)} / ${formatBytes(job.total)}` : "",
    speed: running && job.speed ? `${formatBytes(job.speed)}/s` : "",
  };
}

const cards = new Map();
function jobCard(job) {
  let card = cards.get(job.id);
  if (!card) {
    const stage = el("span");
    const pct = el("span", { class: "mono" });
    const fill = el("i");
    const speed = el("div", { class: "card-meta mono" });
    const error = el("p", { class: "error", hidden: "" });
    const action = el("button", { type: "button", class: "btn" });
    const title = el("div", { class: "card-title" }, job.title);
    const node = el(
      "article",
      { class: "card-surface card" },
      el("div", { class: "card-top" }, thumbOf(job), el("div", {}, title, el("div", { class: "card-meta mono" }, job.label))),
      el("div", { class: "progress" }, el("div", { class: "progress-head" }, stage, pct), el("div", { class: "track" }, fill), speed),
      error,
      el("div", { class: "card-actions" }, action),
    );
    action.addEventListener("click", async () => {
      const latest = card.job;
      const active = latest.status !== "error";
      await api("POST", active ? `jobs/${latest.id}/cancel` : `history/${latest.id}/forget`);
      pollJobs();
    });
    card = { node, stage, pct, fill, speed, error, action, job };
    cards.set(job.id, card);
  }
  card.job = job;
  const v = jobView(job);
  card.stage.textContent = v.stage;
  card.pct.textContent = `${v.percent}%`;
  card.fill.style.transform = `scaleX(${v.percent / 100})`;
  card.speed.textContent = [v.bytes, v.speed].filter(Boolean).join(" · ");
  card.error.textContent = job.error || "";
  card.error.hidden = !job.error;
  card.action.textContent = job.status === "error" ? "Dismiss" : "Cancel";
  card.action.className = job.status === "error" ? "btn" : "btn danger";
  return card.node;
}
function thumbOf(item) {
  const placeholder = () => el("span", { class: "card-thumb" }, item.type === "audio" ? "MP3" : item.type === "thumbnail" ? "JPG" : "VID");
  if (!item.thumbnail) return placeholder();
  const img = el("img", { class: "card-thumb", src: item.thumbnail, alt: "" });
  img.addEventListener("error", () => img.replaceWith(placeholder()));
  return img;
}
/* Only touch the DOM when the set of cards changes, so progress bars glide instead of restarting. */
function syncList(container, nodes) {
  if (nodes.length === container.children.length && nodes.every((n, i) => container.children[i] === n)) return;
  container.replaceChildren(...nodes);
}

let jobTimer = null;
let finished = new Set();
async function pollJobs() {
  clearTimeout(jobTimer);
  const { jobs } = await api("GET", "jobs");
  const byId = new Map(jobs.map((j) => [j.id, j]));
  for (const opt of current.rows) {
    const job = byId.get(current.jobs[opt.id]);
    if (job) opt.update(job);
  }
  const pending = jobs.filter((j) => ["queued", "downloading", "postprocessing", "saving", "error"].includes(j.status));
  const active = pending.filter((j) => j.status !== "error");
  // Each card exists once, so it is shown in whichever list is on screen.
  syncList($(view === "saved" ? "saved-jobs" : "home-jobs"), pending.map(jobCard));
  $("badge").hidden = !active.length;
  $("badge").textContent = active.length;
  const done = jobs.filter((j) => j.status === "completed" && !finished.has(j.id));
  if (done.length) {
    done.forEach((j) => finished.add(j.id));
    if (view === "saved") loadHistory();
  }
  if (active.length) jobTimer = setTimeout(pollJobs, 600);
}

/* ── Saved ── */
async function loadHistory() {
  showError("saved-error", "");
  const { items } = await api("GET", "history");
  pollJobs();
  if (!items.length) {
    $("history").replaceChildren(
      el("div", { class: "card-surface empty" }, "Nothing saved yet. Paste a link and your files will show up here.",
        el("button", { type: "button", class: "btn primary", onclick: () => show("home") }, "Paste a link")),
    );
    return;
  }
  $("history").replaceChildren(
    ...items.map((item) => {
      const act = (name) => async () => {
        try {
          await api("POST", `history/${item.id}/${name}`);
          if (name === "forget") loadHistory();
        } catch (err) {
          showError("saved-error", err.message);
          window.scrollTo({ top: 0, behavior: "smooth" });
        }
      };
      return el(
        "article",
        { class: "card-surface card" },
        el("div", { class: "card-top" }, thumbOf(item),
          el("div", {}, el("div", { class: "card-title" }, item.title),
            el("div", { class: "card-meta mono" }, [item.label, formatBytes(item.size)].filter(Boolean).join(" · ")))),
        el("div", { class: "card-actions" },
          el("button", { type: "button", class: "btn primary", onclick: act("open") }, "Open"),
          el("button", { type: "button", class: "btn", onclick: act("share") }, "Share"),
          el("button", { type: "button", class: "btn", onclick: act("forget") }, "Remove")),
      );
    }),
  );
}

/* ── Links shared from other apps ── */
async function takeShared() {
  if (view === "setup") return;
  const { url } = await api("GET", "shared");
  if (url) openLink(url);
}
window.onShared = takeShared;

/* ── Start ── */
function selectTab(index) {
  const tab = TABS[index];
  if (view === "result") leaveResult();
  if (view === tab) {
    lens.go(index);
    markTab(index);
    window.scrollTo({ top: 0, behavior: "smooth" });
  } else show(tab);
}

(() => {
  const bar = $("tabs");
  let pointer = null;
  let at = 0;

  /* Which tab position (fractional) is under the finger; soft resistance past either end. */
  function position(clientX) {
    const box = bar.getBoundingClientRect();
    const width = (box.width - 10) / TABS.length;
    const raw = (clientX - box.left - 5) / width - 0.5;
    const max = TABS.length - 1;
    if (raw < 0) return raw * 0.25;
    if (raw > max) return max + (raw - max) * 0.25;
    return raw;
  }
  const nearest = (p) => Math.max(0, Math.min(TABS.length - 1, Math.round(p)));
  let hover = -1;
  function follow(p) {
    at = p;
    const index = nearest(p);
    if (index !== hover) {
      hover = index;
      markTab(index);
    }
  }

  let startX = 0;
  let dragged = false;
  bar.addEventListener("pointerdown", (e) => {
    if (pointer !== null) return;
    pointer = e.pointerId;
    startX = e.clientX;
    dragged = false;
    bar.setPointerCapture(pointer);
    bar.classList.add("held");
    hover = -1;
    follow(position(e.clientX));
    lens.hold(true);
    lens.go(nearest(at));
  });
  bar.addEventListener("pointermove", (e) => {
    if (e.pointerId !== pointer) return;
    if (Math.abs(e.clientX - startX) > 6) dragged = true;
    if (!dragged) return;
    follow(position(e.clientX));
    lens.go(at);
  });
  function release(e, cancelled) {
    if (e.pointerId !== pointer) return;
    pointer = null;
    bar.classList.remove("held");
    lens.hold(false);
    if (cancelled) {
      const index = TABS.indexOf(view === "result" ? "home" : view);
      lens.go(index);
      markTab(index);
      return;
    }
    // A flick carries on to the next tab.
    selectTab(nearest(dragged ? at + lens.at().v * 0.06 : at));
  }
  bar.addEventListener("pointerup", (e) => release(e, false));
  bar.addEventListener("pointercancel", (e) => release(e, true));
  // Keyboard and screen readers send a click with no pointer behind it.
  tabButtons.forEach((b, i) => b.addEventListener("click", (e) => e.detail === 0 && selectTab(i)));
})();

[
  ["01", "Quality-first inspection.", "Only the resolutions the source really has, up to 4K, with true byte sizes."],
  ["02", "Single-pass extraction.", "H.264 MP4 or native 2K and 4K WEBM, put together on your phone."],
  ["03", "Straight to Downloads.", "Pieces retry on their own, and temporary files are removed right after."],
].forEach(([num, title, copy], i) => {
  const card = el("article", { class: "stamp" },
    el("div", {}, el("span", { class: "num" }, num), el("h3", {}, title), el("p", {}, copy)),
    el("div"));
  card.lastChild.innerHTML = ART[i]; // our own bundled artwork
  $("stamps").append(card);
});

(async () => {
  const s = await api("GET", "setup");
  if (s.ready) {
    show("home");
    pollJobs();
    takeShared();
  } else {
    show("setup");
    renderSetup(s);
    if (s.phase === "working") pollSetup();
  }
})().catch((err) => {
  show("setup");
  showError("setup-error", err.message);
});
