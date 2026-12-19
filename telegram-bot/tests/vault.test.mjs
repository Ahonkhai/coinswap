import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createCipheriv, createHash, randomBytes, scryptSync } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { base58 } from '@scure/base';
import {
  checksumAddress,
  deriveEvm,
  deriveSolana,
  families,
  isEvmAddress,
  isSolanaAddress,
  newMnemonic,
  seedFrom,
  slip10Ed25519,
  validMnemonic,
} from '../chains/keys.mjs';
import { decodeVault, openVault, VaultError } from '../core/vault.mjs';

const abandon = 'abandon '.repeat(11) + 'about';
const evm0 = '0x9858EfFD232B4033E47d90003D41EC34EcaEda94';
// Independently derived outside this repo: PBKDF2-SHA512, ed25519-hd-key@2.0.0 derivePath,
// and @solana/web3.js@3.2.1 Keypair.fromSeed(...).publicKey.toBase58().
const sol0 = 'HAgk14JpMQLgt6rVgv7cBQFJWFto5Dqxi472uT3DKpqk';
const decoder = fileURLToPath(new URL('../tools/vault-open.mjs', import.meta.url));

async function setup(t) {
  const dir = await mkdtemp(join(tmpdir(), 'coinswap-vault-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const options = { file: join(dir, 'safe.safe.lol.txt'), passphrase: randomBytes(24).toString('hex'), scryptN: 16384 };
  return { dir, options };
}

const hasCode = (code) => (error) => error instanceof VaultError && error.code === code;
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');

// Independently construct a v1 file, including the exact AAD, to exercise forward compatibility.
function frame(payload, passphrase) {
  const salt = randomBytes(16),
    iv = randomBytes(12);
  const key = scryptSync(passphrase, salt, 32, { N: 16384, r: 8, p: 1 });
  const aad = `COINSWAP VAULT 1\nkdf=scrypt;N=16384;r=8;p=1;salt=${salt.toString('base64url')}`;
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(aad));
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(payload)), cipher.final()]);
  const body = ciphertext
    .toString('base64')
    .match(/.{1,76}/g)
    .join('\n');
  const prefix = `${aad}\ncipher=aes-256-gcm;iv=${iv.toString('base64url')};tag=${cipher.getAuthTag().toString('base64url')}\n${body}\n`;
  return Buffer.from(prefix + `sha256=${sha(prefix)}\n`);
}

test('BIP-39 uses 24 English words for new seeds and validates checksums', () => {
  const mnemonic = newMnemonic();
  assert.equal(mnemonic.split(' ').length, 24);
  assert.equal(validMnemonic(mnemonic), true);
  assert.equal(validMnemonic(abandon), true);
  assert.equal(validMnemonic('abandon '.repeat(12).trim()), false);
  assert.equal(validMnemonic(null), false);
  assert.throws(() => seedFrom('invalid'), TypeError);
  assert.ok(seedFrom(abandon) instanceof Uint8Array);
  assert.equal(seedFrom(abandon).length, 64);
});

test('EVM derives BIP-44 index zero and enforces EIP-55 on mixed case input', () => {
  const w = deriveEvm(seedFrom(abandon), 0);
  assert.equal(w.address, evm0);
  assert.equal(w.path, "m/44'/60'/0'/0/0");
  assert.match(w.privateKey, /^0x[0-9a-f]{64}$/);
  assert.equal(checksumAddress(evm0.slice(2).toLowerCase()), evm0);
  assert.equal(families.evm.normalize(evm0), evm0.toLowerCase());
  for (const good of [evm0, evm0.toLowerCase(), '0x' + evm0.slice(2).toUpperCase()]) assert.ok(isEvmAddress(good));
  for (const bad of [evm0.replace('E', 'e'), evm0.slice(2), evm0 + '0', null]) assert.equal(isEvmAddress(bad), false);
});

