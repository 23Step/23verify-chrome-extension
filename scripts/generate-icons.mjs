import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const iconsDir = path.resolve(__dirname, '../public/icons');
fs.mkdirSync(iconsDir, { recursive: true });

const SIZES = [16, 32, 48, 128];

const BRAND_MARK_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" fill="none">
  <rect width="32" height="32" rx="8" fill="#111214" />
  <path d="M16 5.5L25 9.2V15.6C25 21.1 21.1 25.3 16 26.8C10.9 25.3 7 21.1 7 15.6V9.2L16 5.5Z" fill="#F47B25" fill-opacity="0.22" stroke="#F47B25" stroke-width="2" stroke-linejoin="round" />
  <path d="M12.2 16.2L14.8 18.8L20.2 13.4" stroke="#FFFFFF" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" />
</svg>`;

const browser = await chromium.launch();
try {
  const page = await browser.newPage({ deviceScaleFactor: 1 });
  for (const size of SIZES) {
    await page.setViewportSize({ width: size, height: size });
    await page.setContent(
      `<!doctype html><html><body style="margin:0;padding:0;background:transparent;overflow:hidden;width:${size}px;height:${size}px;">${BRAND_MARK_SVG.replace(
        '<svg ',
        `<svg width="${size}" height="${size}" `,
      )}</body></html>`,
    );
    const outPath = path.join(iconsDir, `icon-${size}.png`);
    await page.screenshot({ path: outPath, omitBackground: true });
    console.log(`Generated ${outPath}`);
  }
} finally {
  await browser.close();
}
