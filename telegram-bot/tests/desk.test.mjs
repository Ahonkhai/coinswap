import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { sha256 } from '@noble/hashes/sha2.js';
import { createBase58check } from '@scure/base';
import { assets } from '../assets.js';
import { createDesk, watchDeposits } from '../bot/desk.mjs';
import { createDeskBot } from '../bot/desk-flow.mjs';
import { routes } from '../bot/networks.mjs';
import { USDT_TRC20 } from '../bot/tron-watch.mjs';
import { deriveEvm, deriveLtc, deriveSolana, deriveTron, families, isTronAddress, seedFrom } from '../chains/keys.mjs';
import { priceUnits } from '../market.js';
import { estimate, parseIntent } from '../tools/estimate.mjs';

const phrase = 'abandon '.repeat(11) + 'about';

const seed = seedFrom('abandon '.repeat(11) + 'about');
const b58 = createBase58check(sha256);
const btc = 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq';
function sampleQuote(amount) {
  const time = Date.now();
  return estimate(
    parseIntent({ from: 'USDT', to: 'BTC', amount }),
    [
      ['USDT', 1],
      ['BTC', 90000],
    ].map(([symbol, price]) => ({ symbol, price: priceUnits(price), source: 'Kraken', time })),
    time,
  );
}

test('TRON addresses hash the Ethereum key behind 0x41 on the TRON path', () => {
  const sameKey = deriveTron(seed, 0, 60);
  const evm = deriveEvm(seed, 0);
  assert.equal(Buffer.from(b58.decode(sameKey.address)).toString('hex'), '41' + evm.address.slice(2).toLowerCase());
  assert.equal('0x' + sameKey.privateKey, evm.privateKey);
  const third = deriveTron(seed, 3);
  assert.equal(third.path, "m/44'/195'/0'/0/3");
  assert.ok(isTronAddress(third.address));
  assert.notEqual(third.address, deriveTron(seed, 4).address);
  assert.equal(Buffer.from(b58.decode(USDT_TRC20)).toString('hex'), '41a614f803b6fd780986a42c78ec9c7f77e6ded13c');
  assert.ok(!isTronAddress(USDT_TRC20.slice(0, -1) + (USDT_TRC20.endsWith('t') ? 'u' : 't')));
  assert.ok(!isTronAddress('0x' + 'a'.repeat(40)));
});

// Each key family counts its own deposit indexes, as the real vault does.
function fakeVault() {
  const next = {};
  return {
    fileBytes: () => Buffer.from('encrypted test backup'),
    async allocate(family) {
      const index = (next[family] = (next[family] ?? 0) + 1);
      return { index, address: families[family].derive(seed, index).address };
    },
    hot: (family) => ({ index: 0, address: families[family].derive(seed, 0).address }),
    reveal: (target) =>
      target === 'mnemonic' ? phrase : families[target.family].derive(seed, target.index).privateKey,
  };
}

test('pending vault writes count against only their own chat, and failure frees the slot', async (t) => {
  let calls = 0;
  const vault = {
    async allocate() {
      const index = ++calls;
      if (index === 1) throw new Error('write failed');
      return { index, address: `test-address-${index}` };
    },
  };
  const desk = createDesk({ file: ':memory:', vault });
  t.after(() => desk.close());
  const open = (chatId) =>
    desk.open({
      chatId,
      network: 'TRC20',
      recipient: { address: btc },
      quote: sampleQuote('10'),
    });
  const results = await Promise.allSettled([open(81), open(81), open(81), open(81), open(82)]);
  assert.equal(results[0].reason.message, 'write failed');
  assert.equal(results[3].reason.code, 'too-many-open');
  assert.equal(calls, 4);
  assert.equal(results[4].value.chatId, 82);
  await open(81);
  await assert.rejects(open(81), { code: 'too-many-open' });
});

