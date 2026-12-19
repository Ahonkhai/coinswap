import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomInt } from 'node:crypto';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtempSync, rmSync } from 'node:fs';
import { chromium } from 'playwright';
import { PNG } from 'pngjs';
import jsQR from 'jsqr';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { serve } from '../tools/serve.mjs';
import { checkoutOrigin, webCheckout } from '../core/web-checkout.mjs';
import { createDesk } from '../bot/desk.mjs';
import { createDeskBot } from '../bot/desk-flow.mjs';
import { priceUnits } from '../market.js';
import { paymentImage } from '../bot/payment-image.mjs';
import { paymentPayload } from '../payment.js';

const botUsername = 'SampleDeskBot',
  address = 'So11111111111111111111111111111111111111112';
const input = { from: 'DAI', to: 'USDC', amount: '10', network: 'DAI', address, tag: '' };
function decode(bytes) {
  const img = PNG.sync.read(bytes);
  return jsQR(new Uint8ClampedArray(img.data), img.width, img.height)?.data;
}
test('web checkout binds confirmation to a current review, enforces admission and expires unused reviews', async (t) => {
  let now = 100000;
  const store = webCheckout(':memory:', () => now);
  t.after(() => store.close());
  assert.throws(() => checkoutOrigin('http://coinswap.example'));
  const site = store.site,
    peer = 'loopback';
  assert.throws(() => site.prepare(input, peer, []), { status: 503 });
  site.beat(true, false);
  for (const network of ['TRC20', 'USDC_TON', 'BEP20', '__proto__'])
    assert.throws(() => site.prepare({ ...input, from: 'USDC', to: 'SOL', network }, peer, []), { status: 400 });
  const prices = ['DAI', 'USDC'].map((symbol) => ({ symbol, price: priceUnits(1), source: 'Kraken', time: now }));
  assert.throws(() => site.prepare({ ...input, amount: '100000.000000000000000001' }, peer, prices), {
    code: 'trade-maximum',
  });
  const { reader } = site.prepare(input, peer, prices);
  const revised = prices.map((r) => (r.symbol === 'DAI' ? { ...r, price: priceUnits(2) } : r));
  assert.equal(site.confirm(reader, 1).stage, 'queued');
  await site.processOne({ latestFor: () => null, open: () => assert.fail('price changed') }, revised);
  assert.equal(site.confirm(reader, 1).stage, 'review');
  assert.equal(site.status(reader).revision, 2);
  assert.equal(site.status(reader).invoice, null);
  for (let i = 0; i < 3; i++) {
    const ticket = site.prepare(input, peer, prices);
    site.confirm(ticket.reader, 1);
  }
  assert.throws(() => site.confirm(reader, 2), { status: 429 });
  now += 600001;
  assert.throws(() => site.status(reader), { status: 410 });
});

