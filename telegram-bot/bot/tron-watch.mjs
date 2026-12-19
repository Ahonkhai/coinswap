// [FBP] fbp-backend · USDT (TRC-20) deposit totals from many keyless TRON providers, under the vote rule of
// bot/sources.mjs.
import { sha256 } from '@noble/hashes/sha2.js';
import { createBase58check } from '@scure/base';
import { createSources, max, prune, sum, tally, transferLog, TRANSFER } from './sources.mjs';

export const USDT_TRC20 = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t';
const b58 = createBase58check(sha256);
const hex20 = (address) => Buffer.from(b58.decode(address)).subarray(1).toString('hex');
const USDT_HEX = '0x' + hex20(USDT_TRC20);
const topicOf = (address) => '0x' + hex20(address).padStart(64, '0');
// A TRON block is irreversible once 19 of the 27 super representatives have built on it (about a minute).
const SOLID_DEPTH = 20;
const MAX_SPAN = 4900; // Free JSON-RPC nodes refuse eth_getLogs spans above 5000 blocks.
const BLOCK_MS = 3000;

// Probed keyless on 2026-11-30. TronGrid rate limits bursts (HTTP 429); Pocket refuses constant calls; TronStack and
// ZAN serve anonymous clients only the full-node HTTP API. Each provider counts as one vote, whatever it serves.
export const providers = [
  { name: 'TronGrid', grid: 'https://api.trongrid.io', rpc: 'https://api.trongrid.io/jsonrpc' },
  { name: 'PublicNode', rpc: 'https://tron-rpc.publicnode.com/jsonrpc', node: 'https://tron-rpc.publicnode.com' },
  { name: 'Pocket', rpc: 'https://tron.api.pocket.network/jsonrpc' },
  { name: 'TronStack', node: 'https://api.tronstack.io' },
  { name: 'ZAN', node: 'https://api.zan.top/tron-mainnet' },
];

const shown = (rows) => rows.map(({ id, from, units }) => ({ id, from, units: String(units) }));

export function createTronWatch({ fetcher = fetch, now = Date.now, list = providers, timeout = 8_000 } = {}) {
  const { attempt, request, rpc, head: headOf } = createSources({ chain: 'tron', fetcher, now, timeout });
  const scans = new Map(); // `${rpc}|${address}` -> { cursor, found } (solid logs only)
  // TronGrid's indexed transfer list: exact incoming totals, unaffected by money later moved out.
  async function transfers(base, address, confirmed, signal) {
    const body = await request(
      `${base}/v1/accounts/${address}/transactions/trc20?only_to=true` +
        `${confirmed ? '&only_confirmed=true' : ''}&limit=200&contract_address=${USDT_TRC20}`,
      undefined,
      signal,
    );
    if (body?.success !== true || !Array.isArray(body.data)) throw new Error('TronGrid response shape');
    const rows = [];
    for (const t of body.data) {
      if (
        t?.to !== address ||
        t.type !== 'Transfer' ||
        t.token_info?.address !== USDT_TRC20 ||
        typeof t.value !== 'string' ||
        !/^\d{1,30}$/.test(t.value) ||
        typeof t.transaction_id !== 'string' ||
        !/^[0-9a-f]{64}$/.test(t.transaction_id)
      )
        continue;
      rows.push({ id: t.transaction_id, from: typeof t.from === 'string' ? t.from : '', units: BigInt(t.value) });
    }
    return rows;
  }
  // Transfer logs from the order's creation block. Solid logs are cached; the unconfirmed tail is re-read each time.
  async function logs(url, order, signal) {
    const head = await headOf(url, signal);
    const solid = head - SOLID_DEPTH;
    const key = `${url}|${order.address}`;
    const start = Math.max(0, head - Math.ceil((now() - order.createdAt) / BLOCK_MS) - 200);
    const state = scans.get(key) ?? { cursor: start - 1, found: new Map() };
    const found = new Map(state.found);
    const recent = [];
    for (let from = state.cursor + 1; from <= head; from += MAX_SPAN) {
      const filter = {
        address: USDT_HEX,
        topics: [TRANSFER, null, topicOf(order.address)],
        fromBlock: '0x' + from.toString(16),
        toBlock: '0x' + Math.min(head, from + MAX_SPAN - 1).toString(16),
      };
      const result = await rpc(url, 'eth_getLogs', [filter], signal);
      if (!Array.isArray(result)) throw new Error('eth_getLogs shape');
      for (const entry of result) {
        const t = transferLog(entry, USDT_HEX, topicOf(order.address));
        if (!t) continue;
        t.from = t.sender ? b58.encode(Buffer.from('41' + t.sender, 'hex')) : '';
        if (t.block <= solid) found.set(t.key, t);
        else recent.push(t);
      }
    }
    scans.set(key, { cursor: Math.max(state.cursor, solid), found });
    const confirmed = [...found.values()];
    return { pending: sum(confirmed) + sum(recent), confirmed: sum(confirmed), txs: shown([...confirmed, ...recent]) };
  }
  // balanceOf through the full-node HTTP API. A balance only proves "at least this much arrived".
  async function balance(base, address, solid, signal) {
    const body = await request(
      `${base}/${solid ? 'walletsolidity' : 'wallet'}/triggerconstantcontract`,
      {
        owner_address: USDT_TRC20,
        contract_address: USDT_TRC20,
        function_selector: 'balanceOf(address)',
        parameter: hex20(address).padStart(64, '0'),
        visible: true,
      },
      signal,
    );
    const value = body?.constant_result?.[0];
    if (body?.result?.result !== true || typeof value !== 'string' || !/^[0-9a-fA-F]{64}$/.test(value))
      throw new Error('balanceOf shape');
    return BigInt('0x' + value);
  }
  async function ask(p, order, confirm, signal) {
    const tasks = [];
    if (p.grid)
      tasks.push(
        attempt(`${p.name} v1`, signal, async () => {
          const all = await transfers(p.grid, order.address, false, signal);
          const done = confirm ? await transfers(p.grid, order.address, true, signal) : null;
          return { pending: sum(all), confirmed: done ? sum(done) : null, txs: shown(done ?? all) };
        }),
      );
    if (p.rpc)
      tasks.push(
        attempt(`${p.name} rpc`, signal, async () => {
          const r = await logs(p.rpc, order, signal);
          return confirm ? r : { ...r, confirmed: null };
        }),
      );
    if (p.node)
      tasks.push(
        attempt(`${p.name} node`, signal, async () => ({
          pending: await balance(p.node, order.address, false, signal),
          confirmed: confirm ? await balance(p.node, order.address, true, signal) : null,
          txs: [],
        })),
      );
    const answers = (await Promise.all(tasks)).filter(Boolean);
    if (!answers.length) return null;
    const votes = answers.map((a) => a.confirmed).filter((v) => v !== null);
    return {
      name: p.name,
      pending: max(answers.map((a) => a.pending)),
      confirmed: votes.length ? max(votes) : null,
      txs: answers.find((a) => a.txs.length)?.txs ?? [],
    };
  }
  // `seen`: the most any provider reports, pending included. `confirmed`: the second-highest solid report, so at
  // least two providers vouch for it; null until two providers answered.
  async function check(order, { confirm = false } = {}, signal) {
    return tally((await Promise.all(list.map((p) => ask(p, order, confirm, signal)))).filter(Boolean));
  }
  return { check, retain: (addresses) => prune(scans, addresses) };
}
