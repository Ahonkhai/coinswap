// [FBP] fbp-backend · BIP-39 seeds and chain-specific HD wallet keys.
import { createHmac } from 'node:crypto';
import { ed25519 } from '@noble/curves/ed25519.js';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { blake2b } from '@noble/hashes/blake2.js';
import { ripemd160 } from '@noble/hashes/legacy.js';
import { keccak_256 } from '@noble/hashes/sha3.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { base58, base58xmr, base58xrp, bech32, createBase58check } from '@scure/base';
import { HDKey } from '@scure/bip32';
import { generateMnemonic, mnemonicToSeedSync, validateMnemonic } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english.js';
import { WalletContractV4 } from '@ton/ton';
import { tonAccount } from '../ton-address.js';

const base58check = createBase58check(sha256);

export const newMnemonic = () => generateMnemonic(wordlist, 256);
export const validMnemonic = (m) => typeof m === 'string' && validateMnemonic(m, wordlist);
export function seedFrom(mnemonic) {
  if (!validMnemonic(mnemonic)) throw new TypeError('Invalid mnemonic');
  return mnemonicToSeedSync(mnemonic);
}

function checkIndex(index) {
  if (!Number.isInteger(index) || index < 0 || index >= 0x80000000) throw new RangeError('Invalid derivation index');
}

export function checksumAddress(hex) {
  if (typeof hex !== 'string' || !/^(?:0x)?[a-fA-F0-9]{40}$/.test(hex)) throw new TypeError('Invalid EVM address');
  const lower = hex.replace(/^0x/, '').toLowerCase();
  const hash = Buffer.from(keccak_256(Buffer.from(lower, 'ascii'))).toString('hex');
  return '0x' + lower.replace(/[a-f]/g, (ch, i) => (parseInt(hash[i], 16) >= 8 ? ch.toUpperCase() : ch));
}

export function isEvmAddress(s) {
  if (typeof s !== 'string' || !/^0x[a-fA-F0-9]{40}$/.test(s)) return false;
  const hex = s.slice(2);
  return hex === hex.toLowerCase() || hex === hex.toUpperCase() || s === checksumAddress(hex);
}

function secpKey(seed, path) {
  const secret = HDKey.fromMasterSeed(seed).derive(path).privateKey;
  return { secret, pub: secp256k1.getPublicKey(secret, false).subarray(1) };
}

export function deriveEvm(seed, index, coinType = 60) {
  checkIndex(coinType);
  checkIndex(index);
  const path = `m/44'/${coinType}'/0'/0/${index}`;
  const { secret, pub } = secpKey(seed, path);
  const address = checksumAddress(Buffer.from(keccak_256(pub).subarray(-20)).toString('hex'));
  return { address, privateKey: '0x' + Buffer.from(secret).toString('hex'), path };
}

// TRON reuses the Ethereum key hash behind a 0x41 version byte; keys are bare hex, the format TronLink imports.
export function deriveTron(seed, index, coinType = 195) {
  checkIndex(coinType);
  checkIndex(index);
  const path = `m/44'/${coinType}'/0'/0/${index}`;
  const { secret, pub } = secpKey(seed, path);
  const address = base58check.encode(Uint8Array.from([0x41, ...keccak_256(pub).subarray(-20)]));
  return { address, privateKey: Buffer.from(secret).toString('hex'), path };
}

const hash160 = (bytes) => ripemd160(sha256(bytes));
// Legacy P2PKH address: one version byte plus the public key hash. WIF, each coin with its own version byte, is how
// its wallets import the key.
function deriveP2pkh(seed, index, coinType, version, wif) {
  checkIndex(coinType);
  checkIndex(index);
  const path = `m/44'/${coinType}'/0'/0/${index}`;
  const secret = HDKey.fromMasterSeed(seed).derive(path).privateKey;
  const hash = hash160(secp256k1.getPublicKey(secret, true));
  return {
    address: base58check.encode(Uint8Array.from([version, ...hash])),
    privateKey: base58check.encode(Uint8Array.from([wif, ...secret, 0x01])),
    path,
  };
}

