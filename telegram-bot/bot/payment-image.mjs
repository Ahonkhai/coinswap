// [FBP] Server-side rasterization of the same high-resolution plate used at checkout.
import { createCanvas, GlobalFonts, loadImage, PngFilter } from '@napi-rs/canvas';
import { fileURLToPath } from 'node:url';
import { drawPaymentCard } from '../payment-card.js';

const local = (path) => fileURLToPath(new URL(`../assets/${path}`, import.meta.url));
GlobalFonts.registerFromPath(local('fonts/instrument-sans.woff2'), 'Instrument');
GlobalFonts.registerFromPath(local('fonts/plex-mono.woff2'), 'Plex');
const logo = await loadImage(local('brand/lockup-pearl.png'));

export async function paymentImage(payload, network, invoice) {
  const canvas = createCanvas(1, 1);
  drawPaymentCard(canvas, payload, network, logo, invoice);
  // Flat fills and long vertical runs: one Up filter avoids testing five filters per scanline.
  return canvas.encode('png', { compressionLevel: 3, filters: PngFilter.Up });
}
