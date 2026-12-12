// The app icons, drawn from the sidebar's brand mark (app/Sidebar.tsx BrandMark: the accent gradient + lucide
// "radar" in white) and rendered to PNG by the installed Edge (Chrome off Windows; SHOTS_BROWSER = another
// playwright channel) through playwright-core (no browser download).
// Re-run after changing the mark: bun scripts/icons.mjs (from web/). Writes into web/public/:
//   icon.svg              favicon (rounded like the brand mark)
//   apple-touch-icon.png  180, full-bleed, opaque (iOS rounds the corners itself)
//   icon-192.png, icon-512.png   manifest "any" (rounded, transparent corners)
//   icon-maskable-512.png manifest "maskable" (full-bleed; the glyph stays inside the 80% safe circle)
import { writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const PUBLIC = fileURLToPath(new URL("../public/", import.meta.url));

// --brand-gradient for the default accent (iris #5848ee, src/index.css): 145deg from
// color-mix(in oklab, accent, #fff 18%) to color-mix(in oklab, accent, #000 22%), as hex.
const FROM = "#6f70f4";
const TO = "#3d31ab";

// lucide-react 1.72 "radar" (24×24 grid).
const RADAR = `<path d="M19.07 4.93A10 10 0 0 0 6.99 3.34"/><path d="M4 6h.01"/><path d="M2.29 9.62A10 10 0 1 0 21.31 8.35"/><path d="M16.24 7.76A6 6 0 1 0 8.23 16.67"/><path d="M12 18h.01"/><path d="M17.99 11.66A6 6 0 0 1 15.77 16.67"/><circle cx="12" cy="12" r="2"/><path d="m13.41 10.59 5.66-5.66"/>`;

/** One square icon on a 512 grid. radius: corner radius (0 = full-bleed); glyph: glyph box as a share of the side. */
function iconSvg({ radius, glyph }) {
  const box = 512 * glyph;
  const at = (512 - box) / 2;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">
<defs><linearGradient id="g" x1="0.1" y1="-0.07" x2="0.9" y2="1.07"><stop offset="0" stop-color="${FROM}"/><stop offset="1" stop-color="${TO}"/></linearGradient></defs>
<rect width="512" height="512" rx="${radius}" fill="url(#g)"/>
<g transform="translate(${at} ${at}) scale(${box / 24})" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${RADAR}</g>
</svg>
`;
}

// Brand mark: 30px square, 10px radius, 17px glyph.
const rounded = iconSvg({ radius: 512 / 3, glyph: 17 / 30 });
const bleed = iconSvg({ radius: 0, glyph: 17 / 30 });
const maskable = iconSvg({ radius: 0, glyph: 0.5 });

writeFileSync(path.join(PUBLIC, "icon.svg"), rounded);

const browser = await chromium.launch({ channel: process.env.SHOTS_BROWSER ?? (process.platform === "win32" ? "msedge" : "chrome") });
const page = await browser.newPage({ deviceScaleFactor: 1 });
for (const [file, svg, size] of [
  ["apple-touch-icon.png", bleed, 180],
  ["icon-192.png", rounded, 192],
  ["icon-512.png", rounded, 512],
  ["icon-maskable-512.png", maskable, 512],
]) {
  await page.setViewportSize({ width: size, height: size });
  await page.setContent(
    `<html><body style="margin:0;background:transparent">${svg.replace("<svg ", `<svg width="${size}" height="${size}" style="display:block" `)}</body></html>`,
  );
  // Transparent corners only where the icon is rounded; the full-bleed ones stay opaque.
  await page.screenshot({ path: path.join(PUBLIC, file), omitBackground: svg === rounded });
  console.log(`public/${file} (${size}×${size})`);
}
await browser.close();