function deskChat(gramWallet = '') {
  const t = { time: Date.UTC(2026, 0, 8, 12), photos: [], texts: [], answers: [], cleared: [] };
  let seq = 0;
  t.desk = createDesk({ file: ':memory:', vault: fakeVault(), gramWallet, now: () => t.time });
  t.prices = [
    ['USDT', 1],
    ['USDC', 1],
    ['BTC', 90000],
    ['ETH', 3000],
    ['SOL', 150],
    ['LTC', 80],
    ['DOGE', 0.1],
    ['XRP', 2],
    ['ADA', 0.5],
    ['XMR', 200],
    ['GRAM', 1],
    ['SHIB', 0.00002],
    ['SUI', 2],
    ['DAI', 1],
  ];
  const api = {
    document: (id, bytes, name, caption) => (t.document = { id, bytes, name, caption }),
    answer: (id, text) => t.answers.push({ id, text }),
    text: (id, value, keyboard) => t.texts.push({ id, text: value.text ?? value, ...(keyboard && { keyboard }) }),
    remove: (id, mid) => t.cleared.push(mid),
    photo: (id, previousId, photo, value, keyboard) => {
      const mid = 100 + t.photos.length;
      if (previousId) api.remove(id, previousId);
      t.photos.push({ id, mid, photo, caption: value.text ?? value, buttons: keyboard.flat() });
      return mid;
    },
  };
  t.api = api;
  const handle = createDeskBot({
    api,
    adminId: 77,
    desk: t.desk,
    after: () => () => {},
    readPrices: () =>
      t.prices.map(([symbol, price]) => ({ symbol, price: priceUnits(price), source: 'Kraken', time: t.time })),
    now: () => t.time,
  });
  t.announce = handle.announce;
  t.adminTap = (data, id) =>
    handle({
      update_id: ++seq,
      callback_query: {
        id: String(seq),
        data,
        from: { id },
        message: { message_id: 12, chat: { type: 'private', id } },
      },
    });
  t.latest = (id = 81) => t.photos.findLast((p) => p.id === id);
  t.say = (text, id = 81) =>
    handle({ update_id: ++seq, message: { message_id: seq, chat: { type: 'private', id }, from: { id }, text } });
  t.tap = (label, id = 81) => {
    const { mid, buttons } = t.latest(id);
    const button = buttons.find((b) => b.text === label);
    assert.ok(button, `missing button: ${label}`);
    return handle({
      update_id: ++seq,
      callback_query: {
        id: String(seq),
        data: button.callback_data,
        message: { chat: { type: 'private', id }, message_id: mid },
        from: { id },
      },
    });
  };
  return t;
}

test('a delayed tap acknowledgement does not block the next swap step', async () => {
  const t = deskChat();
  await t.say('/start');
  let release;
  const pending = new Promise((resolve) => (release = resolve));
  t.api.answer = () => pending;
  try {
    const step = t.tap('BTC').then(() => t.tap('⬅️ Back'));
    await Promise.race([step, new Promise((resolve) => setImmediate(resolve))]);
    assert.match(t.latest().caption, /Which coin are you sending\?/);
    assert.notEqual(t.latest().mid, t.photos[0].mid);
  } finally {
    release();
  }
});

test('guided swap: coin, network, receive coin, address, amount, confirm; a coin with one network skips that question', async () => {
  const t = deskChat();
  await t.say('hello');
  assert.equal(t.latest().photo, 'cover');
  assert.match(t.latest().caption, /Which coin are you sending\?/);
  assert.deepEqual(
    t.latest().buttons.map((b) => b.text),
    ['USDT', 'SOL', 'USDC', 'BTC', 'ETH', 'LTC', 'DOGE', 'XRP', 'ADA', 'XMR', 'SHIB', 'SUI', 'DAI', 'Contact Support'],
  );
  await t.tap('BTC');
  assert.match(t.latest().caption, /Which coin do you want to get\?\nYou send BTC on Bitcoin\./);
  await t.tap('⬅️ Back');
  assert.match(t.latest().caption, /Which coin are you sending\?/);
  await t.tap('USDT');
  assert.match(t.latest().caption, /Which network is your USDT on\?/);
  assert.deepEqual(
    t.latest().buttons.map((b) => b.text),
    ['TRON (TRC-20)', 'Ethereum (ERC-20)', 'BNB Chain (BEP-20)', 'Solana', 'TON', 'Polygon', 'Arbitrum', '⬅️ Back'],
  );
  await t.tap('TRON (TRC-20)');
  assert.match(t.latest().caption, /You send USDT on TRON \(TRC-20\)\./);
  assert.ok(!t.latest().buttons.some((b) => b.text === 'USDT'));
  await t.tap('BTC');
  assert.equal(t.latest().photo, 'quote-BTC');
  assert.match(t.latest().caption, /Paste your BTC address\nNetwork: Bitcoin/);
  assert.deepEqual(
    t.latest().buttons.map((b) => b.text),
    ['⬅️ Back'],
  );
  await t.say('not-an-address');
  assert.match(t.latest().caption, /Not a valid BTC address/);
  await t.say(btc);
  await t.say('/top');
  assert.match(t.texts.at(-1).text, /No 24h prices/);
  assert.equal(t.latest().photo, 'amount-USDT');
  assert.match(t.latest().caption, /Floating rate: 1 USDT ≈ 0\.000011111111 BTC/);
  await t.say('lots');
  assert.match(t.latest().caption, /Type only a number, like 100\./);
  await t.say('100');
  assert.equal(t.latest().photo, 'draft-USDT-BTC');
  assert.match(t.latest().caption, /Send: 100 USDT · TRON \(TRC-20\)\n📥 Get: ≈ 0\.\d+ BTC · Bitcoin/);
  const feeLine = '\n0.3% fee';
  assert.ok(t.latest().caption.includes(feeLine));
  assert.deepEqual(
    t.latest().buttons.map((b) => [b.text, b.style]),
    [
      ['✅ Confirm', 'success'],
      ['✏️ Change amount', undefined],
      ['❌ Start over', 'danger'],
    ],
  );
  assert.ok(t.latest().caption.includes(btc));
  await t.tap('✅ Confirm');

  const order = t.desk.latestFor(81);
  assert.equal(order.status, 'awaiting');
  assert.equal(order.sendUnits, 100_000_000n);
  assert.equal(order.recipient, btc);
  assert.equal(order.address, deriveTron(seed, 1).address);
  assert.match(t.latest().caption, new RegExp(`Order ${order.short} · ⏳ Waiting for deposit`));
  assert.ok(t.latest().caption.includes(feeLine));
  assert.ok(t.latest().caption.includes(`Send exactly 100 USDT\nNetwork: TRON (TRC-20)\n${order.address}`));
  assert.deepEqual(
    t.latest().buttons.map((b) => b.text),
    ['📋 Copy address', '📋 Copy amount', '🔄 New swap'],
  );
  assert.ok(t.texts.some((m) => m.id === 77 && m.text.includes(order.address)));
  assert.ok(!t.texts.some((m) => m.text.includes(deriveTron(seed, 1).privateKey)));

  const orderCard = t.latest().mid;
  await t.tap('🔄 New swap');
  assert.notEqual(t.latest().mid, orderCard);
  assert.equal(t.latest().photo, 'cover');
  assert.ok(!t.cleared.includes(orderCard));
  await t.say('/status');
  assert.match(t.texts.at(-1).text, new RegExp(`Order ${order.short} · ⏳ Waiting for deposit`));
});

