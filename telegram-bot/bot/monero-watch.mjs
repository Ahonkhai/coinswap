// [FBP] fbp-backend · Monero deposit totals. Nobody can ask a node "what did this address receive": the chain hides
// it. So each public node's recent blocks are scanned with the desk wallet's private view key, which finds the
// outputs paid to any of its subaddresses and their amounts (bot/sources.mjs vote rule: two nodes must agree). The
// view key cannot spend. Money is seen once it is in a block, about two minutes after it is sent, and credited when
// it is `DEPTH` blocks deep.
import { ed25519 } from '@noble/curves/ed25519.js';
import { keccak_256 } from '@noble/hashes/sha3.js';
import { hashToScalar, moneroSpendKey, scalarBytes } from '../chains/keys.mjs';
import { createSources, sum, tally } from './sources.mjs';

// Probed keyless on 2026-12-01: each serves block headers, blocks and decoded transactions.
export const providers = [
  { name: 'Cake Wallet', url: 'https://xmr-node.cakewallet.com:18081' },
  { name: 'Monero Devs', url: 'https://node.monerodevs.org:18089' },
  { name: 'Seth for Privacy', url: 'https://node.sethforprivacy.com' },
];

const DEPTH = 10; // Monero itself locks received money for 10 blocks.
const BLOCK_MS = 60_000; // Half the real block time: only sizes how far back an order's first scan starts.
// Blocks read per node and check while catching up, so one order cannot hold up the others for long. Until a scan
// has caught up it only undercounts.
const MAX_BLOCKS = 8;
const MAX_TXS = 100; // Public nodes refuse larger get_transactions requests.
const Point = ed25519.Point;
// The second generator of Monero's amount commitments (rctTypes.h).
const H = Point.fromBytes(Buffer.from('8b655970153799af2aeadc9ff1add0ea6c7251d54154cfa92c173a0dd39c1f94', 'hex'));
const hex32 = (s) => typeof s === 'string' && /^[0-9a-f]{64}$/.test(s);
function varint(n) {
  const out = [];
  for (; n >= 0x80; n = Math.floor(n / 128)) out.push((n % 128) | 0x80);
  out.push(n);
  return Buffer.from(out);
}
// Transaction public keys from the extra field: the main one (tag 1) and one per output (tag 4), which is what a
// payment to several recipients uses for subaddresses.
function txKeys(extra) {
  const keys = { main: [], each: [] };
  for (let i = 0; i < extra.length;) {
    const tag = extra[i++];
    if (tag === 0x01) {
      keys.main.push(extra.subarray(i, i + 32));
      i += 32;
    } else if (tag === 0x02) i += 1 + extra[i];
    else if (tag === 0x04) {
      const count = extra[i++];
      for (let k = 0; k < count; k++, i += 32) keys.each.push(extra.subarray(i, i + 32));
    } else if (tag !== 0x00) break; // Unknown field of unknown length: nothing after it can be trusted.
  }
  return keys;
}

// Every output of `tx` that the view key can open, as `{ spend, units }`: `spend` is the public spend key of the
// address it pays. Run for every transaction of a block, so the view tag rules most outputs out with one hash.
export function ownedOutputs(tx, view) {
  const outs = tx?.vout;
  const ecdh = tx?.rct_signatures?.ecdhInfo;
  const commitments = tx?.rct_signatures?.outPk;
  if (!Array.isArray(outs) || !Array.isArray(ecdh) || !Array.isArray(commitments) || !Array.isArray(tx.extra))
    return [];
  const { main, each } = txKeys(Buffer.from(tx.extra));
  const shared = new Map(); // tx public key -> 8 * view * key
  const derive = (key) => {
    const id = key.toString('hex');
    if (!shared.has(id)) {
      let point = null;
      try {
        point = Point.fromBytes(key).multiply(view).multiply(8n).toBytes();
      } catch {
        // Not a curve point: this key opens nothing.
      }
      shared.set(id, point);
    }
    return shared.get(id);
  };
  const found = [];
  outs.forEach((out, i) => {
    const target = out?.target?.tagged_key ?? out?.target;
    if (!hex32(target?.key) || !hex32(commitments[i]) || !/^[0-9a-f]{16}$/.test(ecdh[i]?.amount ?? '')) return;
    for (const key of [...main, ...(each[i] ? [each[i]] : [])]) {
      const derivation = derive(key);
      if (!derivation) continue;
      const tail = Buffer.concat([derivation, varint(i)]);
      if (
        target.view_tag !== undefined &&
        keccak_256(Buffer.concat([Buffer.from('view_tag'), tail]))[0] !== parseInt(target.view_tag, 16)
      )
        continue;
      const scalar = hashToScalar(tail);
      const bytes = scalarBytes(scalar);
      const pad = keccak_256(Buffer.concat([Buffer.from('amount'), bytes]));
      const units = Buffer.from(ecdh[i].amount, 'hex')
        .map((b, k) => b ^ pad[k])
        .readBigUInt64LE();
      // The sender picks the encrypted amount freely. Only the commitment, which the network verified, proves it.
      const mask = hashToScalar(Buffer.from('commitment_mask'), bytes);
      if (units === 0n || mask === 0n || scalar === 0n) continue;
      let spend;
      try {
        if (
          !Point.BASE.multiply(mask)
            .add(H.multiply(units))
            .equals(Point.fromBytes(Buffer.from(commitments[i], 'hex')))
        )
          continue;
        spend = Point.fromBytes(Buffer.from(target.key, 'hex')).subtract(Point.BASE.multiply(scalar));
      } catch {
        continue;
      }
      found.push({ spend: Buffer.from(spend.toBytes()).toString('hex'), units });
      break;
    }
  });
  return found;
}