test('SLIP-0010 ed25519 vector 1 matches both halves of the first hardened child', () => {
  // https://github.com/satoshilabs/slips/blob/master/slip-0010.md#test-vector-1-for-ed25519
  const seed = Buffer.from('000102030405060708090a0b0c0d0e0f', 'hex');
  const child = slip10Ed25519(seed, [0]);
  assert.equal(child.privateKey.toString('hex'), '68e0fe46dfb67e368c75379acec591dad19df3cde26e63b93a8e704f1dade7a3');
  assert.equal(child.chainCode.toString('hex'), '8b59aa11380b624e81507a27fedda59fea6d0b779a778918a2fd3590e16e9c69');
});

test('Solana derives the independently checked address and exports a 64-byte import key', () => {
  const seed = seedFrom(abandon);
  const w = deriveSolana(seed, 0);
  assert.equal(w.path, "m/44'/501'/0'/0'");
  assert.equal(w.address, sol0);
  assert.equal(base58.decode(w.privateKey).length, 64);
  assert.equal(base58.encode(base58.decode(w.privateKey).subarray(32)), sol0);
  assert.ok(isSolanaAddress(sol0));
  assert.equal(families.solana.normalize(sol0), sol0);
  for (const bad of [null, '1'.repeat(33), sol0.replace('H', '0')]) assert.equal(isSolanaAddress(bad), false);
  for (const family of Object.values(families)) {
    for (const index of [-1, 0.5, '0', 0x80000000]) assert.throws(() => family.derive(seed, index), RangeError);
  }
});

test('testnet uses coin type 1, distinct from both mainnet families', () => {
  const seed = seedFrom(abandon);
  for (const [base, derive, mainCoin, path] of [
    ['evm', deriveEvm, 60, "m/44'/1'/0'/0/0"],
    ['solana', deriveSolana, 501, "m/44'/1'/0'/0'"],
  ]) {
    const main = families[base],
      testnet = families[base + '-testnet'];
    assert.equal(main.base, base);
    assert.equal(testnet.base, base);
    assert.equal(main.coinType, mainCoin);
    assert.equal(testnet.coinType, 1);
    const key = testnet.derive(seed, 0);
    assert.deepEqual(key, derive(seed, 0, 1));
    assert.equal(key.path, path);
    assert.notEqual(key.address, main.derive(seed, 0).address);
    assert.notEqual(key.privateKey, main.derive(seed, 0).privateKey);
  }
});

test('requires explicit initialization and reclaims only a dead writer PID', async (t) => {
  const { dir, options } = await setup(t);
  const lock = options.file + '.lock';
  await assert.rejects(openVault(options), hasCode('missing'));
  assert.deepEqual(await readdir(dir), []);
  await writeFile(lock, 'not a pid');
  await assert.rejects(openVault({ ...options, create: true }), hasCode('locked'));
  const dead = spawnSync(process.execPath, ['-e', ''], { cwd: dir });
  assert.equal(dead.status, 0);
  await writeFile(lock, String(dead.pid));
  const v = await openVault({ ...options, create: true });
  assert.match(v.id, /^[0-9a-f]{32}$/);
  assert.equal(await readFile(lock, 'utf8'), String(process.pid));
  await assert.rejects(openVault(options), hasCode('locked'));
  // Closing drains the already accepted allocation but cannot admit a later one.
  const pending = v.allocate('evm-testnet');
  const closed = v.close();
  await assert.rejects(v.allocate('evm-testnet'), hasCode('locked'));
  assert.equal((await pending).index, 1);
  await closed;
  await v.close();
  const reopened = await openVault(options);
  assert.equal(reopened.id, v.id);
  assert.equal(reopened.highWater('evm-testnet'), 2);
  assert.equal(reopened.highWater('evm'), 1);
  await reopened.close();
  assert.equal((await readdir(dir)).includes('safe.safe.lol.txt.lock'), false);
});

