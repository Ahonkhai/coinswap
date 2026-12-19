// [FBP] fbp-backend · authenticated vault format and serialized wallet allocation.
import { execFile } from 'node:child_process';
import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID, scrypt } from 'node:crypto';
import { closeSync, openSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { open, readFile, rename, rm } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { sha256 } from '@noble/hashes/sha2.js';
import { base58, createBase58check } from '@scure/base';
import { families, newMnemonic, seedFrom, validMnemonic } from '../chains/keys.mjs';
import { log } from './log.mjs';

const magic = 'COINSWAP VAULT 1';
const cipherName = 'aes-256-gcm';
const defaultN = 131072;
const kdf = promisify(scrypt);
const runFile = promisify(execFile);
const b64url = (bytes) => bytes.toString('base64url');
const record = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const unsigned = (v) => Number.isSafeInteger(v) && v >= 0;
const base58check = createBase58check(sha256);

export class VaultError extends Error {
  constructor(code) {
    super(code);
    this.name = 'VaultError';
    this.code = code;
  }
}

function requireValid(ok) {
  if (!ok) throw new VaultError('corrupt');
}

function checkPassphrase(passphrase) {
  if (typeof passphrase !== 'string' || Array.from(passphrase).length < 12) throw new VaultError('weak-passphrase');
}

function validN(n) {
  // Larger powers of two exceed the 256 MiB memory budget (r=8).
  return Number.isInteger(n) && n >= 16384 && n <= defaultN && (n & (n - 1)) === 0;
}

function fromBase64url(text, length) {
  requireValid(typeof text === 'string');
  const bytes = Buffer.from(text, 'base64url');
  requireValid(bytes.length === length && b64url(bytes) === text);
  return bytes;
}

const checksum = (bytes) => createHash('sha256').update(bytes).digest('hex');

function parseEnvelope(bytes) {
  const textFile = bytes.toString('latin1');
  const [first, second, third, ...body] = textFile.split('\n');
  if (/^COINSWAP VAULT [1-9]\d*$/.test(first) && first !== magic) throw new VaultError('unsupported-version');
  requireValid(first === magic);
  const params = /^kdf=scrypt;N=([1-9]\d*);r=8;p=1;salt=([\w-]{22})$/.exec(second);
  const aes = /^cipher=aes-256-gcm;iv=([\w-]{16});tag=([\w-]{22})$/.exec(third);
  requireValid(params && aes && validN(Number(params[1])));
  if (body.at(-1) === '') body.pop();
  const trailer = body.pop();
  requireValid(/^sha256=[a-f0-9]{64}$/.test(trailer));
  // The public checksum diagnoses damaged copies; only GCM authenticates their contents.
  const signedLength = textFile.lastIndexOf('\nsha256=') + 1;
  requireValid(trailer === 'sha256=' + checksum(bytes.subarray(0, signedLength)));
  requireValid(body.length && body.slice(0, -1).every((line) => line.length === 76));
  requireValid(body.at(-1).length > 0 && body.at(-1).length <= 76);
  const text = body.join('');
  const ciphertext = Buffer.from(text, 'base64');
  requireValid(text === ciphertext.toString('base64'));
  return {
    aad: `${first}\n${second}`,
    n: Number(params[1]),
    salt: fromBase64url(params[2], 16),
    iv: fromBase64url(aes[1], 12),
    tag: fromBase64url(aes[2], 16),
    ciphertext,
  };
}

function deriveKey(passphrase, salt, N) {
  return kdf(passphrase, salt, 32, { N, r: 8, p: 1, maxmem: 256 * 1024 * 1024 });
}

function encrypt(payload, key, aad) {
  const iv = randomBytes(12);
  const cipher = createCipheriv(cipherName, key, iv);
  cipher.setAAD(Buffer.from(aad));
  const bytes = Buffer.concat([cipher.update(JSON.stringify(payload), 'utf8'), cipher.final()]);
  const body = bytes
    .toString('base64')
    .match(/.{1,76}/g)
    .join('\n');
  const framed = Buffer.from(
    `${aad}\ncipher=${cipherName};iv=${b64url(iv)};tag=${b64url(cipher.getAuthTag())}\n${body}\n`,
  );
  return Buffer.concat([framed, Buffer.from(`sha256=${checksum(framed)}\n`)]);
}

function keyBytes(family, privateKey) {
  const format = families[family].key;
  if (format === 'evm') {
    requireValid(typeof privateKey === 'string' && /^0x[0-9a-f]{64}$/.test(privateKey));
    return Buffer.from(privateKey.slice(2), 'hex');
  }
  if (format === 'hex') {
    requireValid(typeof privateKey === 'string' && /^[0-9a-f]{64}$/.test(privateKey));
    return Buffer.from(privateKey, 'hex');
  }
  let bytes;
  try {
    bytes = format === 'wif' ? base58check.decode(privateKey) : base58.decode(privateKey);
  } catch {
    throw new VaultError('corrupt');
  }
  if (format === 'wif') {
    // Version byte, 32-byte key, compressed-key marker. The version differs per coin.
    requireValid(bytes.length === 34 && bytes[33] === 0x01);
    return bytes.subarray(1, 33);
  }
  requireValid(bytes.length === 64);
  return bytes;
}

function validatePayload(payload) {
  requireValid(record(payload) && unsigned(payload.version));
  if (payload.version > 1) throw new VaultError('unsupported-version');
  requireValid(payload.version === 1 && unsigned(payload.createdAt) && validMnemonic(payload.mnemonic));
  requireValid(typeof payload.id === 'string' && /^[0-9a-f]{32}$/.test(payload.id));
  fromBase64url(payload.dataKey, 32);
  requireValid(record(payload.families));
  // A vault written before a family existed lacks it: openVault adds the missing ones, a read leaves them out.
  for (const [family, adapter] of Object.entries(families)) {
    if (!Object.hasOwn(payload.families, family)) continue;
    const entry = payload.families[family];
    requireValid(
      record(entry) && Array.isArray(entry.wallets) && unsigned(entry.nextIndex) && entry.nextIndex <= 0x80000000,
    );
    const indexes = new Set();
    for (const w of entry.wallets) {
      requireValid(record(w) && unsigned(w.index) && w.index < entry.nextIndex && !indexes.has(w.index));
      requireValid(
        w.role === (w.index === 0 ? 'hot' : 'deposit') && (w.orderId === null || typeof w.orderId === 'string'),
      );
      requireValid(adapter.isAddress(w.address) && typeof w.path === 'string' && unsigned(w.createdAt));
      keyBytes(family, w.privateKey);
      indexes.add(w.index);
    }
    requireValid(indexes.has(0));
  }
}

async function unlock(bytes, passphrase) {
  checkPassphrase(passphrase);
  const { aad, n, salt, iv, tag, ciphertext } = parseEnvelope(bytes);
  const key = await deriveKey(passphrase, salt, n);
  const cipher = createDecipheriv(cipherName, key, iv);
  cipher.setAAD(Buffer.from(aad));
  cipher.setAuthTag(tag);
  let plaintext;
  try {
    plaintext = Buffer.concat([cipher.update(ciphertext), cipher.final()]);
  } catch {
    // A well-formed envelope has no independent password verifier. Never release unauthenticated bytes.
    throw new VaultError('bad-passphrase');
  }
  let payload;
  try {
    payload = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(plaintext));
  } catch {
    throw new VaultError('corrupt');
  } finally {
    plaintext.fill(0);
  }
  validatePayload(payload);
  return { payload, key, aad };
}

