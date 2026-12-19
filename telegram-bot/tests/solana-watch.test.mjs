import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createSolanaWatch, providers, USDT_SPL } from '../bot/solana-watch.mjs';
import { deriveSolana, seedFrom, solanaTokenAccount } from '../chains/keys.mjs';

const seed = seedFrom('abandon '.repeat(11) + 'about');
const TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const deposit = deriveSolana(seed, 1).address;
const account = solanaTokenAccount(deposit, USDT_SPL);
const sender = deriveSolana(seed, 9).address;
const senderAccount = solanaTokenAccount(sender, USDT_SPL);

test('token account addresses match accounts read from mainnet', () => {
  // Owner -> USDT account pairs taken from finalized mainnet transactions on 2026-11-30.
  for (const [owner, expected] of [
    ['BSiWYZVriT63UtEWnaPKMZJJ63Z4ZUimx9Tqcy1kS8ej', '9M7ACjih4UoNb4qv6sJmTWqY35SGfwxGyhZkBudUPXJm'],
    ['BZf7nHz8VjNtDjgaRuNpNgwtS1v93z6FscgvVkBw9omJ', 'BbcTL5khLFAi43SQ7EwdqPiMdwAnq8E25kfFeak534eb'],
    ['FzMjEjRLwwBjqyeKwFvoohmjyGLeaTE758BGKhZQ41tT', '4hyk4NJyofAJkbt2tpmXQeTBSjj6fs2bRhNu2GVL8pSB'],
    ['8tWhkQfchNW6HgZv1BgABf57NHxdFiFCi7RaEgiUoKtM', 'EF5ZuqdFh3b1jZPFk1U4e7ESyo1WNy6KtYhyPtxsw3CU'],
  ])
    assert.equal(solanaTokenAccount(owner, USDT_SPL), expected);
});

// One fake cluster behind every provider URL. A transfer is `landed` (visible at "confirmed") before it is `final`.
// `down` hosts answer 429, the `liar` host reports a huge balance, and `swept` means the money was moved out again.
function cluster({ transfers, down = [], liar = null, swept = false }) {
  const net = { hits: [] };
  const total = (commitment) =>
    transfers.filter((t) => (commitment === 'finalized' ? t.final : t.landed)).reduce((n, t) => n + t.units, 0n);
  net.fetcher = async (url, init) => {
    const { host } = new URL(url);
    const { method, params } = JSON.parse(init.body);
    net.hits.push(`${host} ${method}`);
    if (down.includes(host)) return new Response('slow down', { status: 429 });
    const reply = (result) => Response.json({ jsonrpc: '2.0', id: 1, result });
    if (method === 'getAccountInfo') {
      const [address, { commitment }] = params;
      let units = address === account && !swept ? total(commitment) : 0n;
      if (host === liar) units = 10n ** 15n;
      const exists = address === account && (total(commitment) > 0n || host === liar);
      const info = { mint: USDT_SPL, owner: deposit, tokenAmount: { amount: String(units), decimals: 6 } };
      return reply({
        context: { slot: 1 },
        value: exists ? { owner: TOKEN_PROGRAM, data: { parsed: { info, type: 'account' } } } : null,
      });
    }
    if (method === 'getSignaturesForAddress')
      return reply(
        params[0] === account ? transfers.filter((t) => t.final).map((t) => ({ signature: t.id, err: null })) : [],
      );
    if (method === 'getTransaction') {
      const t = transfers.find((x) => x.id === params[0]);
      assert.equal(params[1].maxSupportedTransactionVersion, 1);
      const balance = (accountIndex, owner, units) => ({
        accountIndex,
        mint: USDT_SPL,
        owner,
        uiTokenAmount: { amount: String(units) },
      });
      return reply({
        meta: {
          err: null,
          preTokenBalances: [balance(1, sender, 10n ** 9n), balance(2, deposit, 0n)],
          postTokenBalances: [balance(1, sender, 10n ** 9n - t.units), balance(2, deposit, t.units)],
        },
        transaction: { message: { accountKeys: [{ pubkey: sender }, { pubkey: senderAccount }, { pubkey: account }] } },
      });
    }
    return new Response('not found', { status: 404 });
  };
  return net;
}

test('an unpaid wallet has no token account; money is seen when it lands and credited when two providers finalize it', async () => {
  const transfer = { id: 'sig1', units: 100_000_000n, landed: false, final: false };
  const net = cluster({ transfers: [transfer] });
  const watch = createSolanaWatch('SPL', { fetcher: net.fetcher, now: () => 0 });
  const order = { address: deposit, createdAt: 0 };
  assert.equal((await watch.check(order)).seen, 0n);
  transfer.landed = true;
  const early = await watch.check(order);
  assert.equal(early.seen, 100_000_000n);
  assert.equal(early.confirmed, null);
  assert.equal((await watch.check(order, { confirm: true })).confirmed, 0n);
  transfer.final = true;
  const done = await watch.check(order, { confirm: true });
  assert.equal(done.confirmed, 100_000_000n);
  assert.deepEqual(done.txs, [{ id: 'sig1', from: sender, units: '100000000' }]);
  assert.equal(done.sources.length, providers.length);
});

test('money moved out still credits from history; one dishonest node cannot inflate it and one node alone cannot credit', async () => {
  const transfers = [{ id: 'sig2', units: 100_000_000n, landed: true, final: true }];
  const order = { address: deposit, createdAt: 0 };
  const lied = cluster({ transfers, liar: 'solana.rpc.sentio.xyz', swept: true });
  const r = await createSolanaWatch('SPL', { fetcher: lied.fetcher, now: () => 0 }).check(order, { confirm: true });
  assert.equal(r.confirmed, 100_000_000n);
  const [, ...rest] = providers.map((p) => new URL(p.url).host);
  const alone = cluster({ transfers, down: rest });
  const single = await createSolanaWatch('SPL', { fetcher: alone.fetcher, now: () => 0 }).check(order, {
    confirm: true,
  });
  assert.equal(single.seen, 100_000_000n);
  assert.equal(single.confirmed, null);
});
