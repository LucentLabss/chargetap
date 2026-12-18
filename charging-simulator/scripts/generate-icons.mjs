import { readFileSync } from "node:fs";
import { chromium } from "playwright";

const ICONS = [
  { source: "icon-source.svg", size: 192, output: "public/icons/icon-192.png" },
  { source: "icon-source.svg", size: 512, output: "public/icons/icon-512.png" },
  { source: "icon-source.svg", size: 180, output: "public/icons/apple-touch-icon.png" },
  { source: "icon-source-maskable.svg", size: 512, output: "public/icons/icon-maskable-512.png" },
];

const browser = await chromium.launch();
for (const { source, size, output } of ICONS) {
  const page = await browser.newPage({ viewport: { width: size, height: size } });
  const svg = readFileSync(new URL(source, import.meta.url), "utf8");
  await page.setContent(`<style>html,body{margin:0}svg{display:block;width:${size}px;height:${size}px}</style>${svg}`);
  await page.screenshot({ path: output, omitBackground: true });
  await page.close();
}
await browser.close();