// `viewKey` is the wallet's private view key (hex). Without it no deposit can be recognised.
export function createMoneroWatch({
  viewKey,
  fetcher = fetch,
  now = Date.now,
  list = providers,
  timeout = 15_000,
} = {}) {
  if (!hex32(viewKey)) throw new TypeError('Monero view key required');
  const view = BigInt('0x' + Buffer.from(viewKey, 'hex').reverse().toString('hex'));
  const { attempt, request } = createSources({ chain: 'monero', fetcher, now, timeout });
  const starts = new Map(); // watched address -> first block that can hold its deposit
  const scans = new Map(); // node url -> Map(height -> { hash, hits })

  async function call(url, method, params, signal) {
    const body = await request(`${url}/json_rpc`, { jsonrpc: '2.0', id: '0', method, params }, signal);
    if (body?.result?.status !== 'OK')
      throw new Error(`${method}: ${String(body?.error?.message ?? body?.result?.status).slice(0, 60)}`);
    return body.result;
  }
  async function readBlock(url, height, signal) {
    const block = await call(url, 'get_block', { height }, signal);
    const hashes = block.tx_hashes ?? [];
    if (!hex32(block.block_header?.hash) || !Array.isArray(hashes) || !hashes.every(hex32))
      throw new Error('get_block shape');
    const hits = [];
    for (let i = 0; i < hashes.length; i += MAX_TXS) {
      const wanted = hashes.slice(i, i + MAX_TXS);
      // Pruned transactions keep the outputs, amounts and commitments and drop the proofs: a fifth of the download.
      const query = { txs_hashes: wanted, decode_as_json: true, prune: true };
      const body = await request(`${url}/get_transactions`, query, signal);
      if (body?.status !== 'OK' || !Array.isArray(body.txs) || body.txs.length !== wanted.length)
        throw new Error('get_transactions shape');
      for (const [k, entry] of body.txs.entries()) {
        if (entry?.tx_hash !== wanted[k] || entry.in_pool || typeof entry.as_json !== 'string')
          throw new Error('transaction shape');
        for (const hit of ownedOutputs(JSON.parse(entry.as_json), view)) hits.push({ id: wanted[k], ...hit });
      }
    }
    return { hash: block.block_header.hash, hits };
  }
  // Brings one node's scan up to date and returns its tip. Blocks whose hash changed (a reorganisation) are read
  // again; only the newest ones can change.
  async function sync(url, low, signal) {
    const tip = (await call(url, 'get_last_block_header', {}, signal)).block_header?.height;
    if (!Number.isSafeInteger(tip) || tip < DEPTH) throw new Error('tip shape');
    const blocks = scans.get(url) ?? new Map();
    scans.set(url, blocks);
    const range = { start_height: Math.max(low, tip - DEPTH - 2), end_height: tip };
    const { headers } = await call(url, 'get_block_headers_range', range, signal);
    if (!Array.isArray(headers)) throw new Error('headers shape');
    for (const h of headers) if (blocks.has(h.height) && blocks.get(h.height).hash !== h.hash) blocks.delete(h.height);
    for (const height of blocks.keys()) if (height < low) blocks.delete(height);
    let read = 0;
    for (let height = low; height <= tip && read < MAX_BLOCKS; height++) {
      if (blocks.has(height)) continue;
      blocks.set(height, await readBlock(url, height, signal));
      read++;
    }
    return { tip, blocks };
  }
  async function ask(p, spend, signal) {
    const answer = await attempt(p.name, signal, async () => {
      const low = Math.min(...starts.values());
      const { tip, blocks } = await sync(p.url, low, signal);
      const rows = [];
      for (const [height, block] of blocks)
        for (const hit of block.hits)
          if (hit.spend === spend) rows.push({ id: hit.id, from: '', units: hit.units, height });
      const settled = rows.filter((r) => tip - r.height + 1 >= DEPTH);
      return {
        pending: sum(rows),
        confirmed: sum(settled),
        txs: settled.map((r) => ({ id: r.id, from: r.from, units: String(r.units) })),
      };
    });
    return answer && { name: p.name, ...answer };
  }
  async function check(order, _options, signal) {
    const spend = moneroSpendKey(order.address);
    if (!spend) throw new Error('Not a Monero address');
    if (!starts.has(order.address)) {
      // The first node that answers fixes where this order's scan starts, a safe margin before it was created.
      let tip = null;
      for (const p of list) {
        const header = await attempt(`${p.name} tip`, signal, () => call(p.url, 'get_last_block_header', {}, signal));
        if (Number.isSafeInteger(header?.block_header?.height)) tip = Math.max(tip ?? 0, header.block_header.height);
      }
      if (tip === null) return tally([]);
      starts.set(order.address, Math.max(0, tip - Math.ceil((now() - order.createdAt) / BLOCK_MS) - DEPTH));
    }
    return tally((await Promise.all(list.map((p) => ask(p, spend, signal)))).filter(Boolean));
  }
  function retain(addresses) {
    const keep = new Set(addresses);
    for (const address of starts.keys()) if (!keep.has(address)) starts.delete(address);
    if (!starts.size) scans.clear();
  }
  return { check, retain };
}
