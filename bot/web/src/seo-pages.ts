/**
 * Search landing pages. Each one is pre-rendered to its own HTML file at build time
 * (scripts/prerender.mjs) with its own title, description, FAQ and structured data,
 * and the app shows the matching hero, intro and questions on that URL.
 *
 * Keep the copy honest: everything here must be true of the live service.
 */

export const SITE_URL = "https://licker.zidhuxd.com";
export const SITE_NAME = "Media Licker";

export const AUTHOR = {
  name: "Sidharth S",
  alias: "zidhuxd",
  github: "https://github.com/zidhuxdev",
  site: "https://zidhuxd.com",
  contact: "https://zidhuxd.com/contact",
  repo: "https://github.com/zidhuxdev/Media-Licker",
};

export interface Faq {
  q: string;
  a: string;
}

export interface SeoPage {
  path: string; // "/" or "/youtube-to-mp3" (no trailing slash)
  /** <title>, ≤ 60 chars where possible */
  title: string;
  /** meta description, ≤ 160 chars */
  description: string;
  /** short name for links between pages */
  linkLabel: string;
  h1: string;
  subline: string;
  /** a few short paragraphs shown under the hero, unique per page */
  intro: string[];
  /** page-specific questions, shown before the shared ones */
  faqs: Faq[];
  keywords: string[];
}

export const SHARED_FAQS: Faq[] = [
  {
    q: "Is Media Licker really free?",
    a: "Yes, completely. There are no ads, no pop-ups, no paid tier and no account. The whole project is open source under the MIT license.",
  },
  {
    q: "Why are there no ads?",
    a: "Media Licker is a hobby project, not a business. It runs on free hosting tiers, so there is nothing to pay for with ads, trackers or redirect pages.",
  },
  {
    q: "What is the highest quality I can get?",
    a: "Up to 4K (2160p) when the source has it. You only ever see the qualities a video actually offers, each with its exact file size.",
  },
  {
    q: "Do you add a watermark?",
    a: "Never. You get the original stream the site serves, with nothing added on top.",
  },
  {
    q: "Do you keep my files or my links?",
    a: "No. Files are prepared temporarily for your download and deleted right after. Download links expire after 10 minutes.",
  },
  {
    q: "Does it work on iPhone and Android?",
    a: "Yes. It works in any modern browser with nothing to install. MP4 files are H.264 + AAC, so they play in iPhone Photos, Files and QuickTime.",
  },
  {
    q: "Why does it sometimes take a while?",
    a: "Before listing qualities, the server reads every stream and measures exact file sizes. Long or 4K videos, and some sites, simply take longer.",
  },
  {
    q: "Who made Media Licker?",
    a: "Sidharth S, aka zidhuxd, a 17-year-old developer. The code is open source on GitHub at github.com/zidhuxdev, and you can reach him at zidhuxd.com/contact.",
  },
  {
    q: "Which sites are supported?",
    a: "Anything yt-dlp supports, which is more than 1,000 sites. Private, members-only or age-restricted posts may not be available.",
  },
  {
    q: "Can I host my own copy?",
    a: "Yes. The GitHub repository has a step-by-step guide for Cloudflare Pages, Workers and Railway, plus an optional Telegram bot.",
  },
];