test('receive Monero: carry the selected subaddress and 12-place payout through confirmation', async (ctx) => {
  const t = deskChat();
  ctx.after(() => t.desk.close());
  const recipient = families.xmr.derive(seed, 1).address;
  await t.say('/start');
  await t.tap('BTC');
  await t.tap('Monero (XMR)');
  assert.match(t.latest().caption, /Network: Monero/);
  await t.say(recipient);
  await t.say('0.00001201');
  await t.tap('✅ Confirm');
  const order = t.desk.latestFor(81);
  assert.equal(order.receiveAsset, 'XMR');
  assert.equal(order.recipient, recipient);
  assert.equal(order.receiveAmount, '0.0053882865');
});

test('back walks one step at a time and /cancel ends a swap in progress', async () => {
  const t = deskChat();
  await t.say('/start');
  await t.tap('USDT');
  await t.tap('TRON (TRC-20)');
  await t.tap('BTC');
  await t.tap('⬅️ Back');
  assert.match(t.latest().caption, /Which coin do you want to get\?/);
  await t.tap('⬅️ Back');
  assert.match(t.latest().caption, /Which network is your USDT on\?/);
  await t.tap('⬅️ Back');
  assert.match(t.latest().caption, /Which coin are you sending\?/);
  const sendText = t.api.text;
  t.api.text = () => {
    throw new Error('offline');
  };
  await assert.rejects(t.say('/cancel'), /offline/);
  assert.ok(!t.cleared.includes(t.latest().mid));
  t.api.text = sendText;
  await t.say('/cancel');
  assert.equal(t.texts.at(-1).text, 'Canceled. Send /start to begin again.');
  assert.ok(t.cleared.includes(t.latest().mid));
});

