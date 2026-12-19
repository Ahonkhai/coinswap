import assert from 'node:assert/strict';
import { test } from 'node:test';
import jsQR from 'jsqr';
import { dummyVerify, hashPassword, kdfQueued, passwordProblems, verifyPassword } from '../admin/auth/password.mjs';
import { hotp, newTotpSecret, otpauthUri, totpCode, verifyTotp } from '../admin/auth/totp.mjs';
import {
  normalizeRecovery,
  open,
  randomToken,
  recoveryCodes,
  safeEqual,
  seal,
  sha256Hex,
} from '../admin/auth/tokens.mjs';
import { qrMatrix, qrPath, qrSvg } from '../qr.js';

// Independently generated with libargon2, salt = ASCII "0123456789abcdef".
const phc = '$argon2id$v=19$m=65536,t=3,p=1$MDEyMzQ1Njc4OWFiY2RlZg$OfkMofyuw/3v1nAHdDy/WgQSg7k4uAmL5On6zPiYOKg';
const otherCosts = '$argon2id$v=19$m=1024,t=2,p=2$MDEyMzQ1Njc4OWFiY2RlZg$JN4o0mvIEScsX9RUSimtKitVajc6gJZetv0AuqcPjq0';

test('issues salted Argon2id v19 PHCs and verifies independently computed tags', async () => {
  const pw = '0123 untrimmed 🔑 ';
  const encoded = await hashPassword(pw);
  assert.match(encoded, /^\$argon2id\$v=19\$m=65536,t=3,p=1\$[A-Za-z0-9+/]{22}\$[A-Za-z0-9+/]{43}$/);
  assert.notEqual((await hashPassword(pw)).split('$')[4], encoded.split('$')[4]);
  assert.equal(await verifyPassword(pw, encoded), true);
  assert.equal(await verifyPassword(pw.trim(), encoded), false);
  assert.equal(await verifyPassword('PHC test phrase', phc), true);
  assert.equal(await verifyPassword('PHC test phrase', otherCosts), true);
  assert.equal(await dummyVerify(), false);
});

test('ten simultaneous verifications keep four active and return the right booleans', async () => {
  const expected = Array.from({ length: 10 }, (_, i) => i % 2 === 0);
  const pending = expected.map((good) => verifyPassword(good ? 'PHC test phrase' : 'wrong', otherCosts));
  assert.equal(kdfQueued(), 6);
  assert.deepEqual(await Promise.all(pending), expected);
  assert.equal(kdfQueued(), 0);
});

test('hash, verify and dummy share 64 waiting slots and reject overflow as busy', async () => {
  const pending = Array.from({ length: 66 }, () => verifyPassword('PHC test phrase', otherCosts));
  const hash = hashPassword('new passphrase'),
    dummy = dummyVerify();
  assert.equal(kdfQueued(), 64);
  await Promise.all(
    [verifyPassword('PHC test phrase', otherCosts), hashPassword('new passphrase'), dummyVerify()].map((job) =>
      assert.rejects(job, { name: 'Error', code: 'busy' }),
    ),
  );
  assert.deepEqual(await Promise.all(pending), Array(66).fill(true));
  assert.match(await hash, /^\$argon2id\$/);
  assert.equal(await dummy, false);
  assert.equal(kdfQueued(), 0);
});

test('fails closed on malformed or excessive-cost PHCs without throwing', async () => {
  for (const invalid of [
    null,
    1,
    {},
    '',
    phc + '$',
    phc + '=',
    phc.replace('id', 'i'),
    phc.replace('19', '16'),
    phc.replace('65536', '65537'),
    phc.replace('65536', '9999999999'),
    phc.replace('65536', '1'),
    phc.replace('t=3', 't=9'),
    phc.replace('p=1', 'p=0'),
    phc.replace('$MDE', '$MD_'),
    phc.replace('Zg$', 'Zh$'),
    phc.slice(0, -1),
    phc.slice(0, -1) + 'h',
  ]) {
    assert.equal(await verifyPassword('PHC test phrase', invalid), false);
  }
  assert.equal(await verifyPassword(null, phc), false);
});

test('checks password length in characters, username, common entries and repetition', () => {
  const user = 'Alice';
  for (const pw of [
    'abcdef12345',
    'ab'.repeat(64) + 'x',
    'my long aLiCe pass',
    'Password@123',
    'x'.repeat(12),
    '🔒'.repeat(12),
  ]) {
    assert.ok(passwordProblems(pw, user).length > 0, pw);
  }
  for (const pw of ['ab🔒'.repeat(4), 'ab'.repeat(64)]) assert.deepEqual(passwordProblems(pw, user), []);
});

const key = Buffer.from('12345678901234567890', 'ascii');
const secret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';

test('matches all ten RFC 4226 HOTP vectors', () => {
  const expected = '755224 287082 359152 969429 338314 254676 287922 162583 399871 520489'.split(' ');
  for (const [counter, value] of expected.entries()) {
    assert.equal(hotp(key, BigInt(counter)), value);
    assert.equal(totpCode(secret, counter), value);
  }
  for (const invalid of [-1n, 1n << 64n, 1.5, 2 ** 54]) assert.throws(() => hotp(key, invalid), RangeError);
});

