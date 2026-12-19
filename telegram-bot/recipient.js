// Public mainnet recipient formats for unsigned drafts. Not checksum, ownership or payment validation.
import { tonAccount } from './ton-address.js';
const base58 = '[1-9A-HJ-NP-Za-km-z]';
const legacy = (prefix, min, max) => new RegExp(`^${prefix}${base58}{${min},${max}}$`);
const bech = (hrp, min, max) => {
  const shape = new RegExp(`^${hrp}1[qpzry9x8gf2tvdw0s3jn54khce6mua7l]{${min},${max}}$`, 'i');
  return (s) => (s === s.toLowerCase() || s === s.toUpperCase()) && shape.test(s);
};
const btc = legacy('[13]', 25, 34),
  ltc = legacy('[LM3]', 25, 34),
  doge = legacy('[DA9]', 25, 34);
const btcWitness = bech('bc', 11, 87),
  ltcWitness = bech('ltc', 11, 86),
  cardano = bech('addr', 53, 150);
const sol = legacy('', 32, 44),
  alphabet = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
function solana(s) {
  if (!sol.test(s)) return false;
  let n = 0n;
  for (const char of s) n = n * 58n + BigInt(alphabet.indexOf(char));
  return s.match(/^1*/)[0].length + (n ? Math.ceil(n.toString(16).length / 2) : 0) === 32;
}
const monero = new RegExp(`^(?:[48]${base58}{94}|4${base58}{105})$`);
const xrp = legacy('r', 24, 34),
  tron = legacy('T', 33, 33);
const formats = {
  SOL: solana,
  USDC: solana,
  ETH: (s) => /^0x[\da-fA-F]{40}$/.test(s),
  USDT: (s) => tron.test(s),
  BTC: (s) => btc.test(s) || btcWitness(s),
  LTC: (s) => ltc.test(s) || ltcWitness(s),
  DOGE: (s) => doge.test(s),
  XRP: (s) => xrp.test(s),
  ADA: cardano,
  XMR: (s) => monero.test(s),
  GRAM: tonAccount,
  SHIB: (s) => /^0x[\da-fA-F]{40}$/.test(s),
  DAI: (s) => /^0x[\da-fA-F]{40}$/.test(s),
  SUI: (s) => /^0x[\da-fA-F]{64}$/.test(s),
};
export function recipientHint(symbol) {
  return (
    {
      XMR: 'Use a 95-character mainnet address or a 106-character integrated address.',
      XRP: 'Use a classic address starting with r. Include a destination tag if the recipient requires one.',
      USDT: 'Use a TRON (TRC-20) address starting with T.',
      ADA: 'Use a mainnet payment address starting with addr1.',
      GRAM: 'Use a personal TON mainnet wallet. Payout comments are not supported.',
    }[symbol] || 'Use the public receive address from your wallet on this network.'
  );
}
// Return exact, case-preserved clipboard values. Reject URLs, markup, extra fields and embedded whitespace.
export function readRecipient(symbol, raw, rawTag = '') {
  const address = typeof raw === 'string' ? raw.trim() : '';
  const tag = typeof rawTag === 'string' ? rawTag.trim() : null;
  if (!address || address.length > 160 || !Object.hasOwn(formats, symbol) || !formats[symbol](address))
    return { field: 'address', error: `This does not match the supported ${symbol} address format.` };
  if (tag === null || (tag && (symbol !== 'XRP' || !/^\d{1,10}$/.test(tag) || BigInt(tag) > 4294967295n)))
    return { field: 'tag', error: 'Use a destination tag from 0 to 4294967295, or leave it blank.' };
  return { address, tag };
}
