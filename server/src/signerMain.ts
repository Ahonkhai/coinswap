import { loadConfig } from './config.js';
import { openDb } from './db.js';
import { assetsFor, type Chain } from './assets.js';
import { makeKeyring } from './chains/hd.js';
import { EvmAdapter } from './chains/evm.js';
import { UtxoAdapter } from './chains/utxo.js';
import { BlockbookBackend, EsploraBackend } from './chains/utxoBackends.js';
import { utxoCoin } from './chains/utxoCoins.js';
import type { ChainAdapter } from './chains/types.js';
import { SolAdapter } from './chains/sol.js';
import { TronAdapter } from './chains/tron.js';
import { XrpAdapter } from './chains/xrp.js';
import { SuiAdapter } from './chains/sui.js';
import { TonAdapter, toncenterApi } from './chains/ton.js';
import { CardanoAdapter, blockfrostApi } from './chains/cardano.js';
import { MoneroAdapter, walletRpc } from './chains/monero.js';
import { Prices } from './prices.js';
import { Alerts } from './alerts.js';
import { Engine } from './engine.js';
import { buildAdminApi, buildApi } from './api.js';
import { SignerSync } from './sync.js';
import { SupportChat, chatConfigFromEnv, registerChatRoutes } from './chat.js';

/**
 * role 'all':    one server does everything (local runs, the simple Docker setup).
 * role 'signer': holds the keys and runs the engine; no public port. It syncs with the
 *                edge (EDGE_INTERNAL_URL) and serves the admin API on 127.0.0.1 only.
 */
