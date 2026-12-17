// One seed phrase → every key the server uses.
//
//   Hot wallet (pays customers)     Deposit address for order #i
//   EVM:  m/44'/60'/0'/0/0            m/44'/60'/1'/0/i        (same on Ethereum and Arbitrum)
//   BTC:  m/84'/c'/0'/0/0             m/84'/c'/1'/0/i         (c = 0 mainnet, 1 testnet; native SegWit)
//   SOL:  m/44'/501'/0'/0'            m/44'/501'/(i+1)'/0'
//
// The hot-wallet paths are the wallets' standard first accounts, so the same
// seed opens in MetaMask / Sparrow / Phantom for manual checks and recovery.

import { mnemonicToSeedSync, validateMnemonic, generateMnemonic } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english.js';
import { HDNodeWallet, Mnemonic } from 'ethers';
import { BIP32Factory, type BIP32Interface } from 'bip32';
import * as ecc from 'tiny-secp256k1';
import * as bitcoin from 'bitcoinjs-lib';
import { derivePath } from 'ed25519-hd-key';
import { Keypair } from '@solana/web3.js';
import type { NetworkMode } from '../config.js';

bitcoin.initEccLib(ecc);
const bip32 = BIP32Factory(ecc);

export function newMnemonic(): string {
  return generateMnemonic(wordlist, 256); // 24 words
}

export function btcNetwork(mode: NetworkMode) {
  return mode === 'mainnet' ? bitcoin.networks.bitcoin : bitcoin.networks.testnet;
}

export interface Keyring {
  evmHot(): HDNodeWallet;
  evmDeposit(index: number): HDNodeWallet;
  btcHot(): BtcKey;
  btcDeposit(index: number): BtcKey;
  solHot(): Keypair;
  solDeposit(index: number): Keypair;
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

  const net = btcNetwork(mode);
  const coinType = mode === 'mainnet' ? 0 : 1;
  const btcRoot = bip32.fromSeed(Buffer.from(seed), net);
  const btcKey = (account: number, index: number): BtcKey => {
    const node = btcRoot.derivePath(`m/84'/${coinType}'/${account}'/0/${index}`);
    const { address } = bitcoin.payments.p2wpkh({ pubkey: Buffer.from(node.publicKey), network: net });
    if (!address) throw new Error('Could not derive Bitcoin address');
    return { address, node };
  };

  const sol = (account: number) => Keypair.fromSeed(derivePath(`m/44'/501'/${account}'/0'`, seedHex).key);

  const checkIndex = (i: number) => {
    if (!Number.isInteger(i) || i < 0 || i >= 2 ** 31 - 1) throw new Error('Bad derivation index');
  };

  return {
    evmHot: () => HDNodeWallet.fromMnemonic(ethMnemonic, "m/44'/60'/0'/0/0"),
    evmDeposit: (i) => (checkIndex(i), HDNodeWallet.fromMnemonic(ethMnemonic, `m/44'/60'/1'/0/${i}`)),
    btcHot: () => btcKey(0, 0),
    btcDeposit: (i) => (checkIndex(i), btcKey(1, i)),
    solHot: () => sol(0),
    solDeposit: (i) => (checkIndex(i), sol(i + 1)),
  };
}
