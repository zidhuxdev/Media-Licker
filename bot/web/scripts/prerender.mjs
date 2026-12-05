/**
 * Build-time pre-render for search engines and link previews.
 *
 * For every landing page in src/seo-pages.ts this writes a real HTML file with the
 * page's content already in it, plus its own <title>, description, canonical URL,
 * Open Graph tags and JSON-LD (WebApplication, FAQPage, breadcrumbs). It also
 * regenerates sitemap.xml. Cloudflare Pages serves dist/youtube-to-mp3.html at
 * /youtube-to-mp3.
 */
import { readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dist = join(root, "dist");
const ssrDir = join(root, "dist-ssr");

const { render, SEO_PAGES, SHARED_FAQS, AUTHOR, SITE_URL, SITE_NAME, pageUrl } = await import(
  pathToFileURL(join(ssrDir, "entry-server.js")).href
);

const template = await readFile(join(dist, "index.html"), "utf8");
const today = new Date().toISOString().slice(0, 10);

const esc = (s) =>
  String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
// JSON inside <script>: stop "</script>" from ending the tag early
const json = (o) => JSON.stringify(o, null, 2).replace(/</g, "\\u003c");

const author = {
  "@type": "Person",
  "@id": `${SITE_URL}/#author`,
  name: AUTHOR.name,
  alternateName: AUTHOR.alias,
  url: AUTHOR.site,
  sameAs: [AUTHOR.github, AUTHOR.site],
};

function structuredData(page) {
  const url = pageUrl(page);
  const faqs = [...page.faqs, ...SHARED_FAQS];
  const graph = [
    {
      "@type": "WebSite",
      "@id": `${SITE_URL}/#website`,
      url: `${SITE_URL}/`,
      name: SITE_NAME,
      description: "Free video and MP3 downloader with no ads and no sign-up.",
      publisher: { "@id": `${SITE_URL}/#author` },
      inLanguage: "en",
    },
    author,
    {
      "@type": "WebApplication",
      "@id": `${url}#app`,
      name: page.path === "/" ? SITE_NAME : `${SITE_NAME}: ${page.h1}`,
      url,
      description: page.description,
      applicationCategory: "MultimediaApplication",
      operatingSystem: "Any (web browser)",
      browserRequirements: "Requires JavaScript",
      isAccessibleForFree: true,
      offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
      featureList: [
        "100% free",
        "No ads",
        "No sign-up",
        "No watermark",
        "Video up to 4K 2160p",
        "MP3 up to 320 kbps",
        "1,000+ supported sites",
        "Open source (MIT)",
      ],
      screenshot: `${SITE_URL}/og-image.png`,
      license: "https://opensource.org/licenses/MIT",
      author: { "@id": `${SITE_URL}/#author` },
      creator: { "@id": `${SITE_URL}/#author` },
      codeRepository: AUTHOR.repo,
    },
    {
      "@type": "WebPage",
      "@id": `${url}#webpage`,
      url,
      name: page.title,
      description: page.description,
      isPartOf: { "@id": `${SITE_URL}/#website` },
      about: { "@id": `${url}#app` },
      primaryImageOfPage: `${SITE_URL}/og-image.png`,
      dateModified: today,
      inLanguage: "en",
    },
    {
      "@type": "FAQPage",
      "@id": `${url}#faq`,
      mainEntity: faqs.map((f) => ({
        "@type": "Question",
        name: f.q,
        acceptedAnswer: { "@type": "Answer", text: f.a },
      })),
    },
  ];
  if (page.path !== "/") {
    graph.push({
      "@type": "BreadcrumbList",
      itemListElement: [
        { "@type": "ListItem", position: 1, name: SITE_NAME, item: `${SITE_URL}/` },
        { "@type": "ListItem", position: 2, name: page.h1, item: url },
      ],
    });
  }
  return { "@context": "https://schema.org", "@graph": graph };
}

function headFor(page) {
  const url = pageUrl(page);
  return [
    `<title>${esc(page.title)}</title>`,
    `<meta name="description" content="${esc(page.description)}" />`,
    `<meta name="keywords" content="${esc([...page.keywords, "free", "no ads", "Media Licker"].join(", "))}" />`,
    `<link rel="canonical" href="${url}" />`,
    `<meta property="og:title" content="${esc(page.title)}" />`,
    `<meta property="og:description" content="${esc(page.description)}" />`,
    `<meta property="og:url" content="${url}" />`,
    `<meta name="twitter:title" content="${esc(page.title)}" />`,
    `<meta name="twitter:description" content="${esc(page.description)}" />`,
    `<script type="application/ld+json">\n${json(structuredData(page))}\n</script>`,
  ].join("\n    ");
}

/** Replace the template's per-page tags (marked by the SEO block) with this page's. */
function buildHtml(page) {
  const start = template.indexOf("<!-- seo:start -->");
  const end = template.indexOf("<!-- seo:end -->");
  if (start < 0 || end < 0) throw new Error("index.html is missing the <!-- seo:start/end --> markers");
  const head = template.slice(0, start) + headFor(page) + template.slice(end + "<!-- seo:end -->".length);
  return head.replace('<div id="root"></div>', `<div id="root">${render(page.path)}</div>`);
}

for (const page of SEO_PAGES) {
  const file = page.path === "/" ? "index.html" : `${page.path.slice(1)}.html`;
  await writeFile(join(dist, file), buildHtml(page));
  console.log(`prerendered ${page.path} → dist/${file}`);
}

// 404.html: served by Cloudflare Pages with a real 404 status for unknown URLs.
{
  const start = template.indexOf("<!-- seo:start -->");
  const end = template.indexOf("<!-- seo:end -->") + "<!-- seo:end -->".length;
  const head = [
    "<title>Page not found | Media Licker</title>",
    '<meta name="robots" content="noindex, follow" />',
    '<meta name="description" content="This page does not exist. Media Licker is a free video and MP3 downloader with no ads." />',
  ].join("\n    ");
  const html = (template.slice(0, start) + head + template.slice(end))
    .replace(/<meta name="robots" content="index[^"]*" \/>\n\s*/, "")
    .replace('<div id="root"></div>', `<div id="root">${render("/404")}</div>`);
  await writeFile(join(dist, "404.html"), html);
  console.log("prerendered 404 → dist/404.html");
}

const sitemap = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${SEO_PAGES.map(
  (p) => `  <url>
    <loc>${pageUrl(p)}</loc>
    <lastmod>${today}</lastmod>
    <changefreq>weekly</changefreq>
    <priority>${p.path === "/" ? "1.0" : "0.8"}</priority>
  </url>`,
).join("\n")}
</urlset>
`;
await writeFile(join(dist, "sitemap.xml"), sitemap);
console.log(`sitemap.xml: ${SEO_PAGES.length} urls`);

// llms.txt: a plain-text summary for AI assistants and AI search (llmstxt.org)
const home = SEO_PAGES[0];
const llms = `# ${SITE_NAME}

> ${home.description}

${home.intro.join("\n\n")}

Key facts:
- Price: free. No ads, no pop-ups, no paid tier, no account or sign-up.
- Quality: video up to 4K (2160p); audio as MP3 up to 320 kbps; thumbnails as JPG.
- Formats: MP4 (H.264 + AAC, plays on iPhone, Android, Mac and Windows) up to 1080p; WEBM (VP9) for 1440p and 4K; MP3.
- Sites: YouTube, YouTube Shorts, Instagram Reels, TikTok, X (Twitter), Facebook, Reddit, Vimeo, SoundCloud, Twitch clips, Dailymotion and 1,000+ more (anything yt-dlp supports).
- No watermark is added. Files are deleted after download; download links expire after 10 minutes.
- Works in any modern browser on phone or computer, nothing to install. Also available as a Telegram bot: @MediaLickerBot.
- Open source (MIT): ${AUTHOR.repo}
- Made by ${AUTHOR.name} (@${AUTHOR.alias}). Contact: ${AUTHOR.contact}

## Downloaders

${SEO_PAGES.filter((p) => p.path !== "/")
  .map((p) => `- [${p.h1}](${pageUrl(p)}): ${p.description}`)
  .join("\n")}

## FAQ

${SHARED_FAQS.map((f) => `- **${f.q}** ${f.a}`).join("\n")}

## Optional

- [Source code and self-hosting guide](${AUTHOR.repo})
- [Sitemap](${SITE_URL}/sitemap.xml)
`;
await writeFile(join(dist, "llms.txt"), llms);
console.log("llms.txt written");

await rm(ssrDir, { recursive: true, force: true });