export const deriveBtc = (seed, index, coinType = 0) => deriveP2pkh(seed, index, coinType, 0x00, 0x80);
export const deriveLtc = (seed, index, coinType = 2) => deriveP2pkh(seed, index, coinType, 0x30, 0xb0);
export const deriveDoge = (seed, index, coinType = 3) => deriveP2pkh(seed, index, coinType, 0x1e, 0x9e);

function utxoCheck(s, version, leading) {
  if (typeof s !== 'string' || !new RegExp(`^${leading}[1-9A-HJ-NP-Za-km-z]{25,34}$`).test(s)) return false;
  try {
    const bytes = base58check.decode(s);
    return bytes.length === 21 && bytes[0] === version;
  } catch {
    return false;
  }
}
export const isBtcAddress = (s) => utxoCheck(s, 0x00, '[1]');
export const isLtcAddress = (s) => utxoCheck(s, 0x30, '[LM]');
export const isDogeAddress = (s) => utxoCheck(s, 0x1e, '[DA9]');

// XRP accounts are a version byte and a key hash, base58-encoded in Ripple's own alphabet.
export function deriveXrp(seed, index, coinType = 144) {
  checkIndex(coinType);
  checkIndex(index);
  const path = `m/44'/${coinType}'/0'/0/${index}`;
  const secret = HDKey.fromMasterSeed(seed).derive(path).privateKey;
  const body = Uint8Array.from([0x00, ...hash160(secp256k1.getPublicKey(secret, true))]);
  const check = sha256(sha256(body)).subarray(0, 4);
  return {
    address: base58xrp.encode(Uint8Array.from([...body, ...check])),
    privateKey: Buffer.from(secret).toString('hex'),
    path,
  };
}
export function isXrpAddress(s) {
  if (typeof s !== 'string' || !/^r[1-9A-HJ-NP-Za-km-z]{24,34}$/.test(s)) return false;
  try {
    const bytes = base58xrp.decode(s);
    if (bytes.length !== 25 || bytes[0] !== 0x00) return false;
    const check = sha256(sha256(bytes.subarray(0, 21))).subarray(0, 4);
    return Buffer.from(check).equals(Buffer.from(bytes.subarray(21)));
  } catch {
    return false;
  }
}

// Cardano keys by SLIP-0010 ed25519, every level hardened, on the CIP-1852 account numbers. This is not the scheme
// Cardano wallets use for a recovery phrase, so the addresses are spent with their private key, not by importing
// the phrase. An enterprise address carries only the payment key, so it takes deposits without a stake key.
export function deriveAda(seed, index, coinType = 1815) {
  checkIndex(coinType);
  checkIndex(index);
  const { privateKey } = slip10Ed25519(seed, [1852, coinType, 0, 0, index]);
  const hash = blake2b(ed25519.getPublicKey(privateKey), { dkLen: 28 });
  const bytes = Uint8Array.from([0x61, ...hash]);
  return {
    address: bech32.encode('addr', bech32.toWords(bytes), 108),
    privateKey: Buffer.from(privateKey).toString('hex'),
    path: `m/1852'/${coinType}'/0'/0'/${index}'`,
  };
}
export function isAdaAddress(s) {
  if (typeof s !== 'string' || !/^addr1[qpzry9x8gf2tvdw0s3jn54khce6mua7l]{50,100}$/.test(s)) return false;
  try {
    const bytes = new Uint8Array(bech32.fromWords(bech32.decode(s, 108).words));
    return bytes.length === 29 && bytes[0] >> 4 === 0x6;
  } catch {
    return false;
  }
}

