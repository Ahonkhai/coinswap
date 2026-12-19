import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBalanceWatch, tetherTon } from '../bot/balance-watch.mjs';
import { tonAccount } from '../ton-address.js';
import { routesFor, unavailableNetworks } from '../bot/networks.mjs';
import { readRecipient } from '../recipient.js';

const owner = 'UQDXg3UbWibqSThOsTe_uzGeAxqb7RQLdMnc6JVaAUZXhRA8',
  full = '1234567890123456789';
test('TON balances require the exact USDT jetton for the order owner and independent confirmation', async () => {
  for (const [asset, account, expected] of [
    [tetherTon, owner, BigInt(full)],
    [owner, owner, null],
    [tetherTon, tetherTon, null],
  ]) {
    const w = createBalanceWatch('USDT_TON', {
      fetcher: async (url) => {
        if (url.startsWith('https://toncenter')) {
          assert.equal(new URL(url).searchParams.get('owner_address'), owner);
          return Response.json({
            jetton_wallets: [{ owner: tonAccount(account), jetton: tonAccount(asset), balance: full }],
          });
        }
        assert.ok(url.endsWith(`${tonAccount(owner)}/jettons/${tetherTon}`));
        return Response.json({ jetton: { address: tonAccount(tetherTon), decimals: 6 }, balance: full });
      },
    });
    assert.equal((await w.check({ address: owner }, { confirm: true })).confirmed, expected);
  }
});
test('native Sui MIST is not rounded, and a witness on the wrong chain cannot confirm', async () => {
  const address = '0x' + '35'.repeat(32),
    mainnet = '4btiuiMPvEENsttpZC7CZ53DruC3MAgfznDbASZ7DR6S';
  for (const witness of [mainnet, 'testnet']) {
    const watch = createBalanceWatch('SUI', {
      fetcher: async (url, init) => {
        const { query, variables } = JSON.parse(init.body);
        assert.match(query, /0x2::sui::SUI/);
        assert.equal(variables.a, address);
        return Response.json({
          data: {
            chainIdentifier: url.includes('rpcpool') ? witness : mainnet,
            address: { address, balance: { totalBalance: full } },
          },
        });
      },
    });
    const { seen, confirmed } = await watch.check({ address }, { confirm: true });
    assert.equal(seen, BigInt(full));
    assert.equal(confirmed, witness === mainnet ? BigInt(full) : null);
  }
  assert.ok(readRecipient('SUI', '0x' + 'a'.repeat(40)).error);
  for (const symbol of ['SHIB', 'DAI']) assert.ok(readRecipient(symbol, address).error);
  assert.ok(routesFor.USDT.some((r) => r.id === 'USDT_TON'));
  assert.deepEqual(unavailableNetworks.USDC, ['TRON (TRC-20)', 'BNB Chain (BEP-20)', 'TON']);
});