// Read-only recovery: unlike openVault this cannot create, back up, or modify a file.
export async function decodeVault(bytes, passphrase) {
  return (await unlock(bytes, passphrase)).payload;
}

async function restrictWindows(file) {
  try {
    await runFile(
      join(process.env.SystemRoot, 'System32', 'icacls.exe'),
      [file, '/inheritance:r', '/grant:r', `${process.env.USERNAME}:F`],
      { windowsHide: true, timeout: 10000 },
    );
  } catch {
    log('vault-acl-failed', 'warn');
  }
}

async function replaceByRename(tmp, file) {
  for (let retry = 0; ; retry++) {
    try {
      await rename(tmp, file);
      return;
    } catch (error) {
      if (process.platform !== 'win32' || !['EPERM', 'EBUSY'].includes(error.code) || retry === 5) throw error;
      // Scanner/share violations can temporarily block replacement. Never unlink the original.
      await delay(Math.min((retry + 1) * 50, 200));
    }
  }
}

async function replaceFile(file, bytes) {
  const tmp = join(dirname(file), `.vault-${randomUUID()}.tmp`);
  const handle = await open(tmp, 'wx', 0o600);
  try {
    try {
      if (process.platform === 'win32') await restrictWindows(tmp);
      else await handle.chmod(0o600);
      await handle.writeFile(bytes);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await replaceByRename(tmp, file);
  } finally {
    await rm(tmp, { force: true });
  }
}

const hotWallet = (adapter, seed, createdAt) => ({
  index: 0,
  role: 'hot',
  ...adapter.derive(seed, 0),
  orderId: null,
  createdAt,
});
// Every family this build knows and `current` lacks, each starting with its hot wallet.
function missingFamilies(current, seed, createdAt) {
  return Object.fromEntries(
    Object.entries(families)
      .filter(([family]) => !Object.hasOwn(current, family))
      .map(([family, adapter]) => [family, { nextIndex: 1, wallets: [hotWallet(adapter, seed, createdAt)] }]),
  );
}

function makePayload(now) {
  const mnemonic = newMnemonic();
  const seed = seedFrom(mnemonic);
  const createdAt = now();
  const payload = {
    version: 1,
    id: randomBytes(16).toString('hex'),
    createdAt,
    mnemonic,
    dataKey: b64url(randomBytes(32)),
    families: missingFamilies({}, seed, createdAt),
  };
  return { seed, payload };
}

function lockOwner(path) {
  try {
    return readFileSync(path, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

function claim(path) {
  let fd;
  try {
    fd = openSync(path, 'wx', 0o600);
  } catch (error) {
    if (error.code === 'EEXIST') return false;
    throw error;
  }
  try {
    writeFileSync(fd, String(process.pid));
  } catch (error) {
    unlinkSync(path);
    throw error;
  } finally {
    closeSync(fd);
  }
  return true;
}

function acquireLock(file) {
  const path = file + '.lock';
  while (!claim(path)) {
    const owner = lockOwner(path);
    if (owner === null) continue; // Released between exclusive open and read.
    if (!/^[1-9]\d{0,9}$/.test(owner)) throw new VaultError('locked');
    try {
      process.kill(Number(owner), 0);
      throw new VaultError('locked');
    } catch (error) {
      if (error.code !== 'ESRCH') throw new VaultError('locked');
    }
    // Two processes may observe the same dead PID. Serialize its removal, then recheck:
    // neither reaper may unlink the live lock that the other process just acquired.
    const guard = `${path}.recover-${owner}`;
    if (!claim(guard)) throw new VaultError('locked');
    try {
      if (lockOwner(path) === owner) unlinkSync(path);
    } finally {
      unlinkSync(guard);
    }
  }
  return () => unlinkSync(path);
}

export async function openVault({
  file = join(process.cwd(), 'safe.safe.lol.txt'),
  passphrase,
  create = false,
  provisionGram = false,
  now = Date.now,
  scryptN = defaultN,
}) {
  checkPassphrase(passphrase);
  file = resolve(file);
  const release = acquireLock(file);
  try {
    return await loadVault({ file, passphrase, now, scryptN, create, provisionGram }, release);
  } catch (error) {
    release();
    throw error;
  }
}

async function loadVault({ file, passphrase, now, scryptN, create, provisionGram }, release) {
  let bytes;
  try {
    bytes = await readFile(file);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    if (create !== true) throw new VaultError('missing');
  }
  let key, aad, payload, seed;
  let extended = [];
  if (bytes) {
    ({ payload, key, aad } = await unlock(bytes, passphrase));
    seed = seedFrom(payload.mnemonic);
    // Same seed, new chains: the earlier file is kept as the backup before the extended one replaces it.
    const added = missingFamilies(payload.families, seed, now());
    extended = Object.keys(added);
    if (Object.keys(added).length) {
      const next = { ...payload, families: { ...payload.families, ...added } };
      const nextBytes = encrypt(next, key, aad);
      await replaceFile(file + '.bak', bytes);
      await replaceFile(file, nextBytes);
      payload = next;
      bytes = nextBytes;
    }
  } else {
    if (!validN(scryptN)) throw new RangeError('Invalid scrypt work factor');
    const salt = randomBytes(16);
    aad = `${magic}\nkdf=scrypt;N=${scryptN};r=8;p=1;salt=${b64url(salt)}`;
    key = await deriveKey(passphrase, salt, scryptN);
    ({ seed, payload } = makePayload(now));
    bytes = encrypt(payload, key, aad);
    await replaceFile(file, bytes);
  }
  if (provisionGram && !Object.hasOwn(payload, 'gram')) {
    const { newGramWallet } = await import('../chains/gram.mjs');
    const next = { ...payload, gram: await newGramWallet() };
    const encrypted = encrypt(next, key, aad);
    await replaceFile(file + '.bak', bytes);
    await replaceFile(file, encrypted);
    payload = next;
    bytes = encrypted;
  }

  let updatedAt = payload.createdAt;
  for (const name of Object.keys(families)) {
    for (const w of payload.families[name].wallets) updatedAt = Math.max(updatedAt, w.createdAt);
  }
  let queue = Promise.resolve();
  function group(family) {
    if (typeof family !== 'string' || !Object.hasOwn(families, family)) throw new RangeError('Unknown family');
    return payload.families[family];
  }
  function wallet(family, index) {
    const found = group(family).wallets.find((w) => w.index === index);
    if (!found) throw new RangeError('Unknown wallet');
    return found;
  }
  let pending = 0;
  let closing;
  function settled() {
    pending--;
  }
  function finish() {
    key.fill(0);
    seed.fill(0);
    release();
  }
  return {
    get id() {
      return payload.id;
    },
    // Key families this open added to an older vault file.
    extended,
    async openGram() {
      const { openGramWallet } = await import('../chains/gram.mjs');
      return openGramWallet(payload.gram);
    },
    highWater(family) {
      return group(family).nextIndex;
    },
    close() {
      closing ??= pending ? queue.then(finish) : Promise.resolve(finish());
      return closing;
    },
    hot(family) {
      return { address: wallet(family, 0).address, index: 0 };
    },
    allocate(family, { orderId = null } = {}) {
      if (closing) return Promise.reject(new VaultError('locked'));
      pending++;
      const task = queue.then(async () => {
        const entry = group(family);
        if (orderId !== null && typeof orderId !== 'string') throw new TypeError('Invalid order id');
        const index = entry.nextIndex;
        const createdAt = now();
        const w = { index, role: 'deposit', ...families[family].derive(seed, index), orderId, createdAt };
        // Stage the entire revision, including unknown fields. Publish only after the rename succeeds.
        const next = {
          ...payload,
          families: {
            ...payload.families,
            [family]: { ...entry, nextIndex: index + 1, wallets: [...entry.wallets, w] },
          },
        };
        const nextBytes = encrypt(next, key, aad);
        await replaceFile(file + '.bak', bytes);
        await replaceFile(file, nextBytes);
        payload = next;
        bytes = nextBytes;
        updatedAt = Math.max(updatedAt, createdAt);
        return { index, address: w.address };
      });
      // A rejected write must not poison the queue or consume a derivation index.
      queue = task.then(settled, settled);
      return task;
    },
    wallets(family) {
      return group(family).wallets.map(({ index, role, address, orderId, createdAt }) => ({
        index,
        role,
        address,
        orderId,
        createdAt,
      }));
    },
    families: () => Object.keys(families),
    reveal(target) {
      return target === 'mnemonic' ? payload.mnemonic : wallet(target.family, target.index).privateKey;
    },
    signingKey(family, index) {
      return keyBytes(family, wallet(family, index).privateKey);
    },
    fileBytes: () => Buffer.from(bytes),
    get dataKey() {
      return Buffer.from(payload.dataKey, 'base64url');
    },
    get updatedAt() {
      return updatedAt;
    },
  };
}
