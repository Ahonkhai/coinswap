import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createGramWatch } from '../bot/gram-watch.mjs';
import { createDesk } from '../bot/desk.mjs';
import { tonAccount } from '../ton-address.js';
import { readRecipient } from '../recipient.js';
import { observations } from '../market.js';

const wallet = 'UQDXg3UbWibqSThOsTe_uzGeAxqb7RQLdMnc6JVaAUZXhRA8';
const account = '0:d783751b5a26ea49384eb137bfbb319e031a9bed140b74c9dce8955a01465785';
const from = '0:' + 'f'.repeat(64),
  time = 1_800_000_000_000;
const comment = 'CS-01234567-0000-4321-8765-123456789abc',
  other = comment.slice(0, -1) + 'd';
const order = { address: wallet, createdAt: time, comment };
function payment(n, memo, value = '1000000001') {
  const hash = Buffer.alloc(32, n),
    id = hash.toString('hex');
  const center = {
    account,
    lt: String(n),
    hash: hash.toString('base64'),
    now: time / 1000,
    finality: 'finalized',
    emulated: false,
    description: {
      type: 'ord',
      aborted: false,
      action: { success: true },
      compute_ph: { success: true },
      credit_ph: { credit: value },
    },
    out_msgs: [],
    in_msg: {
      source: from,
      destination: account,
      value,
      bounced: false,
      opcode: '0x00000000',
      message_content: { decoded: { type: 'text_comment', comment: memo } },
    },
  };
  const api = {
    hash: id,
    transaction_type: 'TransOrd',
    success: true,
    aborted: false,
    out_msgs: [],
    account: { address: account },
    credit_phase: { credit: value },
    in_msg: {
      msg_type: 'int_msg',
      bounced: false,
      source: { address: from },
      destination: { address: account },
      op_code: '0x00000000',
      decoded_op_name: 'text_comment',
      decoded_body: { text: memo },
      value,
    },
  };
  return { center, api, id };
}
function fixture(payments) {
  const t = { time, pages: 0, lookups: 0, offline: false };
  const fetcher = async (url) => {
    const u = new URL(url);
    if (u.hostname === 'toncenter.com') {
      t.pages++;
      const lt = Number(u.searchParams.get('start_lt') || 0);
      return Response.json({
        transactions: payments
          .map((p) => p.center)
          .filter((tx) => +tx.lt >= lt)
          .slice(0, 64),
      });
    }
    assert.equal(u.hostname, 'tonapi.io');
    t.lookups++;
    if (t.offline) return new Response('', { status: 503 });
    const tx = payments.find((p) => u.pathname.endsWith('/' + p.id))?.api;
    return new Response(JSON.stringify(tx).replaceAll(/"(value|credit)":"(\d+)"/g, '"$1":$2'));
  };
  t.watch = createGramWatch({ fetcher, now: () => t.time });
  return t;
}
test('shared wallet scan: page two, exact comment and amount, two independent receipts, duplicate checks', async () => {
  const amount = '9007199254740993';
  const payments = Array.from({ length: 65 }, (_, i) =>
    payment(i + 1, i < 63 ? 'unassigned' : i === 63 ? other : comment, amount),
  );
  const t = fixture(payments),
    confirm = { confirm: true };
  t.offline = true;
  const first = await t.watch.check(order, confirm);
  assert.equal(first.seen, BigInt(amount));
  assert.equal(first.confirmed, null);
  assert.equal(t.pages, 2);
  t.time += 6000;
  t.offline = false;
  const got = await t.watch.check(order, confirm);
  assert.equal(got.confirmed, BigInt(amount));
  assert.equal(got.txs[0].id, payments[64].id);
  assert.deepEqual(await t.watch.check(order, confirm), got);
  const sibling = await t.watch.check({ ...order, comment: other }, confirm);
  assert.equal(sibling.txs[0].id, payments[63].id);
  assert.equal(t.pages, 3);
  payments.push(payment(66, comment, '2'));
  t.time += 6000;
  assert.equal((await t.watch.check(order, confirm)).confirmed, BigInt(amount) + 2n);
  assert.equal((await fixture(payments).watch.check(order, confirm)).confirmed, BigInt(amount) + 2n);
});
test('disputed receipts do not starve later valid partial payments or count as credit', async () => {
  const payments = Array.from({ length: 10 }, (_, i) => payment(i + 1, comment, '3'));
  for (const p of payments.slice(0, 8)) p.api.in_msg.decoded_body.text = other;
  const t = fixture(payments);
  assert.equal((await t.watch.check(order, { confirm: true })).confirmed, null);
  assert.equal(t.lookups, 8);
  const next = await t.watch.check(order, { confirm: true });
  assert.equal(next.seen, 30n);
  assert.equal(next.confirmed, 6n);
  assert.deepEqual(
    next.txs.map((tx) => tx.id),
    payments.slice(-2).map((p) => p.id),
  );
  assert.equal(t.lookups, 16);
});
test('native-only: no credit for bounced, failed, jetton, old, missing or mismatched transfers', async () => {
  const changes = [
    (p) => (p.center.in_msg.bounced = true),
    (p) => (p.center.description.aborted = true),
    (p) => (p.center.in_msg.opcode = '0x7362d09c'),
    (p) => p.center.now--,
    (p) => (p.center.in_msg.message_content.decoded.comment = ''),
    (p) => (p.center.in_msg.destination = from),
    (p) => (p.center.emulated = true),
    (p) => (p.center.finality = 'pending'),
    (p) => (p.api.in_msg.value = '1'),
    (p) => (p.api.in_msg.decoded_body.text = other),
    (p) => (p.api.hash = 'f'.repeat(64)),
    (p) => (p.api.in_msg.bounced = true),
    (p) => (p.api.in_msg.destination.address = from),
  ];
  for (const change of changes) {
    const p = payment(1, comment);
    change(p);
    assert.equal((await fixture([p]).watch.check(order, { confirm: true })).confirmed, null, String(change));
  }
});
test('GRAM wallet never allocated or revealed, comment unique across orders; disabled without configuration', async () => {
  assert.equal(tonAccount(wallet), account);
  assert.equal(readRecipient('GRAM', wallet).address, wallet);
  assert.ok(readRecipient('GRAM', wallet.slice(0, -1) + 'A').error);
  const open = (desk, id) =>
    desk.open({
      chatId: id,
      network: 'GRAM',
      recipient: { address: 'recipient' },
      quote: {
        from: 'GRAM',
        send: '0.000000001',
        sendPrice: '9027081900000000000000000',
        to: 'BTC',
        receive: '0.1',
        rate: '100300910',
        fee: '0.00030091',
        feeUsd: '27.0819',
      },
    });
  assert.throws(() => createDesk({ file: ':memory:', vault: {}, gramWallet: 'invalid' }), { code: 'bad-gram-wallet' });
  const disabled = createDesk({ file: ':memory:', vault: {} });
  await assert.rejects(open(disabled, 8), { code: 'route-unavailable' });
  disabled.close();
  const desk = createDesk({ file: ':memory:', vault: {}, gramWallet: wallet });
  try {
    const a = await open(desk, 8),
      b = await open(desk, 9);
    assert.equal(a.address, b.address);
    assert.notEqual(a.comment, b.comment);
    assert.equal(a.sendUnits, 1n);
    assert.equal(desk.key(a), null);
  } finally {
    desk.close();
  }
});
test('GRAM pricing uses native TON identities, not an unrelated same-symbol asset', () => {
  assert.equal(observations('Kraken', { error: [], result: { TONUSD: { c: ['1'] } } }, time)[0].symbol, 'GRAM');
  assert.equal(
    observations('CoinGecko', { 'the-open-network': { usd: 1, last_updated_at: time / 1000 } }, time)[0].symbol,
    'GRAM',
  );
  assert.deepEqual(observations('Coinbase', { data: { currency: 'USD', rates: { GRAM: '999' } } }, time), []);
});