export async function main(role: 'all' | 'signer') {
  const cfg = loadConfig();
  const db = openDb(cfg.dbPath);
  const keys = makeKeyring(cfg.mnemonic, cfg.network);
  const utxo = (chain: 'bitcoin' | 'litecoin' | 'dogecoin', backend: EsploraBackend | BlockbookBackend) =>
    new UtxoAdapter(utxoCoin(chain, cfg.network), backend, keys, cfg.confirmations[chain], db);
  const adapters: Partial<Record<Chain, ChainAdapter>> = {
    ethereum: new EvmAdapter('ethereum', cfg.rpc.ethereum, keys, cfg.confirmations.ethereum),
    arbitrum: new EvmAdapter('arbitrum', cfg.rpc.arbitrum, keys, cfg.confirmations.arbitrum),
    polygon: new EvmAdapter('polygon', cfg.rpc.polygon, keys, cfg.confirmations.polygon),
    bsc: new EvmAdapter('bsc', cfg.rpc.bsc, keys, cfg.confirmations.bsc),
    bitcoin: utxo('bitcoin', new EsploraBackend(cfg.rpc.bitcoin)),
    litecoin: utxo('litecoin', new EsploraBackend(cfg.rpc.litecoin)),
    solana: new SolAdapter(cfg.rpc.solana, keys),
    tron: new TronAdapter(cfg.rpc.tron, keys, { apiKey: cfg.rpc.tronApiKey }),
    xrp: new XrpAdapter(cfg.rpc.xrp, keys),
    sui: new SuiAdapter(cfg.rpc.sui, keys),
    ton: new TonAdapter(keys.seed(), cfg.network, toncenterApi(cfg.rpc.ton, cfg.rpc.tonApiKey)),
  };
  if (cfg.rpc.dogecoin) adapters.dogecoin = utxo('dogecoin', new BlockbookBackend(cfg.rpc.dogecoin, cfg.rpc.dogecoinApiKey));
  else console.log('Dogecoin is off: set DOGECOIN_BLOCKBOOK_URL to enable DOGE swaps.');
  if (cfg.rpc.cardanoProjectId) {
    adapters.cardano = new CardanoAdapter(keys.entropy(), cfg.network, blockfrostApi(cfg.rpc.cardano, cfg.rpc.cardanoProjectId), cfg.confirmations.cardano, db);
  } else console.log('Cardano is off: set BLOCKFROST_PROJECT_ID to enable ADA swaps.');
  if (cfg.rpc.monero) {
    adapters.monero = new MoneroAdapter(keys.seed(), cfg.network, walletRpc(cfg.rpc.monero), cfg.confirmations.monero, db, {
      name: cfg.monero.walletName, password: cfg.monero.walletPassword, restoreHeight: cfg.monero.restoreHeight,
    });
  } else console.log('Monero is off: set MONERO_WALLET_RPC_URL to enable XMR swaps.');
  const assets = assetsFor(cfg.network, Object.keys(adapters) as Chain[]);
  const prices = new Prices({ coingeckoApiKey: cfg.coingeckoApiKey, coingeckoPlan: cfg.coingeckoPlan, maxDeviationPercent: cfg.maxPriceDeviationPercent, fixed: cfg.devFixedPrices });
  if (cfg.devFixedPrices) console.log('WARNING: using fixed TEST prices (DEV_FIXED_PRICES)');
  const alerts = new Alerts(cfg.telegram);
  const engine = new Engine(cfg, db, assets, adapters, prices, alerts);

  console.log(`coinswap server (${cfg.network})`);
  console.log('Hot wallet addresses (fund these with liquidity):');
  console.log(`  Ethereum / Arbitrum / Polygon / BNB Chain: ${adapters.ethereum!.hotAddress()}`);
  for (const c of ['bitcoin', 'litecoin', 'dogecoin', 'solana', 'tron', 'xrp', 'sui', 'ton', 'cardano', 'monero'] as const) {
    if (adapters[c]) console.log(`  ${c[0].toUpperCase() + c.slice(1)}:`.padEnd(44) + adapters[c]!.hotAddress());
  }
  console.log(`Assets: ${assets.map((a) => a.id).join(', ')}`);
  if (engine.payoutsPaused()) console.log('Automatic payouts are PAUSED.');

  // One loop, one step at a time: watching, paying and sweeping never overlap,
  // so the hot wallet never signs two transactions at the same moment.
  let stopping = false;
  async function loop() {
    let lastLiquidityCheck = 0;
    while (!stopping) {
      const started = Date.now();
      for (const [name, step] of [
        ['watch', () => engine.watchDeposits()],
        ['payouts', () => engine.startPayouts()],
        ['track', () => engine.trackPayouts()],
        ['sweep', () => engine.sweepDeposits()],
        ['edge', () => (edgeSync ? edgeSync.run() : Promise.resolve())],
      ] as const) {
        try {
          await step();
        } catch (e) {
          console.error(`${name} step failed:`, (e as Error).message);
        }
      }
      if (Date.now() - lastLiquidityCheck > 15 * 60_000) {
        lastLiquidityCheck = Date.now();
        engine.checkLiquidity().catch((e) => console.error('liquidity check failed:', (e as Error).message));
      }
      const wait = Math.max(1000, cfg.pollSeconds * 1000 - (Date.now() - started));
      await new Promise((r) => setTimeout(r, wait));
    }
  }

  // XRP deposits rely on destination tags: warn loudly if untagged payments are still accepted.
  (adapters.xrp as XrpAdapter)
    .requiresDestinationTag()
    .then((on) => {
      if (on === false) alerts.send('XRP hot wallet accepts payments WITHOUT a destination tag. Run `npm run xrp-require-tag` once.', 'xrp-tag', 86_400_000);
    })
    .catch(() => {});

  let edgeSync: SignerSync | null = null;
  if (role === 'signer') {
    const edgeUrl = process.env.EDGE_INTERNAL_URL;
    if (!edgeUrl) throw new Error('EDGE_INTERNAL_URL is required for ROLE=signer');
    edgeSync = new SignerSync({ cfg, db, engine, assets, alerts, edgeUrl, secret: process.env.INTERNAL_SECRET ?? '', poolSize: Number(process.env.DEPOSIT_POOL_SIZE || 10) });
  }

  const app = role === 'signer' ? buildAdminApi(cfg, db, engine, assets) : buildApi(cfg, db, engine, assets);
  if (role === 'all') {
    // Live chat lives on the public side; the signer (keys) never handles it.
    const chatCfg = chatConfigFromEnv();
    const chat = chatCfg ? new SupportChat(db, chatCfg) : null;
    registerChatRoutes(app, chat);
    if (chat) chat.runPoller();
  }
  const adminPort = Number(process.env.ADMIN_PORT || 8788);
  await app.listen(role === 'signer' ? { port: adminPort, host: '127.0.0.1' } : { port: cfg.port, host: '0.0.0.0' });
  if (role === 'signer') console.log(`Admin API on 127.0.0.1:${adminPort} only (use: npm run admin -- help)`);
  loop();

  for (const sig of ['SIGINT', 'SIGTERM'] as const) {
    process.on(sig, async () => {
      stopping = true;
      await app.close();
      process.exit(0);
    });
  }
}
