// [FBP] The same artwork goes into the Telegram PNG and the checkout canvas.
import { assets } from './assets.js';
import { routes } from './bot/networks.mjs';
import { qrMatrix } from './qr.js';

const width = 360,
  height = 508,
  scale = 3;
const paper = '#f5faf3',
  ink = '#0b241d',
  pearl = '#f1f6eb';

// An engine-turned seal, like the denomination on a banknote. Only the ink in
// the header takes the coin's colour; the contrast of the scan never depends on it.
function seal(ctx, ticker, tone) {
  ctx.save();
  ctx.translate(302, 53);
  const turn = Math.PI * 2;
  // Rotated oval dies give the seal a reeded edge without thousands of sampled vertices.
  ctx.strokeStyle = tone;
  ctx.lineWidth = 0.85;
  ctx.globalAlpha = 0.85;
  for (let cut = 0; cut < 12; cut++) {
    ctx.beginPath();
    ctx.ellipse(0, 0, 56, 35, (cut * Math.PI) / 12, 0, turn);
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
  ctx.strokeStyle = '#b7cebd';
  ctx.beginPath();
  ctx.arc(0, 0, 34, 0, turn);
  ctx.stroke();
  ctx.fillStyle = pearl;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = '16px Plex, monospace';
  ctx.fillText(ticker, 0, 0);
  ctx.restore();
}

function round(ctx, x, y, w, h, r, color) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
  ctx.fillStyle = color;
  ctx.fill();
}

function scanField(ctx, payload) {
  const { size, modules } = qrMatrix(payload);
  const side = 336,
    left = 12,
    top = 108;
  round(ctx, left, top, side, side, 12, paper);
  // Align cells to whole backing pixels. Reserve at least four clear modules
  // on every side, even when a chat client scales the card to a thumbnail.
  const cell = Math.floor(((side - 4) * scale) / (size + 8)) / scale;
  const inset = Math.round(((side - size * cell) * scale) / 2) / scale;
  ctx.save();
  ctx.translate(left + inset, top + inset);
  ctx.scale(cell, cell);
  ctx.fillStyle = ink;
  // Fill each contiguous run once. Square modules keep their contrast after JPEG recompression.
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size;) {
      if (!modules[y * size + x]) {
        x++;
        continue;
      }
      const start = x++;
      while (x < size && modules[y * size + x]) x++;
      ctx.fillRect(start, y, x - start, 1);
    }
  }
  ctx.restore();
}

export function drawPaymentCard(canvas, payload, network, logo, invoice) {
  const { asset, label } = routes[network];
  const { name, tone } = assets[asset];
  canvas.width = width * scale;
  canvas.height = height * scale;
  const ctx = canvas.getContext('2d');
  ctx.scale(scale, scale);
  ctx.fillStyle = '#15392e';
  ctx.fillRect(0, 0, width, height);
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, width, 108);
  ctx.clip();
  seal(ctx, asset, tone);
  ctx.restore();
  ctx.fillStyle = pearl;
  if (logo) ctx.drawImage(logo, 22, 19, 100, (100 * 79) / 444);
  else {
    ctx.font = '600 19px Instrument, sans-serif';
    ctx.fillText('coinswap', 22, 35);
  }
  if (invoice?.amount && invoice.short) {
    ctx.fillStyle = '#bed3c5';
    ctx.font = '14px Plex, monospace';
    ctx.fillText(`Order ${invoice.short}`, 21, 58);
    const amount = `${invoice.amount} ${asset}`;
    ctx.fillStyle = pearl;
    ctx.font = '600 31px Instrument, sans-serif';
    // Never round or truncate a payment amount to fit the image. Full precision stays in the caption.
    if (ctx.measureText(amount).width > 225) ctx.font = '600 20px Instrument, sans-serif';
    ctx.fillText(ctx.measureText(amount).width <= 225 ? amount : `Deposit ${asset}`, 20, 91);
  } else {
    ctx.font = '600 41px Instrument, sans-serif';
    ctx.fillText(name, 20, 85, 207);
  }
  scanField(ctx, payload);
  // Give the actual chain the headline position; the deposit arrow is not a button.
  ctx.strokeStyle = '#9ec9b4';
  ctx.lineWidth = 1.8;
  ctx.beginPath();
  ctx.moveTo(42, 464);
  ctx.lineTo(28, 478);
  ctx.lineTo(28, 469);
  ctx.moveTo(28, 478);
  ctx.lineTo(37, 478);
  ctx.moveTo(22, 477);
  ctx.lineTo(22, 484);
  ctx.lineTo(43, 484);
  ctx.stroke();
  ctx.font = '14px Instrument, sans-serif';
  ctx.fillStyle = '#bed3c5';
  ctx.fillText(network === 'GRAM' ? 'Deposit network · keep the comment' : 'Deposit network', 57, 467);
  ctx.fillStyle = pearl;
  ctx.font = '600 23px Instrument, sans-serif';
  ctx.fillText(label, 56, 492);
}
