import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assets } from '../assets.js';
import { priceUnits } from '../market.js';
import { MAX_AGE, REFRESH } from '../quote-settings.js';
import { createBot } from '../bot/flow.mjs';

function chat(adminId = null) {
  const t = { time: Date.UTC(2026, 0, 8, 12), photos: [], answers: [], texts: [], cleared: [] };
  t.prices = () =>
    [
      ['SOL', 150],
      ['USDC', 1],
    ].map(([symbol, price]) => ({ symbol, price: priceUnits(price), source: 'Kraken', time: t.time }));
  let seq = 0;
  const api = {
    answer: (id, text) => t.answers.push({ id, text }),
    text: (id, value, keyboard) =>
      t.texts.push({ id, ...(typeof value === 'string' ? { text: value } : value), ...(keyboard ? { keyboard } : {}) }),
    remove: (id, messageId) => t.cleared.push({ id, messageId }),
    photo: (id, previousId, photo, value, keyboard) => {
      const mid = 100 + t.photos.length;
      if (previousId) api.remove(id, previousId);
      t.photos.push({
        id,
        mid,
        photo,
        caption: value.text ?? value,
        entities: value.entities,
        buttons: keyboard.flat(),
      });
      return mid;
    },
  };
  t.api = api;
  const alarms = new Set();
  const after = (delay, run) => {
    const alarm = { at: t.time + delay, run };
    alarms.add(alarm);
    return () => alarms.delete(alarm);
  };
  t.advance = async (ms) => {
    const end = t.time + ms;
    for (;;) {
      const alarm = [...alarms].sort((a, b) => a.at - b.at)[0];
      if (!alarm || alarm.at > end) break;
      alarms.delete(alarm);
      t.time = Math.max(t.time, alarm.at);
      await alarm.run();
    }
    t.time = end;
  };
  const handle = createBot({
    api,
    adminId,
    username: 'ExampleCoinBot',
    after,
    readPrices: () => t.prices(),
    now: () => t.time,
  });
  t.latest = (id = 81) => t.photos.findLast((p) => p.id === id);
  t.say = (text, id = 81, from = id, type = 'private') =>
    handle({ update_id: ++seq, message: { message_id: seq, chat: { type, id }, from: { id: from }, text } });
  t.rawTap = (data, mid, id = 81, from = id) =>
    handle({
      update_id: ++seq,
      callback_query: {
        id: String(seq),
        data,
        message: { chat: { type: 'private', id }, message_id: mid },
        from: { id: from },
      },
    });
  t.tap = (label, id = 81) => {
    const { mid, buttons } = t.latest(id);
    const button = buttons.find((b) => b.text === label);
    assert.ok(button, `missing button: ${label}`);
    return t.rawTap(button.callback_data, mid, id);
  };
  t.pair = async () => {
    await t.say('/start');
    await t.tap('Solana');
    await t.tap('USD Coin');
  };
  return t;
}

test('all supported coins have buttons; three taps give a dated after-fee quote without typing', async () => {
  const t = chat();
  await t.say('/start');
  assert.equal(t.latest().photo, 'cover');
  assert.deepEqual(
    t.latest().buttons.map((b) => b.text),
    [...Object.values(assets).map((a) => a.name), 'Contact Support'],
  );
  await t.tap('Solana');
  assert.equal(t.latest().photo, 'SOL');
  assert(!t.latest().buttons.some((b) => b.text === 'Solana'));
  assert.ok(t.latest().buttons.some((b) => b.text === 'Monero (XMR)' && b.callback_data.endsWith(':XMR')));
  await t.tap('USD Coin');
  assert.equal(t.latest().photo, 'amount-SOL');
  assert.match(t.latest().caption, /How much SOL/);
  await t.tap('1');
  assert.equal(t.latest().photo, 'quote-USDC');
  assert.match(t.latest().caption, /149\.55 USDC/);
  assert.ok(t.latest().caption.includes('\n0.3% fee\n'));
  assert.ok(t.latest().caption.includes('Floating rate: 1 SOL ≈ 150 USDC'));
  assert.match(t.latest().caption, /12:03:00 UTC/);
  assert.equal(new Set(t.photos.map((p) => p.mid)).size, t.photos.length);
  assert.deepEqual(
    t.cleared.map((p) => p.messageId),
    t.photos.slice(0, -1).map((p) => p.mid),
  );
  await t.tap('Change amount');
  assert.equal(t.latest().photo, 'amount-SOL');
  await t.say('0.25');
  assert.match(t.latest().caption, /37\.3875 USDC/);
  await t.tap('Start over');
  assert.equal(t.latest().photo, 'cover');
});

