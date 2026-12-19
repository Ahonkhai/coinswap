// [FBP] fbp-backend · authenticator enrollment and replay-aware TOTP verification.
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const stepMs = 30_000;

export function newTotpSecret() {
  // 160 random bits fill exactly 32 base32 symbols; no trailing bits or padding.
  let acc = 0,
    bits = 0,
    result = '';
  for (const byte of randomBytes(20)) {
    acc = (acc << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      result += alphabet[(acc >>> bits) & 31];
    }
  }
  return result;
}

function keyBytes(secret) {
  if (typeof secret !== 'string' || !/^[A-Za-z2-7]+$/.test(secret)) throw new TypeError('Invalid base32 secret');
  const bytes = Buffer.alloc(Math.floor((secret.length * 5) / 8));
  let acc = 0,
    bits = 0,
    pos = 0;
  for (const char of secret.toUpperCase()) {
    acc = (acc << 5) | alphabet.indexOf(char);
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes[pos++] = (acc >>> bits) & 255;
    }
  }
  if (bits >= 5 || (acc & ((1 << bits) - 1)) !== 0) throw new TypeError('Invalid base32 tail');
  return bytes;
}

export function hotp(keyBytes, counter, digits = 6) {
  if (typeof counter !== 'bigint' && !Number.isSafeInteger(counter))
    throw new RangeError('Expected an integer counter');
  if (!Number.isInteger(digits) || digits < 1 || digits > 10) throw new RangeError('Invalid digit count');
  const message = Buffer.alloc(8);
  message.writeBigUInt64BE(BigInt(counter));
  const mac = createHmac('sha1', keyBytes).update(message).digest();
  const truncated = mac.readUInt32BE(mac[mac.length - 1] & 15) & 0x7fffffff;
  return String(truncated % 10 ** digits).padStart(digits, '0');
}

export function totpCode(secret, step) {
  return hotp(keyBytes(secret), step);
}

export function verifyTotp(secret, code, now = Date.now(), lastStep = 0) {
  if (
    typeof code !== 'string' ||
    !/^\d{6}$/.test(code) ||
    !Number.isSafeInteger(now) ||
    now < 0 ||
    !Number.isSafeInteger(lastStep)
  )
    return { ok: false };
  let key;
  try {
    key = keyBytes(secret);
  } catch {
    return { ok: false };
  }
  const current = Math.floor(now / stepMs);
  const supplied = Buffer.from(code, 'ascii');
  let matched = -1;
  for (let step = Math.max(0, current - 1); step <= current + 1; step++) {
    if (timingSafeEqual(supplied, Buffer.from(hotp(key, step), 'ascii')) && step > lastStep) matched = step;
  }
  return matched === -1 ? { ok: false } : { ok: true, step: matched };
}

export function otpauthUri({ issuer = 'Coinswap', account, secret }) {
  const label = `${encodeURIComponent(issuer)}:${encodeURIComponent(account)}`;
  return `otpauth://totp/${label}?secret=${encodeURIComponent(secret)}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;
}
