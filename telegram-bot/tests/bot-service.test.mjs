import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { photos } from '../bot/photo-catalog.mjs';
import { settings, poll } from '../bot/run.mjs';
import { telegram, TelegramError } from '../bot/telegram.mjs';
import { serve } from '../tools/serve.mjs';

const token = `123:${'a'.repeat(35)}`;
const ok = (result) => Response.json({ ok: true, result });
// An uploaded card as Telegram reads it: the fields, and the body text exactly as written.
const upload = async (request) => ({
  form: await new Response(request.body, { headers: request.headers }).formData(),
  wire: Buffer.from(await request.body.arrayBuffer()).toString('latin1'),
});

test('setup rejects missing secrets or ambiguous IDs without echoing credentials', () => {
  assert.throws(() => settings({}), /BotFather/);
  assert.throws(
    () => settings({ TELEGRAM_BOT_TOKEN: 'invalid-secret' }),
    (e) => !e.message.includes('invalid-secret'),
  );
  for (const invalid of ['-1', '0', '@admin', '1e2', '9007199254740993']) {
    assert.throws(() => settings({ TELEGRAM_BOT_TOKEN: token, ADMIN_USER_ID: invalid }), /ADMIN_USER_ID/);
  }
  assert.equal(settings({ TELEGRAM_BOT_TOKEN: token }).adminId, null);
  assert.equal(settings({ TELEGRAM_BOT_TOKEN: token, ADMIN_USER_ID: '9876543210' }).adminId, 9876543210);
  assert.equal(settings({ TELEGRAM_BOT_TOKEN: token }).logsChatId, null);
  assert.equal(settings({ TELEGRAM_BOT_TOKEN: token, LOGS_CHAT_ID: '-1001234567890' }).logsChatId, -1001234567890);
  for (const invalid of ['42', '@logs', '-0', '-2e3', '-9007199254740993'])
    assert.throws(() => settings({ TELEGRAM_BOT_TOKEN: token, LOGS_CHAT_ID: invalid }), /LOGS_CHAT_ID/);
});

test('replacement cards send before deleting the previous message and reuse uploaded photos', async () => {
  const calls = [];
  const api = telegram(token, new AbortController().signal, async (url, request) => {
    calls.push({ method: url.split('/').at(-1), body: request.body, request });
    return url.endsWith('/deleteMessage')
      ? ok(true)
      : ok({ message_id: calls.length, photo: [{ file_id: `file-${calls.length}` }] });
  });
  const keys = [[{ text: 'Bitcoin', callback_data: '10:BTC' }]];
  const firstId = await api.photo(25, null, 'cover', 'Pick a coin', keys);
  const secondId = await api.photo(25, firstId, 'BTC', 'Pick another coin', keys);
  const thirdId = await api.photo(25, secondId, 'BTC', 'How much?', keys, true);
  assert.notEqual(thirdId, secondId);
  assert.deepEqual(
    calls.map((c) => c.method),
    ['sendPhoto', 'sendPhoto', 'deleteMessage', 'sendPhoto', 'deleteMessage'],
  );
  const first = (await upload(calls[0].request)).form;
  const file = first.get('photo');
  assert.equal(file.type, 'image/jpeg');
  assert.equal(file.name, 'cover.jpg');
  assert.deepEqual(new Uint8Array(await file.slice(0, 3).arrayBuffer()), Uint8Array.of(255, 216, 255));
  assert.deepEqual(JSON.parse(first.get('reply_markup')).inline_keyboard, keys);
  const second = (await upload(calls[1].request)).form;
  assert.equal(second.get('photo').name, 'BTC.jpg');
  assert.deepEqual(JSON.parse(calls[2].body), { chat_id: 25, message_id: firstId });
  assert.deepEqual(JSON.parse(calls[4].body), { chat_id: 25, message_id: secondId });
  const cached = JSON.parse(calls[3].body);
  assert.equal(cached.photo, 'file-2');
  assert.equal(cached.caption, 'How much?');
  assert.equal(cached.disable_notification, true);
  assert.deepEqual(cached.reply_markup.inline_keyboard, keys);
  const images = new Set();
  for (const key of photos.keys()) {
    const bytes = await readFile(new URL(`../bot/photos/${key}.jpg`, import.meta.url));
    assert(bytes.subarray(0, 3).equals(Buffer.from([255, 216, 255])), key);
    assert(!images.has(bytes.toString('base64')), `Duplicate picture: ${key}`);
    images.add(bytes.toString('base64'));
  }
});

