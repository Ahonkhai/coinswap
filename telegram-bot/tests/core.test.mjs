import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { openDb, tx, SCHEMA_VERSION } from '../core/db.mjs';
import { appendAudit, auditHead, verifyAudit, listAudit } from '../core/audit.mjs';
import { readSettings, updateSettings, setPaused, SettingsError, DEFAULTS } from '../core/settings.mjs';
import { createOrderStore, OrderError, holdReasons } from '../core/orders.mjs';
import { formatUnits } from '../quote.js';

const memory = (t) => {
  const db = openDb();
  t.after(() => db.close());
  return db;
};
const problem = (status, code) => (e) => e instanceof OrderError && e.status === status && e.code === code;
const setting = (key) => (e) =>
  e instanceof SettingsError && e.status === 400 && e.code === 'invalid-setting' && e.key === key;
const keys = (object, names) => assert.deepEqual(Object.keys(object).sort(), names.split(' ').sort());

test('migrations commit schema v1 once, create parents and preserve existing database content', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'coinswap-core-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'nested', 'test.db');
  for (const db of [memory(t), openDb(file)]) {
    assert.equal(db.prepare("SELECT value FROM meta WHERE key='schema_version'").get().value, String(SCHEMA_VERSION));
    assert.equal(SCHEMA_VERSION, 1);
    assert.equal(db.prepare('PRAGMA foreign_keys').get().foreign_keys, 1);
    assert.equal(db.prepare('PRAGMA busy_timeout').get().timeout, 5000);
    if (db.prepare('PRAGMA database_list').get().file) {
      assert.equal(db.prepare('PRAGMA journal_mode').get().journal_mode, 'wal');
      assert.equal(db.prepare('PRAGMA synchronous').get().synchronous, 2);
      appendAudit(db, { actor: 'cli', action: 'schema.check' });
      db.close();
    }
  }
  const db = openDb(file);
  try {
    assert.equal(auditHead(db).seq, 1);
  } finally {
    db.close();
  }
});
test('synchronous transactions reject promises and thenables; a failed savepoint does not abort its parent', (t) => {
  const db = memory(t),
    add = (s) => db.prepare('INSERT INTO meta VALUES (?,?)').run(s, 'ok');
  assert.throws(
    () =>
      tx(db, async () => {
        add('async');
      }),
    TypeError,
  );
  assert.throws(() => tx(db, () => ({ then() {} })), TypeError);
  assert.equal(
    tx(db, () => {
      add('outer');
      assert.throws(
        () =>
          tx(db, () => {
            add('inner');
            tx(db, () => add('inner2'));
            throw new Error('rollback');
          }),
        /rollback/,
      );
      return tx(db, () => {
        add('other');
        return 17;
      });
    }),
    17,
  );
  assert.deepEqual(
    db
      .prepare('SELECT key FROM meta ORDER BY key')
      .all()
      .map((r) => r.key),
    ['other', 'outer', 'schema_version'],
  );
});
test('audit chain hashes exact persisted data, filters pages and pinpoints corruption', (t) => {
  const db = memory(t),
    zero = '0'.repeat(64);
  assert.deepEqual(auditHead(db), { seq: 0, hash: zero });
  const entry = {
    actor: 'admin:1',
    action: 'settings.update',
    target: 'settings',
    data: { b: 'é\n', a: 1 },
    ip: '127.0.0.1',
  };
  const { hash } = appendAudit(db, entry, 7);
  assert.equal(
    hash,
    createHash('sha256')
      .update(
        zero +
          '\n' +
          JSON.stringify([1, 7, entry.actor, entry.action, entry.target, JSON.stringify(entry.data), entry.ip]),
      )
      .digest('hex'),
  );
  assert.equal(appendAudit(db, { actor: 'system', action: 'order.create' }, 8).seq, 2);
  appendAudit(db, entry, 9);
  assert.deepEqual(listAudit(db, { before: 3, limit: 1, action: 'settings.update', actor: 'admin:1' }), [
    { seq: 1, at: 7, ...entry },
  ]);
  assert.deepEqual(verifyAudit(db), { ok: true, count: 3, brokenAt: null });
  assert.throws(() => db.exec("UPDATE audit SET ip='' WHERE seq=2"), /append-only/);
  assert.throws(() => db.exec('DELETE FROM audit WHERE seq=1'), /append-only/);
  assert.throws(() => db.exec('INSERT OR REPLACE INTO audit SELECT * FROM audit WHERE seq=1'), /append-only/);
  db.exec("DROP TRIGGER audit_no_update; UPDATE audit SET ip='edited' WHERE seq=2");
  assert.deepEqual(verifyAudit(db), { ok: false, count: 1, brokenAt: 2 });
});
test('settings merge defaults and fixed-field groups, audit before and after, never permit a paused patch', (t) => {
  const db = memory(t);
  assert.deepEqual(readSettings(db), DEFAULTS);
  assert.equal(DEFAULTS.approvalLimitUsd, 5000);
  assert.equal(DEFAULTS.holdAboveUsd, 2000);
  const patch = {
    pairGuard: { maxAgeSeconds: 30 },
    feeBps: 0,
    alerts: { dailySummaryHourUtc: 0 },
    networkFee: { ETH: '0.000000000000000001' },
    limits: { USDC: { min: null, max: '3' } },
    confirmations: { ethereum: 1000 },
    pairFeeBps: { 'SOL>USDC': 1000 },
  };
  const saved = updateSettings(db, patch, 'admin:1');
  assert.deepEqual(saved, readSettings(db));
  assert.deepEqual(saved.pairGuard, { maxAgeSeconds: 30, maxSpreadBps: 200 });
  const [entry] = listAudit(db);
  assert.equal(entry.action, 'settings.update');
  assert.deepEqual(entry.data.changed, Object.keys(patch));
  assert.equal(entry.data.before.feeBps, 30);
  assert.equal(entry.data.after.feeBps, 0);
  for (const [key, v] of Object.entries({
    alien: 0,
    disabledAssets: ['eth'],
    disabledPairs: ['SOL/SOL'],
    feeBps: 1001,
    pairFeeBps: { 'ETH>USDC': -1 },
    limits: { SOL: { min: '3', max: '2' } },
    networkFee: { BTC: '1e-8' },
    holdAboveUsd: -1,
    approvalLimitUsd: 0.5,
    hotReserve: { BAD: '0' },
    amlHoldScore: 101,
    amlFailClosed: 'false',
    amlFreezeOnSanctions: 0,
    confirmations: { '!': 1 },
    orderTtlMinutes: 9,
    lateDepositDays: 31,
    pairGuard: { maxAgeSeconds: 181 },
    alerts: { other: 0 },
    paused: false,
  })) {
    assert.throws(() => updateSettings(db, { feeBps: 5, [key]: v }, 'admin:1'), setting(key));
  }
  assert.throws(() => updateSettings(db, { pairGuard: { maxAgeSeconds: 29 } }, 'cli'), setting('pairGuard'));
  assert.throws(() => updateSettings(db, JSON.parse('{"__proto__":{}}'), 'cli'), setting('__proto__'));
  assert.deepEqual(readSettings(db), saved);
  assert.equal(auditHead(db).seq, 1);
  assert.equal(setPaused(db, false, 'cli').paused, false);
  assert.equal(listAudit(db)[0].action, 'settings.pause');
});

