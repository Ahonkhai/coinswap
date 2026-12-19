// [FBP] fbp-backend · Single polling worker. No public port or webhook; desk orders live in a local SQLite file.
import { randomInt } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { openVault } from '../core/vault.mjs';
import { startFeed } from '../tools/price-feed.mjs';
import { createBot } from './flow.mjs';
import { commands } from './commands.mjs';
import { telegram, TelegramError } from './telegram.mjs';
import { createDeskBot, creditNotice, newOrderNotice, deskCommands, seenNotice, sendRecovery } from './desk-flow.mjs';
import { createDesk, watchDeposits } from './desk.mjs';
import { createWatchers } from './watchers.mjs';
import { tonAccount } from '../ton-address.js';
import { languageApi, languageGate, languageStore } from './language.mjs';
import { checkoutOrigin, webCheckout } from '../core/web-checkout.mjs';
import { attachOpsFeed } from './ops-log.mjs';
import { log } from '../core/log.mjs';
import { operationStore } from '../core/operations.mjs';
import { withAdminControls } from './admin-controls.mjs';

export function settings(env) {
  const token = env.TELEGRAM_BOT_TOKEN ?? '';
  if (!/^[1-9]\d{0,19}:[A-Za-z0-9_-]{20,128}$/.test(token))
    throw new Error('Put your BotFather token in TELEGRAM_BOT_TOKEN in .env.');
  const id = env.ADMIN_USER_ID ?? '';
  if (id && (!/^[1-9]\d*$/.test(id) || !Number.isSafeInteger(Number(id))))
    throw new Error('Use the number from /id for ADMIN_USER_ID in .env.');
  if (env.GRAM_MAIN_WALLET && !tonAccount(env.GRAM_MAIN_WALLET))
    throw new Error('Use a checksummed TON mainnet wallet for GRAM_MAIN_WALLET.');
  const group = env.LOGS_CHAT_ID ?? '';
  if (group && (!/^-[1-9]\d*$/.test(group) || !Number.isSafeInteger(Number(group))))
    throw new Error('Use the negative numeric Telegram group ID for LOGS_CHAT_ID.');
  return { token, adminId: id ? Number(id) : null, logsChatId: group ? Number(group) : null };
}

export async function poll(api, handle, signal, pause = (ms) => sleep(ms, undefined, { signal }), report = log) {
  let offset = 0;
  let delay = 1000;
  while (!signal.aborted) {
    try {
      const updates = await api.updates(offset);
      if (!Array.isArray(updates)) throw new TelegramError(502);
      delay = 1000;
      for (const update of updates) {
        if (signal.aborted) return;
        if (!Number.isSafeInteger(update?.update_id) || update.update_id < offset) continue;
        try {
          await handle(update);
        } catch (error) {
          if (signal.aborted) return;
          // Never replay an uncertain photo send. Explicit flood limits are safe to wait out.
          if (error instanceof TelegramError && error.status === 429) throw error;
          report('update-failed', 'warn', {
            requestId: update.update_id,
            status: error instanceof TelegramError ? error.status : 0,
          });
        }
        offset = update.update_id + 1;
      }
    } catch (error) {
      if (signal.aborted) return;
      const status = error instanceof TelegramError ? error.status : 0;
      if ([401, 404, 409].includes(status)) throw error;
      report('poll-retry', 'warn', { status });
      const wait = Math.max(delay + randomInt(250), (error.retryAfter || 0) * 1000);
      delay = Math.min(30_000, delay * 2);
      await pause(wait);
    }
  }
}

async function main() {
  let config;
  try {
    config = settings(process.env);
  } catch (error) {
    log('setup', 'error', { hint: error.message });
    process.exitCode = 1;
    return;
  }
  const relay = new AbortController();
  const api = telegram(config.token, relay.signal);
  const operations = operationStore(join(process.env.COINSWAP_DATA || 'data', 'operations.db'));
  const context = {};
  const sinks = [config.logsChatId, config.adminId].filter(Boolean).map((chatId) =>
    attachOpsFeed({
      api,
      chatId,
      activityOnly: chatId === config.adminId,
      signal: relay.signal,
      customer: (id) => context.lookup?.(id),
      enabled: () => operations.enabled(chatId === config.adminId ? 'activity' : 'group'),
    }),
  );
  try {
    await runWorker(config, operations, context);
  } finally {
    // Give the last batch a bounded opportunity to leave, even after the poller is stopped.
    const deadline = setTimeout(() => relay.abort(), 5000);
    try {
      await Promise.all(sinks.map((finish) => finish()));
    } finally {
      clearTimeout(deadline);
      relay.abort();
      operations.close();
    }
  }
}

