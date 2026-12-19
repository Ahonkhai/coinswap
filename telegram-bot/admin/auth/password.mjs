// [FBP] fbp-backend · admin password policy and bounded Argon2id verification.
import { argon2, randomBytes, timingSafeEqual } from 'node:crypto';

const profile = { memory: 65536, passes: 3, parallelism: 1 };
const phcPattern = /^\$argon2id\$v=19\$m=([1-9]\d{0,4}),t=([1-9]),p=([1-9])\$([A-Za-z0-9+/]{22})\$([A-Za-z0-9+/]{43})$/;
const base64 = (bytes) => bytes.toString('base64').replace(/=+$/, '');

// First 100 distinct case-folded entries from SecLists' 2023-200_most_used_passwords.txt.
const common = new Set(
  `123456 admin 12345678 123456789 1234 12345 password 123 aa123456 1234567890 unknown 1234567 123123 111111
12345678910 000000 admin123 ******** user 1111 p@ssw0rd root 654321 qwerty pass@123 ****** 112233 102030
ubnt abc123 aa@123456 abcd1234 1q2w3e4r 123321 err qwertyuiop 87654321 987654321 eliska81 123123123
11223344 demo 12341234 qwerty123 admin@123 1q2w3e4r5t 11111111 pass demo@123 ********** azerty
admintelecom 123meklozed 666666 121212 1234qwer 1qaz2wsx ************* 123456789a aa112233 asdfghjkl
password1 888888 admin1 test aa123456@ asd123 qwer1234 123qwe 202020 asdf1234 abcd@1234 banned 12344321
1122334455 guest 88888888 secret 1122 admin1234 administrator password@123 q1w2e3r4 10203040 a123456
12345678a 555555 zxcvbnm welcome abcd@123 welcome@123 minecraft 101010 pass@1234 123654 123456a india@123
ar123455 159357 qwe123`.split(/\s+/),
);

export function passwordProblems(pw, username) {
  const lengthProblem = 'Use 12 to 128 characters.';
  if (typeof pw !== 'string') return [lengthProblem];
  const problems = [];
  const chars = Array.from(pw);
  if (chars.length < 12 || chars.length > 128) problems.push(lengthProblem);
  const folded = pw.toLowerCase();
  if (username && folded.includes(username.toLowerCase())) problems.push('Leave your username out of the password.');
  if (common.has(folded)) problems.push('Choose a less common password.');
  if (chars.length && chars.every((char) => char === chars[0])) problems.push('Use more than one distinct character.');
  return problems;
}

const waiters = [];
let active = 0;

export function kdfQueued() {
  return waiters.length;
}

async function derive(message, nonce, costs) {
  if (active < 4) active++;
  else {
    if (waiters.length >= 64) throw Object.assign(new Error('Password service is busy'), { code: 'busy' });
    await new Promise((resolve) => waiters.push(resolve));
  }
  try {
    return await new Promise((resolve, reject) => {
      argon2('argon2id', { message, nonce, tagLength: 32, ...costs }, (err, tag) => (err ? reject(err) : resolve(tag)));
    });
  } finally {
    // Transfer this slot directly to the oldest waiter: a new arrival cannot take it.
    const next = waiters.shift();
    if (next) next();
    else active--;
  }
}

function encode(salt, tag) {
  const { memory, passes, parallelism } = profile;
  return `$argon2id$v=19$m=${memory},t=${passes},p=${parallelism}$${base64(salt)}$${base64(tag)}`;
}

export async function hashPassword(pw) {
  if (typeof pw !== 'string') throw new TypeError('Expected a password string');
  const salt = randomBytes(16);
  return encode(salt, await derive(pw, salt, profile));
}

export async function verifyPassword(pw, phc) {
  if (typeof pw !== 'string' || typeof phc !== 'string') return false;
  const parts = phcPattern.exec(phc);
  if (!parts) return false;
  const [, m, t, p, s, h] = parts;
  const memory = Number(m),
    passes = Number(t),
    parallelism = Number(p);
  // A corrupt record must not turn a login into an unbounded KDF job.
  if (memory > profile.memory || passes > profile.passes || parallelism > 4 || memory < 8 * parallelism) return false;
  const salt = Buffer.from(s, 'base64'),
    tag = Buffer.from(h, 'base64');
  if (base64(salt) !== s || base64(tag) !== h) return false;
  try {
    return timingSafeEqual(tag, await derive(pw, salt, { memory, passes, parallelism }));
  } catch (err) {
    if (err.code === 'busy') throw err;
    return false;
  }
}

// No usable password; exercise the identical parser, KDF and comparison for unknown users.
const dummyPhc = encode(randomBytes(16), randomBytes(32));
export async function dummyVerify() {
  await verifyPassword('unknown user', dummyPhc);
  return false;
}