test('wrong amounts keep the pair and let the user retry or go back', async () => {
  const t = chat();
  await t.pair();
  for (const bad of ['0', '0.0000000001', '1e2', 'x'.repeat(4096)]) {
    await t.say(bad);
    assert.match(t.latest().caption, /SOL → USDC\nTry a number/);
    assert.equal(t.latest().photo, 'amount-SOL');
  }
  await t.say('0.000000001');
  assert.match(t.latest().caption, /Too small/);
  await t.tap('Back');
  assert.match(t.latest().caption, /Which coin do you want/);
  await t.tap('Back');
  assert.equal(t.latest().photo, 'cover');
});

test('check again reads current prices and never repeats an expired one', async () => {
  const t = chat();
  const snapshot = t.prices();
  t.prices = () => snapshot;
  await t.pair();
  await t.tap('10');
  assert.match(t.latest().caption, /1495\.5 USDC/);
  t.time += MAX_AGE;
  await t.tap('Check again');
  assert.match(t.latest().caption, /10 SOL → USDC\nLive price unavailable/);
  assert.match(t.latest().caption, /Last seen: 1 SOL ≈ 150 USDC before fees\n2026-01-08 12:00:00 UTC/);
  assert(!t.latest().buttons.some((b) => b.text === 'Review draft'));
  assert.equal(t.latest().photo, 'unavailable');
  assert.doesNotMatch(t.latest().caption, /1495/);
  for (const row of snapshot) row.time = t.time;
  snapshot[0].price = priceUnits(100);
  await t.tap('Check again');
  assert.match(t.latest().caption, /997 USDC/);
  assert.equal(t.latest().photo, 'quote-USDC');
});

test('old buttons, other chats and expired sessions cannot change a quote', async () => {
  const t = chat();
  await t.say('/start');
  const { mid, buttons } = t.latest();
  await t.tap('Solana');
  await t.say('/start', 82);
  const before = t.photos.length;
  const data = buttons[0].callback_data;
  await t.rawTap(data, mid);
  await t.rawTap(data, mid, 82);
  await t.rawTap(data, mid, 81, 82);
  assert.equal(t.photos.length, before);
  assert.match(t.answers.at(-1).text, /newest card/);
  await t.tap('Bitcoin', 82);
  assert.equal(t.latest(82).photo, 'BTC');
  assert.equal(t.latest().photo, 'SOL');
  t.time += 30 * 60_000;
  await t.tap('USD Coin');
  assert.match(t.answers.at(-1).text, /\/start/);
  await t.say('/start');
  assert.equal(t.latest().photo, 'cover');
});

test('admin uses the private numeric sender, and without an owner nobody is admin', async () => {
  const t = chat(81);
  await t.say('/id', 82);
  assert.deepEqual(t.texts.at(-1), { id: 82, text: 'Your ID: 82' });
  await t.say('/admin', 82);
  assert.doesNotMatch(t.texts.at(-1).text, /Prices ready/);
  const count = t.texts.length;
  await t.say('/admin', 81, 82);
  await t.say('/admin', 81, 81, 'group');
  assert.equal(t.texts.length, count);
  await t.say('/admin', 81);
  assert.ok(t.texts.at(-1).text.includes(`Prices ready: 2 of ${Object.keys(assets).length} coins.`));
  assert.match(t.texts.at(-1).text, /Quote-only mode · no deposits or payouts/);
  const ownerless = chat();
  await ownerless.say('/admin');
  assert.doesNotMatch(ownerless.texts.at(-1).text, /Prices ready/);
});

