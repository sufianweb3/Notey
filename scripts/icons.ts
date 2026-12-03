/**
 * Renders the app icons (PWA manifest, Apple touch icon) from the same mark as
 * public/favicon.svg. Run once after changing the mark: `pnpm icons`.
 * Uses Playwright's Chromium, which the e2e suite already installs.
 */
import { writeFileSync } from 'node:fs';
import { chromium } from '@playwright/test';

const N = 'M20 46V18h5.2l13.6 19V18H44v28h-5.2L25.2 27v19z';
// rounded: the favicon look; full: a full-bleed square for platforms that mask it
// themselves (iOS, Android maskable). `scale` shrinks the N into the maskable safe zone.
const svg = (shape: 'rounded' | 'full', scale = 1) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="${shape === 'rounded' ? 15 : 0}" fill="#1C1C1E"/><g transform="translate(32 32) scale(${scale}) translate(-32 -32)"><path d="${N}" fill="#C6F135"/></g></svg>`;

const icons: [string, number, string][] = [
  ['icon-192.png', 192, svg('rounded')],
  ['icon-512.png', 512, svg('rounded')],
  ['icon-maskable-512.png', 512, svg('full', 0.8)],
  ['apple-touch-icon.png', 180, svg('full', 0.9)],
];

const browser = await chromium.launch();
const page = await browser.newPage();
for (const [name, size, markup] of icons) {
  await page.setViewportSize({ width: size, height: size });
  await page.setContent(`<style>html,body{margin:0;background:transparent}svg{display:block;width:${size}px;height:${size}px}</style>${markup}`);
  writeFileSync(`public/icons/${name}`, await page.screenshot({ omitBackground: true }));
  console.log(`public/icons/${name}`);
}
await browser.close();