// Monero scalars and points are 32 bytes, little-endian. Hs() is Keccak reduced modulo the group order.
const XMR_ORDER = ed25519.Point.Fn.ORDER;
const leToBig = (bytes) => BigInt('0x' + Buffer.from(bytes).reverse().toString('hex'));
export const scalarBytes = (n) => Buffer.from(n.toString(16).padStart(64, '0'), 'hex').reverse();
export const hashToScalar = (...parts) => leToBig(keccak_256(Buffer.concat(parts))) % XMR_ORDER;
const moneroAddress = (prefix, spend, view) => {
  const body = Buffer.concat([Buffer.of(prefix), spend, view]);
  return base58xmr.encode(Buffer.concat([body, keccak_256(body).subarray(0, 4)]));
};
// The private view key every Monero wallet derives from its spend key: enough to see deposits, not to spend them.
export function moneroViewKey(spendHex) {
  if (typeof spendHex !== 'string' || !/^[0-9a-f]{64}$/.test(spendHex)) throw new TypeError('Invalid Monero key');
  return scalarBytes(hashToScalar(Buffer.from(spendHex, 'hex'))).toString('hex');
}
// One Monero wallet for the whole desk, its spend key taken from the BIP-44 path. Index 0 is the wallet's main
// address; deposit N is subaddress 0/N, which only that wallet's view key can recognise. The private key is the
// same for every index: it is the wallet's spend key.
export function deriveXmr(seed, index, coinType = 128) {
  checkIndex(coinType);
  checkIndex(index);
  const path = `m/44'/${coinType}'/0'/0/0`;
  const spend = hashToScalar(HDKey.fromMasterSeed(seed).derive(path).privateKey);
  const view = hashToScalar(scalarBytes(spend));
  const G = ed25519.Point.BASE;
  let spendPub = G.multiply(spend);
  let viewPub = G.multiply(view);
  if (index > 0) {
    const minor = Buffer.alloc(8);
    minor.writeUInt32LE(index, 4);
    spendPub = spendPub.add(G.multiply(hashToScalar(Buffer.from('SubAddr\0'), scalarBytes(view), minor)));
    viewPub = spendPub.multiply(view);
  }
  return {
    address: moneroAddress(index ? 42 : 18, spendPub.toBytes(), viewPub.toBytes()),
    privateKey: scalarBytes(spend).toString('hex'),
    path: `${path} (subaddress 0/${index})`,
  };
}
// The public spend key inside a standard address (18) or subaddress (42), or null.
export function moneroSpendKey(s) {
  if (typeof s !== 'string' || !/^[48][1-9A-HJ-NP-Za-km-z]{94}$/.test(s)) return null;
  try {
    const bytes = Buffer.from(base58xmr.decode(s));
    if (bytes.length !== 69 || ![18, 42].includes(bytes[0])) return null;
    if (!bytes.subarray(65).equals(Buffer.from(keccak_256(bytes.subarray(0, 65)).subarray(0, 4)))) return null;
    return bytes.subarray(1, 33).toString('hex');
  } catch {
    return null;
  }
}
export const isXmrAddress = (s) => moneroSpendKey(s) !== null;
export function isTronAddress(s) {
  if (typeof s !== 'string' || !/^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(s)) return false;
  try {
    const bytes = base58check.decode(s);
    return bytes.length === 21 && bytes[0] === 0x41;
  } catch {
    return false;
  }
}

// SLIP-0010 ed25519 only defines hardened children. Callers supply the unflagged indices.
export function slip10Ed25519(seed, indices) {
  if (!(seed instanceof Uint8Array) || seed.length < 16 || seed.length > 64) throw new TypeError('Invalid seed');
  let node = createHmac('sha512', 'ed25519 seed').update(seed).digest();
  const child = Buffer.alloc(37);
  for (const index of indices) {
    checkIndex(index);
    node.copy(child, 1, 0, 32);
    child.writeUInt32BE(index + 0x80000000, 33);
    node = createHmac('sha512', node.subarray(32)).update(child).digest();
  }
  return { privateKey: node.subarray(0, 32), chainCode: node.subarray(32) };
}

export function isSolanaAddress(s) {
  if (typeof s !== 'string' || s.length < 32 || s.length > 44) return false;
  try {
    return base58.decode(s).length === 32;
  } catch {
    return false;
  }
}

