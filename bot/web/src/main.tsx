import { StrictMode } from "react";
import { createRoot, hydrateRoot } from "react-dom/client";
import { App } from "./App";
import { findSeoPage } from "./seo-pages";
import "./styles.css";

// Lock zoom on phones. iOS Safari ignores user-scalable=no, so also cancel
// its pinch gestures and two-finger touch moves.
const stopZoom = (e: Event) => e.preventDefault();
for (const type of ["gesturestart", "gesturechange", "gestureend"]) {
  document.addEventListener(type, stopZoom, { passive: false });
}
document.addEventListener(
  "touchmove",
  (e) => {
    if (e.touches.length > 1) e.preventDefault();
  },
  { passive: false },
);

const container = document.getElementById("root")!;
const app = (
  <StrictMode>
    <App />
  </StrictMode>
);

// Landing pages arrive pre-rendered (scripts/prerender.mjs): take over that HTML.
// Any other URL (/lick/{id}…) gets the home HTML as a fallback, so render fresh.
if (container.firstElementChild && findSeoPage(window.location.pathname)) {
  hydrateRoot(container, app);
} else {
  container.textContent = "";
  createRoot(container).render(app);
}