test('a new vault uses production scrypt settings; rejects weak creation without writing', async (t) => {
  const { dir, options } = await setup(t);
  await assert.rejects(openVault({ ...options, passphrase: 'x'.repeat(11) }), hasCode('weak-passphrase'));
  await assert.rejects(openVault({ ...options, create: true, scryptN: 8192 }), RangeError);
  assert.deepEqual(await readdir(dir), []);
  const { file, passphrase } = options;
  const vault = await openVault({ file, passphrase, create: true });
  const lines = vault.fileBytes().toString().trimEnd().split('\n');
  assert.equal(lines[0], 'COINSWAP VAULT 1');
  assert.match(lines[1], /^kdf=scrypt;N=131072;r=8;p=1;salt=[\w-]{22}$/);
  assert.match(lines[2], /^cipher=aes-256-gcm;iv=[\w-]{16};tag=[\w-]{22}$/);
  assert.ok(lines.slice(3, -2).every((line) => /^[A-Za-z0-9+/]{76}$/.test(line)));
  assert.ok(lines.at(-2).length <= 76);
  assert.equal(lines.at(-1), 'sha256=' + sha(lines.slice(0, -1).join('\n') + '\n'));
  assert.equal(vault.fileBytes().includes(vault.reveal('mnemonic')), false);
  await vault.close();
});

test('round-trip preserves keys, metadata and the previous encrypted revision', async (t) => {
  const { options } = await setup(t);
  let time = 1700000000000;
  const v = await openVault({ ...options, create: true, now: () => time });
  const original = v.fileBytes(),
    mnemonic = v.reveal('mnemonic');
  assert.deepEqual(v.families().sort(), Object.keys(families).sort());
  assert.deepEqual(v.extended, []);
  assert.ok(validMnemonic(mnemonic));
  assert.equal(v.dataKey.length, 32);
  assert.ok(Buffer.isBuffer(v.dataKey));
  v.dataKey.fill(0);
  assert.notEqual(v.dataKey.toString('hex'), '00'.repeat(32));
  v.fileBytes().fill(0);
  assert.deepEqual(v.fileBytes(), original);
  const seed = seedFrom(mnemonic);
  for (const [name, adapter] of Object.entries(families)) {
    const { address, privateKey } = adapter.derive(seed, 0);
    assert.deepEqual(v.hot(name), { index: 0, address });
    assert.deepEqual(v.wallets(name), [{ index: 0, role: 'hot', address, orderId: null, createdAt: time }]);
    assert.equal(v.reveal({ family: name, index: 0 }), privateKey);
    assert.ok(v.signingKey(name, 0) instanceof Uint8Array);
    const raw = Buffer.from(v.signingKey(name, 0)).toString('hex');
    if (adapter.key === 'evm') assert.equal('0x' + raw, privateKey);
    else if (adapter.key === 'hex') assert.equal(raw, privateKey);
    else if (adapter.key === 'solana') assert.equal(base58.encode(v.signingKey(name, 0)), privateKey);
    else assert.equal(raw.length, 64); // WIF wraps the 32-byte key
  }
  time += 1000;
  const receipt = await v.allocate('solana', { orderId: 'one' });
  assert.deepEqual(receipt, { index: 1, address: deriveSolana(seed, 1).address });
  assert.deepEqual(v.wallets('solana')[1], { ...receipt, role: 'deposit', orderId: 'one', createdAt: time });
  assert.deepEqual(await readFile(options.file + '.bak'), original);
  assert.deepEqual(await readFile(options.file), v.fileBytes());
  assert.notEqual(
    v.fileBytes().toString().split(';iv=')[1].split(';')[0],
    original.toString().split(';iv=')[1].split(';')[0],
  );
  if (process.platform !== 'win32') {
    for (const file of [options.file, options.file + '.bak']) assert.equal((await stat(file)).mode & 0o777, 0o600);
  }
  const dataKey = v.dataKey;
  const snapshot = Object.fromEntries(v.families().map((name) => [name, v.wallets(name)]));
  await v.close();
  // Creation-only options do not affect the work factor read from disk.
  const reopened = await openVault({ ...options, scryptN: 2 });
  assert.equal(reopened.reveal('mnemonic'), mnemonic);
  assert.deepEqual(reopened.dataKey, dataKey);
  assert.equal(reopened.updatedAt, time);
  for (const [name, expected] of Object.entries(snapshot)) assert.deepEqual(reopened.wallets(name), expected);
  await reopened.close();
});

