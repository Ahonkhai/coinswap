import { openDb } from './db.js';
import { Prices } from './prices.js';
import { Edge, buildEdgeApps, loadEdgeConfig } from './edge.js';
import { SupportChat, chatConfigFromEnv, registerChatRoutes } from './chat.js';

/** role 'edge': the public, keyless server (see edge.ts). */
export async function main() {
  const cfg = loadEdgeConfig();
  const db = openDb(cfg.dbPath);
  const prices = new Prices({ coingeckoApiKey: cfg.coingeckoApiKey, coingeckoPlan: cfg.coingeckoPlan, maxDeviationPercent: cfg.maxPriceDeviationPercent, fixed: cfg.devFixedPrices });
  const edge = new Edge(cfg, db, prices);
  const { publicApp, internalApp } = buildEdgeApps(edge, cfg);
  const chatCfg = chatConfigFromEnv();
  const chat = chatCfg ? new SupportChat(db, chatCfg) : null;
  registerChatRoutes(publicApp, chat);
  if (!chat) console.log('Live chat is off: set SUPPORT_AGENT_TOKEN to enable it (and SUPPORT_BOT_TOKEN + SUPPORT_CHAT_ID for Telegram notifications).');
  await publicApp.listen({ port: cfg.port, host: '0.0.0.0' });
  await internalApp.listen({ port: cfg.internalPort, host: cfg.internalHost });
  console.log(`coinswap edge (${cfg.network}): public API on :${cfg.port}, signer link on ${cfg.internalHost}:${cfg.internalPort}. No keys here.`);
  for (const sig of ['SIGINT', 'SIGTERM'] as const) {
    process.on(sig, async () => {
      await Promise.all([publicApp.close(), internalApp.close()]);
      process.exit(0);
    });
  }
}
