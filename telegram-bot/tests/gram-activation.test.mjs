import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { Blockchain } from '@ton/sandbox';
import { decodeVault, openVault } from '../core/vault.mjs';
import { openGramWallet } from '../chains/gram.mjs';
import { createDesk } from '../bot/desk.mjs';
import { activateGram } from '../bot/gram-activation.mjs';
import { sendRecovery } from '../bot/desk-flow.mjs';

test('upgrade, offline recovery, real TVM activation and restart preserve one shared wallet', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'cs-gram-'));
  const options = { file: join(dir, 'vault'), scryptN: 16384, passphrase: randomBytes(24).toString('hex') };
  let vault = await openVault({ ...options, create: true });
  const original = vault.hot('btc').address;
  await vault.close();
  vault = await openVault({ ...options, provisionGram: true });
  t.after(() => vault.close());
  assert.equal(vault.hot('btc').address, original);
  const desk = createDesk({ file: join(dir, 'desk.db'), vault });
  t.after(() => desk.close());
  t.after(() => rm(dir, { recursive: true, force: true }));
  const wallet = await vault.openGram();
  const chain = await Blockchain.create();
  const treasury = await chain.treasury('operator');
  const controller = new AbortController();
  let submits = 0,
    pauses = 0,
    backups = 0,
    restored;
  const notices = [];
  const client = {
    async getContractState(address) {
      const acc = await chain.getContract(address);
      const state = acc.accountState;
      return {
        state: state?.type === 'active' ? 'active' : 'uninitialized',
        balance: acc.balance,
        code: state?.state?.code?.toBoc(),
        data: state?.state?.data?.toBoc(),
      };
    },
    async sendMessage(msg) {
      submits++;
      const result = await chain.sendMessage(msg);
      assert.equal(result.transactions.length, 1);
      const [tx] = result.transactions;
      assert.equal(tx.description.aborted, false);
      assert.equal(tx.outMessagesCount, 0);
      assert.equal(tx.endStatus, 'active');
    },
  };
  await activateGram({
    wallet,
    client,
    signal: controller.signal,
    ready: desk.enableGram,
    notice: (text) => notices.push(text),
    backup: async () => {
      if (++backups === 1) throw new Error('Telegram offline');
      await sendRecovery(
        {
          document: async (id, bytes) => {
            assert.equal(id, 77);
            restored = (await decodeVault(bytes, options.passphrase)).gram;
            assert.ok(!bytes.includes(restored.mnemonic));
          },
        },
        77,
        desk,
      );
      desk.markBackupSent(wallet.address, 77);
    },
    pause: async () => {
      assert.ok(++pauses < 5, 'failed to activate');
      assert.equal(desk.gramEnabled, false);
      if (pauses === 1) assert.equal(notices.length, 0);
      if (pauses === 2) {
        assert.equal(submits, 0);
        assert.ok(notices[0].includes(wallet.address));
        await treasury.send({ to: wallet.contract.address, value: 50_000_000n, bounce: false });
      }
    },
  });
  assert.equal(backups, 2);
  assert.equal(submits, 1);
  assert.equal(desk.gramEnabled, true);
  assert.equal(restored.address, wallet.address);
  assert.ok(notices.every((text) => !text.includes(restored.mnemonic)));
  const recovered = await openGramWallet(restored);
  assert.equal(await chain.openContract(recovered.contract).getSeqno(), 1);
  recovered.close();
  await vault.close();
  vault = await openVault({ ...options, provisionGram: true });
  const again = await vault.openGram();
  assert.equal(again.address, restored.address);
  assert.equal(desk.backupSent(again.address, 77), true);
  assert.equal(desk.backupSent(again.address, 78), false);
  const enabled = [];
  await activateGram({
    wallet: again,
    client,
    signal: controller.signal,
    backup: async () => {},
    ready: (addr) => enabled.push(addr),
    notice: async () => {},
    pause: async () => assert.fail('active wallet should not redeploy'),
  });
  assert.deepEqual(enabled, [restored.address]);
  assert.equal(submits, 1);
});
