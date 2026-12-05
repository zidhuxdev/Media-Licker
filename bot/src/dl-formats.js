/**
 * Maps validated catalog selections onto yt-dlp format selectors and CLI options.
 * Inspired by MeTube's dl_formats.py with strict H.264/MP4/mobile fast-pathing.
 */

const CODEC_FILTER = {
  h264: "[vcodec~='^(h264|avc1?)']",
  h265: "[vcodec~='^(h265|hevc|hev1|hvc1)']",
  av1: "[vcodec~='^av0?1']",
  vp9: "[vcodec~='^vp0?9']",
};

export function buildFormatSelector(selection) {
  const { downloadType, codec, format, quality } = selection;

  if (downloadType === "thumbnail") {
    return "bestaudio/best";
  }

  if (downloadType === "audio") {
    if (format === "auto") return "bestaudio/best";
    // Prefer native m4a/opus when matching, otherwise bestaudio for ffmpeg extraction
    if (format === "m4a" || format === "opus") {
      return `bestaudio[ext=${format}]/bestaudio/best`;
    }
    return "bestaudio/best";
  }

  // Video selection
  const res = quality === "best" || quality === "worst" ? "" : `[height<=${quality}]`;

  if (quality === "worst") {
    return format === "mp4" || format === "ios"
      ? "worstvideo[ext=mp4]+worstaudio[ext=m4a]/worst[ext=mp4]/worst"
      : "worstvideo+worstaudio/worst";
  }

  if (format === "ios") {
    return [
      `bestvideo[vcodec~='^(h264|avc1?)']${res}+bestaudio[ext=m4a]`,
      `bestvideo[vcodec~='^(h264|avc1?)']${res}+bestaudio`,
      `bestvideo${res}[ext=mp4]+bestaudio[ext=m4a]`,
      `bestvideo${res}+bestaudio`,
      `best${res}`,
      "best",
    ].join("/");
  }

  const codecFilter = CODEC_FILTER[codec] || "";
  if (codecFilter) {
    const extFilter = format === "mp4" ? "[ext=mp4]" : "";
    const audioExt = format === "mp4" ? "[ext=m4a]" : "";
    return [
      `bestvideo${codecFilter}${res}${extFilter}+bestaudio${audioExt}`,
      `bestvideo${codecFilter}${res}+bestaudio`,
      `bestvideo${res}${extFilter}+bestaudio${audioExt}`,
      `bestvideo${res}+bestaudio`,
      `best${res}`,
      "best",
    ].join("/");
  }

  if (format === "mp4") {
    // Strictly prefer H.264 + AAC in MP4 for universal QuickTime/iOS/browser compatibility
    return [
      `bestvideo[vcodec~='^(h264|avc1?)']${res}[ext=mp4]+bestaudio[acodec~='^(mp4a|aac)']`,
      `bestvideo[vcodec~='^(h264|avc1?)']${res}+bestaudio[ext=m4a]`,
      `bestvideo[vcodec~='^(h264|avc1?)']${res}+bestaudio`,
      `best${res}[vcodec~='^(h264|avc1?)'][ext=mp4]`,
      `bestvideo${res}[ext=mp4]+bestaudio[ext=m4a]`,
      `bestvideo${res}+bestaudio[ext=m4a]`,
      `bestvideo${res}+bestaudio`,
      `best${res}[ext=mp4]`,
      `best${res}`,
      "best",
    ].join("/");
  }

  if (format === "webm") {
    return [
      `bestvideo[ext=webm]${res}+bestaudio[ext=webm]`,
      `bestvideo${res}+bestaudio`,
      `best${res}[ext=webm]`,
      `best${res}`,
      "best",
    ].join("/");
  }

  // format === "any" (Original Container)
  return [
    `bestvideo${res}+bestaudio`,
    `best${res}`,
    "best",
  ].join("/");
}

export function buildYtDlpArgs(selection, outputTemplate, url) {
  const { downloadType, format, quality, audioTags, supportsTags } = selection;

  if (downloadType === "thumbnail") {
    return [
      "--skip-download",
      "--write-thumbnail",
      "--convert-thumbnails",
      "jpg",
      "-o",
      outputTemplate,
      "--",
      url,
    ];
  }

  if (downloadType === "audio") {
    const audioQuality = quality === "best" ? "0" : quality;
    const args = [
      "-f",
      buildFormatSelector(selection),
      "-x",
      "--audio-format",
      format,
      "--audio-quality",
      audioQuality,
    ];

    if (supportsTags && audioTags !== "none") {
      args.push("--add-metadata");
      if (audioTags === "with_cover") {
        args.push("--embed-thumbnail", "--convert-thumbnails", "jpg");
      }
    }

    args.push("-o", outputTemplate, "--", url);
    return args;
  }

  // Video: enforce container, codec sort, and +faststart strictly inside yt-dlp extraction
  const selector = selection.formatId
    ? `${selection.formatId}/${buildFormatSelector(selection)}`
    : buildFormatSelector(selection);

  const isStrictMp4 = format === "mp4" || format === "ios";
  const formatSort = isStrictMp4
    ? "vcodec:h264,lang,quality,res,fps,hdr:12,acodec:aac"
    : format === "webm"
      ? "vcodec:vp9,lang,quality,res,fps,acodec:opus"
      : "res,tbr";

  const args = ["-f", selector, "-S", formatSort];

  if (isStrictMp4) {
    args.push(
      "--merge-output-format",
      "mp4",
      "--remux-video",
      "mp4",
      "--ppa",
      "Merger+ffmpeg:-movflags +faststart",
      "--ppa",
      "VideoRemuxer+ffmpeg:-movflags +faststart",
    );
  } else if (format === "webm") {
    args.push("--merge-output-format", "webm", "--remux-video", "webm");
  }

  args.push("-o", outputTemplate, "--", url);
  return args;
}
