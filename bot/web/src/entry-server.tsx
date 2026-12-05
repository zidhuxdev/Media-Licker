import { renderToString } from "react-dom/server";
import { App } from "./App";

export { SEO_PAGES, SHARED_FAQS, AUTHOR, SITE_URL, SITE_NAME, pageUrl } from "./seo-pages";

/** Pre-render one landing page to HTML (used by scripts/prerender.mjs at build time). */
export function render(path: string): string {
  return renderToString(<App ssrPath={path} />);
}