test('matches all six RFC 6238 SHA1 vectors, including leading zeroes and late dates', () => {
  const vectors = [
    [59, '94287082'],
    [1111111109, '07081804'],
    [1111111111, '14050471'],
    [1234567890, '89005924'],
    [2000000000, '69279037'],
    [20000000000, '65353130'],
  ];
  for (const [seconds, code] of vectors) {
    const step = Math.floor(seconds / 30);
    assert.equal(hotp(key, step, 8), code);
    assert.equal(totpCode(secret, step), code.slice(-6));
    assert.deepEqual(verifyTotp(secret, code.slice(-6), seconds * 1000), { ok: true, step });
  }
});

test('accepts only unreplayed steps in the ±1 window; malformed inputs cannot authenticate', () => {
  const current = 1000,
    now = current * 30_000 + 29_999;
  for (let step = current - 2; step <= current + 2; step++) {
    const code = totpCode(secret, step);
    assert.deepEqual(
      verifyTotp(secret, code, now, step - 1),
      Math.abs(step - current) <= 1 ? { ok: true, step } : { ok: false },
    );
    assert.deepEqual(verifyTotp(secret, code, now, step), { ok: false });
    assert.deepEqual(verifyTotp(secret, code, now, step + 1), { ok: false });
  }
  for (const code of [123456, '', '12345', '1234567', '１２３４５６', null])
    assert.deepEqual(verifyTotp(secret, code, now), { ok: false });
  for (const invalid of ['', 'ABC0', 'A', 'AB', null])
    assert.deepEqual(verifyTotp(invalid, '123456', now), { ok: false });
});

test('enrollment uses a fresh 160-bit secret and URI-encodes labels and query values', () => {
  const s = newTotpSecret();
  assert.match(s, /^[A-Z2-7]{32}$/);
  assert.notEqual(s, newTotpSecret());
  assert.equal(totpCode(s, 123), totpCode(s.toLowerCase(), 123));
  assert.equal(
    otpauthUri({ issuer: 'A & B', account: 'a/b?#', secret: s }),
    `otpauth://totp/A%20%26%20B:a%2Fb%3F%23?secret=${s}&issuer=A%20%26%20B&algorithm=SHA1&digits=6&period=30`,
  );
  assert.equal(
    otpauthUri({ account: 'tester', secret: s }),
    `otpauth://totp/Coinswap:tester?secret=${s}&issuer=Coinswap&algorithm=SHA1&digits=6&period=30`,
  );
});

test('issues base64url tokens and hashes or compares exact bytes', () => {
  for (const bytes of [1, 16, 32]) {
    const token = randomToken(bytes);
    assert.match(token, /^[A-Za-z0-9_-]+$/);
    assert.equal(Buffer.from(token, 'base64url').length, bytes);
  }
  assert.equal(randomToken().length, 43);
  assert.notEqual(randomToken(), randomToken());
  const abc = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
  assert.equal(sha256Hex('abc'), abc);
  assert.equal(sha256Hex(Buffer.from('abc')), abc);
  assert.equal(safeEqual('clé', Buffer.from('clé')), true);
  for (const [a, b] of [
    ['a', 'aa'],
    ['a', 'b'],
    [null, null],
    [undefined, ''],
  ])
    assert.equal(safeEqual(a, b), false);
});

test('issues distinct, canonicalizable Crockford recovery codes', () => {
  const codes = recoveryCodes();
  assert.equal(codes.length, 10);
  assert.equal(new Set(codes).size, 10);
  assert.equal(recoveryCodes(2).length, 2);
  for (const code of codes) {
    assert.match(code, /^[0-9a-hjkmnp-tv-z]{4}(-[0-9a-hjkmnp-tv-z]{4}){2}$/);
    assert.equal(normalizeRecovery(code), code.replaceAll('-', ''));
    assert.equal(normalizeRecovery(' ' + code.toUpperCase() + '\n'), normalizeRecovery(code));
  }
  assert.equal(normalizeRecovery('OI-l0'), '0110');
});

test('seals with a fresh IV and authenticates every part before returning plaintext', () => {
  const k = Buffer.alloc(32, 42),
    text = 'sëcret 🔑\0';
  const box = seal(k, text);
  assert.match(box, /^v1\.[\w-]{16}\.[\w-]+\.[\w-]{22}$/);
  assert.equal(open(k, box), text);
  assert.notEqual(seal(k, text).split('.')[1], box.split('.')[1]);
  assert.equal(open(k, seal(k, '')), '');
  const parts = box.split('.');
  for (const i of [1, 2, 3]) {
    const tampered = [...parts],
      bytes = Buffer.from(parts[i], 'base64url');
    bytes[0] ^= 1;
    tampered[i] = bytes.toString('base64url');
    assert.throws(() => open(k, tampered.join('.')));
  }
  for (const malformed of [box.replace('v1', 'v2'), box + '=', box + '.x', box.slice(0, -2)])
    assert.throws(() => open(k, malformed));
  assert.throws(() => open(Buffer.alloc(32), box));
  assert.throws(() => seal(Buffer.alloc(31), text));
});