const clean = { score: 0, complete: true, band: 'low', reasons: [], providers: [], checkedAt: 1 };
const operator = { id: 2, role: 'operator' },
  owner = { id: 1, role: 'owner' };
const recipient = '0x' + 'aB'.repeat(20);
function fixture(t) {
  const db = memory(t),
    events = [];
  db.exec(
    "INSERT INTO admins(id,username,role,pass_hash,totp_enc,created_at) VALUES (1,'alice','owner','','',0),(2,'bob','operator','','',0)",
  );
  setPaused(db, false, 'cli');
  let index = 0,
    height = 0;
  const state = { time: 1700000000000, balance: 10n ** 40n, cents: '250', screen: clean };
  const estimate = ({ amountUnits }) => ({
    from: 'SOL',
    to: 'ETH',
    receive: formatUnits(amountUnits, 9),
    fee: '0.01',
    networkFee: '0',
    feeBps: 30,
    rate: '1',
    basis: 'test quote',
    receiveCents: state.cents,
    observedAt: state.time,
  });
  const deps = {
    now: () => state.time,
    network: 'testnet',
    ready: () => true,
    allocate: async () => ({ index: ++index, address: 'wallet-' + index }),
    routeOf: (a) =>
      a === 'SOL'
        ? { chain: 'solana', family: 'solana-testnet', token: '' }
        : { chain: 'ethereum', family: 'evm-testnet', token: '' },
    quote: estimate,
    value: async (args) => ({ ok: true, estimate: estimate(args) }),
    screen: async (subjects) => {
      state.subjects = subjects;
      return state.screen;
    },
    validAddress: (family, a) =>
      typeof a === 'string' && (family === 'evm-testnet' ? /^0x[0-9a-fA-F]{40}$/.test(a) : /^wallet-|^refund-/.test(a)),
    normalize: (family, a) => (family.startsWith('evm') ? a.toLowerCase() : a),
    hotBalance: async () => state.balance,
    usdCents: (a, n) => n / 10n ** 16n,
    emit: (e) => events.push(e),
    chainLabel: (chain, network) => chain + ' ' + network,
  };
  const orders = createOrderStore(db, deps);
  const create = (input = {}) =>
    orders.create(
      { from: 'SOL', to: 'ETH', amount: '2', recipient, refundAddress: 'refund-first', ...input },
      { ipHash: 'hashed' },
    );
  const deposit = (id, fields = {}) =>
    orders.recordDeposit(id, {
      chain: 'solana',
      tx: 'tx-' + ++height,
      asset: 'SOL',
      units: 2000000000n,
      sender: 'wallet-sender',
      block: height,
      blockHash: 'block-' + height,
      confirmations: 3,
      need: 3,
      final: true,
      evidence: ['node-a'],
      ...fields,
    });
  const funded = async () => {
    const { id } = await create();
    deposit(id);
    await orders.confirmDeposit(id);
    return id;
  };
  const act = (id, action, fields = {}) => orders.act(id, { action, by: operator, ...fields });
  return { db, orders, deps, state, events, create, deposit, funded, act };
}
const summaryKeys =
  'id short status frozen from to send received receive receiveCents depositChain depositAddress recipient holdReasons amlScore tags createdAt updatedAt';