export const SEO_PAGES: SeoPage[] = [
  {
    path: "/",
    title: "Free Video Downloader, No Ads: 4K MP4 & MP3 | Media Licker",
    description:
      "Free online video downloader with no ads and no sign-up. Save videos from YouTube, Instagram, TikTok, X and 1,000+ sites as 4K MP4, WEBM or 320 kbps MP3.",
    linkLabel: "Video downloader",
    h1: "Extract Video & Audio",
    subline:
      "Free video and MP3 downloader with no ads and no sign-up. Paste a link to see every quality up to 4K with its exact file size.",
    intro: [
      "Media Licker is a free online video downloader for YouTube, Instagram, TikTok, X (Twitter), Facebook, Reddit, Vimeo and more than 1,000 other sites. Paste a link, pick a quality, and the file saves straight to your phone or computer.",
      "There are no ads, no pop-ups, no fake download buttons and no account to create. It is open source, so anyone can check exactly what it does.",
    ],
    faqs: [],
    keywords: [
      "free video downloader",
      "video downloader no ads",
      "online video downloader",
      "4K video downloader",
      "MP3 downloader",
    ],
  },
  {
    path: "/youtube-video-downloader",
    title: "YouTube Video Downloader: Free, No Ads, 4K MP4 | Media Licker",
    description:
      "Download YouTube videos free with no ads or sign-up. Save in 4K, 1440p, 1080p or 720p as MP4 or WEBM, with the exact file size shown before you download.",
    linkLabel: "YouTube downloader",
    h1: "YouTube Video Downloader",
    subline: "Save YouTube videos in up to 4K as MP4 or WEBM. Free, no ads, no sign-up.",
    intro: [
      "Paste a YouTube link and Media Licker lists every resolution the video really has, from 144p up to 4K 2160p, with the exact size of each file.",
      "1080p and below come as H.264 MP4 that plays everywhere, including iPhone. 1440p and 4K come as the original VP9 WEBM, with no re-encoding and no loss in quality.",
    ],
    faqs: [
      {
        q: "How do I download a YouTube video?",
        a: "Copy the video's link from the Share button or the address bar, paste it into Media Licker, pick a quality and the file downloads to your device.",
      },
      {
        q: "Why is 4K a WEBM file and not MP4?",
        a: "YouTube only serves 1440p and 4K in VP9 or AV1. Media Licker saves that original stream as WEBM instead of re-encoding it, so you keep the full quality.",
      },
    ],
    keywords: ["YouTube video downloader", "download YouTube videos", "YouTube to MP4", "YouTube 4K downloader"],
  },
  {
    path: "/youtube-to-mp3",
    title: "YouTube to MP3 Converter: Free 320 kbps, No Ads | Media Licker",
    description:
      "Convert YouTube to MP3 free at up to 320 kbps, with title tags and cover art built in. No ads, no sign-up, nothing to install.",
    linkLabel: "YouTube to MP3",
    h1: "YouTube to MP3",
    subline: "Turn any YouTube video into a high-quality MP3 with cover art. Free, no ads.",
    intro: [
      "Paste a YouTube link, choose MP3 and Media Licker extracts the best audio the video has and converts it to MP3 at up to 320 kbps.",
      "Each MP3 gets the video title and its thumbnail as cover art, so it looks right in your music app.",
    ],
    faqs: [
      {
        q: "What bitrate are the MP3 files?",
        a: "Up to 320 kbps. The audio comes from the best stream YouTube offers for that video.",
      },
      {
        q: "Does it work with YouTube Music and Shorts?",
        a: "Yes. Paste a youtube.com, youtu.be, music.youtube.com or Shorts link.",
      },
    ],
    keywords: ["YouTube to MP3", "YouTube MP3 converter", "YouTube audio downloader", "320kbps MP3"],
  },
  {
    path: "/youtube-shorts-downloader",
    title: "YouTube Shorts Downloader: Free, No Ads, HD MP4 | Media Licker",
    description:
      "Download YouTube Shorts free in HD as MP4, or save the audio as MP3. No ads, no sign-up and no watermark added.",
    linkLabel: "Shorts downloader",
    h1: "YouTube Shorts Downloader",
    subline: "Save Shorts in full HD as MP4, or just the sound as MP3. Free, no ads.",
    intro: [
      "Paste a Shorts link and Media Licker shows every quality the Short has, usually up to 1080p vertical video.",
      "The MP4 plays straight away on iPhone and Android, and you can save the audio alone as an MP3.",
    ],
    faqs: [
      {
        q: "How do I get the link to a Short?",
        a: "Tap Share on the Short, then Copy link, and paste it into Media Licker.",
      },
    ],
    keywords: ["YouTube Shorts downloader", "download YouTube Shorts", "Shorts to MP4", "Shorts to MP3"],
  },
  {
    path: "/instagram-reels-downloader",
    title: "Instagram Reels Downloader: Free, No Ads, HD | Media Licker",
    description:
      "Download Instagram Reels and videos free in up to 1080p MP4 that plays on iPhone. No ads, no sign-up, no watermark added.",
    linkLabel: "Instagram Reels downloader",
    h1: "Instagram Reels Downloader",
    subline: "Save Reels and Instagram videos in HD as MP4, or the sound as MP3. Free, no ads.",
    intro: [
      "Paste a public Reel or post link and Media Licker lists the qualities Instagram serves, up to 1080p.",
      "Instagram often uses a video format iPhones cannot open, so Media Licker converts those to H.264 MP4 for you. The file plays in Photos, Files and QuickTime.",
    ],
    faqs: [
      {
        q: "Can I download private Instagram posts?",
        a: "No. Only public posts and Reels can be downloaded.",
      },
      {
        q: "Will the Reel play on my iPhone?",
        a: "Yes. Every MP4 is H.264 + AAC, the format iPhone Photos, Files and QuickTime expect.",
      },
    ],
    keywords: ["Instagram Reels downloader", "Instagram video downloader", "download Reels", "Reels to MP4"],
  },
  {
    path: "/tiktok-video-downloader",
    title: "TikTok Video Downloader: Free, No Ads, HD MP4 | Media Licker",
    description:
      "Download TikTok videos free in HD as MP4, or save the sound as MP3. No ads, no sign-up, and Media Licker never adds its own watermark.",
    linkLabel: "TikTok downloader",
    h1: "TikTok Video Downloader",
    subline: "Save TikTok videos as MP4 or the sound as MP3. Free, no ads, no sign-up.",
    intro: [
      "Paste a TikTok link and Media Licker shows the qualities available for that video, each with its file size.",
      "You get the stream TikTok serves, and Media Licker never adds a watermark or logo of its own.",
    ],
    faqs: [
      {
        q: "How do I copy a TikTok link?",
        a: "Tap Share on the video, then Copy link, and paste it into Media Licker.",
      },
    ],
    keywords: ["TikTok downloader", "TikTok video downloader", "download TikTok videos", "TikTok to MP3"],
  },
  {
    path: "/twitter-video-downloader",
    title: "Twitter (X) Video Downloader: Free, No Ads | Media Licker",
    description:
      "Download videos and GIFs from X (Twitter) free in the best quality available, as MP4. No ads, no sign-up, nothing to install.",
    linkLabel: "Twitter / X downloader",
    h1: "Twitter (X) Video Downloader",
    subline: "Save videos from X posts in the best quality available. Free, no ads.",
    intro: [
      "Paste the link to a post on x.com or twitter.com and Media Licker lists every quality the video is available in.",
      "Pick one and the MP4 saves straight to your device, with no app and no account needed.",
    ],
    faqs: [
      {
        q: "Does it work with x.com links?",
        a: "Yes. Both x.com and twitter.com post links work.",
      },
    ],
    keywords: ["Twitter video downloader", "X video downloader", "download Twitter videos", "Twitter to MP4"],
  },
  {
    path: "/facebook-video-downloader",
    title: "Facebook Video Downloader: Free, No Ads, HD | Media Licker",
    description:
      "Download public Facebook videos and Reels free in HD as MP4, or save the audio as MP3. No ads and no sign-up.",
    linkLabel: "Facebook downloader",
    h1: "Facebook Video Downloader",
    subline: "Save public Facebook videos and Reels in HD. Free, no ads, no sign-up.",
    intro: [
      "Paste the link to a public Facebook video or Reel and Media Licker shows the HD and SD versions with their file sizes.",
      "Videos in private groups or on private profiles cannot be downloaded.",
    ],
    faqs: [
      {
        q: "Can I download videos from private groups?",
        a: "No. Only public Facebook videos and Reels are available.",
      },
    ],
    keywords: ["Facebook video downloader", "download Facebook videos", "Facebook Reels downloader", "FB video downloader"],
  },
  {
    path: "/reddit-video-downloader",
    title: "Reddit Video Downloader With Sound: Free, No Ads | Media Licker",
    description:
      "Download Reddit videos with sound free as MP4. Media Licker joins Reddit's separate video and audio for you. No ads, no sign-up.",
    linkLabel: "Reddit downloader",
    h1: "Reddit Video Downloader",
    subline: "Save Reddit videos with their sound as one MP4. Free, no ads.",
    intro: [
      "Reddit stores a video's picture and sound as separate files, which is why many downloaders save silent clips.",
      "Media Licker joins them into one MP4 with sound, in the best quality the post has.",
    ],
    faqs: [
      {
        q: "Why do other Reddit downloads have no sound?",
        a: "Reddit keeps audio in a separate file. Media Licker downloads both and merges them, so your MP4 has sound.",
      },
    ],
    keywords: ["Reddit video downloader", "download Reddit videos with sound", "Reddit to MP4"],
  },
  {
    path: "/vimeo-video-downloader",
    title: "Vimeo Video Downloader: Free, No Ads, up to 4K | Media Licker",
    description:
      "Download public Vimeo videos free in up to 4K as MP4. No ads, no sign-up and the exact file size shown before you download.",
    linkLabel: "Vimeo downloader",
    h1: "Vimeo Video Downloader",
    subline: "Save public Vimeo videos in the best quality available. Free, no ads.",
    intro: [
      "Paste a Vimeo link and Media Licker lists every resolution the video offers, up to 4K when the uploader provided it.",
      "Private and password-protected Vimeo videos cannot be downloaded.",
    ],
    faqs: [],
    keywords: ["Vimeo downloader", "Vimeo video downloader", "download Vimeo videos"],
  },
  {
    path: "/4k-video-downloader",
    title: "Free 4K Video Downloader Online, No Ads | Media Licker",
    description:
      "Free online 4K video downloader. Save 2160p and 1440p video from YouTube and other sites with no ads, no install and no sign-up.",
    linkLabel: "4K video downloader",
    h1: "4K Video Downloader",
    subline: "Save videos in true 4K 2160p, straight from your browser. Free, no ads, nothing to install.",
    intro: [
      "Media Licker only shows the qualities a video really has. When the source offers 4K, you will see 2160p with its exact file size.",
      "4K and 1440p are saved as the original VP9 WEBM stream, with no re-encoding, so nothing is lost.",
    ],
    faqs: [
      {
        q: "Do I need to install anything for 4K?",
        a: "No. Everything runs in your browser and on our server. The file saves like any other download.",
      },
    ],
    keywords: ["4K video downloader", "free 4K video downloader", "online 4K downloader", "2160p downloader"],
  },
];

export function findSeoPage(pathname: string): SeoPage | null {
  const clean = pathname.replace(/\.html$/, "").replace(/\/index$/, "").replace(/\/+$/, "") || "/";
  return SEO_PAGES.find((p) => p.path === clean) || null;
}

export function pageUrl(page: SeoPage): string {
  return page.path === "/" ? `${SITE_URL}/` : `${SITE_URL}${page.path}`;
}
