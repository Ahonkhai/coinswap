// [FBP] fbp-backend · Deposit totals on Ethereum, BNB Chain, Polygon and Arbitrum from many keyless RPCs, under the
// vote rule of bot/sources.mjs: USDT on all four, USDC and native ETH on Ethereum. Amounts are reported in the
// order's own units whatever the token uses.
import { assets } from '../assets.js';
import { checksumAddress } from '../chains/keys.mjs';
import { createSources, max, prune, sum, tally, transferLog, TRANSFER } from './sources.mjs';

// `span` is the widest eth_getLogs range the endpoint accepts (0: it serves no logs). `past` is false when it
// refuses balances at an older block. Probed keyless on 2026-11-30.
const provider = (name, host, span = 1000, past = true) => ({ name, url: 'https://' + host, span, past });

const ethereum = [
  provider('PublicNode', 'ethereum-rpc.publicnode.com'),
  provider('Pocket', 'eth.api.pocket.network'),
  provider('Nodeflare', 'rpc.nodeflare.app/eth/public'),
  provider('Blockscout', 'eth.blockscout.com/api/eth-rpc'),
  provider('Sentio', 'mainnet.rpc.sentio.xyz'),
  provider('Blockreq', 'ethereum-rpc.blockreq.com/v1/rpc/public'),
  provider('dRPC', 'eth.drpc.org', 100),
];

// Token contracts and decimals were read on-chain (.omp/research/SolanaTokenScout.md; USDC on 2026-12-01). `token`
// is null for the chain's own coin, which has no transfer logs: only its balance is read. `depth` is how many
// blocks deep a transfer must be before it is credited. `blockMs` is the shortest block time the chain can have: it
// only sizes how far back an order's first scan starts, so too small costs requests and too large would miss
// deposits.
export const chains = {
  ERC20: {
    name: 'ethereum',
    asset: 'USDT',
    token: '0xdac17f958d2ee523a2206206994597c13d831ec7',
    decimals: 6,
    depth: 12,
    blockMs: 12_000,
    providers: ethereum,
  },
  USDC_E: {
    name: 'ethereum',
    asset: 'USDC',
    token: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48',
    decimals: 6,
    depth: 12,
    blockMs: 12_000,
    providers: ethereum,
  },
  ETH: { name: 'ethereum', asset: 'ETH', token: null, decimals: 18, depth: 12, blockMs: 12_000, providers: ethereum },
  BEP20: {
    name: 'bsc',
    asset: 'USDT',
    token: '0x55d398326f99059ff775485246999027b3197955',
    decimals: 18,
    depth: 60,
    blockMs: 250,
    providers: [
      provider('PublicNode', 'bsc-rpc.publicnode.com'),
      provider('Pocket', 'bsc.api.pocket.network'),
      provider('Blockreq', 'bsc-rpc.blockreq.com/v1/rpc/public'),
      provider('Sentio', 'bsc.rpc.sentio.xyz'),
      provider('thirdweb', '56.rpc.thirdweb.com'),
      provider('BNB Chain', 'bsc-dataseed.bnbchain.org', 0),
      provider('Blockrazor', 'bsc.blockrazor.xyz', 0),
    ],
  },
  POLYGON: {
    name: 'polygon',
    asset: 'USDT',
    token: '0xc2132d05d31c914a87c6611c10748aeb04b58e8f',
    decimals: 6,
    depth: 128,
    blockMs: 1_000,
    providers: [
      provider('PublicNode', 'polygon-bor-rpc.publicnode.com', 1000, false),
      provider('Sentio', 'matic.rpc.sentio.xyz'),
      provider('thirdweb', '137.rpc.thirdweb.com'),
      provider('Pocket', 'poly.api.pocket.network', 100),
      provider('Nodeflare', 'rpc.nodeflare.app/polygon/public', 100),
      provider('dRPC', 'polygon.drpc.org', 100),
      provider('Blockreq', 'polygon-bor-rpc.blockreq.com/v1/rpc/public', 100),
    ],
  },
  ARB: {
    name: 'arbitrum',
    asset: 'USDT',
    token: '0xfd086bc7cd5c481dcc9c85ebe478a1c0b69fcbb9',
    decimals: 6,
    depth: 240,
    blockMs: 250,
    providers: [
      provider('Arbitrum', 'arb1.arbitrum.io/rpc'),
      provider('Pocket', 'arb-one.api.pocket.network'),
      provider('Nodeflare', 'rpc.nodeflare.app/arb/public'),
      provider('Sentio', 'arbitrum-one.rpc.sentio.xyz'),
      provider('thirdweb', '42161.rpc.thirdweb.com'),
      provider('Blockreq', 'arbitrum-one-rpc.blockreq.com/v1/rpc/public', 100),
      provider('PublicNode', 'arbitrum-one-rpc.publicnode.com', 0, false),
      provider('dRPC', 'arbitrum.drpc.org', 100, false),
    ],
  },
};