test('distinguishes wrong passphrase, unsupported version and file damage; never repairs on read', async (t) => {
  const { options } = await setup(t);
  const v = await openVault({ ...options, create: true });
  const text = v.fileBytes().toString();
  await v.close();
  await assert.rejects(
    openVault({ ...options, passphrase: randomBytes(24).toString('hex') }),
    hasCode('bad-passphrase'),
  );
  // A one-byte change to the *value* of the salt leaves the KDF descriptor syntactically valid.
  const altered = text.replace(/salt=(.)/, (_, ch) => 'salt=' + (ch === 'A' ? 'B' : 'A'));
  assert.notEqual(altered, text);
  for (const damaged of [
    altered,
    text.replace('r=8', 'r=9'),
    text.slice(0, -4),
    text.replace(/(\ntag=|;tag=)(.)/, (_, prefix, ch) => prefix + (ch === 'A' ? 'B' : 'A')),
  ]) {
    await writeFile(options.file, damaged);
    await assert.rejects(openVault(options), hasCode('corrupt'));
    assert.equal(await readFile(options.file, 'utf8'), damaged);
  }
  const prefix = altered.slice(0, altered.lastIndexOf('sha256='));
  await assert.rejects(
    decodeVault(Buffer.from(prefix + 'sha256=' + sha(prefix)), options.passphrase),
    hasCode('bad-passphrase'),
  );
  await assert.rejects(
    decodeVault(Buffer.from(text.replace('VAULT 1', 'VAULT 2')), options.passphrase),
    hasCode('unsupported-version'),
  );
});

test('20 concurrent allocations survive reopening with every key and order mapping', async (t) => {
  const { options } = await setup(t);
  const v = await openVault({ ...options, create: true });
  const deposits = await Promise.all(
    Array.from({ length: 20 }, (_, i) => v.allocate('evm', { orderId: `order-${i}` })),
  );
  assert.deepEqual(
    deposits.map((w) => w.index),
    Array.from({ length: 20 }, (_, i) => i + 1),
  );
  assert.equal(new Set(deposits.map((w) => w.address)).size, 20);
  await v.close();
  const reopened = await openVault(options);
  const wallets = reopened.wallets('evm');
  assert.equal(wallets.length, 21);
  assert.equal(reopened.highWater('evm'), 21);
  const seed = seedFrom(reopened.reveal('mnemonic'));
  for (const { index, address } of deposits) {
    assert.equal(wallets[index].orderId, `order-${index - 1}`);
    assert.equal(wallets[index].address, address);
    assert.equal(reopened.reveal({ family: 'evm', index }), deriveEvm(seed, index).privateKey);
  }
  await reopened.close();
});

test('a failed write leaves the current file, queue and next index intact', async (t) => {
  const { dir, options } = await setup(t);
  const v = await openVault({ ...options, create: true }),
    bytes = v.fileBytes();
  // Make replacing the backup impossible without changing filesystem permissions.
  await mkdir(options.file + '.bak');
  await assert.rejects(v.allocate('evm'));
  assert.deepEqual(await readFile(options.file), bytes);
  assert.deepEqual(v.fileBytes(), bytes);
  assert.equal(v.wallets('evm').length, 1);
  await rm(options.file + '.bak', { recursive: true });
  await assert.rejects(v.allocate('__proto__'), RangeError);
  assert.equal((await v.allocate('evm')).index, 1);
  await v.close();
  assert.deepEqual((await readdir(dir)).sort(), ['safe.safe.lol.txt', 'safe.safe.lol.txt.bak']);
});

