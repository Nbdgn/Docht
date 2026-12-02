// Rendert icons/logo.svg in die PNG-Größen für Chrome.
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
import { readFileSync } from 'node:fs';
const svg = readFileSync(new URL('../icons/logo.svg', import.meta.url), 'utf8');
const b = await chromium.launch();
const p = await b.newPage();
for (const s of [16, 32, 48, 128, 180, 192, 512]) {
  await p.setViewportSize({ width: s, height: s });
  await p.setContent(`<html><body style="margin:0;background:transparent">${svg.replace('<svg ', `<svg width="${s}" height="${s}" `)}</body></html>`);
  await p.screenshot({ path: new URL(`../icons/icon-${s}.png`, import.meta.url).pathname, omitBackground: true });
}
await b.close();
console.log('icons ok');