test('create atomically records the order, unique wallet, timeline, audit and immutable public estimate', async (t) => {
  const { db, create, orders, state, events } = fixture(t);
  updateSettings(db, { orderTtlMinutes: 11 }, 'cli');
  const p = await create();
  assert.match(p.id, /^o_[\w-]{22}$/);
  assert.match(p.short, /^[0-9A-HJKMNP-TV-Z]{8}$/);
  keys(
    p,
    'id short network status from to send received estimate receive deposit confirmations payoutTx refundTx recipient tag createdAt expiresAt updatedAt serverTime',
  );
  keys(p.estimate, 'receive fee networkFee feeBps rate observedAt');
  keys(p.deposit, 'chain network asset token address');
  assert.equal(p.deposit.network, 'solana testnet');
  assert.equal(p.status, 'waiting');
  assert.equal(p.expiresAt - state.time, 11 * 60000);
  assert.equal(orders.get(p.id).recipient_key, recipient.toLowerCase());
  assert.equal(db.prepare('SELECT idx FROM deposit_wallets WHERE order_id=?').get(p.id).idx, 1);
  assert.equal(orders.detail(p.id).events[0].kind, 'created');
  assert.equal(listAudit(db)[0].actor, 'customer');
  assert.equal(listAudit(db)[0].action, 'order.create');
  assert.equal(events[0].type, 'order.created');
  const p2 = await create();
  assert.notEqual(p2.deposit.address, p.deposit.address);
  assert.equal(orders.get('missing'), null);
  assert.equal(orders.publicView('missing'), null);
});
test('creation rejects closed engine, paused/disabled policy, unavailable route and invalid addresses', async (t) => {
  const { create, deps, db } = fixture(t);
  deps.ready = () => false;
  await assert.rejects(create(), problem(409, 'swaps-paused'));
  deps.ready = () => true;
  setPaused(db, true, 'cli');
  await assert.rejects(create(), problem(409, 'swaps-paused'));
  setPaused(db, false, 'cli');
  updateSettings(db, { disabledPairs: ['SOL>ETH'] }, 'cli');
  await assert.rejects(create(), problem(409, 'pair-disabled'));
  updateSettings(db, { disabledPairs: [] }, 'cli');
  for (const field of ['recipient', 'refundAddress'])
    await assert.rejects(create({ [field]: 'bad' }), problem(400, 'invalid-address'));
  deps.routeOf = () => null;
  await assert.rejects(create(), problem(409, 'chain-not-live'));
  assert.equal(db.prepare('SELECT count(*) AS n FROM orders').get().n, 0);
});
test('creation rechecks pause and capacity after asynchronous wallet allocation', async (t) => {
  const { create, deps, db, orders, events } = fixture(t);
  const allocate = deps.allocate;
  deps.allocate = async (...args) => {
    setPaused(db, true, 'cli');
    return allocate(...args);
  };
  await assert.rejects(create(), problem(409, 'swaps-paused'));
  assert.deepEqual(events, []);
  setPaused(db, false, 'cli');
  deps.allocate = allocate;
  const { id } = await create();
  // Populate 498 waiting rows using bound values copied from the real order, then race for the last slot.
  const base = orders.get(id);
  const cols = Object.keys(base);
  const insert = db.prepare(
    'INSERT INTO orders(' + cols.join(',') + ') VALUES (' + cols.map(() => '?').join(',') + ')',
  );
  tx(db, () => {
    for (let i = 1; i < 499; i++) {
      const r = { ...base, id: 'capacity-' + i, short: 'cap-' + i };
      insert.run(...cols.map((k) => r[k]));
    }
  });
  const [a, b] = await Promise.allSettled([create(), create()]);
  assert.equal(a.status, 'fulfilled');
  assert(problem(409, 'busy')(b.reason));
  assert.equal(orders.counts().awaiting_deposit, 500);
});
test('clean deposits aggregate exactly, screen all parties, reserve once and expose separate public/admin projections', async (t) => {
  const { create, deposit, state, orders, db, act, events } = fixture(t);
  const p = await create();
  deposit(p.id, { tx: 'one', ref: '1', final: false, confirmations: 1 });
  assert.deepEqual(orders.publicView(p.id).confirmations, { have: 1, need: 3 });
  await assert.rejects(orders.confirmDeposit(p.id), problem(409, 'invalid-transition'));
  deposit(p.id, { tx: 'one', ref: '1' });
  deposit(p.id, { tx: 'one', ref: '2', sender: 'wallet-other', units: 1n });
  assert.deepEqual(await orders.confirmDeposit(p.id), { status: 'paying' });
  assert.equal(state.subjects.length, 3);
  const s = orders.summary(orders.get(p.id));
  keys(s, summaryKeys);
  assert.equal(s.received, '2.000000001');
  assert.equal(s.receive, '2.000000001');
  const pub = orders.publicView(p.id);
  assert.deepEqual(pub.estimate, p.estimate);
  assert.equal(pub.status, 'sending');
  assert.equal(pub.confirmations, null);
  assert.equal(db.prepare('SELECT requested_by FROM transfers').get().requested_by, 'system');
  assert.equal(db.prepare('SELECT approved_by FROM transfers').get().approved_by, 'system');
  await act(p.id, 'note', { note: 'checked receipt' });
  await act(p.id, 'tag', { tags: ['ticket-1'] });
  const d = orders.detail(p.id);
  keys(d, 'order events deposits transfers notes');
  keys(d.order, summaryKeys + ' tag refundAddress estimate fee networkFee rate basis aml expiresAt');
  keys(d.deposits[0], 'chain tx ref asset amount sender block confirmations status evidence seenAt');
  keys(d.transfers[0], 'id kind chain asset to amount status tx error createdAt');
  keys(d.events[0], 'at kind actor data');
  assert.deepEqual(d.notes, [{ at: state.time, admin: 'bob', body: 'checked receipt' }]);
  assert.deepEqual(d.order.tags, ['ticket-1']);
  assert.deepEqual(
    events.map((e) => e.type),
    ['order.created', 'order.approved'],
  );
  const v = orders.get(p.id).version;
  deposit(p.id, { tx: 'one', ref: '1' });
  assert.equal(orders.get(p.id).version, v);
  deposit(p.id, { tx: 'extra' });
  assert.equal(db.prepare("SELECT credited FROM deposits WHERE tx='extra'").get().credited, 0);
  assert.equal(orders.detail(p.id).events.at(-1).kind, 'extra_deposit');
  assert.equal(events.at(-1).type, 'order.extra_deposit');
  assert.equal(orders.publicView(p.id).receive, pub.receive);
  await assert.rejects(orders.confirmDeposit(p.id), problem(409, 'invalid-transition'));
});

