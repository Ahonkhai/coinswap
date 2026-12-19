// Exchange form, coin picker, community links and responsive layout in a real browser.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chooseAsset, close, focused, noOverflow, open } from './browser.mjs';
import { routesFor, unavailableNetworks } from '../bot/networks.mjs';

const settled = (page) => page.locator('#quote-source:not([data-state="loading"])').waitFor();
const text = async (page, selector) => {
  if (['#receive', '#quote-fee', '#rate'].includes(selector)) await settled(page);
  return page.textContent(selector);
};
const aboveFold = async (page, selector) => {
  const box = await page.locator(selector).boundingBox();
  assert(
    box && box.y >= -1 && box.y + box.height <= page.viewportSize().height + 1,
    `${selector} outside initial viewport (${JSON.stringify(box)})`,
  );
};

test('quote terms and amount boxes keep their dimensions across route and price changes', async () => {
  const { page, context } = await open({ reducedMotion: 'reduce' });
  const sizes = () =>
    page
      .locator('.amount-box, .quote-terms')
      .evaluateAll((nodes) => nodes.map((node) => [node.offsetWidth, node.offsetHeight]));
  for (const width of [320, 390, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    const original = await sizes();
    for (const symbol of ['DAI', 'SUI', 'SHIB', 'USDT', 'SOL']) {
      await chooseAsset(page, 'from', symbol);
      await page.locator('#mint-from img').evaluate((img) => img.decode());
      assert.equal(await page.getAttribute('#mint-from img', 'src'), `assets/minted/${symbol.toLowerCase()}-near.webp`);
      assert.deepEqual(await sizes(), original, `${width}: ${symbol}`);
    }
    await page.fill('#amount', '');
    await page.locator('#quote-source[data-state="invalid"]').waitFor();
    assert.deepEqual(await sizes(), original);
    await page.fill('#amount', '1');
    await settled(page);
  }
  await close(context);
});

test('the DAI minimum message appears in full without moving the card or Swap button', async () => {
  const message = 'Too small. Send at least 1.00012501562695337 DAI.';
  const { page, context } = await open({ reducedMotion: 'reduce' }, (p) =>
    p.route('**/api/quote', (route) => {
      const { from, amount } = route.request().postDataJSON();
      return from === 'DAI' && amount === '0.5'
        ? route.fulfill({ status: 422, json: { title: message } })
        : route.continue();
    }),
  );
  await page.fill('#amount', '10');
  await chooseAsset(page, 'from', 'DAI');
  const geometry = () =>
    page.locator('#quote-desk, #submit-swap').evaluateAll((nodes) =>
      nodes.map((n) => {
        const r = n.getBoundingClientRect();
        return [r.top + scrollY, r.left + scrollX, r.width, r.height];
      }),
    );
  for (const width of [320, 390, 640, 1440]) {
    await page.setViewportSize({ width, height: width === 640 ? 360 : 900 });
    await page.locator('#open-trade:enabled').waitFor();
    const before = await geometry();
    await page.fill('#amount', '0.5');
    await page.locator('#quote-source[data-state="invalid"]').waitFor();
    assert.equal(await page.textContent('#note'), message);
    assert(await page.locator('#note').isVisible());
    assert(await page.locator('.form-feedback').evaluate((n) => n.scrollHeight <= n.clientHeight + 1));
    assert.deepEqual(await geometry(), before, `${width}: invalid`);
    await page.fill('#amount', '10');
    await page.locator('#open-trade:enabled').waitFor();
    assert.deepEqual(await geometry(), before, `${width}: recovered`);
  }
  await close(context);
});

test('theme follows the system; an explicit choice survives a reload, the quote does not', async () => {
  const { page, context, problems } = await open({ colorScheme: 'dark' });
  const ground = () => page.evaluate(() => getComputedStyle(document.documentElement).backgroundColor);
  const pressed = () => page.getAttribute('#theme', 'aria-pressed');
  assert.equal(await pressed(), 'true');
  const dark = await ground();
  assert.equal(await page.getAttribute('meta[name="theme-color"]', 'content'), dark);
  await page.emulateMedia({ colorScheme: 'light' });
  // The media change reaches the page on its next rendering update.
  await page.waitForFunction(() => document.getElementById('theme').getAttribute('aria-pressed') === 'false');
  const light = await ground();
  assert.notEqual(light, dark);

  await page.fill('#amount', '9.125');
  await page.click('#theme');
  assert.equal(await ground(), dark);
  assert.equal(await page.inputValue('#amount'), '9.125');
  await page.reload();
  assert.equal(await ground(), dark);
  assert.equal(await page.inputValue('#amount'), '1.00');
  assert.deepEqual(await page.evaluate(() => Object.keys(localStorage)), ['coinswap-theme']);
  assert.deepEqual(problems, []);
  await close(context);
});

test('header shows one compact wordmark even without its stylesheet', async () => {
  const { page, context } = await open({ viewport: { width: 1920, height: 831 }, colorScheme: 'dark' }, (p) =>
    p.route(/\/screen\.css(?:\?|$)/, (route) => route.fulfill({ contentType: 'text/css', body: '' })),
  );
  const images = page.getByRole('link', { name: 'Coinswap home' }).locator('img:visible');
  assert.equal(await images.count(), 1);
  const box = await images.boundingBox();
  assert(box.width <= 172 && box.height <= 32);
  assert.match(await images.getAttribute('src'), /lockup-pearl\.png$/);
  await page.click('#theme');
  assert.match(await images.getAttribute('src'), /lockup-ink\.png$/);
  await close(context);
});

test('quotes follow the amount, and reversing twice returns the exact original', async () => {
  const { page, context, problems } = await open({ viewport: { width: 1440, height: 900 } });
  await page.fill('#amount', '2.50');
  assert.equal(await text(page, '#receive'), '373.875');
  assert.equal(await text(page, '#quote-fee'), '0.3% fee');
  assert.equal(await text(page, '#to-fiat'), '≈ $373.87');
  assert.equal(await text(page, '#from-fiat'), '≈ $375.00');
  await page.click('#reverse');
  assert.equal(await page.inputValue('#amount'), '373.875');
  assert.equal(await text(page, '#receive'), '2.4850225');
  assert.equal(await text(page, '#rate'), '1 USDC ≈ 0.006666666666 SOL');
  await page.click('#open-trade');
  assert.equal(await text(page, '#trade-send'), '373.875 USDC');
  assert.equal(await text(page, '#trade-receive'), '2.4850225 SOL');
  assert.equal(await text(page, '#trade-fee'), '0.3% fee');
  await page.goBack();
  await page.locator('#trade').waitFor();
  assert(await focused(page, '#amount'));

  // Each direction deducts its own fee. Reversing the form twice restores the original input only.
  await page.fill('#amount', '2');
  assert.equal(await text(page, '#receive'), '0.013293333');
  await page.click('#reverse');
  assert.equal(await page.inputValue('#amount'), '0.013293333');
  assert.equal(await text(page, '#receive'), '1.988017');
  await page.click('#reverse');
  assert.equal(await page.inputValue('#amount'), '2');
  assert.equal(await text(page, '#receive'), '0.013293333');

  await chooseAsset(page, 'from', 'BTC');
  await chooseAsset(page, 'to', 'ETH');
  await page.fill('#amount', '.00000001');
  await page.locator('#quote-source[data-state="invalid"]').waitFor();
  assert.match(await text(page, '#note'), /Send at least/);
  assert.equal(await text(page, '#receive'), '—');
  assert(await page.isDisabled('#open-trade'), 'send value below the USD minimum');
  assert(problems.includes(`422 ${new URL('api/quote', page.url())}`));
  assert.deepEqual(
    problems.filter((p) => !p.startsWith('422 ') && !p.includes('status of 422')),
    [],
  );
  await close(context);
});

test('amount validation and normalization carry through to trade details', async () => {
  const { page, context, problems } = await open();
  for (const value of ['', ' ', '.', '-1', '0', '1e4', 'abc', '1,5', '0.0000000001']) {
    await page.fill('#amount', value);
    assert(await page.isDisabled('#open-trade'), `invalid amount: ${value}`);
    assert.equal(await page.getAttribute('#amount', 'aria-invalid'), 'true');
    assert.notEqual(await text(page, '#note'), '');
  }
  await page.fill('#amount', '0001.50');
  assert.equal(await text(page, '#receive'), '224.325');
  await page.locator('#amount').blur();
  assert.equal(await page.inputValue('#amount'), '1.50');
  assert.equal(await text(page, '#note'), '');

  await page.fill('#amount', '1.');
  await page.click('#open-trade');
  assert.equal(await text(page, '#trade-send'), '1 SOL');
  assert.equal(await text(page, '#trade-receive'), '149.55 USDC');
  await page.click('#edit-trade');
  await page.locator('#trade').waitFor();
  assert.equal(await page.inputValue('#amount'), '1');
  assert.deepEqual(problems, []);
  await close(context);
});

test('a comma is the decimal separator in a comma locale', async () => {
  const { page, context, problems } = await open({ locale: 'de-DE' });
  await page.fill('#amount', '1,5');
  assert.equal(await text(page, '#receive'), '224.325');
  assert(await page.isEnabled('#open-trade'));
  await page.locator('#amount').blur();
  assert.equal(await page.inputValue('#amount'), '1.5');
  assert.deepEqual(problems, []);
  await close(context);
});

test('asset picker: search, the other side is excluded, keyboard selection returns focus', async () => {
  const { page, context, problems } = await open({ viewport: { width: 1440, height: 900 } });
  await page.click('#from');
  assert(await page.locator('[data-symbol="USDC"]').isDisabled());
  assert.equal(await text(page, '[data-symbol="SOL"] .option-state'), 'Selected');
  assert.equal(await page.locator('#options button').count(), 14);
  assert.equal(await text(page, '[data-symbol="DOGE"] small'), 'Dogecoin network');
  await page.fill('#search', 'xrp ledger');
  assert.deepEqual(await page.locator('#options button b').allTextContents(), ['XRP']);
  await page.fill('#search', 'not a token');
  assert(await page.isVisible('#no-results'));
  await page.click('#clear-search');
  assert(await focused(page, '#search'));
  assert.equal(await text(page, '#asset-count'), '14 coins');
  await page.fill('#search', 'btc');
  assert.equal(await page.locator('#options button').count(), 1);
  await page.keyboard.press('ArrowDown');
  assert(await focused(page, '[data-symbol="BTC"]'));
  await page.keyboard.press('Enter');
  assert.equal(await text(page, '#from-symbol'), 'BTC');
  assert.equal(await text(page, '#from-network'), 'Bitcoin');
  assert.equal(await text(page, '#to-network'), 'Solana');
  assert(await focused(page, '#from'));

  await chooseAsset(page, 'from', 'SOL');
  assert.equal(await text(page, '#from-network'), 'Solana');
  assert.equal(await page.getAttribute('#from', 'aria-label'), 'Choose send asset, SOL');

  // A sub-dollar asset still quotes exactly without the old price board.
  await chooseAsset(page, 'from', 'LTC');
  await chooseAsset(page, 'to', 'DOGE');
  assert.equal(await text(page, '#receive'), '398.8');
  assert.equal(await text(page, '#rate'), '1 LTC ≈ 400 DOGE');
  assert.equal(await text(page, '#from-network'), 'Litecoin');
  assert.equal(await text(page, '#to-network'), 'Dogecoin');
  assert.equal(await page.getAttribute('#to-icon', 'src'), 'assets/tokens/doge.svg');
  assert.deepEqual(problems, []);
  await close(context);
});

test('minted faces, colors and outlines follow selection and reversal; the art opens the matching picker', async () => {
  const { page, context, problems } = await open({ reducedMotion: 'reduce' });
  async function matches(side, symbol, tone) {
    const img = page.locator(`#mint-${side} img`);
    await img.evaluate((node) => node.decode());
    assert.equal(
      await img.getAttribute('src'),
      `assets/minted/${symbol.toLowerCase()}-${side === 'from' ? 'near' : 'far'}.webp`,
    );
    assert.equal(await page.getAttribute(`#outline-${side}`, 'href'), `assets/token-outlines.svg#${symbol}`);
    assert.equal(
      await page.locator('#exchange-stage').evaluate((s, key) => s.style.getPropertyValue(key), `--${side}-tone`),
      tone,
    );
    assert.equal(await page.textContent(`#mint-${side} b`), symbol);
  }
  await matches('from', 'SOL', '#9b5cf6');
  await page.click('#mint-from');
  await page.click('[data-symbol="BTC"]');
  await matches('from', 'BTC', '#f08c1a');
  await page.click('#mint-to');
  await page.click('[data-symbol="ETH"]');
  await matches('to', 'ETH', '#5b6ee6');
  await page.click('#reverse');
  await matches('from', 'ETH', '#5b6ee6');
  await matches('to', 'BTC', '#f08c1a');
  await settled(page);
  assert(await page.isEnabled('#open-trade'));
  assert.deepEqual(problems, []);
  await close(context);
});

test('community links stay reachable on desktop and mobile without leaving the current quote', async () => {
  const { page, context, problems } = await open();
  for (const width of [320, 1440]) {
    await page.setViewportSize({ width, height: 800 });
    for (const [name, href] of [
      ['Coinswap news on Telegram', 'https://t.me/coinswapnews'],
      ['Open the Coinswap Telegram bot', '/telegram'],
    ]) {
      const link = page.getByRole('link', { name });
      assert(await link.isVisible());
      assert.equal(await link.getAttribute('href'), href);
      if (href === '/telegram') {
        const jump = await page.request.get(new URL(href, page.url()).href, { maxRedirects: 0 });
        assert.equal(jump.status(), 302);
        assert.equal(jump.headers().location, 'https://t.me/ExampleCoinBot');
      }
      assert.equal(await link.getAttribute('target'), '_blank');
      const box = await link.boundingBox();
      assert(box.width >= 44 && box.height >= 44);
    }
  }
  assert.deepEqual(problems, []);
  await close(context);
});

test('the swap form and quote details stay reachable without sideways scrolling at every size', async () => {
  const { page, context, problems } = await open();
  const sizes = [
    [320, 568],
    [360, 640],
    [390, 844],
    [640, 360], // 1280 × 720 at 200% browser zoom
    [720, 450], // 1440 × 900 at 200%
    [768, 1024],
    [1024, 768],
    [1280, 720],
    [1440, 900],
    [3840, 2160],
  ];
  for (const [width, height] of sizes) {
    const label = `${width}×${height}`;
    await page.setViewportSize({ width, height });
    await noOverflow(page, label);
    for (const selector of ['#submit-swap', '#swap-wallet', '#open-trade', '#rate', '#quote-fee', '#quote-until']) {
      await page.locator(selector).scrollIntoViewIfNeeded();
      await aboveFold(page, selector);
    }
    for (const selector of ['#trade', '#route-spec', '#from-icon', '#to-icon', '.mint-panel']) {
      assert(await page.isVisible(selector), `${label}: ${selector} is hidden`);
    }
    assert.equal(await page.locator('#markets, #shortcuts, [data-pair]').count(), 0);
    for (const face of await page.locator('.mint-face img').all()) {
      const image = await face.boundingBox(),
        panel = await page.locator('.mint-panel').boundingBox();
      assert(
        image.width >= 44 &&
          image.x >= panel.x &&
          image.y >= panel.y &&
          image.x + image.width <= panel.x + panel.width + 1 &&
          image.y + image.height <= panel.y + panel.height + 1,
        `${label}: clipped coin`,
      );
    }
  }
  assert.deepEqual(problems, []);
  await close(context);
});

test('trade amounts and the deposit status stay in view on phones and at zoom', async () => {
  const { page, context } = await open({ reducedMotion: 'reduce' });
  for (const [width, height] of [
    [320, 568],
    [390, 844],
    [640, 360],
    [720, 450],
  ]) {
    await page.setViewportSize({ width, height });
    await page.click('#open-trade');
    await noOverflow(page, `trade ${width} × ${height}`);
    for (const selector of ['#trade-send', '#trade-receive', '.funding-destination h2', '.funding-destination p'])
      await aboveFold(page, selector);
    await page.click('#edit-trade');
    await page.locator('#trade').waitFor();
  }
  await close(context);
});

test('one action opens the right networks and amounts, never a confirmation or a payable address', async () => {
  const { page, context, problems } = await open();
  await chooseAsset(page, 'from', 'BTC');
  await page.fill('#amount', '0.125');
  assert(await page.getByRole('button', { name: 'Swap', exact: true }).isDisabled());
  assert(await page.getByText('New swaps are temporarily unavailable.').isVisible());
  assert(await page.locator('#swap-wallet').isVisible());
  await page.getByRole('button', { name: 'Quote details' }).click();
  assert.equal(new URL(page.url()).hash, '#trade-details');
  assert.equal(await page.locator('dialog[open]').count(), 0);
  assert(await focused(page, '#headline'));
  assert.equal(await text(page, '#trade-send'), '0.125 BTC');
  assert.equal(await text(page, '#trade-send-network'), 'Bitcoin');
  assert.equal(await text(page, '#trade-receive'), '11216.25 USDC');
  assert.equal(await text(page, '#trade-receive-network'), 'Solana');
  assert.match(await text(page, '.funding-destination'), /only after you open a swap/);
  assert(await page.locator('#web-checkout').isHidden());
  assert.equal(await page.locator('.funding-destination :is(input, a, button, img, canvas, svg)').count(), 0);
  await page.goBack();
  await page.locator('#trade').waitFor();
  assert.equal(await page.inputValue('#amount'), '0.125');
  await page.goForward();
  await page.locator('#trade-details').waitFor();
  assert.equal(await text(page, '#trade-send'), '0.125 BTC');
  await page.reload();
  await page.locator('#open-trade:enabled').waitFor();
  assert(await page.isHidden('#trade-details'));
  assert.equal(
    await page
      .getByRole('button', { name: /retry|refresh|deposit|ticket|confirm swap|payout|playback/i, includeHidden: true })
      .count(),
    0,
  );
  assert.equal(await page.locator('#journey, #references, [id$="-txid"]').count(), 0);
  assert.deepEqual(problems, []);
  await close(context);
});

test('panels open as sheets on a phone; no cookies, no stray requests', async () => {
  const { page, context, problems } = await open({ viewport: { width: 320, height: 568 } });
  await page.click('#to');
  assert(await page.isVisible('#picker'));
  await page.keyboard.press('Escape');
  assert(await page.isHidden('#picker'));
  await page.click('[data-panel="route"]');
  assert.equal(await text(page, '#panel-title'), 'Route details');
  assert.equal(await page.locator('#details .dialog-actions button').count(), 1);
  await page.click('#back');
  await page.locator('#details').waitFor({ state: 'hidden' });
  await page.click('[data-panel="route"]');
  assert.match(await text(page, '#panel-body'), /Send network\s*Solana/);
  await page.keyboard.press('Escape');
  assert.equal(await page.getAttribute('#options', 'role'), 'group');
  assert.equal(await page.getAttribute('#receive', 'aria-live'), 'off');
  assert.deepEqual(await context.cookies(), []);
  assert.deepEqual(problems, []);
  await close(context);
});

test('picker matches bot deposit routes and commits only an explicit network choice', async () => {
  const { page, context } = await open({ reducedMotion: 'reduce', viewport: { width: 320, height: 700 } });
  await chooseAsset(page, 'to', 'BTC');
  for (const symbol of ['USDT', 'USDC', 'ETH']) {
    await page.click('#from');
    await page.fill('#search', 'Arbitrum');
    await page.click(`[data-symbol="${symbol}"]`);
    assert.deepEqual(
      await page.locator('#options [data-route] strong').allTextContents(),
      routesFor[symbol].map((r) => r.label),
    );
    assert.deepEqual(
      await page.locator('#options [data-route] small').allTextContents(),
      routesFor[symbol].map((r) => `Deposit credit: ${r.settles}`),
    );
    assert.deepEqual(
      await page.locator('#options button:disabled .network-copy').allTextContents(),
      (unavailableNetworks[symbol] || []).map((s) => s + 'Unavailable'),
    );
    await page.click('#picker-back');
    assert.equal(await page.inputValue('#search'), 'Arbitrum');
    await page.click(`[data-symbol="${symbol}"]`);
    await page.keyboard.press('Escape');
    assert.notEqual(await text(page, '#from-symbol'), symbol);
    await page.click('#from');
    await page.click(`[data-symbol="${symbol}"]`);
    const route = routesFor[symbol].find((r) => r.label === 'Arbitrum');
    await page.click(`[data-route="${route.id}"]`);
    assert.equal(await page.inputValue('#deposit-route'), route.id);
    await page.click('#route-details');
    assert.match(await text(page, '#panel-body'), /Send networkArbitrum/);
    await page.click('#back');
  }
  await page.click('#to');
  await page.fill('#search', 'Arbitrum');
  assert(await page.locator('#no-results').isVisible());
  await close(context);
});

test('mobile stablecoin network selection keeps unavailable USDC routes non-payable', async () => {
  const { page, context } = await open({ viewport: { width: 320, height: 568 } });
  await chooseAsset(page, 'from', 'USDT');
  const options = page.locator('#deposit-route option');
  for (const label of ['Ethereum (ERC-20)', 'TRON (TRC-20)', 'BNB Chain (BEP-20)', 'TON', 'Solana'])
    assert.ok((await options.allTextContents()).includes(label));
  await page.selectOption('#deposit-route', 'USDT_TON');
  await page.click('#open-trade');
  assert.equal(await text(page, '#trade-send-network'), 'TON');
  await page.click('#edit-trade');
  await page.click('#reverse');
  assert.deepEqual(await page.locator('#deposit-route option:disabled').allTextContents(), [
    'TRON (TRC-20) — unavailable',
    'BNB Chain (BEP-20) — unavailable',
    'TON — unavailable',
  ]);
  await noOverflow(page, 'stablecoin network menu');
  await page.locator('.support-link').click();
  assert.equal(
    await page.getByRole('link', { name: 'Contact support on Telegram' }).getAttribute('href'),
    'https://t.me/CswapSupport',
  );
  await close(context);
});
