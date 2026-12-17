// Monero keys and addresses, computed locally.
//
// Keys come from the same BIP-39 seed as every other chain, exactly the way
// Ledger's Monero app does it, so the same words open this wallet on a Ledger:
//   k = secp256k1 private key at m/44'/128'/0'/0/0
//   private spend key b = keccak256(k) mod l,   private view key a = keccak256(b) mod l
// Each order gets its own subaddress (account 0, index i+1) of that one wallet.
import { ed25519 } from '@noble/curves/ed25519.js';
import { keccak_256 } from '@noble/hashes/sha3.js';
import { BIP32Factory } from 'bip32';
import * as ecc from 'tiny-secp256k1';

const bip32 = BIP32Factory(ecc);
const Point = ed25519.Point;
const L = ed25519.Point.Fn.ORDER; // 2^252 + 27742317777372353535851937790883648493

export type MoneroNet = 'mainnet' | 'stagenet' | 'testnet';
/** Address prefixes (network bytes) per network. */
export const NET_BYTES: Record<MoneroNet, { standard: number; integrated: number; subaddress: number }> = {
  mainnet: { standard: 18, integrated: 19, subaddress: 42 },
  stagenet: { standard: 24, integrated: 25, subaddress: 36 },
  testnet: { standard: 53, integrated: 54, subaddress: 63 },
};

// ---------- Monero's base58 (8-byte blocks → 11 characters) ----------

const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const ENCODED_SIZES = [0, 2, 3, 5, 6, 7, 9, 10, 11];

export function base58Encode(data: Uint8Array): string {
  let out = '';
  for (let i = 0; i < data.length; i += 8) {
    const block = data.subarray(i, i + 8);
    let n = block.reduce((acc, b) => (acc << 8n) | BigInt(b), 0n);
    let s = '';
    for (let j = 0; j < ENCODED_SIZES[block.length]; j++) {
      s = ALPHABET[Number(n % 58n)] + s;
      n /= 58n;
    }
    out += s;
  }
  return out;
}

export function base58Decode(s: string): Uint8Array | null {
  const out: number[] = [];
  for (let i = 0; i < s.length; i += 11) {
    const chunk = s.slice(i, i + 11);
    const size = ENCODED_SIZES.indexOf(chunk.length);
    if (size < 1) return null;
    let n = 0n;
    for (const c of chunk) {
      const d = ALPHABET.indexOf(c);
      if (d < 0) return null;
      n = n * 58n + BigInt(d);
    }
    if (n >= 1n << BigInt(8 * size)) return null; // overflow: not a canonical encoding
    for (let j = size - 1; j >= 0; j--) out.push(Number((n >> BigInt(8 * j)) & 0xffn));
  }
  return Uint8Array.from(out);
}

// ---------- scalars and points ----------

const le = (b: Uint8Array) => b.reduceRight((acc, x) => (acc << 8n) | BigInt(x), 0n);
const toLe32 = (n: bigint) => Uint8Array.from({ length: 32 }, (_, i) => Number((n >> BigInt(8 * i)) & 0xffn));
/** Monero's hash_to_scalar: keccak256, read little-endian, reduced mod l. */
const hashToScalar = (data: Uint8Array) => le(keccak_256(data)) % L;
const concat = (...parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
  let o = 0;
  for (const p of parts) (out.set(p, o), (o += p.length));
  return out;
};
const u32le = (n: number) => Uint8Array.from([n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff]);

export interface MoneroKeys {
  spendSecret: Uint8Array;
  viewSecret: Uint8Array;
  spendPublic: Uint8Array;
  viewPublic: Uint8Array;
}

/** Ledger-compatible keys from a BIP-39 seed (64 bytes). */
export function moneroKeysFromSeed(seed: Uint8Array, account = 0): MoneroKeys {
  const k = bip32.fromSeed(Buffer.from(seed)).derivePath(`m/44'/128'/${account}'/0/0`).privateKey!;
  return moneroKeysFromSpendKey(toLe32(hashToScalar(k)));
}

/** Full key set from a private spend key (the view key is derived from it, as in every Monero wallet). */
export function moneroKeysFromSpendKey(spendSecret: Uint8Array): MoneroKeys {
  const b = le(spendSecret) % L;
  const a = hashToScalar(toLe32(b));
  return {
    spendSecret: toLe32(b),
    viewSecret: toLe32(a),
    spendPublic: Point.BASE.multiply(b).toBytes(),
    viewPublic: Point.BASE.multiply(a).toBytes(),
  };
}

function encode(netByte: number, spend: Uint8Array, view: Uint8Array, paymentId?: Uint8Array) {
  const body = concat(Uint8Array.of(netByte), spend, view, paymentId ?? new Uint8Array());
  return base58Encode(concat(body, keccak_256(body).subarray(0, 4)));
}

export function primaryAddress(keys: MoneroKeys, net: MoneroNet) {
  return encode(NET_BYTES[net].standard, keys.spendPublic, keys.viewPublic);
}

/** Subaddress (major, minor) of the wallet; (0, 0) is the primary address. */
export function subaddress(keys: MoneroKeys, net: MoneroNet, major: number, minor: number) {
  if (major === 0 && minor === 0) return primaryAddress(keys, net);
  const m = hashToScalar(concat(new TextEncoder().encode('SubAddr\0'), keys.viewSecret, u32le(major), u32le(minor)));
  const D = Point.fromBytes(keys.spendPublic).add(Point.BASE.multiply(m));
  const C = D.multiply(le(keys.viewSecret));
  return encode(NET_BYTES[net].subaddress, D.toBytes(), C.toBytes());
}

export interface ParsedAddress {
  net: MoneroNet;
  kind: 'standard' | 'integrated' | 'subaddress';
  spendPublic: Uint8Array;
  viewPublic: Uint8Array;
}

/** Decode and fully check an address: base58, length, network byte, checksum and both public keys. */
export function parseAddress(s: string): ParsedAddress | null {
  if (s.length !== 95 && s.length !== 106) return null;
  const raw = base58Decode(s);
  if (!raw || (raw.length !== 69 && raw.length !== 77)) return null;
  const body = raw.subarray(0, raw.length - 4);
  const check = keccak_256(body).subarray(0, 4);
  if (!check.every((b, i) => b === raw[raw.length - 4 + i])) return null;
  let found: { net: MoneroNet; kind: ParsedAddress['kind'] } | null = null;
  for (const [net, bytes] of Object.entries(NET_BYTES) as [MoneroNet, (typeof NET_BYTES)[MoneroNet]][]) {
    for (const kind of ['standard', 'integrated', 'subaddress'] as const) if (bytes[kind] === raw[0]) found = { net, kind };
  }
  if (!found || (found.kind === 'integrated') !== (raw.length === 77)) return null;
  const spendPublic = raw.subarray(1, 33);
  const viewPublic = raw.subarray(33, 65);
  try {
    Point.fromBytes(spendPublic).assertValidity();
    Point.fromBytes(viewPublic).assertValidity();
  } catch {
    return null;
  }
  return { ...found, spendPublic, viewPublic };
}