export function deriveSolana(seed, index, coinType = 501) {
  const { privateKey: secret } = slip10Ed25519(seed, [44, coinType, index, 0]);
  const pub = ed25519.getPublicKey(secret);
  return {
    address: base58.encode(pub),
    privateKey: base58.encode(Buffer.concat([secret, pub])),
    path: `m/44'/${coinType}'/${index}'/0'`,
  };
}

// A fresh owner address per order: jettons are not native TON payments and need no invoice comment.
export function deriveTon(seed, index, coinType = 607) {
  const { privateKey } = slip10Ed25519(seed, [44, coinType, index]);
  const wallet = WalletContractV4.create({ workchain: 0, publicKey: Buffer.from(ed25519.getPublicKey(privateKey)) });
  return {
    address: wallet.address.toString({ bounceable: false }),
    privateKey: privateKey.toString('hex'),
    path: `m/44'/${coinType}'/${index}'`,
  };
}
export function deriveSui(seed, index, coinType = 784) {
  const { privateKey } = slip10Ed25519(seed, [44, coinType, index, 0, 0]);
  const hash = blake2b(Uint8Array.from([0, ...ed25519.getPublicKey(privateKey)]), { dkLen: 32 });
  return {
    address: '0x' + Buffer.from(hash).toString('hex'),
    privateKey: privateKey.toString('hex'),
    path: `m/44'/${coinType}'/${index}'/0'/0'`,
  };
}

const TOKEN_PROGRAM = base58.decode('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA');
const ASSOCIATED_TOKEN_PROGRAM = base58.decode('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL');
function onCurve(bytes) {
  try {
    ed25519.Point.fromBytes(bytes, true);
    return true;
  } catch {
    return false;
  }
}
// The account that holds `mint` tokens for the wallet `owner`: where a transfer "to the wallet address" lands.
// A program-derived address is the first hash, counting the bump down from 255, that is not a curve point.
export function solanaTokenAccount(owner, mint) {
  const seeds = Buffer.concat([base58.decode(owner), TOKEN_PROGRAM, base58.decode(mint)]);
  for (let bump = 255; bump >= 0; bump--) {
    const hash = sha256(
      Buffer.concat([seeds, Buffer.of(bump), ASSOCIATED_TOKEN_PROGRAM, Buffer.from('ProgramDerivedAddress')]),
    );
    if (!onCurve(hash)) return base58.encode(hash);
  }
  throw new RangeError('No token account address');
}

// `key` is how the vault stores and validates the exported private key for that family.
function family(base, coinType, derive, isAddress, normalize, key) {
  return { base, coinType, key, derive: (seed, index) => derive(seed, index, coinType), isAddress, normalize };
}

const evm = (coinType) => family('evm', coinType, deriveEvm, isEvmAddress, (a) => a.toLowerCase(), 'evm');
const solana = (coinType) => family('solana', coinType, deriveSolana, isSolanaAddress, (a) => a, 'solana');
// `base` names the address encoding, so the vault and the watchers can group chains that share one.
const utxo = (base, coinType, derive, isAddress, key) => family(base, coinType, derive, isAddress, (a) => a, key);

export const families = {
  evm: evm(60),
  solana: solana(501),
  'evm-testnet': evm(1),
  'solana-testnet': solana(1),
  tron: family('tron', 195, deriveTron, isTronAddress, (a) => a, 'hex'),
  btc: utxo('btc', 0, deriveBtc, isBtcAddress, 'wif'),
  ltc: utxo('ltc', 2, deriveLtc, isLtcAddress, 'wif'),
  doge: utxo('doge', 3, deriveDoge, isDogeAddress, 'wif'),
  xrp: utxo('xrp', 144, deriveXrp, isXrpAddress, 'hex'),
  ada: utxo('ada', 1815, deriveAda, isAdaAddress, 'hex'),
  xmr: utxo('xmr', 128, deriveXmr, isXmrAddress, 'hex'),
  ton: family('ton', 607, deriveTon, tonAccount, tonAccount, 'hex'),
  sui: family(
    'sui',
    784,
    deriveSui,
    (a) => /^0x[\da-f]{64}$/.test(a),
    (a) => a.toLowerCase(),
    'hex',
  ),
};