test('failed send preserves the old card; slow or rejected delete does not delay or repeat delivery', async () => {
  const calls = [];
  const cleanup = Promise.withResolvers();
  const api = telegram(token, new AbortController().signal, async (url) => {
    const method = url.split('/').at(-1);
    calls.push(method);
    if (calls.length === 1) throw new Error('send failed');
    if (method === 'deleteMessage') return cleanup.promise;
    return ok({ message_id: 21 });
  });
  await assert.rejects(api.photo(3, 20, 'BTC', 'next', []), /send failed/);
  assert.deepEqual(calls, ['sendPhoto']);
  assert.equal(await api.photo(3, 20, 'BTC', 'next', []), 21);
  cleanup.resolve(Response.json({ ok: false, error_code: 400 }, { status: 400 }));
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(calls, ['sendPhoto', 'sendPhoto', 'deleteMessage']);
});

test('lost Telegram replies and long poll conflicts are not mistaken for delivered updates', async () => {
  const c = new AbortController();
  const offsets = [],
    handled = [],
    delays = [];
  const api = {
    updates: async (offset) => {
      offsets.push(offset);
      if (offsets.length === 1) throw new TelegramError(429, 2);
      if (offsets.length === 2) return [{ update_id: 5 }, { update_id: 6 }];
      throw new TelegramError(409);
    },
  };
  await assert.rejects(
    poll(
      api,
      async ({ update_id }) => {
        handled.push(update_id);
        if (update_id === 5) throw new Error('uncertain delivery');
      },
      c.signal,
      (ms) => delays.push(ms),
      () => {},
    ),
    (e) => e.status === 409,
  );
  assert.deepEqual(handled, [5, 6]);
  assert.deepEqual(offsets, [0, 0, 7]);
  assert(delays[0] >= 2000);
});

test('expired tap answers do not block updates, API errors never contain remote secret text', async () => {
  const api = telegram(token, new AbortController().signal, async () =>
    Response.json({ ok: false, error_code: 400, description: token }, { status: 400 }),
  );
  await api.answer('old');
  await assert.rejects(api.text(1, 'Hi'), (e) => e.status === 400 && !e.message.includes(token));
});

test('the website opens the configured Telegram bot but serves no bot secrets', async (t) => {
  const server = await serve(0, { feed: { read: () => [] }, botUsername: 'ExampleCoinBot' });
  t.after(() => server.close());
  const response = await fetch(server.url + 'telegram', { redirect: 'manual' });
  assert.equal(response.status, 302);
  assert.equal(response.headers.get('location'), 'https://t.me/ExampleCoinBot');
  assert.equal((await fetch(server.url + 'telegram', { method: 'POST' })).status, 405);
  for (const path of ['.env', '.env.example', 'bot/run.mjs'])
    assert.equal((await fetch(server.url + path)).status, 404);
  assert.throws(() => serve(0, { botUsername: 'name/other' }), /username/);
});

test('unconfigured sites never send visitors to a guessed bot account', async (t) => {
  const server = await serve(0, { feed: { read: () => [] } });
  t.after(() => server.close());
  const res = await fetch(server.url + 'telegram', { redirect: 'manual' });
  assert.equal(res.status, 503);
  assert.equal(res.headers.get('location'), null);
});

test('Telegram keeps code entities on uploaded, cached and text-only messages', async () => {
  const bodies = [];
  const api = telegram(token, new AbortController().signal, async (_, req) => {
    bodies.push(typeof req.body === 'string' ? JSON.parse(req.body) : await upload(req));
    return ok({ message_id: 7, photo: [{ file_id: 'cached' }] });
  });
  // Two lines: an upload that turned the line feed into CRLF would shift the entity by one.
  const entities = [{ type: 'code', offset: 5, length: 3 }];
  const rich = { text: 'Send\nabc', entities };
  await api.photo(1, null, 'XMR', rich, []);
  await api.photo(1, null, 'XMR', rich, [], true);
  await api.text(1, rich);
  assert.equal(bodies[0].form.get('caption'), rich.text);
  assert.ok(bodies[0].wire.includes('\r\n\r\nSend\nabc\r\n'));
  assert.deepEqual(JSON.parse(bodies[0].form.get('caption_entities')), entities);
  assert.deepEqual(bodies[1].caption_entities, entities);
  assert.deepEqual(bodies[2].entities, entities);
});

test('status buttons use the authenticated bot identity and reach sendMessage as URL buttons', async () => {
  const calls = [];
  const api = telegram(token, new AbortController().signal, async (url, req) => {
    calls.push({ method: url.split('/').at(-1), body: JSON.parse(req.body) });
    return ok({ is_bot: true, username: 'ActualCoinBot' });
  });
  const name = await api.username();
  assert.equal(name, 'ActualCoinBot');
  const url = `https://t.me/${name}?start=status_example`;
  await api.text(81, 'Price expired.', [[{ text: 'Open live status', url }]]);
  assert.deepEqual(
    calls.map((c) => c.method),
    ['getMe', 'sendMessage'],
  );
  assert.deepEqual(calls[1].body.reply_markup.inline_keyboard, [[{ text: 'Open live status', url }]]);
});
