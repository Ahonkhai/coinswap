// [FBP] fbp-backend · Order lifecycle, settlement reservations, and audience-specific projections.
import { randomBytes } from 'node:crypto';
import { assets } from '../assets.js';
import { parseAmount, formatUnits } from '../quote.js';
import { afterCommit, tx } from './db.mjs';
import { appendAudit } from './audit.mjs';
import { readSettings } from './settings.mjs';

const publicStatus = Object.freeze({
  awaiting_deposit: 'waiting',
  confirming: 'confirming',
  held: 'held',
  paying: 'sending',
  paid: 'finished',
  refunding: 'refunding',
  refunded: 'refunded',
  expired: 'expired',
  failed: 'held',
});
export const STATUSES = Object.freeze(Object.keys(publicStatus));
export class OrderError extends Error {
  constructor(status, code, title = code) {
    super(title);
    this.status = status;
    this.code = code;
  }
}
function fail(status, code) {
  throw new OrderError(status, code);
}
function requireState(ok) {
  if (!ok) fail(409, 'invalid-transition');
}
const flags = (row) => JSON.parse(row.hold_reasons);
const amount = (asset, units) => (units === null ? null : formatUnits(BigInt(units), assets[asset].places));
const units = (asset, text) => {
  const parsed = typeof text === 'string' && parseAmount(text, assets[asset].places);
  if (!parsed) throw new TypeError('Invalid asset amount');
  return parsed.units;
};
const dollars = (n) => 100n * BigInt(n);
const needsOwner = (cents, settings) => cents == null || BigInt(cents) >= dollars(settings.approvalLimitUsd);
const pairDisabled = (s, from, to) =>
  s.disabledAssets.includes(from) || s.disabledAssets.includes(to) || s.disabledPairs.includes(from + '>' + to);
const prohibited = (code) => code === 'sanctioned' || code === 'blocklisted';
const nonnegative = (n) => typeof n === 'bigint' && n >= 0n;
const valuationFailures = ['no_price', 'price_guard', 'out_of_limits', 'pair_disabled'];
export function holdReasons({
  order,
  receivedUnits,
  payoutUnits,
  payoutCents,
  settings,
  screen,
  hotBalance,
  pendingOut,
  late,
  valuation,
}) {
  const reasons = new Set();
  const from = order.from_asset ?? order.from,
    to = order.to_asset ?? order.to;
  if (payoutCents != null && BigInt(payoutCents) >= dollars(settings.holdAboveUsd)) reasons.add('large_amount');
  if (needsOwner(payoutCents, settings)) reasons.add('owner_approval');
  if (hotBalance == null) reasons.add('hot_unknown');
  else if (payoutUnits != null && hotBalance - pendingOut - payoutUnits < units(to, settings.hotReserve[to] ?? '0'))
    reasons.add('hot_reserve');
  if (screen.score >= settings.amlHoldScore) reasons.add('aml_score');
  if (!screen.complete && settings.amlFailClosed) reasons.add('aml_unavailable');
  for (const { code } of screen.reasons) if (prohibited(code)) reasons.add(code);
  if (late) reasons.add('late_deposit');
  if (!valuation.ok) reasons.add(valuationFailures.includes(valuation.reason) ? valuation.reason : 'no_price');
  if (pairDisabled(settings, from, to)) reasons.add('pair_disabled');
  if (settings.paused) reasons.add('paused');
  if (
    order.frozen ||
    (order.holdReasons ?? JSON.parse(order.hold_reasons ?? '[]')).includes('manual') ||
    receivedUnits <= 0n ||
    (valuation.ok && !(payoutUnits > 0n))
  )
    reasons.add('manual');
  return [...reasons];
}

const columns =
  'id,short,network,status,frozen,version,from_asset,to_asset,from_token,to_token,send_units,deposit_chain,deposit_family,deposit_idx,deposit_address,payout_chain,payout_family,recipient,recipient_key,recipient_tag,refund_address,estimate,received_units,payout_units,fee_units,network_fee_units,rate,basis,payout_cents,fee_cents,aml_score,aml,hold_reasons,tags,ip_hash,created_at,updated_at,expires_at,settled_at';
