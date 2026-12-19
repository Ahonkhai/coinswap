// [FBP] fbp-backend · Bitcoin, Litecoin and Dogecoin deposit totals from independent keyless explorers, under the
// vote rule of bot/sources.mjs. Every provider lists the payments into the address with their block height, so a
// payment counts as settled only once it is `depth` blocks deep, and money moved out later still credits.
import { createSources, decimalToUnits, sum, tally } from './sources.mjs';

const height = (n) => {
  if (!Number.isSafeInteger(n) || n <= 0) throw new Error('tip shape');
  return n;
};
const amount = (n) => {
  if (!Number.isSafeInteger(n) || n < 0) throw new Error('value shape');
  return BigInt(n);
};
const txid = (s) => {
  if (typeof s !== 'string' || !/^[0-9a-f]{64}$/.test(s)) throw new Error('txid shape');
  return s;
};

// Each adapter returns `{ tip, rows }`: rows are `{ id, from, units, block }`, `block` null while unconfirmed.
// Esplora (mempool.space, Blockstream, litecoinspace): the newest transactions with every output.
const esplora = (name, base) => ({
  name,
  async read(address, get) {
    const [tip, txs] = await Promise.all([
      get(`${base}/api/blocks/tip/height`),
      get(`${base}/api/address/${address}/txs`),
    ]);
    if (!Array.isArray(txs)) throw new Error('txs shape');
    const rows = txs.map((tx) => ({
      id: txid(tx?.txid),
      from:
        typeof tx.vin?.[0]?.prevout?.scriptpubkey_address === 'string' ? tx.vin[0].prevout.scriptpubkey_address : '',
      units: (Array.isArray(tx.vout) ? tx.vout : [])
        .filter((out) => out?.scriptpubkey_address === address)
        .reduce((n, out) => n + amount(out.value), 0n),
      block: tx.status?.confirmed === true ? height(tx.status.block_height) : null,
    }));
    return { tip: height(tip), rows };
  },
});
// Bitcore: one row per coin the address was paid. A mint height of -1 is the mempool, -3 a conflicting transaction.
const bitcore = (coin) => ({
  name: 'Bitcore',
  async read(address, get) {
    const base = `https://api.bitcore.io/api/${coin}/mainnet`;
    const [tip, coins] = await Promise.all([get(`${base}/block/tip`), get(`${base}/address/${address}/txs?limit=200`)]);
    if (!Array.isArray(coins)) throw new Error('coins shape');
    const rows = coins
      .filter((c) => c?.address === address && Number.isSafeInteger(c.mintHeight) && c.mintHeight !== -3)
      .map((c) => ({
        id: txid(c.mintTxid),
        from: '',
        units: amount(c.value),
        block: c.mintHeight > 0 ? c.mintHeight : null,
      }));
    return { tip: height(tip?.height), rows };
  },
});
// BlockCypher: outputs carry `tx_output_n >= 0`. It allows few keyless requests an hour, so it is mostly a tiebreaker.
const blockcypher = (coin) => ({
  name: 'BlockCypher',
  async read(address, get) {
    const base = `https://api.blockcypher.com/v1/${coin}/main`;
    const [chain, body] = await Promise.all([get(base), get(`${base}/addrs/${address}?limit=200`)]);
    if (body?.address !== address) throw new Error('address shape');
    const paid = (list, settled) =>
      (Array.isArray(list) ? list : [])
        .filter((r) => r?.tx_output_n >= 0 && r.double_spend !== true)
        .map((r) => ({
          id: txid(r.tx_hash),
          from: '',
          units: amount(r.value),
          block: settled ? height(r.block_height) : null,
        }));
    return { tip: height(chain?.height), rows: [...paid(body.txrefs, true), ...paid(body.unconfirmed_txrefs, false)] };
  },
});
// Dogechain: net amount per transaction as a decimal string, negative when the address paid out.
const dogechain = {
  name: 'Dogechain',
  async read(address, get) {
    const base = 'https://dogechain.com'; // dogechain.info only redirects here, and redirects are refused.
    const [tip, body] = await Promise.all([
      get(`${base}/chain/Dogecoin/q/getblockcount`),
      get(`${base}/api/v1/address/transactions/${address}/1`),
    ]);
    if (body?.success !== 1 || !Array.isArray(body.transactions)) throw new Error('transactions shape');
    const rows = body.transactions
      .filter((t) => typeof t?.value === 'string' && !t.value.startsWith('-'))
      .map((t) => ({
        id: txid(t.hash),
        from: '',
        units: decimalToUnits(t.value, 8),
        block: Number.isSafeInteger(t.block) && t.block > 0 ? t.block : null,
      }));
    return { tip: height(tip), rows };
  },
};

// `depth` is how many blocks deep a payment must be before it is credited. Probed keyless on 2026-12-01.
export const chains = {
  BTC: {
    name: 'bitcoin',
    depth: 2,
    providers: [
      esplora('mempool.space', 'https://mempool.space'),
      esplora('Blockstream', 'https://blockstream.info'),
      bitcore('BTC'),
      blockcypher('btc'),
    ],
  },
  LTC: {
    name: 'litecoin',
    depth: 6,
    providers: [esplora('Litecoin Space', 'https://litecoinspace.org'), bitcore('LTC'), blockcypher('ltc')],
  },
  DOGE: { name: 'dogecoin', depth: 20, providers: [dogechain, bitcore('DOGE'), blockcypher('doge')] },
};

export function createUtxoWatch(
  id,
  { fetcher = fetch, now = Date.now, list = chains[id].providers, timeout = 8_000 } = {},
) {
  const chain = chains[id];
  const { attempt, request } = createSources({ chain: chain.name, fetcher, now, timeout });

  async function ask(p, order, signal) {
    const answer = await attempt(p.name, signal, async () => {
      const { tip, rows } = await p.read(order.address, (url) => request(url, undefined, signal));
      const paid = rows.filter((r) => r.units > 0n);
      // A payment in the tip block is 1 deep.
      const settled = paid.filter((r) => r.block !== null && tip - r.block + 1 >= chain.depth);
      return {
        pending: sum(paid),
        confirmed: sum(settled),
        txs: settled.map((r) => ({ id: r.id, from: r.from, units: String(r.units) })),
      };
    });
    return answer && { name: p.name, ...answer };
  }
  async function check(order, _options, signal) {
    return tally((await Promise.all(list.map((p) => ask(p, order, signal)))).filter(Boolean));
  }
  return { check, retain() {} };
}
