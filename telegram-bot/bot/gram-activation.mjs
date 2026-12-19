// [FBP] fbp-backend · Activate only the desk's own funded V4R2 contract; no outbound transfers.
import { setTimeout as sleep } from 'node:timers/promises';
import { Cell, TonClient } from '@ton/ton';
import { log } from '../core/log.mjs';

export async function activateGram({
  wallet,
  signal,
  ready,
  notice,
  backup,
  client = new TonClient({ endpoint: 'https://toncenter.com/api/v2/jsonRPC', timeout: 8000 }),
  pause = (ms) => sleep(ms, undefined, { signal }),
  now = Date.now,
}) {
  let backedUp = false,
    announced = false,
    nextSend = 0;
  try {
    while (!signal.aborted) {
      try {
        if (!backedUp) {
          await backup();
          backedUp = true;
        }
        const state = await client.getContractState(wallet.contract.address);
        if (signal.aborted) return;
        if (state.state === 'active') {
          if (!state.code || !Cell.fromBoc(state.code)[0]?.equals(wallet.contract.init.code))
            throw new Error('Unexpected deployed code');
          const data = Cell.fromBoc(state.data)[0].beginParse();
          data.skip(32); // Current seqno, followed by the wallet ID and spending public key.
          if (data.loadUint(32) !== wallet.contract.walletId || !data.loadBuffer(32).equals(wallet.contract.publicKey))
            throw new Error('Unexpected deployed wallet');
          ready(wallet.address);
          await notice(`GRAM wallet active on TON mainnet.\n${wallet.address}`);
          log('gram-active', 'info');
          return;
        }
        if (state.state === 'uninitialized') {
          if (!announced && state.balance < 50_000_000n) {
            await notice(
              `GRAM wallet awaiting activation on TON mainnet.\n${wallet.address}\nFund this non-bounceable address with 0.05 GRAM from your own wallet for deployment fees. No customer deposit is needed.`,
            );
            log('gram-funding-needed', 'info');
            announced = true;
          }
          // Allow the previous signed message's 60 s validity to elapse before another submission.
          if (!signal.aborted && state.balance >= 50_000_000n && now() >= nextSend) {
            nextSend = now() + 90_000;
            await client.sendMessage(wallet.deployMessage());
          }
        } else throw new Error('Wallet unavailable');
      } catch {
        if (signal.aborted) return;
        log('gram-activation-pending', 'warn');
      }
      await pause(30_000);
    }
  } catch (error) {
    if (!signal.aborted) throw error;
  } finally {
    wallet.close();
  }
}
