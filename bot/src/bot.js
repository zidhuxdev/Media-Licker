import { randomBytes } from "node:crypto";
import { createReadStream } from "node:fs";
import { Telegraf } from "telegraf";
import { formatDuration, formatSize } from "./downloader.js";
import { E, PARSE_HTML, iconButton, iconKb, iconUrlButton, pe } from "./emoji.js";
import { gramJsReady, gramJsSend } from "./gramjs-uploader.js";
import { cleanUserError } from "./job-manager.js";
import { log } from "./logger.js";
import { createRateLimiter } from "./rate-limit.js";
import { extractUrl } from "./url-guard.js";

const CARD_TTL_MS = 30 * 60 * 1000;
const MAX_ACTIVE_PER_USER = 8;

function esc(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function qualityLabel(selection) {
  if (!selection) return "Best";
  if (selection.downloadType === "audio") return selection.format?.toUpperCase() || "MP3";
  if (selection.downloadType === "thumbnail") return "Thumbnail";
  if (selection.quality === "best") return "Best";
  if (selection.quality === "worst") return "Lowest";
  return `${selection.quality}p`;
}

function formatSpeed(bytesPerSec) {
  if (!bytesPerSec || bytesPerSec <= 0) return "";
  return `${(bytesPerSec / (1024 * 1024)).toFixed(1)} MB/s`;
}

function mainKeyboard() {
  return {
    keyboard: [
      [iconKb("Help", "help"), iconKb("Audio", "audio", "success")],
      [iconKb("Queue", "list"), iconKb("My ID", "user")],
    ],
    resize_keyboard: true,
    is_persistent: true,
  };
}

function qualityKeyboard(cardId, sizes = {}) {
  const bestLabel = sizes.best ? `Best · ${sizes.best}` : "Best";
  const p1080Label = sizes["1080"] ? `1080p · ${sizes["1080"]}` : "1080p";
  const p720Label = sizes["720"] ? `720p · ${sizes["720"]}` : "720p";
  const p480Label = sizes["480"] ? `480p · ${sizes["480"]}` : "480p";
  const audioLabel = sizes.audio ? `MP3 · ${sizes.audio}` : "MP3 audio";

  return {
    inline_keyboard: [
      [
        iconButton(bestLabel, `q:${cardId}:best`, "fire", "primary"),
        iconButton(p1080Label, `q:${cardId}:1080`, "hd", "primary"),
      ],
      [
        iconButton(p720Label, `q:${cardId}:720`, "p720"),
        iconButton(p480Label, `q:${cardId}:480`, "p480"),
      ],
      [
        iconButton(audioLabel, `q:${cardId}:audio`, "audio", "success"),
        iconButton("Cancel", `x:${cardId}`, "cancel", "danger"),
      ],
    ],
  };
}

function welcomeHtml(config) {
  const maxMins = Math.round((config.maxDurationSec || 3600) / 60);
  const limitLabel = config.isLocalBotApi
    ? `Upload limit: ~${(Math.round(((config.maxFileMb || 1900) / 1000) * 10) / 10)} GB via Custom Bot API`
    : gramJsReady()
      ? "Upload limit: ~2 GB via MTProto"
      : config.publicBaseUrl
        ? "Files under 50 MB send in chat · Larger files deliver via fast R2 link"
        : "Telegram bots cap inline uploads at ~50 MB. Pick 720p or 480p for longer clips.";

  const lines = [
    `${pe("spark")} <b>Media Licker</b>`,
    "",
    `${pe("link")} Paste a link from YouTube, TikTok, Instagram, X, Reddit, Vimeo, Facebook, Twitch — or any site yt-dlp supports.`,
    "",
    `${pe("download")} Pick a quality and I'll fetch it fast.`,
    "",
    `${pe("info")} <b>Commands</b>`,
    `${pe("plus")} /audio &lt;url&gt; — instant MP3 extraction`,
    `${pe("list")} /queue — active &amp; queued downloads`,
    `${pe("stop")} /cancel — cancel active jobs`,
    `${pe("user")} /id — your Telegram id`,
    `${pe("help")} /help — usage guide`,
    "",
    `${pe("clock")} Max clip length: ${maxMins} min`,
    `${pe("lock")} ${esc(limitLabel)}`,
  ];

  if (config.publicBaseUrl) {
    lines.push(`${pe("internet")} Web app: ${esc(config.publicBaseUrl)}`);
  }
  return lines.join("\n");
}

function helpHtml(config) {
  const maxMins = Math.round((config.maxDurationSec || 3600) / 60);
  return [
    `${pe("help")} <b>Media Licker Guide</b>`,
    "",
    `${pe("link")} Paste any video link to inspect formats &amp; estimated sizes.`,
    `${pe("film")} Tap Best, 1080p, 720p, 480p, or MP3.`,
    `${pe("clock")} Clips up to ${maxMins} minutes are supported (live streams skipped).`,
    `${pe("mic")} Fast MP3: send <code>/audio https://...</code>`,
    `${pe("stop")} /cancel stops active downloads and clears your queue.`,
  ].join("\n");
}

function infoCard(info) {
  const lines = [
    `${pe("quote")} <b>${esc(info.title)}</b>`,
    `${pe("clock")} ${esc(formatDuration(info.duration))} · ${pe("internet")} ${esc(info.extractor)}`,
  ];
  const sizes = info.sizes || {};
  const entries = [];
  if (sizes.best) entries.push(`Best: ${sizes.best}`);
  if (sizes["1080"]) entries.push(`1080p: ${sizes["1080"]}`);
  if (sizes["720"]) entries.push(`720p: ${sizes["720"]}`);
  if (sizes["480"]) entries.push(`480p: ${sizes["480"]}`);
  if (sizes.audio) entries.push(`MP3: ${sizes.audio}`);
  if (entries.length > 0) {
    lines.push(`${pe("file")} ${entries.map((e) => `<b>${esc(e)}</b>`).join(" · ")}`);
  }
  lines.push("");
  lines.push(`${pe("target")} Choose a quality`);
  return lines.join("\n");
}

function mapQuickQuality(q) {
  if (q === "audio") {
    return { downloadType: "audio", format: "mp3", quality: "best", audioTags: "with_cover" };
  }
  return { downloadType: "video", format: "ios", codec: "auto", quality: q || "best" };
}

export function createBot(config, jobManager) {
  const bot = new Telegraf(config.token);
  const cards = new Map();
  const userMessages = new Map(); // userId -> Set<{ jobId, chatId, statusId }>
  const limiter = createRateLimiter({
    windowMs: config.rateLimitWindowMs,
    max: config.rateLimitMax,
  });

  // Periodic card GC to avoid memory buildup
  const cardGc = setInterval(() => {
    const cutoff = Date.now() - CARD_TTL_MS;
    for (const [id, card] of cards) {
      if (card.createdAt < cutoff) cards.delete(id);
    }
  }, 5 * 60 * 1000);
  cardGc.unref?.();

  function rememberCard(data) {
    const id = randomBytes(4).toString("hex");
    cards.set(id, { ...data, createdAt: Date.now() });
    return id;
  }

  function gated(ctx) {
    if (!config.allowedUserIds.length) return true;
    const id = String(ctx.from?.id ?? "");
    return config.allowedUserIds.includes(id);
  }

  function trackUserJob(userId, entry) {
    const key = String(userId);
    if (!userMessages.has(key)) userMessages.set(key, new Map());
    userMessages.get(key).set(entry.jobId, entry);
  }

  function untrackUserJob(userId, jobId) {
    const key = String(userId);
    const map = userMessages.get(key);
    if (!map) return;
    map.delete(jobId);
    if (map.size === 0) userMessages.delete(key);
  }

  async function replyQueueStatus(ctx) {
    const ownerId = `tg:${ctx.from.id}`;
    const userJobs = jobManager
      .listJobs({ ownerId })
      .filter((j) =>
        ["queued", "probing", "downloading", "postprocessing", "uploading"].includes(j.status),
      );
    if (userJobs.length === 0) {
      await ctx.reply(`${pe("list")} Your queue is empty.`, PARSE_HTML);
      return;
    }
    const lines = userJobs.map((j, idx) => {
      const pct = j.percent != null ? ` · ${Math.round(j.percent)}%` : "";
      return `${pe("download")} ${idx + 1}. <b>${esc(j.title)}</b> (${esc(j.status)}${pct})`;
    });
    lines.push("", `${pe("stop")} /cancel to stop all active downloads`);
    await ctx.reply(lines.join("\n"), PARSE_HTML);
  }

  bot.use(async (ctx, next) => {
    if (!ctx.from) return next();
    if (!gated(ctx)) {
      await ctx.reply(
        `${pe("lock")} Private Media Licker instance. Your id: <code>${ctx.from.id}</code>`,
        PARSE_HTML,
      );
      return;
    }
    return next();
  });

  bot.start((ctx) =>
    ctx.reply(welcomeHtml(config), { ...PARSE_HTML, reply_markup: mainKeyboard() }),
  );
  bot.help((ctx) => ctx.reply(helpHtml(config), PARSE_HTML));
  bot.command("id", (ctx) =>
    ctx.reply(`${pe("user")} Your Telegram id is <code>${ctx.from.id}</code>`, PARSE_HTML),
  );
  bot.command("queue", replyQueueStatus);

  bot.command("cancel", async (ctx) => {
    const ownerId = `tg:${ctx.from.id}`;
    const active = jobManager
      .listJobs({ ownerId })
      .filter((j) =>
        ["queued", "probing", "downloading", "postprocessing", "uploading"].includes(j.status),
      );
    if (!active.length) {
      await ctx.reply(`${pe("info")} Nothing active to cancel.`, PARSE_HTML);
      return;
    }
    for (const j of active) {
      jobManager.cancelJob(j.id);
    }
    await ctx.reply(
      `${pe("stop")} Cancelled ${active.length} active/queued download${active.length === 1 ? "" : "s"}.`,
      PARSE_HTML,
    );
  });

  bot.command("audio", async (ctx) => {
    const url = extractUrl(ctx.message?.text || "");
    if (!url) {
      await ctx.reply(
        `${pe("mic")} Send <code>/audio https://…</code> or paste a link and tap MP3.`,
        PARSE_HTML,
      );
      return;
    }
    await handleIncoming(ctx, url.href, "audio");
  });

  bot.hears(/^Help$/i, (ctx) => ctx.reply(helpHtml(config), PARSE_HTML));
  bot.hears(/^Queue$/i, replyQueueStatus);
  bot.hears(/^My ID$/i, (ctx) =>
    ctx.reply(`${pe("user")} Your Telegram id is <code>${ctx.from.id}</code>`, PARSE_HTML),
  );
  bot.hears(/^Audio$/i, (ctx) =>
    ctx.reply(`${pe("mic")} Send a link next, or <code>/audio https://…</code>`, PARSE_HTML),
  );

  bot.on("text", async (ctx) => {
    if (ctx.message.text.startsWith("/")) return;
    const url = extractUrl(ctx.message.text);
    if (!url) {
      if (ctx.chat.type !== "private") return;
      await ctx.reply(
        `${pe("link")} Paste an http(s) media link.\n${pe("help")} Tap Help if needed.`,
        PARSE_HTML,
      );
      return;
    }
    await handleIncoming(ctx, url.href);
  });

  async function handleIncoming(ctx, rawUrl, forcedQuality) {
    const rate = limiter.check(`tg:${ctx.from.id}`);
    if (!rate.allowed) {
      await ctx.reply(
        `${pe("warn")} Slow down — try again in ${Math.ceil(rate.retryAfterMs / 1000)}s.`,
        PARSE_HTML,
      );
      return;
    }

    const status = await ctx.reply(`${pe("wait")} Inspecting link…`, PARSE_HTML);

    try {
      const info = await jobManager.probeUrl(rawUrl);

      if (forcedQuality) {
        await startTelegramJob(ctx, {
          url: rawUrl,
          quality: forcedQuality,
          info,
          statusId: status.message_id,
        });
        return;
      }

      const cardId = rememberCard({
        url: rawUrl,
        info,
        userId: ctx.from.id,
        chatId: ctx.chat.id,
      });

      const caption = infoCard(info);
      if (info.thumbnail && /^https?:/i.test(info.thumbnail)) {
        try {
          await ctx.replyWithPhoto(info.thumbnail, {
            caption,
            ...PARSE_HTML,
            reply_markup: qualityKeyboard(cardId, info.sizes),
          });
          await ctx.telegram.deleteMessage(ctx.chat.id, status.message_id).catch(() => {});
          return;
        } catch {
          // Fall back to text card if Telegram cannot fetch thumbnail URL
        }
      }

      await ctx.telegram
        .editMessageText(ctx.chat.id, status.message_id, undefined, caption, {
          ...PARSE_HTML,
          reply_markup: qualityKeyboard(cardId, info.sizes),
        })
        .catch(async () => {
          await ctx
            .reply(caption, {
              ...PARSE_HTML,
              reply_markup: qualityKeyboard(cardId, info.sizes),
            })
            .catch(() => {});
        });
    } catch (err) {
      log("error", "telegram probe failed", { err: err.message, userId: ctx.from.id });
      const msg = cleanUserError(err);
      await ctx.telegram
        .editMessageText(
          ctx.chat.id,
          status.message_id,
          undefined,
          `${pe("warn")} ${esc(msg)}`,
          PARSE_HTML,
        )
        .catch(async () => {
          await ctx.reply(`${pe("warn")} ${esc(msg)}`, PARSE_HTML).catch(() => {});
        });
    }
  }

  bot.on("callback_query", async (ctx) => {
    const data = ctx.callbackQuery.data || "";

    if (data.startsWith("x:")) {
      await ctx.answerCbQuery("Cancelled");
      const id = data.slice(2);
      cards.delete(id);
      await ctx.editMessageReplyMarkup().catch(() => {});
      await ctx.reply(`${pe("cancel")} Cancelled.`, PARSE_HTML);
      return;
    }

    if (!data.startsWith("q:")) {
      await ctx.answerCbQuery();
      return;
    }

    const [, cardId, quality] = data.split(":");
    const card = cards.get(cardId);
    if (!card) {
      await ctx.answerCbQuery("Card expired — send the link again.");
      return;
    }
    if (card.userId !== ctx.from.id) {
      await ctx.answerCbQuery("This card belongs to another user.");
      return;
    }
    cards.delete(cardId);
    await ctx.answerCbQuery("Starting download");
    await ctx.editMessageReplyMarkup().catch(() => {});

    const status = await ctx.reply(`${pe("download")} Queued…`, PARSE_HTML);
    await startTelegramJob(ctx, {
      url: card.url,
      quality,
      info: card.info,
      statusId: status.message_id,
    });
  });

  async function startTelegramJob(ctx, { url, quality, info, statusId }) {
    const userId = ctx.from.id;
    const chatId = ctx.chat.id;
    const ownerId = `tg:${userId}`;

    const activeCount = jobManager
      .listJobs({ ownerId })
      .filter((j) =>
        ["queued", "probing", "downloading", "postprocessing", "uploading"].includes(j.status),
      ).length;

    if (activeCount >= MAX_ACTIVE_PER_USER) {
      await ctx.telegram
        .editMessageText(
          chatId,
          statusId,
          undefined,
          `${pe("warn")} Queue limit reached (${MAX_ACTIVE_PER_USER} active jobs). Wait or /cancel.`,
          PARSE_HTML,
        )
        .catch(() => {});
      return;
    }

    const selection = mapQuickQuality(quality);
    const job = await jobManager.enqueue({
      url,
      selection,
      info,
      source: "telegram",
      ownerId,
      target: "telegram",
      isMtProto: gramJsReady(),
    });

    trackUserJob(userId, { jobId: job.id, chatId, statusId });

    let lastEdit = 0;
    let lastText = "";
    const bump = async (html, force = false) => {
      if (html === lastText) return;
      const now = Date.now();
      if (!force && now - lastEdit < 2500) return;
      lastEdit = now;
      lastText = html;
      await ctx.telegram
        .editMessageText(chatId, statusId, undefined, html, PARSE_HTML)
        .catch(() => {});
    };

    const unsub = jobManager.subscribeJob(job.id, async ({ event, job: snap }) => {
      if (event === "updated") {
        if (snap.status === "downloading") {
          const pct = snap.percent != null ? `${Math.round(snap.percent)}%` : "…";
          const speed = formatSpeed(snap.speedBytesPerSec);
          const meta = [pct, qualityLabel(snap.selection), speed].filter(Boolean).join(" · ");
          await bump(`${pe("download")} <b>${esc(snap.title)}</b>\n${pe("percent")} ${esc(meta)}`);
        } else if (snap.status === "postprocessing") {
          await bump(
            `${pe("gear")} <b>${esc(snap.title)}</b>\n${pe("wait")} Finalizing compatibility…`,
            true,
          );
        } else if (snap.status === "uploading") {
          await bump(`${pe("pack")} Uploading to cloud storage…`, true);
        }
        return;
      }

      if (event === "canceled" || event === "failed") {
        unsub();
        untrackUserJob(userId, job.id);
        const icon = event === "canceled" ? pe("stop") : pe("warn");
        await bump(`${icon} ${esc(snap.error || "Failed.")}`, true);
        return;
      }

      if (event === "completed") {
        unsub();
        untrackUserJob(userId, job.id);
        await deliverTelegramFile(ctx.telegram, chatId, statusId, snap, bump).finally(() => {
          jobManager.releaseTempFile(job.id).catch(() => {});
        });
      }
    });
  }

  async function deliverTelegramFile(telegram, chatId, statusId, snap, bump) {
    const label = qualityLabel(snap.selection);
    const sizeText = formatSize(snap.fileSize);
    const caption = `${pe("check")} <b>${esc(snap.title)}</b>\n${pe("tag")} ${esc(label)}${sizeText ? ` · ${esc(sizeText)}` : ""}`;

    const internalFile = jobManager.getInternalFile(snap.id);

    // 1. MTProto (GramJS) — supports up to 2 GB directly in chat
    if (gramJsReady() && internalFile) {
      try {
        await bump(`${pe("pack")} Uploading via MTProto…`, true);
        await gramJsSend({
          filePath: internalFile.path,
          chatId,
          caption,
          kind: snap.selection.downloadType === "audio" ? "audio" : "video",
          meta: {
            title: snap.title,
            width: snap.width || 0,
            height: snap.height || 0,
            duration: snap.duration || 0,
          },
          onProgress: (pct) => bump(`${pe("pack")} Uploading… ${pct}%`),
        });
        await telegram.deleteMessage(chatId, statusId).catch(() => {});
        return;
      } catch (err) {
        log("error", "gramjs upload failed", { err: err.message, jobId: snap.id });
      }
    }

    // 2. If file exceeds standard 49 MB Bot API cap, deliver via Cloudflare R2 / Web link
    if (snap.exceedsTelegramCap) {
      const fullUrl =
        config.publicBaseUrl && snap.downloadUrl
          ? `${config.publicBaseUrl}${snap.downloadUrl}`
          : null;

      if (fullUrl) {
        await telegram
          .editMessageText(
            chatId,
            statusId,
            undefined,
            `${pe("pack")} <b>${esc(snap.title)}</b> (${esc(sizeText)})\n${pe("info")} Exceeds Telegram's 50 MB bot cap — ready via fast cloud download:`,
            {
              ...PARSE_HTML,
              reply_markup: {
                inline_keyboard: [[iconUrlButton(`Download · ${sizeText}`, fullUrl, "download", "primary")]],
              },
            },
          )
          .catch(() => {});
        return;
      }

      await bump(
        `${pe("warn")} File is ${esc(sizeText)} (over Telegram's 50 MB bot cap). Try 480p or MP3, or enable R2 + PUBLIC_BASE_URL.`,
        true,
      );
      return;
    }

    // 3. Standard Telegram Bot API upload (<= 49 MB or custom Bot API server)
    if (!internalFile) {
      await bump(`${pe("warn")} Local file missing before upload.`, true);
      return;
    }

    await bump(`${pe("pack")} Sending to Telegram…`, true);
    const source = { source: createReadStream(internalFile.path), filename: snap.filename };
    try {
      if (snap.selection.downloadType === "audio") {
        await telegram.sendAudio(chatId, source, {
          caption,
          ...PARSE_HTML,
          title: snap.title,
        });
      } else if (snap.selection.downloadType === "thumbnail") {
        await telegram.sendPhoto(chatId, source, { caption, ...PARSE_HTML });
      } else {
        await telegram.sendVideo(chatId, source, {
          caption,
          ...PARSE_HTML,
          supports_streaming: true,
          width: snap.width || undefined,
          height: snap.height || undefined,
          duration: snap.duration || undefined,
        });
      }
      await telegram.deleteMessage(chatId, statusId).catch(() => {});
    } catch (uploadErr) {
      log("warn", "primary telegram upload failed — retrying as document", {
        err: uploadErr.message,
      });
      try {
        await telegram.sendDocument(
          chatId,
          { source: createReadStream(internalFile.path), filename: snap.filename },
          { caption, ...PARSE_HTML },
        );
        await telegram.deleteMessage(chatId, statusId).catch(() => {});
      } catch (docErr) {
        await bump(`${pe("warn")} Telegram upload failed: ${esc(cleanUserError(docErr))}`, true);
      }
    }
  }

  bot.catch((err) => {
    log("error", "telegraf error", { err: err.message });
  });

  return bot;
}