test('review opens an unsent draft for the quoted networks, without a payment or success alert', async () => {
  const t = chat();
  await t.say('/swap 1 SOL USDC');
  const quote = t.latest();
  const oldTap = quote.buttons.find((b) => b.text === 'Review draft').callback_data;
  await t.tap('Review draft');
  const draft = t.latest();
  assert.notEqual(draft.mid, quote.mid);
  assert.equal(draft.photo, 'draft-SOL-USDC');
  assert.match(draft.caption, /Not sent/);
  assert.match(draft.caption, /1 SOL on Solana/);
  assert.match(draft.caption, /149\.55 USDC on Solana/);
  assert.ok(draft.caption.includes('\n0.3% fee\n'));
  assert.match(draft.caption, /12:03:00 UTC/);
  assert(!draft.buttons.some((b) => b.text === 'Review draft'));
  await t.rawTap(oldTap, quote.mid);
  assert.equal(t.latest(), draft);
  await t.say('/status');
  assert.equal(t.texts.at(-1).text, draft.caption);
  await t.tap('Change amount');
  await t.tap('10');
  assert.match(t.latest().caption, /1495\.5 USDC/);
  await t.tap('Review draft');
  await t.tap('New swap');
  assert.equal(t.latest().photo, 'cover');
});

test('a refreshed cross-network draft names both networks without carrying its old expiry warning', async () => {
  const t = chat();
  t.prices = () => ['USDT', 'USDC'].map((symbol) => ({ symbol, price: priceUnits(1), source: 'Kraken', time: t.time }));
  await t.say('/swap 100 USDT USDC');
  t.time += MAX_AGE;
  await t.tap('Review draft');
  assert.match(t.latest().caption, /Price expired/);
  await t.tap('Review draft');
  assert.match(t.latest().caption, /Send: 100 USDT on TRON\nReceive about: 99\.7 USDC on Solana/);
  assert.doesNotMatch(t.latest().caption, /expired/i);
});

test('draft status is private, expires with the price, and disappears when canceled', async () => {
  const t = chat();
  await t.say('/swap 1 SOL USDC');
  await t.tap('Review draft');
  const draft = t.latest();
  await t.say('/status', 82);
  assert.match(t.texts.at(-1).text, /No swap draft/);
  t.time += MAX_AGE;
  await t.say('/status');
  assert.match(t.texts.at(-1).text, /Not sent[\s\S]*Price expired/);
  assert.doesNotMatch(t.texts.at(-1).text, /149\.55|0\.45/);
  await t.tap('Check again');
  assert.match(t.latest().caption, /Not sent[\s\S]*12:06:00 UTC/);
  const current = t.latest();
  const sendText = t.api.text;
  t.api.text = () => {
    throw new Error('offline');
  };
  await assert.rejects(t.say('/cancel'), /offline/);
  assert.ok(!t.cleared.some((m) => m.messageId === current.mid));
  t.api.text = sendText;
  await t.say('/cancel');
  assert.match(t.texts.at(-1).text, /Canceled. No coins sent/);
  const closed = t.latest();
  assert.notEqual(closed.mid, current.mid);
  assert.deepEqual(t.cleared.at(-1), { id: 81, messageId: current.mid });
  assert.match(closed.caption, /Draft canceled/);
  assert.deepEqual(closed.buttons, []);
  await t.rawTap(current.buttons[0].callback_data, current.mid);
  assert.equal(t.latest(), closed);
  await t.say('/status');
  assert.match(t.texts.at(-1).text, /No swap draft/);
});

test('opening an expired quote asks again at the new price; no draft with a missing price', async () => {
  const t = chat();
  await t.pair();
  await t.tap('1');
  t.time += MAX_AGE;
  const rows = t.prices();
  rows[0].price = priceUnits(100);
  t.prices = () => rows;
  await t.tap('Review draft');
  assert.match(t.latest().caption, /^Price expired\.[\s\S]*99\.7 USDC/);
  assert(t.latest().buttons.some((b) => b.text === 'Review draft'));
  t.time += MAX_AGE;
  await t.tap('Review draft');
  assert.match(t.latest().caption, /Live price unavailable/);
  assert(!t.latest().buttons.some((b) => b.text === 'Review draft'));
  await t.say('/status');
  assert.match(t.texts.at(-1).text, /No swap draft/);
});