test('watcher: key at first sight with retry, credit only on agreement, queued notices retried', async () => {
  const t = deskChat();
  const quote = sampleQuote('100');
  const order = await t.desk.open({ chatId: 81, quote, recipient: { address: btc, tag: '' }, network: 'TRC20' });
  let found = { seen: 100_000_000n, confirmed: null, txs: [] };
  const asked = [];
  const seen = [];
  const owner = [];
  const customer = [];
  const controller = new AbortController();
  let cycles = 0;
  await watchDeposits({
    desk: t.desk,
    signal: controller.signal,
    interval: 5,
    now: () => t.time,
    check: async (o, { confirm }) => {
      asked.push(confirm);
      return confirm ? found : { ...found, confirmed: null };
    },
    onSeen: async (o, units) => {
      seen.push(units);
      if (seen.length === 1) throw new Error('telegram down');
    },
    tellOwner: async (o) => {
      owner.push(o.received);
      if (owner.length === 1) throw new Error('telegram down');
    },
    tellCustomer: async (o) => {
      customer.push(o.status);
      throw Object.assign(new Error('bot blocked'), { status: 403 });
    },
    pause: async (ms) => {
      if (ms !== 5) return;
      cycles++;
      if (cycles === 2) found = { seen: 100_000_000n, confirmed: 100_000_000n, txs: [] };
      if (cycles === 5) controller.abort();
    },
  });
  assert.deepEqual(seen, [100_000_000n, 100_000_000n]);
  assert.deepEqual(asked, [false, false, true]);
  assert.equal(t.desk.get(order.short).status, 'received');
  assert.notEqual(t.desk.get(order.short).keySentAt, null);
  assert.deepEqual(owner, ['100', '100']);
  assert.equal(t.desk.get(order.short).seenUnits, 100_000_000n);
  assert.deepEqual(customer, ['awaiting', 'received']);
  assert.deepEqual(t.desk.unnotified(), []);
});

test('an already-settled discovery credits only its confirmed portion before the next scan', async (ctx) => {
  const t = deskChat();
  ctx.after(() => t.desk.close());
  const order = await t.desk.open({
    chatId: 81,
    quote: sampleQuote('100'),
    recipient: { address: btc },
    network: 'TRC20',
  });
  const controller = new AbortController(),
    told = [];
  await watchDeposits({
    desk: t.desk,
    signal: controller.signal,
    now: () => t.time,
    check: async () => ({ seen: order.sendUnits, confirmed: order.sendUnits / 2n, txs: [] }),
    onSeen: async () => told.push('seen'),
    tellOwner: async (o) => told.push(`owner ${o.received}`),
    tellCustomer: async (o) => told.push(`customer ${o.received}`),
    pause: async () => controller.abort(),
  });
  assert.equal(t.desk.get(order.short).status, 'awaiting');
  assert.equal(t.desk.get(order.short).received, '50');
  assert.deepEqual(told, ['seen', 'owner 50', 'customer 50']);
});

test('a ready chain publishes its customer card while a different chain and the owner DM are blocked', async (t) => {
  const desk = createDesk({ file: ':memory:', vault: fakeVault() });
  t.after(() => desk.close());
  const slow = Promise.withResolvers(),
    owner = Promise.withResolvers(),
    customer = Promise.withResolvers();
  const ctrl = new AbortController();
  for (const network of ['TRC20', 'ERC20'])
    await desk.open({ chatId: 81, quote: sampleQuote('10'), recipient: { address: btc }, network });
  const scanning = watchDeposits({
    desk,
    signal: ctrl.signal,
    check: async (o) => {
      if (o.network === 'TRC20') await slow.promise;
      return { seen: o.sendUnits, confirmed: o.sendUnits, txs: [] };
    },
    onSeen: async () => {},
    tellOwner: () => owner.promise,
    tellCustomer: (o) => customer.resolve(o),
    pause: async () => ctrl.abort(),
  });
  try {
    // Local scans and sends require only microtasks. No timeout or real provider.
    const first = await Promise.race([customer.promise, new Promise((resolve) => setImmediate(() => resolve(null)))]);
    assert.equal(first?.network, 'ERC20');
    assert.equal(first.status, 'received');
  } finally {
    slow.resolve();
    owner.resolve();
    await scanning;
  }
});

test('active summaries separate customers, exclude paid orders and cap details without understating the count', async (t) => {
  const desk = createDesk({ file: ':memory:', vault: fakeVault() });
  t.after(() => desk.close());
  const open = (id) =>
    desk.open({ chatId: id, quote: sampleQuote('10'), recipient: { address: btc }, network: 'TRC20' });
  const first = await open(10);
  desk.credit(first.short, first.sendUnits, []);
  const second = await open(10);
  desk.credit(second.short, second.sendUnits / 2n, []);
  const third = await open(10),
    fourth = await open(10),
    other = await open(11);
  const summary = desk.activeFor(10);
  assert.equal(summary.total, 4);
  assert.equal(summary.rows.length, 3);
  assert.equal(summary.rows[0].stage, 'payout pending');
  desk.markPaid(first.short, 'test');
  assert.deepEqual(
    new Set(desk.activeFor(10).rows.map((r) => r.ref)),
    new Set([second.short, third.short, fourth.short]),
  );
  assert.deepEqual(
    desk.activeFor(11).rows.map((r) => r.ref),
    [other.short],
  );
  assert.equal(desk.activeFor(12).total, 0);
  assert.ok(!JSON.stringify(summary).includes(btc));
});

