// [FBP] fbp-backend · Scan the shared TON wallet once. Index finalized native payments by invoice;
// independently verify the exact transaction before crediting. A balance cannot identify an order.
import { tonAccount } from '../ton-address.js';
import { createSources } from './sources.mjs';

const PAGE = 64;
const invoice = /^CS-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const units = (n) => (typeof n === 'string' && /^[1-9]\d{0,29}$/.test(n) ? n : null);
const raw = (address) =>
  typeof address === 'string' && /^-?\d+:[0-9a-f]{64}$/i.test(address) ? address.toLowerCase() : null;
const exactJson = (text) =>
  JSON.parse(text, (key, value, ctx) =>
    ['value', 'credit'].includes(key) && typeof value === 'number' ? ctx.source : value,
  );

function indexed(tx, account) {
  const m = tx.in_msg,
    d = tx.description,
    body = m?.message_content?.decoded;
  const from = raw(m?.source),
    amount = units(m?.value);
  if (
    tx.emulated !== false ||
    tx.finality !== 'finalized' ||
    raw(tx.account) !== account ||
    d?.type !== 'ord' ||
    d.aborted !== false ||
    d.compute_ph?.success !== true ||
    d.action?.success !== true ||
    tx.out_msgs?.length !== 0 ||
    !from ||
    from === account ||
    raw(m.destination) !== account ||
    m.bounced !== false ||
    m.opcode !== '0x00000000' ||
    body?.type !== 'text_comment' ||
    !invoice.test(body.comment) ||
    !amount ||
    d.credit_ph?.credit !== amount ||
    !Number.isSafeInteger(tx.now) ||
    !/^[A-Za-z0-9+/]{43}=$/.test(tx.hash)
  )
    return null;
  return { id: Buffer.from(tx.hash, 'base64').toString('hex'), from, units: amount, at: tx.now, comment: body.comment };
}
function agrees(tx, account, hit) {
  const m = tx?.in_msg;
  return (
    tx?.hash === hit.id &&
    tx.transaction_type === 'TransOrd' &&
    tx.success === true &&
    tx.aborted === false &&
    tx.out_msgs?.length === 0 &&
    raw(tx.account?.address) === account &&
    m?.msg_type === 'int_msg' &&
    m.bounced === false &&
    raw(m.source?.address) === hit.from &&
    raw(m.destination?.address) === account &&
    m.op_code === '0x00000000' &&
    m.decoded_op_name === 'text_comment' &&
    m.decoded_body?.text === hit.comment &&
    m.value === hit.units &&
    tx.credit_phase?.credit === hit.units
  );
}

export function createGramWatch({ fetcher = fetch, now = Date.now, timeout = 8_000 } = {}) {
  const { attempt, request } = createSources({ chain: 'ton', fetcher, now, timeout });
  const wallets = new Map();
  async function scan(state, account, signal) {
    for (let page = 0; page < 3; page++) {
      const query = new URLSearchParams({
        account,
        sort: 'asc',
        limit: String(PAGE),
        start_utime: String(state.start),
      });
      if (state.next) query.set('start_lt', state.next.toString());
      const { transactions } = await request(`https://toncenter.com/api/v3/transactions?${query}`, undefined, signal);
      if (!Array.isArray(transactions) || transactions.length > PAGE) throw new Error('TON page shape');
      let next = state.next;
      for (const tx of transactions) {
        if (!/^\d{1,20}$/.test(tx?.lt) || raw(tx.account) !== account || BigInt(tx.lt) < next)
          throw new Error('TON cursor shape');
        if (tx.finality !== 'finalized' || tx.emulated !== false) return;
        const hit = indexed(tx, account);
        if (hit) {
          let hits = state.by.get(hit.comment);
          if (!hits) state.by.set(hit.comment, (hits = new Map()));
          hits.set(hit.id, hits.get(hit.id) ?? hit);
        }
        next = BigInt(tx.lt) + 1n;
        state.next = next;
      }
      if (transactions.length < PAGE) break;
    }
  }
  async function check(order, { confirm = false } = {}, signal) {
    const account = tonAccount(order.address);
    if (!account || !invoice.test(order.comment)) throw new Error('Invalid TON invoice');
    const start = Math.floor(order.createdAt / 1000);
    let s = wallets.get(order.address);
    if (!s || start < s.start) {
      s = { by: new Map(), start, next: 0n, scanned: -Infinity, scanning: null };
      wallets.set(order.address, s);
    }
    if (!s.scanning && now() - s.scanned >= 5_000) {
      s.scanned = now();
      s.scanning = attempt('TON Center', signal, () => scan(s, account, signal)).finally(() => {
        s.scanning = null;
      });
    }
    await s.scanning;
    const hits = s.by.get(order.comment);
    if (!hits) return { seen: 0n, confirmed: null, txs: [] };
    if (confirm) {
      const batch = [];
      for (const hit of hits.values()) {
        if (hit.at >= start && !hit.verified) batch.push(hit);
        if (batch.length === 8) break;
      }
      for (const hit of batch) {
        const verified = await attempt('TonAPI', signal, async () => {
          // Rotate only a lookup we actually make. Disputed receipts cannot monopolize later passes.
          hits.delete(hit.id);
          hits.set(hit.id, hit);
          return agrees(
            await request(`https://tonapi.io/v2/blockchain/transactions/${hit.id}`, undefined, signal, exactJson),
            account,
            hit,
          );
        });
        if (verified) hit.verified = true;
      }
    }
    let seen = 0n,
      total = 0n;
    const txs = [];
    for (const hit of hits.values()) {
      if (hit.at < start) continue;
      seen += BigInt(hit.units);
      if (hit.verified) {
        total += BigInt(hit.units);
        txs.push({ id: hit.id, from: hit.from, units: hit.units });
      }
    }
    return { seen, confirmed: confirm && txs.length ? total : null, txs };
  }
  return {
    check,
    retain(addresses, orders) {
      const keep = new Set(addresses);
      const comments = orders && new Set(orders.filter((o) => o.network === 'GRAM').map((o) => o.comment));
      for (const [address, state] of wallets) {
        if (!keep.has(address)) wallets.delete(address);
        else if (comments) for (const memo of state.by.keys()) if (!comments.has(memo)) state.by.delete(memo);
      }
    },
  };
}
