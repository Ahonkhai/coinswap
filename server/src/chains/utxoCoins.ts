import * as bitcoin from 'bitcoinjs-lib';
import type { NetworkMode } from '../config.js';

/** Bitcoin-family coins: same transaction format, different address encodings and rules. */
export type UtxoChain = 'bitcoin' | 'litecoin' | 'dogecoin';

export interface UtxoCoin {
  chain: UtxoChain;
  network: bitcoin.Network;
  /** BIP-44 purpose and coin type for this network. */
  purpose: 44 | 84;
  coinType: number;
  /** p2wpkh = native SegWit (bc1…, ltc1…); p2pkh = legacy (D… for Dogecoin). */
  script: 'p2wpkh' | 'p2pkh';
  /** Smallest output the network relays. */
  dust: bigint;
  /** Fee-rate floor and ceiling, in base units per (virtual) byte. */
  minFeeRate: number;
  maxFeeRate: number;
  /** Payment URI scheme for QR codes. */
  uri: string;
}

const LITECOIN: bitcoin.Network = {
  messagePrefix: '\x19Litecoin Signed Message:\n',
  bech32: 'ltc',
  bip32: { public: 0x0488b21e, private: 0x0488ade4 },
  pubKeyHash: 0x30,
  scriptHash: 0x32,
  wif: 0xb0,
};
const LITECOIN_TEST: bitcoin.Network = {
  messagePrefix: '\x19Litecoin Signed Message:\n',
  bech32: 'tltc',
  bip32: { public: 0x043587cf, private: 0x04358394 },
  pubKeyHash: 0x6f,
  scriptHash: 0x3a,
  wif: 0xef,
};
// Dogecoin has no SegWit addresses; bech32 is required by the type but never used.
const DOGECOIN: bitcoin.Network = {
  messagePrefix: '\x19Dogecoin Signed Message:\n',
  bech32: 'doge-unused',
  bip32: { public: 0x02facafd, private: 0x02fac398 },
  pubKeyHash: 0x1e,
  scriptHash: 0x16,
  wif: 0x9e,
};
const DOGECOIN_TEST: bitcoin.Network = {
  messagePrefix: '\x19Dogecoin Signed Message:\n',
  bech32: 'tdge-unused',
  bip32: { public: 0x043587cf, private: 0x04358394 },
  pubKeyHash: 0x71,
  scriptHash: 0xc4,
  wif: 0xf1,
};

export function utxoCoin(chain: UtxoChain, mode: NetworkMode): UtxoCoin {
  const main = mode === 'mainnet';
  switch (chain) {
    case 'bitcoin':
      return { chain, network: main ? bitcoin.networks.bitcoin : bitcoin.networks.testnet, purpose: 84, coinType: main ? 0 : 1, script: 'p2wpkh', dust: 546n, minFeeRate: 1, maxFeeRate: 500, uri: 'bitcoin' };
    case 'litecoin':
      return { chain, network: main ? LITECOIN : LITECOIN_TEST, purpose: 84, coinType: main ? 2 : 1, script: 'p2wpkh', dust: 546n, minFeeRate: 1, maxFeeRate: 500, uri: 'litecoin' };
    case 'dogecoin':
      // Dogecoin Core's recommended minimum is 0.01 DOGE per kB = 1,000 koinu per byte,
      // and outputs below 0.01 DOGE are treated as dust.
      return { chain, network: main ? DOGECOIN : DOGECOIN_TEST, purpose: 44, coinType: main ? 3 : 1, script: 'p2pkh', dust: 1_000_000n, minFeeRate: 1_000, maxFeeRate: 100_000, uri: 'dogecoin' };
  }
}

/** Transaction size in (virtual) bytes, for fee calculation. */
export function txSize(script: UtxoCoin['script'], inputs: number, outputs: number): number {
  return script === 'p2wpkh' ? Math.ceil(10.5 + 68 * inputs + 31 * outputs) : 10 + 148 * inputs + 34 * outputs;
}
