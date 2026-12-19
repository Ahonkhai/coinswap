// [FBP] fbp-backend · opaque tokens, recovery codes and authenticated secret storage.
import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from 'node:crypto';

export function randomToken(bytes = 32) {
  if (!Number.isSafeInteger(bytes) || bytes < 1) throw new RangeError('Expected a positive byte count');
  return randomBytes(bytes).toString('base64url');
}

export function sha256Hex(value) {
  return createHash('sha256').update(value).digest('hex');
}

export function safeEqual(a, b) {
  if (typeof a === 'string') a = Buffer.from(a);
  if (typeof b === 'string') b = Buffer.from(b);
  return a instanceof Uint8Array && b instanceof Uint8Array && a.length === b.length && timingSafeEqual(a, b);
}

const crockford = '0123456789abcdefghjkmnpqrstvwxyz';

export function recoveryCodes(n = 10) {
  if (!Number.isSafeInteger(n) || n < 0) throw new RangeError('Expected a nonnegative code count');
  const codes = new Set();
  while (codes.size < n) {
    let code = '';
    for (const byte of randomBytes(12)) code += crockford[byte & 31];
    codes.add(`${code.slice(0, 4)}-${code.slice(4, 8)}-${code.slice(8)}`);
  }
  return [...codes];
}

export function normalizeRecovery(input) {
  return input.toLowerCase().replace(/[\s-]/g, '').replace(/o/g, '0').replace(/[il]/g, '1');
}

function checkKey(key) {
  if (!Buffer.isBuffer(key) || key.length !== 32) throw new TypeError('Expected a 32-byte key');
}

export function seal(key32, plaintext) {
  checkKey(key32);
  if (typeof plaintext !== 'string') throw new TypeError('Expected plaintext string');
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key32, iv, { authTagLength: 16 });
  const ct = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return `v1.${iv.toString('base64url')}.${ct.toString('base64url')}.${cipher.getAuthTag().toString('base64url')}`;
}

function decode(part) {
  // The Buffer decoder alone accepts padding, junk and nonzero unused bits.
  const bytes = Buffer.from(part, 'base64url');
  if (bytes.toString('base64url') !== part) throw new Error('Malformed sealed value');
  return bytes;
}

export function open(key32, sealed) {
  checkKey(key32);
  const parts = sealed.split('.');
  if (parts.length !== 4 || parts[0] !== 'v1' || parts[1].length !== 16 || parts[3].length !== 22)
    throw new Error('Malformed sealed value');
  const [, iv, ct, tag] = parts;
  const decipher = createDecipheriv('aes-256-gcm', key32, decode(iv), { authTagLength: 16 });
  decipher.setAuthTag(decode(tag));
  return Buffer.concat([decipher.update(decode(ct)), decipher.final()]).toString('utf8');
}
