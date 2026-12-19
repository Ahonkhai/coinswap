// Build step: rasterise each shipped token glyph to a 768px height mask for tools/mint-coins.py.
// The token SVGs are a coloured disc plus a white glyph; only the glyph becomes relief, so the
// disc and any drop shadow are left behind.
// Run: node tools/relief.mjs [symbol…]  →  tools/relief/<symbol>.png
import { chromium } from 'playwright';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const size = 768;
const out = 'tools/relief';
const symbols = process.argv.slice(2).length
  ? process.argv.slice(2)
  : ['usdt', 'ltc', 'doge', 'xrp', 'ada', 'xmr', 'dai', 'sui', 'shib'];
await mkdir(out, { recursive: true });

const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: size, height: size } });
  for (const symbol of symbols) {
    const text = await readFile(join('assets/tokens', `${symbol}.svg`), 'utf8');
    const png = await page.evaluate(
      async ({ text, size }) => {
        const source = new DOMParser().parseFromString(text, 'image/svg+xml').documentElement;
        const white = (element) => (element.getAttribute('fill') || '').toLowerCase() === '#fff';
        // The glyph is the white path, drawn directly or through a <use>.
        let glyph = [...source.querySelectorAll('path')].find(white);
        if (!glyph) {
          const use = [...source.querySelectorAll('use')].find(white);
          const target = use && (use.getAttribute('href') || use.getAttribute('xlink:href'));
          glyph = target && source.querySelector(target);
        }
        const svgRoot = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="${source.getAttribute('viewBox')}">`;
        let svg;
        if (glyph) {
          const rule = glyph.closest('[fill-rule]')?.getAttribute('fill-rule') || 'nonzero';
          svg = `${svgRoot}<path fill="#fff" fill-rule="${rule}" d="${glyph.getAttribute('d')}"/></svg>`;
        } else {
          // Preserve outlined glyphs and cut the dark facial details out of the SHIB relief.
          const paths = [...source.querySelectorAll(':scope > path')];
          if (!paths.length) throw new Error('No relief paths');
          for (const path of paths) {
            if (path.getAttribute('fill') !== 'none') path.setAttribute('fill', path === paths[0] ? 'white' : 'black');
          }
          svg = `${svgRoot}<mask id="relief">${paths.map((p) => p.outerHTML).join('')}</mask><rect width="100%" height="100%" fill="white" mask="url(#relief)"/></svg>`;
        }
        const image = new Image();
        image.src = 'data:image/svg+xml;base64,' + btoa(svg);
        await image.decode();
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = size;
        canvas.getContext('2d').drawImage(image, 0, 0, size, size);
        return canvas.toDataURL('image/png').split(',')[1];
      },
      { text, size },
    );
    await writeFile(join(out, `${symbol}.png`), Buffer.from(png, 'base64'));
    console.log(join(out, `${symbol}.png`));
  }
} finally {
  await browser.close();
}