test('pure hold policy covers every code, uses inclusive USD thresholds and exact BigInt reserve math', () => {
  const base = {
    order: { from_asset: 'SOL', to_asset: 'ETH', hold_reasons: '[]' },
    receivedUnits: 2n,
    payoutUnits: 10n ** 30n + 1n,
    payoutCents: 100n,
    settings: { ...DEFAULTS, paused: false },
    screen: clean,
    hotBalance: 10n ** 30n + 1n,
    pendingOut: 0n,
    late: false,
    valuation: { ok: true },
  };
  assert.deepEqual(holdReasons(base), []);
  for (const [code, patch] of [
    ['large_amount', { payoutCents: 200000n }],
    ['owner_approval', { payoutCents: 500000n }],
    ['owner_approval', { payoutCents: null }],
    ['hot_reserve', { pendingOut: 1n }],
    ['hot_unknown', { hotBalance: null }],
    ['aml_score', { screen: { ...clean, score: 70 } }],
    ['aml_unavailable', { screen: { ...clean, complete: false } }],
    ['sanctioned', { screen: { ...clean, reasons: [{ code: 'sanctioned' }] } }],
    ['blocklisted', { screen: { ...clean, reasons: [{ code: 'blocklisted' }] } }],
    ['late_deposit', { late: true }],
    ...['no_price', 'price_guard', 'out_of_limits', 'pair_disabled'].map((reason) => [
      reason,
      { valuation: { ok: false, reason } },
    ]),
    ['paused', { settings: DEFAULTS }],
    ['manual', { order: { ...base.order, hold_reasons: '["manual"]' } }],
  ])
    assert(holdReasons({ ...base, ...patch }).includes(code), code);
  assert(!holdReasons({ ...base, payoutCents: 499999n }).includes('owner_approval'));
  assert.deepEqual(
    holdReasons({
      ...base,
      screen: { ...clean, complete: false },
      settings: { ...base.settings, amlFailClosed: false },
    }),
    [],
  );
  assert.deepEqual(holdReasons(base), []);
});
test('large credited deposits require owner step-up; freeze blocks every money action until owner unfreezes', async (t) => {
  const { state, funded, orders, act, events } = fixture(t);
  state.cents = '500000';
  const id = await funded();
  assert.deepEqual(orders.summary(orders.get(id)).holdReasons, ['large_amount', 'owner_approval']);
  assert.equal(orders.review()[0].id, id);
  for (const action of ['approve', 'refund']) {
    await assert.rejects(act(id, action), problem(403, 'forbidden'));
    await assert.rejects(act(id, action, { by: owner }), problem(403, 'step-up-required'));
  }
  await act(id, 'freeze');
  for (const action of ['approve', 'refund', 'retry'])
    await assert.rejects(act(id, action, { by: owner, stepUp: true }), problem(409, 'frozen'));
  await assert.rejects(act(id, 'unfreeze'), problem(403, 'forbidden'));
  await assert.rejects(act(id, 'unfreeze', { by: owner }), problem(403, 'step-up-required'));
  await act(id, 'unfreeze', { by: owner, stepUp: true });
  await act(id, 'approve', { by: owner, stepUp: true });
  assert.equal(orders.get(id).status, 'paying');
  assert.deepEqual(
    events.map((e) => e.type),
    ['order.created', 'order.large', 'order.held', 'order.frozen', 'order.unfrozen', 'order.approved'],
  );
});
test('hold and freeze cancel only unsigned settlements; retry creates a new payout, paid is terminal', async (t) => {
  const { orders, events, funded, act, db, state } = fixture(t);
  const id = await funded();
  const latest = () => orders.detail(id).transfers.at(-1);
  assert.throws(
    () =>
      db
        .prepare(
          "INSERT INTO transfers(kind,order_id,chain,asset,from_address,to_address,units,status,requested_by,approved_by,created_at,updated_at) VALUES ('refund',?,'solana','SOL','a','b','1','approved','cli','cli',0,0)",
        )
        .run(id),
    /UNIQUE/,
  );
  for (const a of ['hold', 'freeze']) {
    const s = await act(id, a);
    assert.equal(s.status, 'held');
    assert.equal(latest().status, 'cancelled');
    if (a === 'freeze') await act(id, 'unfreeze', { by: owner, stepUp: true });
    await act(id, 'approve');
    assert.equal(latest().status, 'approved');
    assert.equal(db.prepare('SELECT approved_by FROM transfers WHERE id=?').get(latest().id).approved_by, 'admin:2');
  }
  orders.markTransfer(latest().id, { status: 'failed', error: 'offline' });
  assert.equal(orders.get(id).status, 'failed');
  assert.equal(orders.publicView(id).status, 'held');
  await act(id, 'retry');
  const tid = latest().id;
  orders.markTransfer(tid, { status: 'signed', tx: 'payout-tx' });
  for (const a of ['hold', 'freeze']) await assert.rejects(act(id, a), problem(409, 'in-flight'));
  orders.markTransfer(tid, { status: 'broadcast' });
  assert.throws(() => orders.markTransfer(tid, { status: 'signed' }), problem(409, 'invalid-transition'));
  state.time += 86400000;
  orders.markTransfer(tid, { status: 'confirmed' });
  assert.equal(orders.get(id).status, 'paid');
  assert.equal(orders.publicView(id).payoutTx, 'payout-tx');
  for (const a of ['approve', 'refund', 'retry', 'freeze', 'hold', 'unfreeze'])
    await assert.rejects(act(id, a), problem(409, 'invalid-transition'));
  assert.equal(orders.get(id).settled_at, state.time);
  assert.equal(orders.get(id).fee_cents, '1');
  assert.deepEqual(orders.stats(state.time, state.time + 1), { paid: 1, volumeCents: '250', feesCents: '1' });
  assert.deepEqual(orders.stats(state.time - 86400000, state.time), { paid: 0, volumeCents: '0', feesCents: '0' });
  assert.equal(orders.counts().paidToday, 1);
  assert.equal(events.at(-1).type, 'order.paid');
});
test('refund is freshly screened, nets the send-asset fee, and never retries a failed refund as a payout', async (t) => {
  const { funded, act, orders, state, db, events } = fixture(t),
    id = await funded();
  await act(id, 'hold');
  await assert.rejects(act(id, 'refund', { refundAddress: 'invalid' }), problem(400, 'invalid-address'));
  await assert.rejects(act(id, 'refund', { refundAddress: 'refund-changed' }), problem(403, 'forbidden'));
  await assert.rejects(
    act(id, 'refund', { refundAddress: 'refund-changed', by: owner }),
    problem(403, 'step-up-required'),
  );
  for (const code of ['sanctioned', 'blocklisted']) {
    state.screen = { ...clean, reasons: [{ code }] };
    await assert.rejects(act(id, 'refund'), problem(409, 'refund-blocked'));
    assert.equal(state.subjects[0].address, 'refund-first');
  }
  state.screen = clean;
  updateSettings(db, { networkFee: { SOL: '2' } }, 'cli');
  await assert.rejects(act(id, 'refund'), problem(409, 'invalid-transition'));
  updateSettings(db, { networkFee: { SOL: '0.000000001' } }, 'cli');
  await act(id, 'refund', { by: owner, stepUp: true, refundAddress: 'refund-changed' });
  const transfer = () => orders.detail(id).transfers.at(-1);
  assert.equal(transfer().kind, 'refund');
  assert.equal(transfer().amount, '1.999999999');
  assert.equal(transfer().to, 'refund-changed');
  assert.equal(events.at(-1).type, 'order.refunding');
  orders.markTransfer(transfer().id, { status: 'failed' });
  await assert.rejects(act(id, 'retry'), problem(409, 'invalid-transition'));
  await act(id, 'refund');
  orders.markTransfer(transfer().id, { status: 'confirmed', tx: 'refund-tx' });
  assert.equal(orders.publicView(id).status, 'refunded');
  assert.equal(orders.publicView(id).refundTx, 'refund-tx');
  assert.equal(orders.stats(0, state.time + 1).paid, 0);
  await assert.rejects(act(id, 'refund'), problem(409, 'invalid-transition'));
});
test('unknown payout valuation never reserves a payout, refund requires a destination and owner step-up', async (t) => {
  const { deps, orders, create, deposit, act } = fixture(t);
  deps.value = () => ({ ok: false, reason: 'no_price' });
  const { id } = await create({ refundAddress: null });
  deposit(id);
  await orders.confirmDeposit(id);
  assert.deepEqual(orders.detail(id).order.holdReasons, ['owner_approval', 'no_price']);
  await assert.rejects(act(id, 'approve', { by: owner, stepUp: true }), problem(409, 'invalid-transition'));
  await assert.rejects(act(id, 'refund', { by: owner, stepUp: true }), problem(422, 'refund-address-required'));
  await assert.rejects(act(id, 'refund', { refundAddress: 'refund-new' }), problem(403, 'forbidden'));
  await act(id, 'refund', { by: owner, stepUp: true, refundAddress: 'refund-new' });
});
test('expiry reopens only on funding; reorg reverses credit before signing but does not undo settlement', async (t) => {
  const { create, deposit, orders, state, act } = fixture(t);
  const { id, expiresAt } = await create();
  state.time = expiresAt - 1;
  assert.equal(orders.expireDue(), 0);
  state.time++;
  assert.equal(orders.expireDue(), 1);
  assert.equal(orders.expireDue(), 0);
  assert.equal(orders.publicView(id).status, 'expired');
  assert(!Object.hasOwn(orders.publicView(id).deposit, 'address'));
  await assert.rejects(act(id, 'hold'), problem(409, 'invalid-transition'));
  deposit(id, { tx: 'late' });
  assert.equal(orders.publicView(id).status, 'confirming');
  await orders.confirmDeposit(id);
  assert(orders.detail(id).order.holdReasons.includes('late_deposit'));
  await act(id, 'approve');
  orders.reorgDeposit(id, { chain: 'solana', tx: 'late', ref: '' });
  assert.equal(orders.get(id).status, 'awaiting_deposit');
  assert.equal(orders.get(id).received_units, null);
  assert.equal(orders.detail(id).transfers[0].status, 'cancelled');
  deposit(id, { tx: 'late' });
  deposit(id, { tx: 'earlier' });
  orders.reorgDeposit(id, { chain: 'solana', tx: 'earlier' });
  assert.equal(orders.get(id).status, 'confirming');
  await orders.confirmDeposit(id);
  await act(id, 'approve');
  orders.markTransfer(orders.detail(id).transfers.at(-1).id, { status: 'confirmed' });
  orders.reorgDeposit(id, { chain: 'solana', tx: 'late' });
  assert.equal(orders.get(id).status, 'paid');
});
test('sanctions trigger a system freeze; unfreezing does not authorize a sanctioned payout', async (t) => {
  const { funded, orders, state, act } = fixture(t);
  state.screen = { ...clean, score: 100, reasons: [{ code: 'sanctioned' }] };
  const id = await funded();
  assert.equal(orders.get(id).frozen, 1);
  const e = orders.detail(id).events.at(-1);
  assert.equal(e.kind, 'frozen');
  assert.equal(e.actor, 'system');
  await act(id, 'unfreeze', { by: owner, stepUp: true });
  await assert.rejects(act(id, 'approve', { by: owner, stepUp: true }), problem(409, 'invalid-transition'));
});
test('optimistic version recheck defeats two stale acts; reservations recheck pending outflows across orders', async (t) => {
  const { orders, state, create, deposit, act, db } = fixture(t);
  state.balance = 2n * 10n ** 18n;
  const a = await create(),
    b = await create();
  deposit(a.id);
  deposit(b.id);
  await Promise.all([orders.confirmDeposit(a.id), orders.confirmDeposit(b.id)]);
  assert.equal(orders.get(a.id).status, 'paying');
  assert.deepEqual(orders.detail(b.id).order.holdReasons, ['hot_reserve']);
  await act(a.id, 'hold');
  const [first, second] = await Promise.allSettled([act(b.id, 'approve'), act(b.id, 'approve')]);
  assert.equal(first.status, 'fulfilled');
  assert(problem(409, 'conflict')(second.reason));
  assert.equal(orders.detail(b.id).transfers.length, 1);
  assert(verifyAudit(db).ok);
});
test('policy changed during a slow approval cannot be authorized using stale settings', async (t) => {
  const { orders, act, db, deps, funded } = fixture(t);
  const id = await funded();
  await act(id, 'hold');
  deps.hotBalance = async () => {
    updateSettings(db, { approvalLimitUsd: 1 }, 'cli');
    return 10n ** 25n;
  };
  await assert.rejects(act(id, 'approve'), problem(403, 'forbidden'));
  assert.equal(orders.get(id).status, 'held');
});
test('list uses an exact filter and a validated exclusive cursor across timestamp ties', async (t) => {
  const { orders, create, deposit } = fixture(t);
  const a = await create(),
    b = await create();
  deposit(a.id, { tx: 'unusual%_' });
  const first = orders.list({ limit: 1 }),
    second = orders.list({ limit: 1, cursor: first.next });
  assert.equal(second.next, null);
  assert.notEqual(first.orders[0].id, second.orders[0].id);
  assert.deepEqual(JSON.parse(Buffer.from(first.next, 'base64url')), {
    createdAt: first.orders[0].createdAt,
    id: first.orders[0].id,
  });
  for (const q of [a.id, a.short, a.deposit.address, 'unusual%_']) assert.equal(orders.list({ q }).orders[0].id, a.id);
  assert.equal(orders.list({ q: recipient.toLowerCase() }).orders.length, 2);
  assert.equal(orders.list({ q: '%' }).orders.length, 0);
  assert.equal(orders.list({ status: 'awaiting_deposit' }).orders[0].id, b.id);
  for (const c of ['', '!', 'YWJj', Buffer.from('{"createdAt":-1,"id":"test"}').toString('base64url')])
    assert.throws(() => orders.list({ cursor: c }), problem(400, 'invalid-cursor'));
});
test('failed writes emit nothing; throwing transport and outer transaction rollback preserve commit boundaries', async (t) => {
  const { deps, db, create, orders, deposit, events } = fixture(t);
  const observations = [];
  deps.emit = (e) => {
    observations.push([db.isTransaction, orders.get(e.orderId).status]);
    throw new Error('offline');
  };
  const { id } = await create();
  assert.deepEqual(observations, [[false, 'awaiting_deposit']]);
  deps.emit = (e) => events.push(e);
  deposit(id);
  await orders.confirmDeposit(id);
  events.length = 0;
  assert.throws(
    () =>
      tx(db, () => {
        deposit(id, { tx: 'extra' });
        assert.deepEqual(events, []);
        throw new Error('outer failure');
      }),
    /outer failure/,
  );
  assert.equal(orders.detail(id).deposits.length, 1);
  assert.deepEqual(events, []);
  db.exec("CREATE TRIGGER fail_event BEFORE INSERT ON order_events BEGIN SELECT RAISE(ABORT, 'event rejected'); END;");
  const prev = auditHead(db),
    v = orders.get(id).version;
  await assert.rejects(create(), /event rejected/);
  assert.throws(() => deposit(id, { tx: 'more' }), /event rejected/);
  assert.deepEqual(auditHead(db), prev);
  assert.equal(orders.get(id).version, v);
  assert.equal(db.prepare('SELECT count(*) AS n FROM deposit_wallets').get().n, 1);
  assert.equal(orders.detail(id).deposits.length, 1);
  assert.deepEqual(events, []);
});
test('manual review survives deposit collection; invalid actions, notes, tags and roles do not mutate', async (t) => {
  const { act, create, deposit, orders, db } = fixture(t);
  const { id } = await create();
  await act(id, 'hold', { reason: 'call support' });
  deposit(id);
  await orders.confirmDeposit(id);
  assert.equal(orders.get(id).status, 'held');
  assert.deepEqual(orders.detail(id).order.holdReasons, ['manual']);
  const v = orders.get(id).version;
  await assert.rejects(act(id, 'retry'), problem(409, 'invalid-transition'));
  await assert.rejects(act(id, 'drop'), problem(409, 'invalid-transition'));
  await assert.rejects(act(id, 'unfreeze', { by: owner, stepUp: true }), problem(409, 'invalid-transition'));
  await assert.rejects(act(id, 'note', { note: 'x'.repeat(2001) }), problem(400, 'invalid-note'));
  await assert.rejects(act(id, 'tags', { tags: ['BAD'] }), problem(400, 'invalid-tags'));
  await assert.rejects(act(id, 'tag', { tags: Array(9).fill('ok') }), problem(400, 'invalid-tags'));
  await assert.rejects(act(id, 'approve', { by: { id: 1, role: 'guest' } }), problem(403, 'forbidden'));
  assert.equal(orders.get(id).version, v);
  assert(verifyAudit(db).ok);
});