test('pausing issuance preserves existing deposits and blocks allocation until resumed', async (t) => {
  let accepting = true;
  const desk = createDesk({ file: ':memory:', vault: fakeVault(), accepting: () => accepting });
  t.after(() => desk.close());
  const open = () => desk.open({ chatId: 81, quote: sampleQuote('10'), recipient: { address: btc }, network: 'TRC20' });
  const existing = await open();
  accepting = false;
  await assert.rejects(open(), { code: 'desk-paused' });
  assert.equal(desk.watching().length, 1);
  assert.equal(desk.credit(existing.short, existing.sendUnits, []).status, 'received');
  assert.equal(desk.markPaid(existing.short, 'test-ref').status, 'paid');
  accepting = true;
  assert.equal((await open()).index, existing.index + 1);
});

test('each deposit stage replaces the persisted order card once, even after a new swap starts', async () => {
  const t = deskChat();
  await t.say('/start');
  for (const label of ['USDT', 'TRON (TRC-20)', 'BTC']) await t.tap(label);
  await t.say(btc);
  await t.say('100');
  await t.tap('✅ Confirm');
  const { short, cardId } = t.desk.latestFor(81);
  assert.equal(cardId, t.latest().mid);
  const card = () => t.photos.findLast((p) => p.mid === t.desk.get(short).cardId);
  const labels = () => card().buttons.map((b) => b.text);

  t.desk.seen(short, 100_000_000n);
  await t.announce(t.desk.get(short));
  const detected = new RegExp(`^Order ${short} · 🟡 Deposit seen\\n100 USDT seen`);
  assert.match(card().caption, detected);
  assert.deepEqual(labels(), ['🔄 New swap'], 'a detected full deposit must not offer the original amount again');
  assert.notEqual(card().mid, cardId);
  assert.equal(t.cleared.at(-1), cardId);
  const detectedId = card().mid;

  // The customer moved on to a new swap: the old card is still brought up to date, without stale buttons.
  await t.tap('🔄 New swap');
  const cover = t.latest();
  t.desk.credit(short, 100_000_000n, []);
  await t.announce(t.desk.get(short));
  const confirmed = new RegExp(`^Order ${short} · 🟢 Payout pending\\n100 USDT confirmed`);
  assert.match(card().caption, confirmed);
  assert.deepEqual(labels(), []);
  assert.equal(t.cleared.at(-1), detectedId);
  assert.ok(!t.cleared.includes(cover.mid));
  const confirmedId = card().mid;

  await t.say(`/paid ${short} abc123`, 77);
  assert.match(card().caption, new RegExp(`^Order ${short} · ✅ Done\\n[^]*Transaction: abc123`));
  assert.equal(t.cleared.at(-1), confirmedId);
  assert.deepEqual(
    t.texts.filter((m) => m.id === 81),
    [],
    'no duplicate text alongside the new photo',
  );
});

test('retrying Confirm after Telegram rejects the card reuses the issued order and its deposit address', async (ctx) => {
  const t = deskChat();
  ctx.after(() => t.desk.close());
  await t.say('/start');
  for (const label of ['USDT', 'TRON (TRC-20)', 'BTC']) await t.tap(label);
  await t.say(btc);
  await t.say('100');
  const review = t.latest().mid;
  const send = t.api.photo;
  t.api.photo = () => {
    throw Object.assign(new Error('rate limit'), { status: 429 });
  };
  await assert.rejects(t.tap('✅ Confirm'), { status: 429 });
  const issued = t.desk.latestFor(81);
  assert.equal(issued.cardId, null);
  assert.ok(!t.cleared.includes(review));
  await t.say('/cancel');
  assert.ok(t.texts.at(-1).text.includes(issued.short));
  t.api.photo = send;
  await t.tap('✅ Confirm');
  assert.deepEqual(
    t.desk.recent().map((o) => o.short),
    [issued.short],
  );
  assert.ok(t.latest().caption.includes(issued.address));
  assert.equal(t.desk.get(issued.short).cardId, t.latest().mid);
  assert.equal(t.cleared.at(-1), review);
});

test('a short deposit asks for the rest, when detected and again when confirmed', async () => {
  const t = deskChat();
  const quote = sampleQuote('100');
  const { short, address } = await t.desk.open({
    chatId: 81,
    quote,
    recipient: { address: btc, tag: '' },
    network: 'TRC20',
  });
  t.desk.seen(short, 40_000_000n);
  await t.announce(t.desk.get(short));
  const seenCard = t.latest();
  assert.equal(t.desk.get(short).cardId, seenCard.mid);
  assert.match(seenCard.caption, /🟡 Deposit seen\n40 USDT seen/);
  const rest = `Still to send: 60 USDT\nNetwork: TRON (TRC-20)\n${address}`;
  assert.ok(seenCard.caption.includes(rest));
  t.desk.credit(short, 40_000_000n, []);
  await t.announce(t.desk.get(short));
  assert.match(t.latest().caption, /🟠 Part received\n40 of 100 USDT confirmed\./);
  assert.ok(t.latest().caption.includes(rest));
  assert.equal(t.desk.get(short).cardId, t.latest().mid);
  assert.deepEqual(t.cleared, [seenCard.mid]);
  assert.equal(t.texts.length, 0);
});