test('an outage never borrows a rate from another direction or extends its age', async () => {
  const t = chat();
  await t.say('/swap 2 SOL USDC');
  t.prices = () => [];
  await t.say('/swap 7 USDC SOL');
  assert.match(t.latest().caption, /7 USDC → SOL/);
  assert.doesNotMatch(t.latest().caption, /Last seen/);
  await t.say('/swap 9 SOL USDC');
  assert.match(t.latest().caption, /9 SOL → USDC[\s\S]*Last seen: 1 SOL/);
  t.time += 60 * 60_000;
  await t.say('/swap 9 SOL USDC');
  assert.doesNotMatch(t.latest().caption, /Last seen|150|before fees/);
  assert(!t.latest().buttons.some((b) => b.text === 'Review draft'));
});

test('/top ranks fresh 24h moves by size in both directions without losing a swap draft', async () => {
  const t = chat();
  await t.pair();
  const oldPrices = t.prices();
  const change = (symbol, n, time = t.time) => ({ symbol, change: n, time, source: 'CoinGecko', price: priceUnits(1) });
  t.prices = () => [
    ...oldPrices,
    { ...change('BTC', 20), source: 'Bitstamp' },
    change('BTC', 2),
    change('XRP', -7.5),
    change('LTC', null),
    change('ETH', 50, t.time - MAX_AGE),
    change('ADA', 100, t.time + 100),
    change('DOGE', 3),
    change('SOL', 1),
    change('USDC', 0),
    change('USDT', -0.1),
    { ...change('SOL', 50), source: 'Bitstamp' },
  ];
  await t.say('/top');
  const board = t.texts.at(-1),
    box = board.entities.find((e) => e.type === 'pre');
  const chart = board.text.slice(box.offset, box.offset + box.length).split('\n');
  assert.deepEqual(
    chart.map((line) => line.trim().split(/\s+/)[0]),
    ['XRP', 'DOGE', 'BTC', 'SOL', 'USDT', 'USDC'],
  );
  assert.match(chart[0], /━━━━━│\s+-7\.5%$/);
  assert.match(chart[1], /│━━\s+\+3%$/);
  assert.match(chart[5], /\s│\s+0%$/);
  assert.match(board.text, /Market mood: Mixed\n3 up · 2 down · 1 flat/);
  t.prices = () => [{ ...change('SOL', -3.2), source: 'Bitstamp' }];
  await t.say('/top');
  assert.match(t.texts.at(-1).text, /SOL\s+━━━━━│\s+-3\.2%/);
  assert.match(t.texts.at(-1).text, /Limited coverage/);
  t.prices = () => oldPrices;
  await t.say('/top');
  assert.match(t.texts.at(-1).text, /No 24h prices/);
  await t.say('/help');
  assert.match(t.texts.at(-1).text, /\/swap 1 SOL USDC/);
  await t.tap('1');
  await t.tap('Review draft');
  assert.match(t.latest().caption, /Not sent/);
});

test('a shortcut cannot swap on its own, and a bad pair does not replace a valid quote', async () => {
  const t = chat();
  await t.say('/swap');
  assert.equal(t.latest().photo, 'cover');
  await t.say('/swap 1 sol usdc');
  const q = t.latest();
  assert.match(q.caption, /1 SOL → about 149\.55 USDC/);
  await t.say('/swap 2 SOL SOL');
  assert.equal(t.latest(), q);
  await t.say('/swap 2 BTC POTATO');
  assert.equal(t.latest(), q);
  await t.say('/status');
  assert.match(t.texts.at(-1).text, /No swap draft/);
  await t.tap('Review draft');
  assert.match(t.latest().caption, /Not sent[\s\S]*149\.55 USDC on Solana/);
});