test('reorg cannot convert a manual extra deposit into an automatic payout', async (t) => {
  const { create, deposit, orders, db } = fixture(t);
  const { id } = await create();
  deposit(id, { tx: 'original' });
  await orders.confirmDeposit(id);
  deposit(id, { tx: 'extra' });
  orders.reorgDeposit(id, { chain: 'solana', tx: 'original' });
  assert.equal(orders.get(id).status, 'awaiting_deposit');
  deposit(id, { tx: 'extra' });
  assert.equal(orders.get(id).status, 'awaiting_deposit');
  deposit(id, { tx: 'replacement', units: 5n });
  await orders.confirmDeposit(id);
  assert.equal(orders.get(id).received_units, '5');
  assert.equal(db.prepare("SELECT credited FROM deposits WHERE tx='extra'").get().credited, 0);
});

test('a failed signed payout cannot spend reorged funding on retry or refund', async (t) => {
  const { create, deposit, orders, act } = fixture(t);
  const { id } = await create();
  deposit(id, { tx: 'original' });
  await orders.confirmDeposit(id);
  const tid = orders.detail(id).transfers[0].id;
  orders.markTransfer(tid, { status: 'signed' });
  orders.reorgDeposit(id, { chain: 'solana', tx: 'original' });
  orders.markTransfer(tid, { status: 'failed' });
  for (const action of ['retry', 'refund']) await assert.rejects(act(id, action), problem(409, 'invalid-transition'));
});