test('opens the AES-256-GCM all-zero one-block known answer', () => {
  const ct = Buffer.from('cea7403d4d606b6e074ec5d3baf39d18', 'hex');
  const tag = Buffer.from('d0d1c8a799996bf0265b98b5d48ab919', 'hex');
  const box = `v1.${Buffer.alloc(12).toString('base64url')}.${ct.toString('base64url')}.${tag.toString('base64url')}`;
  assert.equal(open(Buffer.alloc(32), box), '\0'.repeat(16));
});

function scan({ size, modules }) {
  assert.ok(modules instanceof Uint8Array);
  assert.equal(modules.length, size * size);
  const side = (size + 8) * 4,
    rgba = new Uint8ClampedArray(side * side * 4).fill(255);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const module = modules[y * size + x];
      assert.ok(module === 0 || module === 1);
      if (!module) continue;
      for (let dy = 0; dy < 4; dy++)
        for (let dx = 0; dx < 4; dx++) {
          const pos = (((y + 4) * 4 + dy) * side + (x + 4) * 4 + dx) * 4;
          rgba.fill(0, pos, pos + 3);
        }
    }
  }
  return jsQR(rgba, side, side, { inversionAttempts: 'dontInvert' });
}

test('jsQR decodes the enrollment URI and both addresses exactly', () => {
  const uri = otpauthUri({ account: 'tester', secret });
  assert.equal(uri.length, 120);
  for (const text of [
    uri,
    '0x9858EfFD232B4033E47d90003D41EC34EcaEda94',
    '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU',
    '密钥 🔑',
  ]) {
    assert.equal(scan(qrMatrix(text))?.data, text);
  }
});

test('fits the last byte of each version M, including mixed-length blocks and v10 count width', () => {
  const capacities = [14, 26, 42, 62, 84, 106, 122, 152, 180, 213];
  for (const [i, length] of capacities.entries()) {
    const text = 'abcdefghij'.repeat(22).slice(0, length);
    const matrix = qrMatrix(text);
    assert.equal(matrix.size, 21 + 4 * i);
    const decoded = scan(matrix);
    assert.equal(decoded?.version, i + 1);
    assert.equal(decoded.data, text);
    if (length < 213) assert.equal(qrMatrix(text + 'a').size, matrix.size + 4);
  }
  for (const text of ['X'.repeat(500), 'X'.repeat(214), 'é'.repeat(107)])
    assert.throws(() => qrMatrix(text), RangeError);
});

test('selects each of the eight masks on a reference byte-mode matrix', () => {
  // Hashes of python-qrcode matrices (all masks forced, then independently scored).
  // Mask order 0..7; the digest covers data, parity, both format copies and function modules.
  const vectors = [
    [20, '37d4c56dba9775a5d853b67b3d53376608e33453381d89d5c8c18f0a3038be3e'],
    [158, '14701d348ef8e7fab53f08d4366f917cb041d911e3fc753eb3974bdde5c650bb'],
    [0, '0587d3744ab8b05d5cf47e29bacdb346c9b9814f7f8686d208f4c97dfe32e44d'],
    [2, 'f069c598526f981ef7c36bdb9520679f3d8aaf061f99d0ce3aa2551f030603c1'],
    [3, 'f78e19ecbc09096d3d31e717a6bbe39887db432c87352db2adf7b337392eb109'],
    [140, 'f6991eb9a5afd0a2e0cd5f20f13c0650ad92c7e231a38b7249c6dbedc1ca5a37'],
    [4, 'd0241bac56315d228615511445f7756646a0d976c27e12d6b4ad5c542a12715c'],
    [49, '16ffd65c2c3d59bde7fed4140a31cf5f585a217e722e01eb10717c48c10e87b1'],
  ];
  for (const [n, digest] of vectors) assert.equal(sha256Hex(qrMatrix(`Mask test ${n}`).modules), digest);
});

test('emits one SVG subpath per horizontal dark run and offsets the quiet zone', () => {
  const matrix = { size: 3, modules: Uint8Array.of(1, 1, 0, 0, 1, 1, 1, 0, 1) };
  assert.equal(qrPath(matrix), 'M4 4h2v1h-2zM5 5h2v1h-2zM4 6h1v1h-1zM6 6h1v1h-1z');
  assert.equal(qrPath(matrix, 0), 'M0 0h2v1h-2zM1 1h2v1h-2zM0 2h1v1h-1zM2 2h1v1h-1z');
  const text = '<script>';
  assert.equal(
    qrSvg(text, 3),
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 27 27" shape-rendering="crispEdges"><path d="${qrPath(qrMatrix(text), 3)}"/></svg>`,
  );
  assert.throws(() => qrSvg(text, '4'), RangeError);
});