test('owner commands stay private; paid orders notify the customer once', async () => {
  const t = deskChat();
  const quote = sampleQuote('10');
  const order = await t.desk.open({ chatId: 81, quote, recipient: { address: btc, tag: '' }, network: 'TRC20' });
  const key = deriveTron(seed, 1).privateKey;
  for (const command of [
    '/admin',
    `/order ${order.short}`,
    '/seed',
    `/key ${order.short}`,
    '/orders',
    `/paid ${order.short} x`,
  ]) {
    await t.say(command);
    assert.equal(t.texts.at(-1).text, 'Send /start to swap, or /help.');
  }
  await t.say(`/key ${order.short}`, 77);
  assert.ok(t.texts.at(-1).text.includes(key));
  await t.say('/orders', 77);
  assert.ok(t.texts.at(-1).text.includes(order.short));
  await t.say('/admin', 77);
  assert.match(t.texts.at(-1).text, /Watching deposits: 1\nAwaiting manual payout: 0/);
  const openOrders = t.texts.at(-1).keyboard[0][0].callback_data;
  await t.adminTap(openOrders, 77);
  const detail = t.texts.at(-1).keyboard[0][0].callback_data;
  const count = t.texts.length;
  await t.adminTap(detail, 81);
  assert.equal(t.texts.length, count);
  await t.adminTap(detail, 77);
  assert.ok(t.texts.at(-1).text.includes(btc));
  await t.say(`/order ${order.short}`, 77);
  assert.ok(t.texts.at(-1).text.includes(btc));
  assert.ok(!t.texts.at(-1).text.includes(key));
  await t.say(`/paid ${order.short.toLowerCase()} abc123`, 77);
  assert.equal(t.desk.get(order.short).status, 'paid');
  assert.ok(t.latest(81).caption.includes('Transaction: abc123'));
  assert.equal(t.desk.get(order.short).cardId, t.latest(81).mid);
  await t.say(`/paid ${order.short} again`, 77);
  assert.match(t.texts.at(-1).text, /is paid\. Nothing changed/);
});

test('desk caps unpaid orders per chat, refuses a coin on the wrong network and amounts a chain cannot take', async () => {
  const t = deskChat();
  const quote = sampleQuote('10');
  const recipient = { address: btc, tag: null };
  const network = 'TRC20';
  for (let i = 0; i < 3; i++) await t.desk.open({ chatId: 81, quote, recipient, network });
  await assert.rejects(t.desk.open({ chatId: 81, quote, recipient, network }), { code: 'too-many-open' });
  await assert.rejects(t.desk.open({ chatId: 82, quote: { ...quote, from: 'SOL' }, recipient, network }), {
    code: 'pair-not-supported',
  });
  await assert.rejects(t.desk.open({ chatId: 82, quote, recipient, network: 'OMNI' }), {
    code: 'pair-not-supported',
  });
  // An XRP address does not exist on the ledger until it holds 1 XRP.
  const xrp = { from: 'XRP', to: 'BTC', send: '0.5', receive: '0.00001' };
  await assert.rejects(t.desk.open({ chatId: 82, quote: xrp, recipient, network: 'XRP' }), { code: 'below-minimum' });
});