test('phone checkout confirms once on the website, survives reload and tracks the manual payout', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'coinswap-web-test-'));
  const store = webCheckout(join(dir, 'checkout.db')),
    worker = webCheckout(join(dir, 'checkout.db'));
  worker.site.beat(true, false);
  let allocations = 0;
  const deposit = '0x' + 'ac'.repeat(20);
  const desk = createDesk({
    file: ':memory:',
    vault: {
      allocate: async (family) => {
        assert.equal(family, 'evm');
        return { index: ++allocations, address: deposit };
      },
    },
  });
  const feed = {
    read: () =>
      ['SOL', 'USDC', 'DAI'].map((symbol) => ({ symbol, price: priceUnits('1'), source: 'Kraken', time: Date.now() })),
  };
  const photos = [];
  const handle = createDeskBot({
    desk,
    checkout: worker,
    readPrices: feed.read,
    adminId: 100,
    after: () => () => {},
    api: {
      photo: async (id) => {
        photos.push(id);
        throw new Error('No Telegram customer for a web order');
      },
      text: async () => {},
      answer: async () => {},
      remove: () => {},
    },
  });
  const port = randomInt(24000, 45000),
    origin = `http://127.0.0.1:${port}`;
  const server = await serve(port, { checkout: store, feed, botUsername, origin });
  t.after(async () => {
    await server.close();
    desk.close();
    store.close();
    worker.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const post = (path, body, site = origin) =>
    fetch(origin + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: site },
      body: JSON.stringify(body),
    });
  assert.equal((await post('/api/checkout', input, 'https://elsewhere.example')).status, 403);
  assert.equal((await post('/api/checkout', { ...input, network: 'SUI' })).status, 400);
  assert.equal((await post('/api/checkout/status', { reader: 'missing' })).status, 410);
  assert.equal((await post('/api/checkout/confirm', { reader: 'missing' })).status, 400);
  assert.equal((await post('/api/checkout/confirm', { reader: 'missing', revision: 1 })).status, 410);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 700 }, reducedMotion: 'reduce' });
  page.setDefaultTimeout(6500);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(origin);
  await page.click('#from');
  await page.click('[data-symbol="DAI"]');
  await page.fill('#amount', '10');
  assert(await page.locator('#swap-availability').isHidden());
  await page.locator('#submit-swap:enabled').waitFor();
  const cardHeight = await page.locator('#quote-desk').evaluate((n) => n.offsetHeight);
  await page.getByRole('button', { name: 'Swap', exact: true }).click();
  assert.match(await page.locator('#wallet-error').textContent(), /Enter the USDC address/);
  assert.equal(await page.locator('#quote-desk').evaluate((n) => n.offsetHeight), cardHeight);
  assert.equal(allocations, 0);
  await page.fill('#swap-wallet', address);
  await Promise.all([
    page.waitForResponse((r) => r.url().endsWith('/api/checkout/confirm')),
    page.getByRole('button', { name: 'Swap', exact: true }).click(),
  ]);
  await page.getByText('Preparing your deposit address…').waitFor();
  const reader = new URL(page.url()).hash.slice('#order/'.length);
  assert.match(reader, /^[\w-]{32}$/);
  assert.match(await page.locator('#order-summary').textContent(), new RegExp(address));
  assert.equal(allocations, 0);
  assert.equal(await page.locator('#invoice').isVisible(), false);
  assert.equal(await page.locator('#confirm-web').isVisible(), false);
  assert.equal((await (await post('/api/checkout/confirm', { reader, revision: 1 })).json()).stage, 'queued');
  await worker.site.processOne(desk, feed.read());
  assert.equal(await worker.site.processOne(desk, feed.read()), false);
  assert.equal(allocations, 1);
  await page.reload();
  await page.locator('#invoice').waitFor();
  assert.equal(await page.locator('#invoice-address').textContent(), deposit);
  assert.equal(await page.textContent('#order-steps [aria-current="step"]'), 'Deposit');
  assert.equal(await page.locator('#invoice-send').textContent(), 'Send 10 DAI on Ethereum (ERC-20).');
  assert.ok((await page.locator('#invoice-receive').textContent()).includes(address));
  assert.ok(await page.getByRole('img', { name: 'Dai (DAI) deposit QR code on Ethereum (ERC-20)' }).isVisible());
  assert.equal(decode(await page.locator('.payment-plate').screenshot()), deposit);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  if (process.env.CHECKOUT_PREVIEW) await page.locator('#invoice').screenshot({ path: process.env.CHECKOUT_PREVIEW });
  const o = desk.get(store.site.status(reader).ref);
  assert.ok(o.chatId < 0);
  desk.seen(o.short, o.sendUnits);
  await handle.announce(o);
  assert.equal(store.site.status(reader).stage, 'seen');
  assert.equal(store.site.status(reader).invoice, null);
  desk.credit(o.short, o.sendUnits, []);
  await handle.announce(o);
  await page.getByText('Deposit confirmed. Your manual payout is pending.').waitFor();
  assert.equal(await page.textContent('#order-steps [aria-current="step"]'), 'Payout');
  assert.equal(await page.locator('#invoice').isVisible(), false);
  desk.markPaid(o.short, 'tx-reference');
  worker.site.reconcile(desk);
  await page.getByText('The operator marked your payout as sent.').waitFor();
  assert.deepEqual(photos, []);
  assert.deepEqual(errors, []);
});

test('a shared-wallet QR contains the required TON invoice comment, not just a shared address', async () => {
  const address = 'UQDXg3UbWibqSThOsTe_uzGeAxqb7RQLdMnc6JVaAUZXhRA8',
    comment = 'CS-150503c4-a7af-47d6-b3ee-667b3c51d311';
  assert.equal(
    decode(await paymentImage(paymentPayload({ network: 'GRAM', address, comment }), 'GRAM')),
    `ton://transfer/${address}?text=${comment}`,
  );
});

test('chat-sized recompressed photos decode the exact deposit or the entire TON invoice', async () => {
  for (const [network, payload] of [
    ['DAI', '0x' + 'a1'.repeat(20)],
    [
      'GRAM',
      'ton://transfer/UQDXg3UbWibqSThOsTe_uzGeAxqb7RQLdMnc6JVaAUZXhRA8?text=CS-150503c4-a7af-47d6-b3ee-667b3c51d311',
    ],
  ]) {
    const image = await loadImage(await paymentImage(payload, network, { short: 'ABC234', amount: '0.100000001' }));
    const canvas = createCanvas(240, Math.round((240 * image.height) / image.width));
    const ctx = canvas.getContext('2d');
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    ctx.drawImage(await loadImage(await canvas.encode('jpeg', { quality: 65 })), 0, 0);
    assert.equal(
      jsQR(ctx.getImageData(0, 0, canvas.width, canvas.height).data, canvas.width, canvas.height)?.data,
      payload,
    );
  }
});