test('preserves unknown authenticated families and fields while rejecting invalid v1 state', async (t) => {
  const { options } = await setup(t);
  const initial = await openVault({ ...options, create: true });
  const payload = await decodeVault(initial.fileBytes(), options.passphrase);
  await initial.close();
  payload.futureField = ['extension'];
  payload.families.futureChain = { opaque: true };
  payload.families.evm.extra = { retained: 1 };
  payload.families.evm.wallets[0].hint = 'retained';
  await writeFile(options.file, frame(payload, options.passphrase));
  const v = await openVault(options);
  await v.allocate('evm');
  const after = await decodeVault(v.fileBytes(), options.passphrase);
  await v.close();
  assert.deepEqual(after.futureField, payload.futureField);
  assert.deepEqual(after.families.futureChain, payload.families.futureChain);
  assert.deepEqual(after.families.evm.extra, payload.families.evm.extra);
  assert.deepEqual(after.families.evm.wallets[0], payload.families.evm.wallets[0]);
  payload.families.evm.nextIndex = 0;
  await assert.rejects(decodeVault(frame(payload, options.passphrase), options.passphrase), hasCode('corrupt'));
  payload.version = 2;
  await assert.rejects(
    decodeVault(frame(payload, options.passphrase), options.passphrase),
    hasCode('unsupported-version'),
  );
});

test('a vault from before a coin existed gains its wallets on open, keeps every old one and backs the old file up', async (t) => {
  const { options } = await setup(t);
  const initial = await openVault({ ...options, create: true });
  await initial.allocate('tron', { orderId: 'old' });
  const payload = await decodeVault(initial.fileBytes(), options.passphrase);
  await initial.close();
  const added = ['btc', 'ltc', 'doge', 'xrp', 'ada', 'xmr', 'sui', 'ton'];
  for (const name of added) delete payload.families[name];
  const old = frame(payload, options.passphrase);
  await writeFile(options.file, old);
  // Reading alone never changes the file.
  assert.deepEqual(Object.keys(await decodeVault(old, options.passphrase).then((p) => p.families)).sort(), [
    'evm',
    'evm-testnet',
    'solana',
    'solana-testnet',
    'tron',
  ]);
  const v = await openVault(options);
  assert.deepEqual(v.extended.sort(), added.sort());
  assert.deepEqual(await readFile(options.file + '.bak'), old);
  const seed = seedFrom(v.reveal('mnemonic'));
  for (const name of added)
    assert.deepEqual(v.hot(name), { index: 0, address: families[name].derive(seed, 0).address });
  assert.deepEqual(
    v.wallets('tron').map((w) => [w.index, w.orderId]),
    [
      [0, null],
      [1, 'old'],
    ],
  );
  assert.equal((await v.allocate('btc')).index, 1);
  await v.close();
  const again = await openVault(options);
  assert.deepEqual(again.extended, []);
  await again.close();
});

test('offline CLI prints pretty JSON only on success and never creates a missing file', async (t) => {
  const { dir, options } = await setup(t);
  const run = (passphrase, ...args) =>
    spawnSync(process.execPath, [decoder, ...args], {
      env: { ...process.env, VAULT_PASSPHRASE: passphrase },
      cwd: dir,
      encoding: 'utf8',
      timeout: 15000,
    });
  const failure = (result) => {
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /^[^\r\n]+\r?\n$/);
  };
  failure(run(options.passphrase));
  assert.deepEqual(await readdir(dir), []);
  const v = await openVault({ ...options, create: true });
  const result = run(options.passphrase);
  assert.equal(result.status, 0);
  assert.equal(result.stderr, '');
  assert.equal(JSON.parse(result.stdout).mnemonic, v.reveal('mnemonic'));
  assert.match(result.stdout, /^\{\n  "version": 1,/);
  const wrong = run(options.passphrase + 'x', options.file);
  failure(wrong);
  assert.equal(wrong.stderr.trim(), 'bad-passphrase');
  await v.close();
});
