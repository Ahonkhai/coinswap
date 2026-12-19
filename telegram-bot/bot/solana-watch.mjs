// [FBP] fbp-backend · Deposit totals on Solana from keyless RPCs, under the vote rule of bot/sources.mjs: USDT and
// USDC (SPL tokens) and SOL itself. A token transfer "to the wallet address" lands in the wallet's associated token
// account, so that account is watched; SOL lands in the wallet account.
import { solanaTokenAccount } from '../chains/keys.mjs';
import { createSources, max, prune, sum, tally } from './sources.mjs';

export const USDT_SPL = 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB';
export const USDC_SPL = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';

// `mint` is null for SOL. Both mints were read on mainnet (6 decimals, owned by the token program).
export const tokens = { SPL: { mint: USDT_SPL }, USDC: { mint: USDC_SPL }, SOL: { mint: null } };

// Probed keyless on 2026-11-30: each serves parsed accounts, signature lists and version-1 transactions.
export const providers = [
  { name: 'Solana', url: 'https://api.mainnet-beta.solana.com' },
  { name: 'PublicNode', url: 'https://solana-rpc.publicnode.com' },
  { name: 'Pocket', url: 'https://solana.api.pocket.network' },
  { name: 'Sentio', url: 'https://solana.rpc.sentio.xyz' },
];

const tokenAmount = (balances, index, mint) => {
  const entry = balances?.find((b) => b?.accountIndex === index && b.mint === mint);
  return entry ? BigInt(entry.uiTokenAmount.amount) : 0n;
};
const lamports = (balances, index) => (Number.isSafeInteger(balances?.[index]) ? BigInt(balances[index]) : 0n);
// What one finalized transaction added to `account`, and the wallet it came from.
function incoming(id, tx, account, mint) {
  const keys = tx?.transaction?.message?.accountKeys;
  if (!tx?.meta || !Array.isArray(keys)) throw new Error('getTransaction shape');
  const index = keys.findIndex((k) => (k?.pubkey ?? k) === account);
  let units, from;
  if (mint === null) {
    const { preBalances: before, postBalances: after } = tx.meta;
    units = lamports(after, index) - lamports(before, index);
    const payer = keys[0]?.pubkey ?? keys[0]; // The fee payer signs first; for a plain transfer it is the sender.
    from = typeof payer === 'string' && payer !== account ? payer : '';
  } else {
    const { preTokenBalances: before, postTokenBalances: after } = tx.meta;
    units = tokenAmount(after, index, mint) - tokenAmount(before, index, mint);
    const payer = before?.find(
      (b) => b?.mint === mint && tokenAmount(before, b.accountIndex, mint) > tokenAmount(after, b.accountIndex, mint),
    );
    from = typeof payer?.owner === 'string' ? payer.owner : '';
  }
  return { id, from, units: !tx.meta.err && units > 0n ? units : 0n };
}

export function createSolanaWatch(id, { fetcher = fetch, now = Date.now, list = providers, timeout = 8_000 } = {}) {
  const { mint } = tokens[id];
  const { attempt, rpc } = createSources({ chain: 'solana', fetcher, now, timeout });
  const scans = new Map(); // `${url}|${address}` -> Map(signature -> incoming), finalized transactions only

  // The watched account's balance. It only proves "at least this much arrived"; a token account nobody paid yet is
  // absent, and an unpaid wallet holds nothing.
  async function balance(url, order, account, commitment, signal) {
    if (mint === null) {
      const result = await rpc(url, 'getBalance', [account, { commitment }], signal);
      if (!Number.isSafeInteger(result?.value) || result.value < 0) throw new Error('getBalance shape');
      return BigInt(result.value);
    }
    const result = await rpc(url, 'getAccountInfo', [account, { encoding: 'jsonParsed', commitment }], signal);
    if (!result || !Object.hasOwn(result, 'value')) throw new Error('getAccountInfo shape');
    if (result.value === null) return 0n;
    const info = result.value.data?.parsed?.info;
    const units = info?.tokenAmount?.amount;
    if (
      result.value.owner !== TOKEN_PROGRAM ||
      info.mint !== mint ||
      info.owner !== order.address ||
      typeof units !== 'string' ||
      !/^\d{1,30}$/.test(units)
    )
      throw new Error('token account shape');
    return BigInt(units);
  }
  // Finalized transactions that touched the account: exact incoming totals, unaffected by money later moved out.
  async function history(url, order, account, signal) {
    const key = `${url}|${order.address}`;
    const found = scans.get(key) ?? new Map();
    scans.set(key, found);
    const rows = await rpc(url, 'getSignaturesForAddress', [account, { limit: 100, commitment: 'finalized' }], signal);
    if (!Array.isArray(rows)) throw new Error('getSignaturesForAddress shape');
    const options = { encoding: 'jsonParsed', commitment: 'finalized', maxSupportedTransactionVersion: 1 };
    for (const row of rows) {
      if (typeof row?.signature !== 'string' || row.err || found.has(row.signature)) continue;
      const tx = await rpc(url, 'getTransaction', [row.signature, options], signal);
      found.set(row.signature, incoming(row.signature, tx, account, mint));
    }
    return [...found.values()].filter((t) => t.units > 0n);
  }
  async function ask(p, order, account, confirm, signal) {
    const answer = await attempt(p.name, signal, async () => {
      const pending = await balance(p.url, order, account, 'confirmed', signal);
      if (!confirm) return { pending, confirmed: null, txs: [] };
      const rows = await history(p.url, order, account, signal);
      const settled = await balance(p.url, order, account, 'finalized', signal);
      const confirmed = max([settled, sum(rows)]);
      return {
        // Money that arrived after an earlier deposit was moved out shows only as a rise over the settled balance.
        pending: max([pending, confirmed + (pending > settled ? pending - settled : 0n)]),
        confirmed,
        txs: rows.map((t) => ({ ...t, units: String(t.units) })),
      };
    });
    return answer && { name: p.name, ...answer };
  }
  async function check(order, { confirm = false } = {}, signal) {
    const account = mint === null ? order.address : solanaTokenAccount(order.address, mint);
    return tally((await Promise.all(list.map((p) => ask(p, order, account, confirm, signal)))).filter(Boolean));
  }
  return { check, retain: (addresses) => prune(scans, addresses) };
}
