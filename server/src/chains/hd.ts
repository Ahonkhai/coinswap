// One seed phrase → every key the server uses.
//
//   Hot wallet (pays customers)     Deposit address for order #i
//   EVM:  m/44'/60'/0'/0/0            m/44'/60'/1'/0/i        (same on Ethereum and Arbitrum)
//   BTC:  m/84'/c'/0'/0/0             m/84'/c'/1'/0/i         (c = 0 mainnet, 1 testnet; native SegWit)
//   SOL:  m/44'/501'/0'/0'            m/44'/501'/(i+1)'/0'
//   (other chains: see the comment at the top of each chains/*.ts file)
//
// The hot-wallet paths are the wallets' standard first accounts, so the same
// seed opens in MetaMask / Sparrow / Phantom for manual checks and recovery.

import { mnemonicToSeedSync, mnemonicToEntropy, validateMnemonic, generateMnemonic } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english.js';
import { HDNodeWallet, Mnemonic } from 'ethers';
import { BIP32Factory, type BIP32Interface } from 'bip32';
import * as ecc from 'tiny-secp256k1';
import * as bitcoin from 'bitcoinjs-lib';
import { derivePath } from 'ed25519-hd-key';
import { Keypair } from '@solana/web3.js';
import { Wallet as XrpWallet } from 'xrpl';
import { Ed25519Keypair } from '@mysten/sui/keypairs/ed25519';
import type { NetworkMode } from '../config.js';
import { utxoCoin, type UtxoCoin } from './utxoCoins.js';

bitcoin.initEccLib(ecc);
const bip32 = BIP32Factory(ecc);

export function newMnemonic(): string {
  return generateMnemonic(wordlist, 256); // 24 words
}

export function btcNetwork(mode: NetworkMode) {
  return utxoCoin('bitcoin', mode).network;
}

export interface Keyring {
  evmHot(): HDNodeWallet;
  evmDeposit(index: number): HDNodeWallet;
  btcHot(): BtcKey;
  btcDeposit(index: number): BtcKey;
  /** Any Bitcoin-family coin. Hot wallet = account 0 index 0; deposits = account 1. */
  utxoHot(coin: UtxoCoin): BtcKey;
  utxoDeposit(coin: UtxoCoin, index: number): BtcKey;
  solHot(): Keypair;
  solDeposit(index: number): Keypair;
  /** TRON keys (same curve as Ethereum, coin type 195): hot m/44'/195'/0'/0/0, deposits m/44'/195'/1'/0/i. */
  tronHot(): HDNodeWallet;
  tronDeposit(index: number): HDNodeWallet;
  /** XRP (coin type 144, standard Xaman/Ledger path). Only a hot wallet: XRP deposits use tags. */
  xrpHot(): XrpWallet;
  /** Sui (ed25519, coin type 784): hot m/44'/784'/0'/0'/0', deposits m/44'/784'/(i+1)'/0'/0'. */
  suiHot(): Ed25519Keypair;
  suiDeposit(index: number): Ed25519Keypair;
  /** The BIP-39 seed, for chains that derive their own keys (TON). */
  seed(): Uint8Array;
  /** The BIP-39 entropy (what the words encode), for Cardano's Icarus key derivation. */
  entropy(): Uint8Array;
}

export interface BtcKey {
  address: string;
  node: BIP32Interface;
}

export function makeKeyring(mnemonic: string, mode: NetworkMode): Keyring {
  const phrase = mnemonic.trim().replace(/\s+/g, ' ');
  if (!validateMnemonic(phrase, wordlist)) throw new Error('HOT_WALLET_MNEMONIC is not a valid BIP-39 seed phrase');
  const seed = mnemonicToSeedSync(phrase);
  const seedHex = Buffer.from(seed).toString('hex');
  const ethMnemonic = Mnemonic.fromPhrase(phrase);

  // Paths: m/<purpose>'/<coin type>'/<account>'/0/<index>, e.g. BTC m/84'/0'/…, LTC m/84'/2'/…, DOGE m/44'/3'/…
  const utxoKey = (coin: UtxoCoin, account: number, index: number): BtcKey => {
    const root = bip32.fromSeed(Buffer.from(seed), coin.network);
    const node = root.derivePath(`m/${coin.purpose}'/${coin.coinType}'/${account}'/0/${index}`);
    const pay = coin.script === 'p2wpkh' ? bitcoin.payments.p2wpkh : bitcoin.payments.p2pkh;
    const { address } = pay({ pubkey: Buffer.from(node.publicKey), network: coin.network });
    if (!address) throw new Error(`Could not derive ${coin.chain} address`);
    return { address, node };
  };
  const btc = utxoCoin('bitcoin', mode);
  const btcKey = (account: number, index: number) => utxoKey(btc, account, index);

  const sol = (account: number) => Keypair.fromSeed(derivePath(`m/44'/501'/${account}'/0'`, seedHex).key);

  const checkIndex = (i: number) => {
    if (!Number.isInteger(i) || i < 0 || i >= 2 ** 31 - 1) throw new Error('Bad derivation index');
  };

  return {
    evmHot: () => HDNodeWallet.fromMnemonic(ethMnemonic, "m/44'/60'/0'/0/0"),
    evmDeposit: (i) => (checkIndex(i), HDNodeWallet.fromMnemonic(ethMnemonic, `m/44'/60'/1'/0/${i}`)),
    btcHot: () => btcKey(0, 0),
    btcDeposit: (i) => (checkIndex(i), btcKey(1, i)),
    utxoHot: (coin) => utxoKey(coin, 0, 0),
    utxoDeposit: (coin, i) => (checkIndex(i), utxoKey(coin, 1, i)),
    solHot: () => sol(0),
    solDeposit: (i) => (checkIndex(i), sol(i + 1)),
    tronHot: () => HDNodeWallet.fromMnemonic(ethMnemonic, "m/44'/195'/0'/0/0"),
    tronDeposit: (i) => (checkIndex(i), HDNodeWallet.fromMnemonic(ethMnemonic, `m/44'/195'/1'/0/${i}`)),
    xrpHot: () => XrpWallet.fromMnemonic(phrase, { derivationPath: "m/44'/144'/0'/0/0", mnemonicEncoding: 'bip39' }),
    suiHot: () => Ed25519Keypair.deriveKeypair(phrase, "m/44'/784'/0'/0'/0'"),
    suiDeposit: (i) => (checkIndex(i), Ed25519Keypair.deriveKeypair(phrase, `m/44'/784'/${i + 1}'/0'/0'`)),
    seed: () => seed,
    entropy: () => mnemonicToEntropy(phrase, wordlist),
  };
}