test('expiry and reopening never clear a manual freeze', async (t) => {
  const { create, orders, state, deposit, act } = fixture(t);
  const { id, expiresAt } = await create();
  await act(id, 'freeze');
  state.time = expiresAt;
  orders.expireDue();
  deposit(id);
  await orders.confirmDeposit(id);
  await assert.rejects(act(id, 'approve'), problem(409, 'frozen'));
});

test('native async callbacks never resume outside the rolled-back transaction', async (t) => {
  const db = memory(t);
  assert.throws(
    () =>
      tx(db, async () => {
        await Promise.resolve();
        db.prepare('INSERT INTO meta VALUES (?,?)').run('escaped', '1');
      }),
    TypeError,
  );
  await Promise.resolve();
  assert.equal(db.prepare("SELECT value FROM meta WHERE key='escaped'").get(), undefined);
});

test('allocation cannot commit a route which is no longer live', async (t) => {
  const { create, db, deps, events } = fixture(t);
  const allocate = deps.allocate;
  deps.allocate = async (...args) => {
    const wallet = await allocate(...args);
    deps.routeOf = () => null;
    return wallet;
  };
  await assert.rejects(create(), problem(409, 'chain-not-live'));
  assert.equal(db.prepare('SELECT count(*) AS n FROM deposit_wallets').get().n, 0);
  assert.deepEqual(events, []);
});

test('screening and funding races cannot lose a deposit or miss a new blocklist entry', async (t) => {
  const { create, orders, deposit, db, deps } = fixture(t);
  const { id } = await create();
  deposit(id);
  const pending = orders.confirmDeposit(id);
  deposit(id, { units: 1n });
  await assert.rejects(pending, problem(409, 'conflict'));
  assert.equal(orders.get(id).received_units, null);
  assert.equal(orders.detail(id).transfers.length, 0);
  deps.screen = async () => {
    db.prepare('INSERT INTO blocklist(chain,address,reason,source,added_at) VALUES (?,?,?,?,?)').run(
      '*',
      recipient.toLowerCase(),
      'review',
      'manual',
      0,
    );
    return clean;
  };
  assert.deepEqual(await orders.confirmDeposit(id), { status: 'held' });
  assert.deepEqual(orders.detail(id).order.holdReasons, ['blocklisted']);
  assert.equal(orders.get(id).received_units, '2000000001');
});
