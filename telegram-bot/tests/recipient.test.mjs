import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readRecipient } from '../recipient.js';

// Synthetic format fixtures only. None of these values are payment instructions.
const base = 'Ab'.repeat(16);
const evm = '0x' + 'aB'.repeat(20);
const classic = 'r' + base;
const mono = '4' + 'A'.repeat(94);
test('public mainnet shapes keep case and outer whitespace never enters copied text', () => {
  for (const [symbol, address] of Object.entries({
    SOL: '1'.repeat(32),
    USDC: 'So11111111111111111111111111111111111111112',
    BTC: '1' + base,
    ETH: evm,
    USDT: 'T' + base + 'c',
    LTC: 'L' + base,
    DOGE: 'D' + base,
    XRP: classic,
    ADA: 'addr1' + 'q'.repeat(53),
    XMR: mono,
  })) {
    assert.deepEqual(readRecipient(symbol, '  ' + address + '\n'), { address, tag: '' }, symbol);
  }
  assert.equal(readRecipient('XMR', '8' + mono.slice(1)).address.length, 95);
  assert.equal(readRecipient('XMR', mono + 'B'.repeat(11)).address.length, 106);
  assert.equal(readRecipient('XRP', classic, '0').tag, '0');
  assert.equal(readRecipient('XRP', classic, '4294967295').tag, '4294967295');
});
test('rejects wrong networks, truncated addresses, mixed-case Bech32, embedded markup and invalid tags', () => {
  for (const [symbol, address, tag] of [
    ['XMR', mono.slice(1)],
    ['XMR', '8' + mono.slice(1) + 'A'.repeat(11)],
    ['XMR', mono.replace('A', '0')],
    ['SOL', evm],
    ['SOL', '1'.repeat(33)],
    ['USDC', 'A'.repeat(32)],
    ['ETH', evm + '`'],
    ['USDT', evm],
    ['BTC', 'bC1' + 'q'.repeat(40)],
    ['ADA', 'addr_test1' + 'q'.repeat(53)],
    ['XRP', classic, '-1'],
    ['XRP', classic, '4294967296'],
    ['XMR', mono, '1'],
    ['XMR', mono.slice(0, 20) + '\n' + mono.slice(20)],
  ]) {
    assert(readRecipient(symbol, address, tag).error, symbol);
  }
});