test('every listed coin opens an order on each of its networks, with an address and key of the right family', async () => {
  const mainWallet = 'UQDXg3UbWibqSThOsTe_uzGeAxqb7RQLdMnc6JVaAUZXhRA8';
  const t = deskChat(mainWallet);
  const used = {};
  let chat = 200;
  for (const [id, route] of Object.entries(routes)) {
    chat++;
    const several = Object.values(routes).filter((r) => r.asset === route.asset).length > 1;
    const to = route.asset === 'BTC' ? 'LTC' : 'BTC';
    await t.say('/start', chat);
    for (const button of [route.asset, ...(several ? [route.label] : []), to]) await t.tap(button, chat);
    await t.say(to === 'BTC' ? btc : deriveLtc(seed, 5).address, chat);
    const amount = { BTC: '1', ETH: '10', SHIB: '100000' }[route.asset] ?? '100';
    await t.say(amount, chat);
    assert.ok(t.latest(chat).caption.includes(`Send: ${amount} ${route.asset} · ${route.label}`), id);
    await t.tap('✅ Confirm', chat);
    const order = t.desk.latestFor(chat);
    if (id === 'GRAM') {
      assert.equal(order.address, mainWallet);
      assert.equal(order.index, null);
      assert.ok(t.latest(chat).buttons.some((b) => b.copy_text?.text === order.comment));
      await t.say(`/key ${order.short}`, 77);
      assert.match(t.texts.at(-1).text, /No per-order key/);
      continue;
    }
    const index = (used[route.family] = (used[route.family] ?? 0) + 1);
    const wallet = families[route.family].derive(seed, index);
    assert.deepEqual([order.network, order.index, order.address], [id, index, wallet.address], id);
    assert.ok(families[route.family].isAddress(order.address), id);
    assert.ok(
      t
        .latest(chat)
        .caption.includes(`Send exactly ${amount} ${route.asset}\nNetwork: ${route.label}\n${order.address}`),
      id,
    );
    await t.say(`/key ${order.short}`, 77);
    assert.ok(t.texts.at(-1).text.includes(wallet.privateKey), id);
  }
  const listed = new Set(Object.values(routes).map((r) => r.asset));
  assert.deepEqual(
    Object.keys(assets).filter((symbol) => !listed.has(symbol)),
    [],
  );
});

test('amounts are read the way people type them, and a chain minimum is explained', async () => {
  const t = deskChat();
  await t.say('/start');
  for (const button of ['XRP', 'BTC']) await t.tap(button);
  await t.say(btc);
  assert.match(t.latest().caption, /Minimum: 1 XRP/);
  await t.say('0.5');
  assert.match(t.latest().caption, /Send at least 1 XRP\./);
  await t.say('1,250.5 xrp');
  assert.match(t.latest().caption, /Send: 1250\.5 XRP · XRP Ledger/);
  await t.tap('✅ Confirm');
  assert.match(t.latest().caption, /No tag needed\./);
});

test('only the configured owner receives a recovery document, never seed text', async () => {
  const t = deskChat();
  await t.say('/seed', 81);
  assert.equal(t.document, undefined);
  await t.say('/seed', 77);
  assert.equal(t.document.id, 77);
  assert.equal(t.document.bytes.toString(), 'encrypted test backup');
  assert.equal(t.document.name, 'coinswap-recovery.vault');
  assert.deepEqual(
    t.texts.filter((m) => m.id === 77),
    [],
  );
});

test('each network issues an address from its own key family and names itself to the customer and the owner', async () => {
  const t = deskChat();
  const expected = {
    'TRON (TRC-20)': deriveTron(seed, 1),
    'Ethereum (ERC-20)': deriveEvm(seed, 1),
    'BNB Chain (BEP-20)': deriveEvm(seed, 2),
    Solana: deriveSolana(seed, 1),
    Polygon: deriveEvm(seed, 3),
    Arbitrum: deriveEvm(seed, 4),
  };
  let chat = 90;
  for (const [label, wallet] of Object.entries(expected)) {
    chat++;
    await t.say('/start', chat);
    for (const button of ['USDT', label, 'BTC']) await t.tap(button, chat);
    await t.say(btc, chat);
    await t.say('100', chat);
    assert.ok(t.latest(chat).caption.includes(`Send: 100 USDT · ${label}`));
    await t.tap('✅ Confirm', chat);
    const order = t.desk.latestFor(chat);
    assert.equal(order.address, wallet.address);
    const card = t.latest(chat).caption;
    assert.ok(card.includes(`Send exactly 100 USDT\nNetwork: ${label}\n${wallet.address}`));
    assert.ok(t.texts.some((m) => m.id === 77 && m.text.includes(`Deposit: 100 USDT · ${label}\nPayout estimate:`)));
    await t.say(`/key ${order.short}`, 77);
    assert.ok(t.texts.at(-1).text.includes(wallet.privateKey));
    t.desk.seen(order.short, 100_000_000n);
    await t.announce(t.desk.get(order.short));
    assert.ok(t.latest(chat).caption.includes(`100 USDT seen on ${label}.\nConfirms in `));
  }
});

