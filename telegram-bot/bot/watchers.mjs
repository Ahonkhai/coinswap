// [FBP] fbp-backend · One deposit watcher per route in bot/networks.mjs, behind the `check` and `retain` that
// watchDeposits expects.
import { chains as accountChains, createAccountWatch } from './account-watch.mjs';
import { chains as evmChains, createEvmWatch } from './evm-watch.mjs';
import { routes } from './networks.mjs';
import { createMoneroWatch } from './monero-watch.mjs';
import { createSolanaWatch, tokens } from './solana-watch.mjs';
import { createTronWatch } from './tron-watch.mjs';
import { chains as utxoChains, createUtxoWatch } from './utxo-watch.mjs';
import { createGramWatch } from './gram-watch.mjs';
import { createBalanceWatch } from './balance-watch.mjs';

const each = (table, create, options) => Object.keys(table).map((id) => [id, create(id, options)]);

// `moneroViewKey` is the desk wallet's private view key; the other options are shared by every watcher.
export function createWatchers({ moneroViewKey, ...options }) {
  const by = Object.fromEntries([
    ['XMR', createMoneroWatch({ viewKey: moneroViewKey, ...options })],
    ['GRAM', createGramWatch(options)],
    ['TRC20', createTronWatch(options)],
    ['SUI', createBalanceWatch('SUI', options)],
    ['USDT_TON', createBalanceWatch('USDT_TON', options)],
    ...each(evmChains, createEvmWatch, options),
    ...each(tokens, createSolanaWatch, options),
    ...each(utxoChains, createUtxoWatch, options),
    ...each(accountChains, createAccountWatch, options),
  ]);
  // A route nobody watches would hand out addresses whose deposits are never seen: refuse to start instead.
  const unwatched = Object.keys(routes).filter((id) => !Object.hasOwn(by, id));
  if (unwatched.length) throw new Error(`No deposit watcher for ${unwatched.join(', ')}`);
  return {
    networks: Object.keys(by),
    check: (order, ...rest) => by[order.network].check(order, ...rest),
    retain(addresses, orders) {
      for (const watch of Object.values(by)) watch.retain(addresses, orders);
    },
  };
}
