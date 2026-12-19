// [FBP] fbp-backend · read-only, offline recovery of an encrypted vault.
import { readFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { Writable } from 'node:stream';
import { decodeVault, VaultError } from '../core/vault.mjs';

async function hiddenPassphrase() {
  if (!process.stdin.isTTY || !process.stderr.isTTY) throw new Error('tty-required');
  // readline still handles editing and restores cooked mode, but echoes to a sink.
  const sink = new Writable({ write: (_chunk, _encoding, done) => done() });
  const rl = createInterface({ input: process.stdin, output: sink, terminal: true, historySize: 0 });
  try {
    process.stderr.write('Passphrase: ');
    return await new Promise((resolve, reject) => {
      rl.once('line', resolve);
      rl.once('close', () => reject(new Error('cancelled')));
      rl.once('SIGINT', () => rl.close());
    });
  } finally {
    rl.close();
    sink.end();
    process.stderr.write('\n');
  }
}

try {
  if (process.argv.length > 3) throw new Error('usage');
  const bytes = await readFile(process.argv[2] ?? 'safe.safe.lol.txt');
  const passphrase = process.env.VAULT_PASSPHRASE ?? (await hiddenPassphrase());
  const payload = await decodeVault(bytes, passphrase);
  process.stdout.write(JSON.stringify(payload, null, 2) + '\n');
} catch (error) {
  const reasons = {
    'tty-required': 'A passphrase or interactive terminal is required.',
    cancelled: 'Passphrase entry cancelled.',
    usage: 'Usage: node tools/vault-open.mjs [file]',
  };
  const reason = error instanceof VaultError ? error.code : (reasons[error.message] ?? 'Could not read vault.');
  process.stderr.write(reason + '\n');
  process.exitCode = 1;
}