test('an orders file from before networks keeps its TRON orders and takes the other networks', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'desk-'));
  const file = join(dir, 'desk.db');
  try {
    const tron = deriveTron(seed, 1).address;
    const old = new DatabaseSync(file);
    old.exec(`CREATE TABLE desk_orders (
      short TEXT PRIMARY KEY, chat_id INTEGER NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('awaiting', 'received', 'paid', 'expired')),
      send_asset TEXT NOT NULL, send_units TEXT NOT NULL, receive_asset TEXT NOT NULL, receive_amount TEXT NOT NULL,
      recipient TEXT NOT NULL, recipient_tag TEXT, deposit_index INTEGER NOT NULL UNIQUE,
      deposit_address TEXT NOT NULL UNIQUE, received_units TEXT NOT NULL DEFAULT '0',
      deposit_txs TEXT NOT NULL DEFAULT '[]', payout_note TEXT, key_sent_at INTEGER,
      owner_notified TEXT NOT NULL DEFAULT '0', customer_notified TEXT NOT NULL DEFAULT '0',
      seen_units TEXT NOT NULL DEFAULT '0', seen_notified INTEGER NOT NULL DEFAULT 0, card_message_id INTEGER,
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
    CREATE INDEX desk_orders_chat ON desk_orders (chat_id, created_at);
    CREATE INDEX desk_orders_status ON desk_orders (status, created_at);
    INSERT INTO desk_orders (short, chat_id, status, send_asset, send_units, receive_asset, receive_amount, recipient,
      deposit_index, deposit_address, received_units, seen_units, card_message_id, created_at, updated_at)
    VALUES ('ABC234', 81, 'awaiting', 'USDT', '100000000', 'BTC', '0.0011', '${btc}', 1, '${tron}', '40000000',
      '40000000', 555, 1000, 1000);`);
    old.close();
    const time = 2000;
    let desk = createDesk({ file, vault: fakeVault(), now: () => time });
    const kept = desk.get('ABC234');
    assert.deepEqual(
      [kept.network, kept.address, kept.index, kept.receivedUnits, kept.cardId, kept.recipient],
      ['TRC20', tron, 1, 40_000_000n, 555, btc],
    );
    assert.deepEqual(
      desk.watching().map((o) => o.short),
      ['ABC234'],
    );
    // Deposit #1 of another key family: the old file allowed each index only once.
    const quote = sampleQuote('100');
    const evm = await desk.open({ chatId: 82, quote, recipient: { address: btc, tag: '' }, network: 'ERC20' });
    assert.deepEqual([evm.index, evm.address], [1, deriveEvm(seed, 1).address]);
    desk.close();
    desk = createDesk({ file, vault: fakeVault(), now: () => time });
    assert.equal(desk.get(evm.short).network, 'ERC20');
    assert.deepEqual(desk.get(evm.short).pricing, { rate: quote.rate, fee: quote.fee, feeUsd: quote.feeUsd });
    assert.equal(desk.get('ABC234').pricing, null);
    assert.equal(desk.get('ABC234').network, 'TRC20');
    desk.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a changed price needs a fresh confirmation before issuing deposit instructions', async (ctx) => {
  const t = deskChat();
  ctx.after(() => t.desk.close());
  await t.say('/start');
  for (const button of ['USDT', 'TRON (TRC-20)', 'BTC']) await t.tap(button);
  await t.say(btc);
  await t.say('100');
  t.prices.find(([symbol]) => symbol === 'BTC')[1] = 50000;
  await t.tap('✅ Confirm');
  assert.equal(t.desk.latestFor(81), null);
  assert.match(t.latest().caption, /Get: ≈ 0\.001994 BTC/);
  await t.tap('✅ Confirm');
  assert.equal(t.desk.latestFor(81).pricing.rate, '0.00002');
});

test('a price crossing the send cap at confirmation cannot issue a wallet', async (ctx) => {
  const t = deskChat();
  ctx.after(() => t.desk.close());
  await t.say('/start');
  for (const button of ['USDT', 'TRON (TRC-20)', 'BTC']) await t.tap(button);
  await t.say(btc);
  await t.say('100000');
  t.prices.find(([symbol]) => symbol === 'USDT')[1] = 1.000001;
  await t.tap('✅ Confirm');
  assert.match(t.latest().caption, /Too large\. Send at most/);
  assert.equal(t.desk.latestFor(81), null);
});

test('desk-wide watch capacity refuses new allocations without losing existing deposit tracking', async (ctx) => {
  let n = 0;
  const desk = createDesk({
    file: ':memory:',
    vault: {
      async allocate() {
        return { index: ++n, address: `deposit-${n}` };
      },
    },
  });
  ctx.after(() => desk.close());
  const quote = sampleQuote('100');
  const open = (chatId) => desk.open({ chatId, quote, network: 'TRC20', recipient: { address: btc } });
  const pending = Array.from({ length: 100 }, (_, i) => open(i + 1));
  await assert.rejects(open(101), { code: 'desk-capacity' });
  const [first] = await Promise.all(pending);
  assert.equal(n, 100);
  assert.equal(desk.watching().length, 100);
  desk.credit(first.short, first.sendUnits, []);
  assert.equal((await open(101)).index, 101);
});