function summary(r) {
  return {
    id: r.id,
    short: r.short,
    status: r.status,
    frozen: Boolean(r.frozen),
    from: r.from_asset,
    to: r.to_asset,
    send: amount(r.from_asset, r.send_units),
    received: amount(r.from_asset, r.received_units),
    receive: amount(r.to_asset, r.payout_units),
    receiveCents: r.payout_cents,
    depositChain: r.deposit_chain,
    depositAddress: r.deposit_address,
    recipient: r.recipient,
    holdReasons: flags(r),
    amlScore: r.aml_score,
    tags: JSON.parse(r.tags),
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}
function transfer(r) {
  return {
    id: r.id,
    kind: r.kind,
    chain: r.chain,
    asset: r.asset,
    to: r.to_address,
    amount: amount(r.asset, r.units),
    status: r.status,
    tx: r.tx,
    error: r.error,
    createdAt: r.created_at,
  };
}
const idPattern = /^o_[A-Za-z0-9_-]{22}$/;
function decodeCursor(s) {
  if (typeof s === 'string' && s.length <= 256 && /^[\w-]+$/.test(s)) {
    const bytes = Buffer.from(s, 'base64url');
    try {
      const c = JSON.parse(bytes.toString('utf8'));
      if (
        bytes.toString('base64url') === s &&
        c &&
        Object.keys(c).length === 2 &&
        Number.isSafeInteger(c.createdAt) &&
        c.createdAt >= 0 &&
        typeof c.id === 'string' &&
        idPattern.test(c.id)
      )
        return c;
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
    }
  }
  fail(400, 'invalid-cursor');
}
function readStore(db, deps) {
  const get = (id) => db.prepare('SELECT ' + columns + ' FROM orders WHERE id=?').get(id) ?? null;
  function publicView(id) {
    const r = get(id);
    if (!r) return null;
    const { receive, fee, networkFee, feeBps, rate, observedAt } = JSON.parse(r.estimate);
    const conf = db
      .prepare(
        "SELECT confirmations AS have,need FROM deposits WHERE order_id=? AND credited=0 AND status!='reorged' ORDER BY seen_at DESC,id DESC LIMIT 1",
      )
      .get(id);
    const lastTx = (kind) =>
      db
        .prepare(
          "SELECT tx FROM transfers WHERE order_id=? AND kind=? AND status IN ('signed','broadcast','confirmed') ORDER BY id DESC LIMIT 1",
        )
        .get(id, kind)?.tx ?? null;
    return {
      id: r.id,
      short: r.short,
      network: r.network,
      status: r.frozen ? 'held' : publicStatus[r.status],
      from: r.from_asset,
      to: r.to_asset,
      send: amount(r.from_asset, r.send_units),
      received: amount(r.from_asset, r.received_units),
      estimate: { receive, fee, networkFee, feeBps, rate, observedAt },
      receive: amount(r.to_asset, r.payout_units),
      deposit: {
        chain: r.deposit_chain,
        network: deps.chainLabel(r.deposit_chain, r.network),
        asset: r.from_asset,
        token: r.from_token,
        ...(r.status === 'expired' ? {} : { address: r.deposit_address }),
      },
      confirmations: conf ? { ...conf } : null,
      payoutTx: lastTx('payout'),
      refundTx: lastTx('refund'),
      recipient: r.recipient,
      tag: r.recipient_tag,
      createdAt: r.created_at,
      expiresAt: r.expires_at,
      updatedAt: r.updated_at,
      serverTime: deps.now(),
    };
  }
  function detail(id) {
    const r = get(id);
    if (!r) return null;
    const order = {
      ...summary(r),
      tag: r.recipient_tag,
      refundAddress: r.refund_address,
      estimate: JSON.parse(r.estimate),
      fee: amount(r.to_asset, r.fee_units),
      networkFee: amount(r.to_asset, r.network_fee_units),
      rate: r.rate,
      basis: r.basis,
      aml: JSON.parse(r.aml),
      expiresAt: r.expires_at,
    };
    const events = db
      .prepare('SELECT at,kind,actor,data FROM order_events WHERE order_id=? ORDER BY at,id')
      .all(id)
      .map((e) => ({ ...e, data: JSON.parse(e.data) }));
    const deposits = db
      .prepare(
        'SELECT chain,tx,ref,asset,units,sender,block,confirmations,status,evidence,seen_at FROM deposits WHERE order_id=? ORDER BY seen_at,id',
      )
      .all(id)
      .map((d) => ({
        chain: d.chain,
        tx: d.tx,
        ref: d.ref,
        asset: d.asset,
        amount: amount(d.asset, d.units),
        sender: d.sender,
        block: d.block,
        confirmations: d.confirmations,
        status: d.status,
        evidence: JSON.parse(d.evidence),
        seenAt: d.seen_at,
      }));
    const transfers = db
      .prepare(
        'SELECT id,kind,chain,asset,to_address,units,status,tx,error,created_at FROM transfers WHERE order_id=? ORDER BY id',
      )
      .all(id)
      .map(transfer);
    const notes = db
      .prepare(
        'SELECT n.at,a.username AS admin,n.body FROM order_notes n JOIN admins a ON a.id=n.admin_id WHERE n.order_id=? ORDER BY n.at,n.id',
      )
      .all(id)
      .map((n) => ({ ...n }));
    return { order, events, deposits, transfers, notes };
  }
  function list({ status, q, cursor, limit = 50 } = {}) {
    if (
      !Number.isSafeInteger(limit) ||
      limit < 1 ||
      limit > 200 ||
      (status && !STATUSES.includes(status)) ||
      (q != null && typeof q !== 'string')
    )
      fail(400, 'invalid-query');
    const where = [],
      args = [];
    if (status) {
      where.push('status=?');
      args.push(status);
    }
    if (cursor != null) {
      const c = decodeCursor(cursor);
      where.push('(created_at,id)<(?,?)');
      args.push(c.createdAt, c.id);
    }
    if (q) {
      const evm = /^0x[0-9a-f]{40}$/i.test(q);
      where.push(
        '(id=? OR short=? OR recipient_key=? OR deposit_address=? OR (? AND lower(deposit_address)=?) OR EXISTS(SELECT 1 FROM deposits WHERE order_id=orders.id AND tx=?) OR EXISTS(SELECT 1 FROM transfers WHERE order_id=orders.id AND tx=?))',
      );
      args.push(q, q.toUpperCase(), evm ? q.toLowerCase() : q, q, Number(evm), q.toLowerCase(), q, q);
    }
    const rows = db
      .prepare(
        'SELECT ' +
          columns +
          ' FROM orders ' +
          (where.length ? 'WHERE ' + where.join(' AND ') : '') +
          ' ORDER BY created_at DESC,id DESC LIMIT ?',
      )
      .all(...args, limit + 1);
    const more = rows.length > limit;
    if (more) rows.pop();
    const last = rows.at(-1);
    return {
      orders: rows.map(summary),
      next: more
        ? Buffer.from(JSON.stringify({ createdAt: last.created_at, id: last.id })).toString('base64url')
        : null,
    };
  }
  function review() {
    return db
      .prepare('SELECT ' + columns + " FROM orders WHERE status='held' ORDER BY created_at,id")
      .all()
      .map(summary);
  }
  function stats(start, end) {
    let paid = 0,
      volume = 0n,
      fees = 0n;
    for (const r of db
      .prepare("SELECT payout_cents,fee_cents FROM orders WHERE status='paid' AND settled_at>=? AND settled_at<?")
      .iterate(start, end)) {
      paid++;
      volume += BigInt(r.payout_cents ?? '0');
      fees += BigInt(r.fee_cents ?? '0');
    }
    return { paid, volumeCents: String(volume), feesCents: String(fees) };
  }
  function counts(now = deps.now()) {
    const start = Math.floor(now / 86400000) * 86400000;
    const result = {
      awaiting_deposit: 0,
      confirming: 0,
      held: 0,
      paying: 0,
      failed: 0,
      paidToday: stats(start, start + 86400000).paid,
    };
    for (const r of db.prepare('SELECT status,count(*) AS n FROM orders GROUP BY status').all())
      if (Object.hasOwn(result, r.status)) result[r.status] = r.n;
    return result;
  }
  return { get, summary, detail, list, review, stats, counts, publicView };
}

const writable = new Set([
  'status',
  'frozen',
  'hold_reasons',
  'tags',
  'received_units',
  'payout_units',
  'fee_units',
  'network_fee_units',
  'rate',
  'basis',
  'payout_cents',
  'fee_cents',
  'aml_score',
  'aml',
  'settled_at',
]);
const pricingPolicy = (s) => JSON.stringify([s.feeBps, s.pairFeeBps, s.limits, s.networkFee, s.pairGuard]);
const alphabet = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const actionAlerts = {
  approve: 'approved',
  retry: 'approved',
  refund: 'refunding',
  hold: 'held',
  freeze: 'frozen',
  unfreeze: 'unfrozen',
};
export function createOrderStore(db, deps) {
  const reads = readStore(db, deps),
    { get, publicView } = reads;
  const row = (id) => get(id) ?? fail(404, 'order-not-found');
  const one = (sql, ...args) => db.prepare(sql).get(...args);
  const run = (sql, ...args) => db.prepare(sql).run(...args);
  const all = (sql, ...args) => db.prepare(sql).all(...args);
  function writeEvent(id, at, kind, actor, data, action = kind) {
    run(
      'INSERT INTO order_events(order_id,at,kind,actor,data) VALUES (?,?,?,?,?)',
      id,
      at,
      kind,
      actor,
      JSON.stringify(data),
    );
    appendAudit(db, { actor, action: 'order.' + action, target: id, data }, at);
  }
  function notify(type, r, actor, extra = {}) {
    const event = {
      type: 'order.' + type,
      orderId: r.id,
      short: r.short,
      from: r.from_asset,
      to: r.to_asset,
      send: amount(r.from_asset, r.send_units),
      receive: amount(r.to_asset, r.payout_units),
      usdCents: r.payout_cents,
      reasons: flags(r),
      actor,
      ...extra,
    };
    afterCommit(db, () => {
      // An alert transport failure cannot undo a durable settlement or invite a duplicate request.
      try {
        deps.emit(event);
      } catch {
        console.error(JSON.stringify({ event: 'alert-delivery-failed', type: event.type, orderId: r.id }));
      }
    });
  }
  function mutate(snapshot, fn) {
    return tx(db, () => {
      const r = row(snapshot.id);
      if (r.version !== snapshot.version) fail(409, 'conflict');
      const at = deps.now();
      const { patch = {}, events = [], alerts = [], actor = 'system', unchanged = false } = fn(r, at);
      if (unchanged) return r;
      const keys = Object.keys(patch);
      if (!keys.every((k) => writable.has(k))) throw new Error('Unknown order update');
      run(
        'UPDATE orders SET ' +
          [...keys.map((k) => k + '=?'), 'version=version+1', 'updated_at=?'].join(',') +
          ' WHERE id=?',
        ...Object.values(patch),
        at,
        r.id,
      );
      for (const [kind, data = {}, action] of events) writeEvent(r.id, at, kind, actor, data, action);
      const result = row(r.id);
      for (const type of alerts) notify(type, result, actor);
      return result;
    });
  }
  function creationPolicy(from, to) {
    const s = readSettings(db);
    if (s.paused || !deps.ready(from, to)) fail(409, 'swaps-paused');
    if (pairDisabled(s, from, to)) fail(409, 'pair-disabled');
    if (one("SELECT count(*) AS n FROM orders WHERE status='awaiting_deposit'").n >= 500) fail(409, 'busy');
    return s;
  }
  async function create({ from, to, amount: text, recipient, tag = null, refundAddress = null }, { ipHash = '' } = {}) {
    if (![from, to].every((k) => typeof k === 'string' && Object.hasOwn(assets, k)) || from === to)
      fail(400, 'invalid-quote');
    const parsed = typeof text === 'string' && parseAmount(text, assets[from].places);
    if (!parsed?.units) fail(400, 'invalid-quote');
    const initial = creationPolicy(from, to);
    const src = deps.routeOf(from),
      dst = deps.routeOf(to);
    if (!src || !dst) fail(409, 'chain-not-live');
    if (
      !deps.validAddress(dst.family, recipient) ||
      (refundAddress !== null && !deps.validAddress(src.family, refundAddress))
    )
      fail(400, 'invalid-address');
    const id = 'o_' + randomBytes(16).toString('base64url');
    const estimate = await deps.quote({ from, to, amountUnits: parsed.units });
    const wallet = await deps.allocate(src.family, id);
    return tx(db, () => {
      const s = creationPolicy(from, to),
        at = deps.now();
      for (const [asset, route] of [
        [from, src],
        [to, dst],
      ]) {
        const current = deps.routeOf(asset);
        if (!current) fail(409, 'chain-not-live');
        if (current.family !== route.family || current.chain !== route.chain || current.token !== route.token)
          fail(409, 'conflict');
      }
      if (pricingPolicy(s) !== pricingPolicy(initial)) fail(409, 'conflict');
      let short;
      do {
        short = Array.from(randomBytes(8), (n) => alphabet[n & 31]).join('');
      } while (one('SELECT 1 FROM orders WHERE short=?', short));
      run(
        "INSERT INTO orders(id,short,network,status,from_asset,to_asset,from_token,to_token,send_units,deposit_chain,deposit_family,deposit_idx,deposit_address,payout_chain,payout_family,recipient,recipient_key,recipient_tag,refund_address,estimate,ip_hash,created_at,updated_at,expires_at) VALUES (?,?,?,'awaiting_deposit',?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
        id,
        short,
        deps.network,
        from,
        to,
        src.token,
        dst.token,
        String(parsed.units),
        src.chain,
        src.family,
        wallet.index,
        wallet.address,
        dst.chain,
        dst.family,
        recipient,
        deps.normalize(dst.family, recipient),
        tag || null,
        refundAddress,
        JSON.stringify(estimate),
        ipHash,
        at,
        at,
        at + s.orderTtlMinutes * 60000,
      );
      run(
        'INSERT INTO deposit_wallets(family,idx,address,order_id,created_at) VALUES (?,?,?,?,?)',
        src.family,
        wallet.index,
        wallet.address,
        id,
        at,
      );
      writeEvent(id, at, 'created', 'customer', {}, 'create');
      const r = row(id);
      notify('created', r, 'customer');
      if (estimate.receiveCents != null && BigInt(estimate.receiveCents) >= dollars(s.alerts.largeOrderUsd))
        notify('large', r, 'customer', { usdCents: estimate.receiveCents });
      return publicView(id);
    });
  }
  // Extra deposits stay manual even if a reorg later reopens collection on the same address.
  const collectible = `NOT EXISTS (SELECT 1 FROM order_events e WHERE e.order_id=d.order_id
    AND e.kind='extra_deposit' AND json_extract(e.data,'$.depositId')=d.id)`;
  function recordDeposit(
    id,
    {
      chain,
      tx: hash,
      ref = '',
      asset,
      units: quantity,
      sender = null,
      block = null,
      blockHash = null,
      confirmations = 0,
      need = 1,
      final = false,
      evidence = [],
    },
  ) {
    return mutate(row(id), (r, at) => {
      if (
        r.deposit_chain !== chain ||
        r.from_asset !== asset ||
        !nonnegative(quantity) ||
        !quantity ||
        typeof hash !== 'string' ||
        !hash ||
        typeof ref !== 'string' ||
        !Array.isArray(evidence) ||
        !evidence.every((x) => typeof x === 'string') ||
        !Number.isSafeInteger(confirmations) ||
        confirmations < 0 ||
        !Number.isSafeInteger(need) ||
        need < 1 ||
        typeof final !== 'boolean'
      )
        fail(400, 'invalid-deposit');
      const existing = one(
        'SELECT order_id,units,credited,status,sender,' +
          collectible +
          ' AS collectible FROM deposits d WHERE chain=? AND tx=? AND ref=?',
        chain,
        hash,
        ref,
      );
      if (
        existing &&
        (existing.order_id !== id ||
          existing.units !== String(quantity) ||
          (existing.sender !== null && sender !== null && existing.sender !== sender))
      )
        fail(409, 'conflict');
      if (existing?.credited || existing?.status === 'swept') return { unchanged: true };
      const collecting =
        ['awaiting_deposit', 'expired', 'confirming'].includes(r.status) && (!existing || existing.collectible);
      const extra = !collecting && !existing;
      const confirmed = final || existing?.status === 'confirmed';
      const deposit = one(
        `INSERT INTO deposits(order_id,chain,tx,ref,asset,units,sender,block,block_hash,confirmations,need,credited,status,evidence,seen_at,confirmed_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,0,?,?,?,?) ON CONFLICT(chain,tx,ref) DO UPDATE SET
         sender=coalesce(excluded.sender,deposits.sender), block=excluded.block, block_hash=excluded.block_hash,
         confirmations=excluded.confirmations, need=excluded.need, status=excluded.status, evidence=excluded.evidence,
         seen_at=CASE WHEN deposits.status='reorged' THEN excluded.seen_at ELSE deposits.seen_at END,
         confirmed_at=coalesce(deposits.confirmed_at,excluded.confirmed_at) RETURNING id`,
        id,
        chain,
        hash,
        ref,
        asset,
        String(quantity),
        sender,
        block,
        blockHash,
        confirmations,
        need,
        confirmed ? 'confirmed' : 'seen',
        JSON.stringify(evidence),
        at,
        confirmed ? at : null,
      );
      return {
        patch: collecting ? { status: 'confirming' } : {},
        events: [[extra ? 'extra_deposit' : 'deposit', { depositId: deposit.id, chain, tx: hash, ref }]],
        alerts: extra ? ['extra_deposit'] : [],
      };
    });
  }
  const settlement = (id) =>
    one(
      "SELECT id,status,kind FROM transfers WHERE order_id=? AND kind IN ('payout','refund') AND status NOT IN ('failed','cancelled')",
      id,
    );
  function cancelApproved(r, at) {
    const live = settlement(r.id);
    if (!live || live.status !== 'approved') fail(409, 'in-flight');
    run("UPDATE transfers SET status='cancelled',updated_at=? WHERE id=?", at, live.id);
  }
  function reorgDeposit(id, { chain, tx: hash, ref = '' }) {
    return mutate(row(id), (r, at) => {
      const d = one(
        'SELECT id,status,credited FROM deposits WHERE order_id=? AND chain=? AND tx=? AND ref=?',
        id,
        chain,
        hash,
        ref,
      );
      requireState(d);
      if (d.status === 'reorged') return { unchanged: true };
      const live = settlement(id);
      const reversible = !live || live.status === 'approved';
      run(
        "UPDATE deposits SET status='reorged',credited=?,confirmed_at=NULL,confirmations=0 WHERE id=?",
        reversible ? 0 : d.credited,
        d.id,
      );
      const patch = {};
      if (r.status === 'confirming' || (d.credited && reversible)) {
        if (live) cancelApproved(r, at);
        if (d.credited) {
          run('UPDATE deposits SET credited=0 WHERE order_id=? AND credited=1', id);
          Object.assign(patch, {
            received_units: null,
            payout_units: null,
            fee_units: null,
            network_fee_units: null,
            rate: null,
            basis: null,
            payout_cents: null,
            fee_cents: null,
            aml: null,
            aml_score: null,
            hold_reasons: JSON.stringify(flags(r).filter((x) => x === 'manual')),
          });
        }
        patch.status = one("SELECT 1 FROM deposits d WHERE order_id=? AND status!='reorged' AND " + collectible, id)
          ? 'confirming'
          : 'awaiting_deposit';
      }
      return { patch, events: [['reorg', { chain, tx: hash, ref }]] };
    });
  }
  const pending = (asset) => {
    let total = 0n;
    for (const t of db
      .prepare("SELECT units FROM transfers WHERE asset=? AND status IN ('approved','signed','broadcast')")
      .iterate(asset))
      total += BigInt(t.units);
    return total;
  };
  function reserve(r, kind, dest, quantity, actor, at) {
    requireState(quantity > 0n && !settlement(r.id));
    const payout = kind === 'payout';
    // '' denotes the chain's hot wallet. Its address is resolved by the signing engine, not the store.
    run(
      "INSERT INTO transfers(kind,order_id,chain,asset,from_address,to_address,units,status,requested_by,approved_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,'approved',?,?,?,?)",
      kind,
      r.id,
      payout ? r.payout_chain : r.deposit_chain,
      payout ? r.to_asset : r.from_asset,
      payout ? '' : r.deposit_address,
      dest,
      String(quantity),
      actor,
      actor,
      at,
      at,
    );
  }
  const recipientOf = (r) => ({
    chain: r.payout_chain,
    family: r.payout_family,
    address: r.recipient,
    role: 'recipient',
  });
  const senderOf = (r, address) => ({ chain: r.deposit_chain, family: r.deposit_family, address, role: 'sender' });
  const blockedNow = (subject) =>
    Boolean(
      one(
        "SELECT 1 FROM blocklist WHERE chain IN (?, '*') AND address=?",
        subject.chain,
        deps.normalize(subject.family, subject.address),
      ),
    );
  async function confirmDeposit(id) {
    const snap = row(id);
    requireState(snap.status === 'confirming');
    const deposits = all(
      "SELECT id,units,sender,seen_at FROM deposits d WHERE order_id=? AND credited=0 AND status='confirmed' AND " +
        collectible +
        ' ORDER BY id',
      id,
    );
    requireState(deposits.length > 0);
    const receivedUnits = deposits.reduce((sum, d) => sum + BigInt(d.units), 0n);
    const subjects = [...new Set(deposits.map((d) => d.sender).filter(Boolean))]
      .map((a) => senderOf(snap, a))
      .concat(recipientOf(snap));
    const initial = readSettings(db);
    const [valuation, screen, balance] = await Promise.all([
      deps.value({ from: snap.from_asset, to: snap.to_asset, amountUnits: receivedUnits }),
      deps.screen(subjects),
      deps.hotBalance(snap.to_asset),
    ]);
    const e = valuation.ok ? valuation.estimate : null;
    const payout = e ? units(snap.to_asset, e.receive) : null,
      fee = e ? units(snap.to_asset, e.fee) : null,
      networkFee = e ? units(snap.to_asset, e.networkFee) : null;
    const cents = e && e.receiveCents != null ? BigInt(e.receiveCents) : null;
    if (cents !== null && cents < 0n) throw new TypeError('Invalid payout cents');
    const r = mutate(snap, (r, at) => {
      requireState(r.status === 'confirming');
      const s = readSettings(db);
      if (pricingPolicy(s) !== pricingPolicy(initial)) fail(409, 'conflict');
      const reasons = holdReasons({
        order: r,
        receivedUnits,
        payoutUnits: payout,
        payoutCents: cents,
        settings: s,
        screen,
        hotBalance: balance,
        pendingOut: pending(r.to_asset),
        late: deposits.some((d) => d.seen_at >= r.expires_at),
        valuation,
      });
      if (!reasons.includes('blocklisted') && subjects.some(blockedNow)) reasons.push('blocklisted');
      const freeze = s.amlFreezeOnSanctions && reasons.includes('sanctioned');
      const status = reasons.length ? 'held' : 'paying';
      for (const d of deposits) run('UPDATE deposits SET credited=1 WHERE id=?', d.id);
      if (status === 'paying') reserve(r, 'payout', r.recipient, payout, 'system', at);
      const events = [
        ['confirmed', { receivedUnits: String(receivedUnits) }],
        [status === 'held' ? 'held' : 'approved', { reasons }],
      ];
      const alerts = [status === 'held' ? 'held' : 'approved'];
      if (freeze && !r.frozen) {
        events.push(['frozen', { reason: 'sanctioned' }]);
        alerts.push('frozen');
      }
      return {
        patch: {
          status,
          received_units: String(receivedUnits),
          payout_units: payout?.toString() ?? null,
          fee_units: fee?.toString() ?? null,
          network_fee_units: networkFee?.toString() ?? null,
          rate: e?.rate ?? null,
          basis: e?.basis ?? null,
          payout_cents: cents?.toString() ?? null,
          aml_score: screen.score,
          aml: JSON.stringify(screen),
          hold_reasons: JSON.stringify(reasons),
          frozen: freeze ? 1 : r.frozen,
        },
        events,
        alerts,
      };
    });
    return { status: r.status };
  }

  function markTransfer(transferId, { status, tx: hash, error }) {
    const select = 'SELECT kind,order_id,status,tx,error FROM transfers WHERE id=?';
    const t = one(select, transferId);
    if (!t) fail(404, 'transfer-not-found');
    requireState(t.kind === 'payout' || t.kind === 'refund');
    return mutate(row(t.order_id), (r, at) => {
      const current = one(select, transferId);
      if (
        status === current.status &&
        ['signed', 'broadcast', 'confirmed', 'failed'].includes(status) &&
        (hash === undefined || current.tx === hash) &&
        (error === undefined || current.error === error)
      )
        return { unchanged: true };
      const payout = t.kind === 'payout';
      requireState(
        r.status === (payout ? 'paying' : 'refunding') && ['approved', 'signed', 'broadcast'].includes(current.status),
      );
      const next = {
        approved: ['signed', 'broadcast', 'confirmed', 'failed'],
        signed: ['broadcast', 'confirmed', 'failed'],
        broadcast: ['confirmed', 'failed'],
      };
      requireState(next[current.status].includes(status));
      if (r.frozen) fail(409, 'frozen');
      run(
        'UPDATE transfers SET status=?,tx=coalesce(?,tx),error=?,updated_at=? WHERE id=?',
        status,
        hash ?? null,
        error ?? null,
        at,
        transferId,
      );
      const patch = {},
        alerts = [];
      if (status === 'confirmed') {
        patch.status = payout ? 'paid' : 'refunded';
        patch.settled_at = at;
        if (payout) {
          const cents = deps.usdCents(r.to_asset, BigInt(r.fee_units));
          if (cents !== null && !nonnegative(cents)) throw new TypeError('Invalid fee cents');
          patch.fee_cents = cents?.toString() ?? null;
          alerts.push('paid');
        }
      } else if (status === 'failed') {
        patch.status = 'failed';
        alerts.push('failed');
      }
      return {
        patch,
        events: [[patch.status ?? status, { transferId, tx: hash ?? current.tx, error: error ?? null }]],
        alerts,
      };
    });
  }
  function expireDue() {
    return tx(db, () => {
      const due = all(
        'SELECT ' + columns + " FROM orders WHERE status='awaiting_deposit' AND expires_at<=?",
        deps.now(),
      );
      for (const r of due)
        mutate(r, (current, at) => {
          requireState(current.status === 'awaiting_deposit' && current.expires_at <= at);
          return { patch: { status: 'expired' }, events: [['expired']] };
        });
      return due.length;
    });
  }
  function authorize(r, action, by, stepUp, dest) {
    if (!by || !Number.isSafeInteger(by.id) || by.id < 1 || !['owner', 'operator'].includes(by.role))
      fail(403, 'forbidden');
    const money = ['approve', 'refund', 'retry'].includes(action);
    if (money && r.frozen) fail(409, 'frozen');
    if (action === 'approve') requireState(r.status === 'held');
    if (action === 'refund') requireState(['held', 'failed'].includes(r.status));
    if (action === 'retry')
      requireState(
        r.status === 'failed' &&
          one(
            "SELECT kind,status FROM transfers WHERE order_id=? AND kind IN ('payout','refund') ORDER BY id DESC LIMIT 1",
            r.id,
          )?.kind === 'payout',
      );
    if (money) {
      requireState(BigInt(r.received_units ?? '0') > 0n);
      // Once signed we cannot roll a transfer back. A subsequent failure still must not spend orphaned credit.
      requireState(!one("SELECT 1 FROM deposits WHERE order_id=? AND credited=1 AND status='reorged'", r.id));
    }
    if (action === 'approve' || action === 'retry')
      requireState(BigInt(r.payout_units ?? '0') > 0n && !flags(r).some(prohibited));
    if (action === 'refund' && !dest) fail(422, 'refund-address-required');
    if (action === 'refund' && !deps.validAddress(r.deposit_family, dest)) fail(400, 'invalid-address');
    if (!['note', 'tag', 'tags'].includes(action)) requireState(!['paid', 'refunded', 'expired'].includes(r.status));
    if (action === 'unfreeze') requireState(r.frozen);
    if (action === 'freeze') requireState(!r.frozen);
    const changedAddress =
      action === 'refund' &&
      (!r.refund_address ||
        deps.normalize(r.deposit_family, dest) !== deps.normalize(r.deposit_family, r.refund_address));
    if (action === 'unfreeze' || changedAddress || (money && needsOwner(r.payout_cents, readSettings(db)))) {
      if (by.role !== 'owner') fail(403, 'forbidden');
      if (stepUp !== true) fail(403, 'step-up-required');
    }
  }
  async function act(id, { action, by, stepUp = false, reason, refundAddress, note, tags }) {
    const snap = row(id),
      dest = refundAddress ?? snap.refund_address;
    authorize(snap, action, by, stepUp, dest);
    const refund = action === 'refund',
      payout = action === 'approve' || action === 'retry';
    const subjects = refund
      ? [{ chain: snap.deposit_chain, family: snap.deposit_family, address: dest, role: 'recipient' }]
      : payout
        ? [
            recipientOf(snap),
            ...all(
              'SELECT DISTINCT sender FROM deposits WHERE order_id=? AND credited=1 AND sender IS NOT NULL',
              id,
            ).map((d) => senderOf(snap, d.sender)),
          ]
        : [];
    const [screen, balance] = await Promise.all([
      subjects.length ? deps.screen(subjects) : null,
      payout ? deps.hotBalance(snap.to_asset) : null,
    ]);
    const result = mutate(snap, (r, at) => {
      authorize(r, action, by, stepUp, dest);
      const actor = 'admin:' + by.id,
        patch = {},
        data = {};
      if (reason !== undefined) {
        if (typeof reason !== 'string' || reason.length > 2000) fail(400, 'invalid-reason');
        data.reason = reason;
      }
      if (payout || refund) {
        const s = readSettings(db);
        if (
          screen.reasons.some((x) => prohibited(x.code)) ||
          subjects.some(blockedNow) ||
          (!screen.complete && s.amlFailClosed)
        )
          fail(409, refund ? 'refund-blocked' : 'payout-blocked');
        if (refund) {
          const net = BigInt(r.received_units) - units(r.from_asset, s.networkFee[r.from_asset] ?? '0');
          requireState(net > 0n);
          reserve(r, 'refund', dest, net, actor, at);
          patch.status = 'refunding';
          data.address = dest;
        } else {
          const quantity = BigInt(r.payout_units);
          if (balance == null || balance - pending(r.to_asset) < quantity) fail(409, 'insufficient-balance');
          reserve(r, 'payout', r.recipient, quantity, actor, at);
          patch.status = 'paying';
        }
      } else if (action === 'hold' || action === 'freeze') {
        if (r.status === 'paying' || r.status === 'refunding') {
          cancelApproved(r, at);
          patch.status = 'held';
        }
        patch.hold_reasons = JSON.stringify([...new Set([...flags(r), 'manual'])]);
        if (action === 'freeze') patch.frozen = 1;
      } else if (action === 'unfreeze') patch.frozen = 0;
      else if (action === 'note') {
        if (typeof note !== 'string' || !note.trim() || note.length > 2000) fail(400, 'invalid-note');
        run('INSERT INTO order_notes(order_id,admin_id,at,body) VALUES (?,?,?,?)', id, by.id, at, note);
        data.note = note;
      } else if (action === 'tag' || action === 'tags') {
        if (
          !Array.isArray(tags) ||
          tags.length > 8 ||
          !Array.from(tags).every((t) => typeof t === 'string' && /^[a-z0-9-]{1,24}$/.test(t))
        )
          fail(400, 'invalid-tags');
        patch.tags = JSON.stringify(tags);
        data.tags = tags;
      } else fail(409, 'invalid-transition');
      return {
        patch,
        events: [[action, data]],
        alerts: Object.hasOwn(actionAlerts, action) ? [actionAlerts[action]] : [],
        actor,
      };
    });
    return summary(result);
  }
  return { ...reads, create, recordDeposit, reorgDeposit, confirmDeposit, markTransfer, expireDue, act };
}
