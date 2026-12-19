import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { test } from 'node:test';
import { assets, coinArt } from '../assets.js';

test('every asset has a network, an icon and both coin renders on disk', () => {
  for (const [symbol, asset] of Object.entries(assets)) {
    assert.equal(typeof asset.network, 'string', `${symbol}: missing network`);
    assert.notEqual(coinArt(symbol, 'near'), asset.icon, `${symbol}: flat picker icon used as coin art`);
    assert.notEqual(coinArt(symbol, 'near'), coinArt(symbol, 'far'), `${symbol}: missing second view`);
    for (const file of [asset.icon, coinArt(symbol, 'near'), coinArt(symbol, 'far')]) {
      assert(existsSync(new URL('../' + file, import.meta.url)), `${symbol}: ${file} is missing`);
    }
  }
});
