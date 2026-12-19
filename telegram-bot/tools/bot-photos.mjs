// Bake Telegram-ready JPEGs once, not on each tap. Run: node tools/bot-photos.mjs [--cover | SYMBOL]
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import { assets, coinArt } from '../assets.js';
import { photos } from '../bot/photo-catalog.mjs';
import { drawPhoto } from './draw-bot-photo.mjs';

const data = async (path, mime) => `data:${mime};base64,${(await readFile(path)).toString('base64')}`;
const font = await data('assets/fonts/instrument-sans.woff2', 'font/woff2');
const mono = await data('assets/fonts/plex-mono.woff2', 'font/woff2');
const inks = await Promise.all(['ink', 'pearl'].map((tone) => data(`assets/brand/lockup-${tone}.png`, 'image/png')));
const marks = await Promise.all(
  Object.entries(assets).map(async ([symbol, { icon }]) => [
    symbol,
    await data(icon, icon.endsWith('.svg') ? 'image/svg+xml' : 'image/png'),
  ]),
);
const dies = await Promise.all(
  Object.keys(assets).flatMap((symbol) =>
    ['near', 'far'].map(async (view) => {
      const path = coinArt(symbol, view);
      return [`${symbol}-${view}`, await data(path, path.endsWith('.svg') ? 'image/svg+xml' : 'image/webp')];
    }),
  ),
);
const folder = new URL('../bot/photos/', import.meta.url);
await mkdir(folder, { recursive: true });
const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  const art = await page.evaluateHandle(
    async ({ font, mono, inks, marks, dies, assets }) => {
      const face = new FontFace('Instrument', `url(${font})`, { weight: '400 700' });
      document.fonts.add(await face.load());
      document.fonts.add(await new FontFace('Plex', `url(${mono})`).load());
      const load = async (url) => {
        const img = new Image();
        img.src = url;
        await img.decode();
        return img;
      };
      const [ink, pearl] = await Promise.all(inks.map(load));
      const decodeSet = async (entries) =>
        Object.fromEntries(await Promise.all(entries.map(async ([name, url]) => [name, await load(url)])));
      return { ink, pearl, icons: await decodeSet(marks), dies: await decodeSet(dies), assets };
    },
    { font, mono, inks, marks, dies, assets },
  );
  for (const [key, scene] of photos) {
    const only = process.argv[2];
    if (only && !(only.startsWith('--') ? key === only.slice(2) : [scene.from, scene.to].includes(only))) continue;
    const jpeg = await page.evaluate(drawPhoto, { ...scene, art });
    await writeFile(new URL(`${key}.jpg`, folder), Buffer.from(jpeg, 'base64'));
  }
} finally {
  await browser.close();
}