// Circle-issued native USDC (not USDC.e): https://developers.circle.com/stablecoins/usdc-contract-addresses
chains.USDC_POLYGON = { ...chains.POLYGON, asset: 'USDC', token: '0x3c499c542cef5e3811e1192ce70d8cc03d5c3359' };
chains.USDC_ARB = { ...chains.ARB, asset: 'USDC', token: '0xaf88d065e77c8cc2239327c5edb3a432268e5831' };
chains.ETH_ARB = { ...chains.ARB, asset: 'ETH', token: null, decimals: 18 };
chains.SHIB = { ...chains.ERC20, asset: 'SHIB', token: '0x95ad61b0a150d79219dcf64e1e6cc01f0b64c4ce', decimals: 18 };
chains.DAI = { ...chains.ERC20, asset: 'DAI', token: '0x6b175474e89094c44da98b954eedeac495271d0f', decimals: 18 };

// A day-old order on a fast chain is hundreds of log windows behind after a restart. Each check reads this many per
// endpoint and carries on from there next time; until a scan catches up it only undercounts.
const MAX_WINDOWS = 20;
const CLOCK_SLACK = 60_000;
const padded = (address) => address.slice(2).toLowerCase().padStart(64, '0');
const hex = (n) => '0x' + n.toString(16);

export function createEvmWatch(
  id,
  { fetcher = fetch, now = Date.now, list = chains[id].providers, timeout = 8_000 } = {},
) {
  const chain = chains[id];
  const scale = 10n ** BigInt(chain.decimals - assets[chain.asset].places);
  const { attempt, rpc, head: headOf } = createSources({ chain: chain.name, fetcher, now, timeout });
  const scans = new Map(); // `${url}|${address}` -> { cursor, found } (settled logs only)
  const shown = (rows) => rows.map((t) => ({ id: t.id, from: t.from, units: String(t.units / scale) }));

  // Transfer logs from the order's creation block: exact incoming totals, unaffected by money later moved out.
  // Settled logs are cached; the unconfirmed tail is re-read each time. Only read once money was seen: the balance
  // is enough to notice it, and an idle order then costs one request per provider.
  async function logs(p, order, signal) {
    const head = await headOf(p.url, signal);
    const solid = head - chain.depth;
    const key = `${p.url}|${order.address}`;
    const start = Math.max(0, head - Math.ceil((now() - order.createdAt + CLOCK_SLACK) / chain.blockMs));
    const state = scans.get(key) ?? { cursor: start - 1, found: new Map() };
    const found = new Map(state.found);
    const recent = [];
    const topic = '0x' + padded(order.address);
    let reached = state.cursor;
    for (let from = reached + 1, n = 0; from <= head && n < MAX_WINDOWS; from += p.span, n++) {
      const to = Math.min(head, from + p.span - 1);
      const filter = { address: chain.token, topics: [TRANSFER, null, topic], fromBlock: hex(from), toBlock: hex(to) };
      const result = await rpc(p.url, 'eth_getLogs', [filter], signal);
      if (!Array.isArray(result)) throw new Error('eth_getLogs shape');
      for (const entry of result) {
        const t = transferLog(entry, chain.token, topic);
        if (!t) continue;
        t.from = t.sender ? checksumAddress(t.sender) : '';
        if (t.block <= solid) found.set(t.key, t);
        else recent.push(t);
      }
      reached = to;
    }
    scans.set(key, { cursor: Math.max(state.cursor, Math.min(reached, solid)), found });
    const confirmed = [...found.values()];
    return { pending: sum(confirmed) + sum(recent), confirmed: sum(confirmed), txs: shown([...confirmed, ...recent]) };
  }
  // The token's balanceOf, or the account's own balance for the chain's coin, at a block. A balance only proves "at
  // least this much arrived".
  async function balance(p, address, block, signal) {
    if (chain.token === null) {
      const wei = await rpc(p.url, 'eth_getBalance', [address, block], signal);
      if (typeof wei !== 'string' || !/^0x[0-9a-fA-F]{1,64}$/.test(wei)) throw new Error('eth_getBalance shape');
      return BigInt(wei);
    }
    const call = { to: chain.token, data: '0x70a08231' + padded(address) };
    const result = await rpc(p.url, 'eth_call', [call, block], signal);
    if (typeof result !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(result)) throw new Error('balanceOf shape');
    return BigInt(result);
  }
  async function ask(p, order, confirm, signal) {
    const tasks = [
      attempt(`${p.name} balance`, signal, async () => {
        // The latest balance does not depend on the block used for the confirmed balance.
        const [pending, confirmed] = await Promise.all([
          balance(p, order.address, 'latest', signal),
          confirm && p.past
            ? headOf(p.url, signal).then((height) => balance(p, order.address, hex(height - chain.depth), signal))
            : null,
        ]);
        return { pending, confirmed, txs: [] };
      }),
    ];
    if (chain.token !== null && p.span && confirm)
      tasks.push(attempt(`${p.name} logs`, signal, () => logs(p, order, signal)));
    const answers = (await Promise.all(tasks)).filter(Boolean);
    if (!answers.length) return null;
    const votes = answers.map((a) => a.confirmed).filter((v) => v !== null);
    return {
      name: p.name,
      pending: max(answers.map((a) => a.pending)) / scale,
      confirmed: votes.length ? max(votes) / scale : null,
      txs: answers.find((a) => a.txs.length)?.txs ?? [],
    };
  }
  async function check(order, { confirm = false } = {}, signal) {
    return tally((await Promise.all(list.map((p) => ask(p, order, confirm, signal)))).filter(Boolean));
  }
  return { check, retain: (addresses) => prune(scans, addresses) };
}
