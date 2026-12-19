import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { languageApi, languageGate, languageStore } from '../bot/language.mjs';
import { createBot } from '../bot/flow.mjs';
import { createDeskBot, orderText } from '../bot/desk-flow.mjs';
import { languages } from '../bot/translations.mjs';

for (const mode of ['quote', 'desk'])
  test(`${mode}: new users must select a language, old or foreign choices cannot overwrite it`, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'coinswap-lang-')),
      file = join(dir, 'prefs.db');
    let store = languageStore(file),
      seq = 0;
    const texts = [],
      photos = [],
      deleted = [];
    const raw = {
      text(id, text, rows) {
        texts.push({ id, text, rows });
        return { message_id: ++seq };
      },
      photo(id, previousId, key, text, rows) {
        photos.push({ id, key, text, rows });
        if (previousId) raw.remove(id, previousId);
        return ++seq;
      },
      answer() {},
      remove(id, mid) {
        deleted.push({ id, mid });
      },
    };
    const make = () => {
      const opts = {
        api: languageApi(raw, store),
        username: 'ExampleCoinBot',
        desk: { gramEnabled: false },
        readPrices: () => [],
        after: () => () => {},
      };
      return languageGate(mode === 'desk' ? createDeskBot(opts) : createBot(opts), raw, store);
    };
    let handle = make();
    const msg = (text) => ({
      update_id: 1,
      message: { chat: { id: 17, type: 'private' }, from: { id: 17 }, message_id: 2, text },
    });
    const tap = (choice, mid, from = 17) => ({
      update_id: 2,
      callback_query: {
        id: 'tap',
        data: `lang:${choice}`,
        from: { id: from },
        message: { chat: { id: 17, type: 'private' }, message_id: mid },
      },
    });
    try {
      await handle(msg('/start'));
      const picker = photos.at(-1);
      assert.equal(picker.key, 'language');
      assert.equal(picker.text.entities[0].type, 'bold');
      assert.deepEqual(
        picker.rows.flat().map((b) => b.text),
        ['🇷🇺 Русский', '🇬🇧 English', '🇨🇳 中文', '🇪🇸 Español', '🇫🇷 Français'],
      );
      assert.ok(picker.rows.flat().every((b) => b.style === 'primary'));
      const first = seq;
      await handle(tap('ru', first, 18));
      assert.equal(store.get(17), undefined);
      await handle(tap('bogus', first));
      assert.equal(store.get(17), undefined);
      await handle(msg('/start'));
      assert.deepEqual(deleted, [{ id: 17, mid: first }]);
      assert.equal(photos.at(-1).key, 'language');
      await handle(tap('ru', first));
      assert.equal(store.get(17), undefined);
      await handle(tap('es', seq));
      assert.equal(deleted.at(-1).mid, first + 1);
      assert.match(photos.at(-1).text.text, /¿Qué moneda vas a enviar/);
      store.close();
      store = languageStore(file);
      handle = make();
      await handle(msg('/start'));
      assert.match(photos.at(-1).text.text, /¿Qué moneda vas a enviar/);
      await handle(msg('/language'));
      assert.equal(
        photos
          .at(-1)
          .rows.flat()
          .find((b) => b.callback_data === 'lang:es').style,
        'success',
      );
      await handle(tap('zh', seq));
      assert.match(texts.at(-1).text, /[\u3400-\u9fff]/);
      await handle(msg('/start'));
      assert.match(photos.at(-1).text.text, /您要发送哪种币/);
      assert.equal(store.get(18), undefined);
    } finally {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
test('localized funding instructions preserve literal comment, wallet, amount, copy target, and UTF-16 entity offsets', async () => {
  const order = {
    short: 'ABC234',
    status: 'awaiting',
    network: 'GRAM',
    send: '1.2',
    sendAsset: 'GRAM',
    receiveAmount: '7',
    receiveAsset: 'USDC',
    pricing: { rate: '6', fee: '0.0216', feeUsd: '0.0216' },
    address: 'WALLET',
    recipient: 'RECIPIENT',
    comment: 'CS-123',
    seenUnits: 0n,
    receivedUnits: 0n,
    payBy: 1_700_000_000_000,
  };
  for (const lang of Object.keys(languages)) {
    let sent;
    const api = languageApi(
      {
        text: (id, content, rows) => {
          sent = { content, rows };
        },
      },
      { get: () => lang },
    );
    await api.text(15, orderText(order), [[{ text: 'Copy comment', copy_text: { text: order.comment } }]]);
    const { text, entities } = sent.content;
    assert.deepEqual(
      entities.filter((e) => e.type === 'code').map((e) => text.slice(e.offset, e.offset + e.length)),
      ['1.2 GRAM', 'WALLET', 'CS-123', '7 USDC', 'RECIPIENT', '1 GRAM ≈ 6 USDC'],
    );
    if (lang !== 'en')
      assert.doesNotMatch(
        text,
        /Waiting for deposit|Required comment|Pay within|Without it|Wrong coin|Floating rate|Included fee/,
      );
    assert.equal(sent.rows[0][0].copy_text.text, order.comment);
  }
});

test('chat and aggregate budgets cover language prompts, buttons and commands before storage or replies', async () => {
  let time = 0;
  const reads = [],
    handled = [],
    prompts = [];
  const gate = languageGate(
    (u) => handled.push(u.message.chat.id),
    {
      photo: (id) => {
        prompts.push(id);
        return 1;
      },
    },
    {
      get: (id) => {
        reads.push(id);
        return id === 1 ? undefined : 'en';
      },
    },
    { now: () => time, adminId: 99 },
  );
  const msg = (id) => ({
    update_id: 1,
    message: { from: { id }, chat: { type: 'private', id }, message_id: 1, text: '/status' },
  });
  for (let i = 0; i < 13; i++) await gate(msg(1));
  await gate({
    update_id: 2,
    callback_query: { message: msg(1).message, from: { id: 1 }, id: 'tap', data: 'lang:en' },
  });
  assert.equal(prompts.length, 12);
  assert.equal(reads.length, 12);
  for (let id = 2; id <= 50; id++) await gate(msg(id));
  assert.equal(handled.at(-1), 49);
  await gate(msg(99));
  assert.equal(handled.at(-1), 99);
  time = 10_000;
  await gate(msg(50));
  assert.equal(handled.at(-1), 50);
});