test('Monero recipient is private to its draft, survives repricing, and exports untruncated', async () => {
  const t = chat();
  const prices = () =>
    ['SOL', 'XMR'].map((symbol) => ({
      symbol,
      price: priceUnits(symbol === 'XMR' ? 300 : 150),
      source: 'Kraken',
      time: t.time,
    }));
  t.prices = prices;
  await t.say('/swap 1 SOL XMR');
  await t.tap('Review draft');
  await t.tap('Add recipient');
  await t.say('bad *_input');
  assert.match(t.latest().caption, /does not match/);
  assert(!t.latest().caption.includes('*_input'));
  const address = '4' + 'Ab'.repeat(52) + 'C';
  await t.say(address);
  const card = t.latest();
  assert(card.entities.some((e) => e.type === 'code' && card.caption.slice(e.offset, e.offset + e.length) === address));
  assert.deepEqual(
    card.buttons.find((b) => b.text === 'Copy address'),
    { text: 'Copy address', copy_text: { text: address } },
  );
  await t.say('/status', 82);
  assert(!t.texts.at(-1).text.includes(address));
  await t.tap('Export Markdown');
  const exported = t.texts.at(-1);
  assert(exported.text.includes('`' + address + '`') && exported.text.includes('Do not send funds.'));
  assert.deepEqual(exported.entities, [{ type: 'pre', offset: 0, length: exported.text.length }]);
  t.time += MAX_AGE;
  const count = t.texts.length;
  await t.tap('Export Markdown');
  assert.equal(t.texts.length, count);
  assert.match(t.answers.at(-1).text, /expired/);
  t.prices = () => [];
  await t.tap('Check again');
  assert(!t.latest().buttons.some((b) => b.text === 'Export Markdown'));
  await t.say('/status');
  assert.match(t.texts.at(-1).text, /Draft · SOL → XMR\nPrice unavailable/);
  t.prices = prices;
  await t.tap('Check again');
  assert(t.latest().caption.includes(address));
  await t.tap('Edit recipient');
  await t.tap('Remove recipient');
  assert(!t.latest().caption.includes(address));
  await t.tap('New swap');
  await t.tap('Monero');
  await t.tap('Solana');
  await t.say('0.123456789012');
  assert.match(t.latest().caption, /0\.123456789012 XMR → about/);
});

test('an XRP tag is copied separately and a new draft never inherits it', async () => {
  const t = chat();
  t.prices = () => ['SOL', 'XRP'].map((symbol) => ({ symbol, price: priceUnits(1), source: 'Kraken', time: t.time }));
  const address = 'r' + 'B'.repeat(32);
  await t.say('/swap 1 SOL XRP');
  await t.tap('Review draft');
  await t.tap('Add recipient');
  await t.say(address + ' 4294967296');
  assert.match(t.latest().caption, /0 to 4294967295/);
  await t.say(address + ' 0');
  assert.equal(t.latest().buttons.find((b) => b.text === 'Copy tag').copy_text.text, '0');
  const oldCard = t.latest().mid;
  await t.say('/swap 1 XRP SOL');
  assert.deepEqual(t.cleared.at(-1), { id: 81, messageId: oldCard });
  await t.tap('Review draft');
  assert(!t.latest().caption.includes(address));
  assert(!t.latest().buttons.some((b) => b.copy_text));
});

const statusURL = (card) => card.buttons.find((b) => b.text === 'Open live status').url;
const openStatus = (t, url, id = 81) => t.say('/start ' + new URL(url).searchParams.get('start'), id);

test('a status link follows only the reviewed draft and only in its owner’s chat', async () => {
  const t = chat();
  await t.say('/swap 1 SOL USDC');
  await t.tap('Review draft');
  const old = t.latest(),
    url = statusURL(old);
  assert.match(url, /^https:\/\/t\.me\/ExampleCoinBot\?start=status_[A-Za-z0-9_-]{22}$/);
  await t.say('/swap 2 SOL USDC', 82);
  await t.tap('Review draft', 82);
  const other = t.latest(82);
  await openStatus(t, url, 82);
  assert.match(t.texts.at(-1).text, /no longer available/);
  assert.equal(t.latest(82), other);
  await openStatus(t, url);
  assert.equal(statusURL(t.latest()), url);
  assert.notEqual(t.latest().mid, old.mid);
  assert.deepEqual(t.cleared.at(-1), { id: 81, messageId: old.mid });
  await t.tap('Change amount');
  await t.tap('10');
  await t.tap('Review draft');
  const replacement = t.latest();
  assert.notEqual(statusURL(replacement), url);
  await openStatus(t, url);
  assert.equal(t.latest(), replacement);
  await t.say('/cancel');
  await openStatus(t, statusURL(replacement));
  assert.match(t.texts.at(-1).text, /no longer available/);
});