async function runWorker(config, operations, context) {
  // VAULT_PASSPHRASE turns quotes into real orders that the owner settles by hand.
  let vault = null,
    desk = null;
  if (process.env.VAULT_PASSPHRASE) {
    if (config.adminId === null) {
      log('setup', 'error', { hint: 'Set ADMIN_USER_ID: orders need an owner to pay them out.' });
      process.exitCode = 1;
      return;
    }
    const file = join(process.cwd(), 'safe.safe.lol.txt');
    const deskFile = join(process.env.COINSWAP_DATA || 'data', 'desk.db');
    try {
      vault = await openVault({
        file,
        passphrase: process.env.VAULT_PASSPHRASE,
        create: !existsSync(deskFile),
        provisionGram: !process.env.GRAM_MAIN_WALLET,
      });
    } catch (error) {
      log('setup', 'error', {
        hint: `Vault ${error.code ?? 'failed'}: check VAULT_PASSPHRASE and that no other bot is running.`,
      });
      process.exitCode = 1;
      return;
    }
    desk = createDesk({
      file: deskFile,
      vault,
      accepting: () => operations.enabled('orders'),
      gramWallet: process.env.GRAM_MAIN_WALLET,
    });
  }
  const controller = new AbortController();
  const stop = () => controller.abort();
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  const feed = startFeed();
  let preferences, watching, activating, checkout, heartbeat, servingOrders;
  try {
    const transport = telegram(config.token, controller.signal);
    preferences = languageStore(join(process.env.COINSWAP_DATA || 'data', 'languages.db'));
    context.lookup = (id) => ({
      profile: preferences.profile(id),
      locale: preferences.get(id),
      swaps: desk?.activeFor(id),
    });
    const api = languageApi(transport, preferences);
    log('bot-starting', 'info');
    // Telegram can be briefly unreachable at boot: keep asking. A rejected token stops at once.
    let username;
    for (let wait = 1000; !username; wait = Math.min(wait * 2, 60_000)) {
      try {
        username = await api.username(); // Deep links must point to the bot authenticated by this token.
      } catch (error) {
        if (controller.signal.aborted || (error instanceof TelegramError && [401, 404].includes(error.status)))
          throw error;
        log('telegram-retry', 'warn', { status: error instanceof TelegramError ? error.status : 0 });
        await sleep(wait + randomInt(250), undefined, { signal: controller.signal });
      }
    }
    // Menu setup is optional; typed commands still work if Telegram cannot update the menu.
    await api
      .setCommands([...(desk ? deskCommands : commands), { command: 'language', description: 'Change language' }])
      .then(
        () => log('bot-menu-ready', 'info'),
        (error) => log('bot-menu-failed', 'warn', { status: error instanceof TelegramError ? error.status : 0 }),
      );
    await feed.ready; // Don't serve an empty snapshot while the first bounded check is still in flight.
    const beat = () => {
      if (!checkout) return;
      checkout.site.reconcile(desk);
      checkout.site.beat(operations.enabled('orders'), desk.gramEnabled);
    };
    if (desk && checkoutOrigin(process.env.COINSWAP_WEB_ORIGIN)) {
      checkout = webCheckout(join(process.env.COINSWAP_DATA || 'data', 'checkout.db'));
      beat();
      heartbeat = setInterval(beat, 15_000);
      servingOrders = (async () => {
        while (!controller.signal.aborted) {
          try {
            const worked = await checkout.site.processOne(desk, feed.read(), (o) =>
              operations.enabled('opened') ? api.text(config.adminId, newOrderNotice(o)) : undefined,
            );
            if (worked) continue;
          } catch (error) {
            log('web-order-processing', 'warn', { code: error.code || error.name });
          }
          await sleep(1000, undefined, { signal: controller.signal }).catch((error) => {
            if (!controller.signal.aborted) throw error;
          });
        }
      })();
    }
    const handle = desk
      ? createDeskBot({
          api,
          desk,
          checkout,
          notifyOpened: () => operations.enabled('opened'),
          readPrices: feed.read,
          adminId: config.adminId,
          signal: controller.signal,
        })
      : createBot({ api, username, readPrices: feed.read, adminId: config.adminId, signal: controller.signal });
    if (desk) {
      if (!process.env.GRAM_MAIN_WALLET && process.env.COINSWAP_SKIP_GRAM_ACTIVATION !== '1') {
        const { activateGram } = await import('./gram-activation.mjs');
        const wallet = await vault.openGram();
        activating = activateGram({
          wallet,
          signal: controller.signal,
          ready: desk.enableGram,
          notice: (text) => transport.text(config.adminId, text),
          backup: async () => {
            await sendRecovery(transport, config.adminId, desk);
            desk.markBackupSent(wallet.address, config.adminId);
          },
        });
      } else {
        await sendRecovery(transport, config.adminId, desk).catch(() =>
          log('backup-send-failed', 'error', { hint: 'Send /seed to request the encrypted vault.' }),
        );
      }
      const watch = createWatchers({
        moneroViewKey: desk.moneroViewKey(),
        suiEndpoints: process.env.SUI_GRAPHQL_ENDPOINTS || undefined,
      });
      watching = watchDeposits({
        desk,
        signal: controller.signal,
        check: watch.check,
        retain: watch.retain,
        // Rejects when the owner's message fails, so the key is offered again on the next pass.
        onSeen: (order, units) => api.text(config.adminId, seenNotice(order, units, desk.key(order))),
        tellOwner: (order) => api.text(config.adminId, creditNotice(order, desk.key(order))),
        tellCustomer: handle.announce,
      });
      log('desk-ready', 'info', { vault: vault.id, networks: watch.networks });
    }
    const controlled = withAdminControls(handle, {
      api: transport,
      operations,
      adminId: config.adminId,
      logsChatId: config.logsChatId,
      deskMode: Boolean(desk),
      refreshAdmission: beat,
    });
    await poll(api, languageGate(controlled, transport, preferences, { adminId: config.adminId }), controller.signal);
  } catch (error) {
    if (!controller.signal.aborted) {
      const status = error instanceof TelegramError ? error.status : 0;
      const hint =
        status === 409
          ? 'Stop the other poller or remove the existing webhook.'
          : [401, 404].includes(status)
            ? 'Check the token from BotFather.'
            : 'Could not run the bot.';
      log('bot-stopped', 'error', { status, hint });
      process.exitCode = 1;
    }
  } finally {
    controller.abort();
    await Promise.all([watching, activating, servingOrders]);
    clearInterval(heartbeat);
    checkout?.close();
    delete context.lookup;
    preferences?.close();
    feed.close();
    desk?.close();
    await vault?.close();
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
