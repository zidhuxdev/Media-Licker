/**
 * MeTube-inspired single source of truth for Media Licker download options.
 * Exposed via GET /api/formats so the Web UI, Worker, and Telegram bot share
 * one validated catalog without duplicating schemas.
 */

function choice(defaultId, options) {
  if (!options.some((o) => o.id === defaultId)) {
    throw new Error(`Invalid default "${defaultId}" for catalog choice`);
  }
  return { default: defaultId, options };
}

function opts(pairs) {
  return pairs.map(([id, text, hint]) => (hint ? { id, text, hint } : { id, text }));
}

const VIDEO_QUALITY = choice("best", opts([
  ["best", "Best", "Native source max"],
  ["2160", "2160p", "4K UHD"],
  ["1440", "1440p", "QHD"],
  ["1080", "1080p", "Full HD"],
  ["720", "720p", "HD"],
  ["480", "480p", "Compact"],
  ["360", "360p", "Data saver"],
  ["worst", "Lowest", "Smallest video"],
]));

const VIDEO_CODEC = choice("auto", opts([
  ["auto", "Auto (Fastest)"],
  ["h264", "H.264 (AVC)"],
  ["h265", "H.265 (HEVC)"],
  ["av1", "AV1"],
  ["vp9", "VP9"],
]));

function videoFormat(id, text, hint) {
  return { id, text, hint, quality: VIDEO_QUALITY };
}

function audioFormat(id, text, bitrates = [], tags = true) {
  const quality = choice("best", [
    { id: "best", text: "Best" },
    ...bitrates.map((b) => ({ id: b, text: `${b} kbps` })),
  ]);
  return { id, text, quality, tags };
}

export const FORMAT_CATALOG = {
  download_type: choice("video", [
    {
      id: "video",
      text: "Video",
      codec: VIDEO_CODEC,
      format: choice("mp4", [
        videoFormat("mp4", "MP4", "Universal H.264/AAC"),
        videoFormat("webm", "WEBM", "Native 2K/4K VP9 + Opus"),
        videoFormat("any", "Original Container", "Zero re-encode"),
        videoFormat("ios", "Mobile / Telegram", "Strict H.264 + AAC"),
      ]),
    },
    {
      id: "audio",
      text: "Audio",
      format: choice("mp3", [
        audioFormat("mp3", "MP3", ["320", "192", "128"], true),
        audioFormat("m4a", "M4A", ["256", "192", "128"], true),
        audioFormat("opus", "OPUS", ["160", "128"], true),
        audioFormat("flac", "FLAC", [], true),
        audioFormat("wav", "WAV", [], false),
      ]),
      audio_tags: choice("with_cover", opts([
        ["with_cover", "Embed cover + tags"],
        ["no_cover", "Tags only"],
        ["none", "No metadata"],
      ])),
    },
    {
      id: "thumbnail",
      text: "Thumbnail",
      format: choice("jpg", opts([["jpg", "JPG"]])),
    },
  ]),
};

export class InvalidOptionError extends Error {
  constructor(message) {
    super(message);
    this.name = "InvalidOptionError";
    this.statusCode = 400;
  }
}

function optionIds(choiceObj) {
  return choiceObj.options.map((o) => o.id);
}

function findOption(choiceObj, id) {
  return choiceObj.options.find((o) => o.id === id) || null;
}

export function getPublicCatalog() {
  return structuredClone(FORMAT_CATALOG);
}

/**
 * Validate and normalize incoming selection against FORMAT_CATALOG.
 * Supports shorthand quality strings used by Telegram quick-pick ("best", "1080", "720", "480", "audio").
 */
export function resolveSelection(input = {}) {
  let downloadType = String(input.downloadType || input.download_type || "video").trim().toLowerCase();
  let codec = String(input.codec || "auto").trim().toLowerCase();
  let format = String(input.format || "").trim().toLowerCase();
  let quality = String(input.quality || "best").trim().toLowerCase();
  let audioTags = String(input.audioTags || input.audio_tags || "with_cover").trim().toLowerCase();
  const rawFormatId = input.formatId ?? input.format_id;
  let formatId = null;
  if (rawFormatId != null && String(rawFormatId).trim() !== "") {
    const cleaned = String(rawFormatId).trim();
    if (!/^[A-Za-z0-9][A-Za-z0-9_.+-]{0,47}$/.test(cleaned)) {
      throw new InvalidOptionError("Invalid formatId.");
    }
    formatId = cleaned;
  }

  // Support legacy / Telegram shorthand: quality="audio" -> downloadType=audio, format=mp3
  if (quality === "audio" || downloadType === "mp3") {
    downloadType = "audio";
    format = format || "mp3";
    quality = "best";
  }

  const typeEntry = findOption(FORMAT_CATALOG.download_type, downloadType);
  if (!typeEntry) {
    throw new InvalidOptionError(
      `downloadType must be one of: ${optionIds(FORMAT_CATALOG.download_type).join(", ")}`,
    );
  }

  if (typeEntry.codec) {
    if (!optionIds(typeEntry.codec).includes(codec)) {
      throw new InvalidOptionError(
        `codec must be one of: ${optionIds(typeEntry.codec).join(", ")}`,
      );
    }
  } else {
    codec = "auto";
  }

  if (!format) {
    format = typeEntry.format.default;
  }
  const formatEntry = findOption(typeEntry.format, format);
  if (!formatEntry) {
    throw new InvalidOptionError(
      `format must be one of: ${optionIds(typeEntry.format).join(", ")} for ${downloadType}`,
    );
  }

  if (formatEntry.quality) {
    if (!optionIds(formatEntry.quality).includes(quality)) {
      throw new InvalidOptionError(
        `quality must be one of: ${optionIds(formatEntry.quality).join(", ")} for ${format}`,
      );
    }
  } else {
    quality = "best";
  }

  if (downloadType === "audio" && typeEntry.audio_tags) {
    if (!optionIds(typeEntry.audio_tags).includes(audioTags)) {
      throw new InvalidOptionError(
        `audioTags must be one of: ${optionIds(typeEntry.audio_tags).join(", ")}`,
      );
    }
  } else {
    audioTags = "none";
  }

  return {
    downloadType,
    codec,
    format,
    quality,
    audioTags,
    formatId,
    supportsTags: Boolean(formatEntry.tags),
  };
}