test('expiry replaces the card and alerts once; recovery keeps the same private link', async () => {
  const t = chat(),
    prices = t.prices;
  await t.say('/swap 1 SOL USDC');
  await t.tap('Review draft');
  const draft = t.latest(),
    url = statusURL(draft);
  t.prices = () => [];
  await t.advance(MAX_AGE - 1);
  assert.equal(t.latest(), draft);
  await t.advance(1);
  assert.notEqual(t.latest().mid, draft.mid);
  assert.match(t.latest().caption, /Live price unavailable/);
  assert.doesNotMatch(t.latest().caption, /149\.55|0\.45/);
  assert.equal(t.texts.length, 1);
  assert.equal(t.texts[0].keyboard[0][0].url, url);
  const paused = t.latest();
  await t.advance(2 * REFRESH);
  assert.equal(t.latest(), paused);
  assert.equal(t.texts.length, 1);
  t.prices = () => prices().map((row) => (row.symbol === 'SOL' ? { ...row, price: priceUnits(100) } : row));
  await t.advance(REFRESH);
  assert.notEqual(t.latest().mid, paused.mid);
  assert.deepEqual(t.cleared.at(-1), { id: 81, messageId: paused.mid });
  assert.equal(statusURL(t.latest()), url);
  assert.match(t.latest().caption, /99\.7 USDC/);
  assert.equal(t.texts.length, 2);
  assert.match(t.texts[1].text, /fresh estimate/);
  await t.advance(REFRESH);
  assert.equal(t.texts.length, 2);
});

test('muting suppresses alerts, not replacement cards; recipient input is never interrupted', async () => {
  const t = chat();
  await t.say('/swap 1 SOL USDC');
  await t.tap('Review draft');
  await t.tap('Mute alerts');
  await t.tap('Add recipient');
  const prompt = t.latest();
  await t.advance(MAX_AGE);
  assert.notEqual(t.latest().mid, prompt.mid);
  assert.match(t.latest().caption, /still edit the recipient/);
  assert.equal(t.texts.length, 0);
  await t.say('1'.repeat(32));
  assert.match(t.latest().caption, /Price expired/);
  assert(!t.latest().buttons.some((b) => b.text === 'Export Markdown'));
  await t.tap('Enable alerts');
  await t.tap('Check again');
  await t.advance(MAX_AGE);
  assert.equal(t.texts.length, 1);
  assert(!t.texts[0].text.includes('1'.repeat(32)));
  await t.say('/cancel');
  const closed = t.latest(),
    count = t.texts.length;
  await t.advance(60 * 60_000);
  assert.equal(t.latest(), closed);
  assert.equal(t.texts.length, count);
});

test('automatic recovery never renews the owner’s 30-minute session', async () => {
  const t = chat(),
    prices = t.prices;
  await t.say('/swap 1 SOL USDC');
  await t.tap('Review draft');
  const url = statusURL(t.latest());
  t.prices = () => [];
  await t.advance(29 * 60_000);
  t.prices = prices;
  await t.advance(REFRESH);
  assert.match(t.latest().caption, /149\.55/);
  await t.advance(REFRESH);
  assert.match(t.latest().caption, /Draft closed/);
  assert.deepEqual(t.latest().buttons, []);
  await openStatus(t, url);
  assert.match(t.texts.at(-1).text, /no longer available/);
});

test('Telegram flood waits defer the alert without resending the card; cancel drops pending retries', async () => {
  for (const cancel of [false, true]) {
    const t = chat();
    await t.say('/swap 1 SOL USDC');
    await t.tap('Review draft');
    const send = t.api.text;
    let blocked = true;
    t.api.text = (...args) => {
      if (blocked) {
        blocked = false;
        throw Object.assign(new Error('limited'), { status: 429, retryAfter: 2 });
      }
      return send(...args);
    };
    await t.advance(MAX_AGE);
    const expired = t.latest();
    assert.match(expired.caption, /Price expired/);
    assert.equal(t.texts.length, 0);
    if (cancel) await t.say('/cancel');
    await t.advance(1999);
    assert(!t.texts.some((m) => m.keyboard));
    await t.advance(1);
    assert.equal(t.texts.filter((m) => m.keyboard).length, cancel ? 0 : 1);
    if (!cancel) assert.equal(t.latest(), expired);
  }
});
