import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chooseAsset, close, noOverflow, open } from './browser.mjs';

test('an unavailable quote recovers automatically without a refresh control', async () => {
  let available = false;
  const { page, context } = await open({}, async (p) => {
    await p.clock.install();
    await p.route('**/api/quote', (route) => (available ? route.continue() : route.fulfill({ status: 503 })));
  });
  assert(await page.isDisabled('#open-trade'));
  assert.equal(await page.textContent('#rate'), '—');
  assert.equal(await page.textContent('#receive'), '—');
  assert.equal(await page.getAttribute('#amount', 'aria-invalid'), 'false');
  available = true;
  assert.equal(await page.getByRole('button', { name: /retry|refresh/i, includeHidden: true }).count(), 0);
  await page.clock.fastForward(5100);
  await page.locator('#open-trade:enabled').waitFor();
  assert.equal(await page.textContent('#receive'), '149.55');
  await page.click('#open-trade');
  assert.equal(await page.locator('#trade-details').isVisible(), true);
  assert.doesNotMatch(await page.locator('main').innerText(), /Price source|Price basis|CoinGecko \+ Kraken/);
  await close(context);
});

test('a browser without optional animation APIs can switch pairs and see an exact fiat estimate', async () => {
  const { page, context, problems } = await open({}, (p) =>
    p.addInitScript(() => {
      delete Element.prototype.getAnimations;
      delete AbortSignal.timeout;
    }),
  );
  assert(await page.isEnabled('#open-trade'));
  await chooseAsset(page, 'from', 'BTC');
  await chooseAsset(page, 'to', 'ETH');
  assert.equal(await page.textContent('#from-fiat'), '≈ $90,000.00');
  assert.equal(await page.getAttribute('#from-icon', 'src'), 'assets/tokens/btc.svg');
  assert.deepEqual(problems, []);
  await close(context);
});

test('malformed prices never render as currency, a fee or a payout', async () => {
  const { page, context, problems } = await open({}, (p) =>
    p.route('**/api/quote', async (route) => {
      const response = await route.fetch();
      return route.fulfill({ json: { ...(await response.json()), receive: 'NaN' } });
    }),
  );
  for (const selector of ['#from-fiat', '#to-fiat', '#quote-fee', '#receive'])
    assert.equal(await page.textContent(selector), '—');
  assert(await page.isDisabled('#open-trade'));
  await page.click('#to');
  assert(!/NaN|Infinity/.test(await page.innerText('body')));
  assert.deepEqual(problems, []);
  await close(context);
});

test('policy pages are reachable, retain the theme, and return to the exchange on mobile', async () => {
  const { page, context, problems } = await open({ viewport: { width: 320, height: 568 }, colorScheme: 'light' });
  await page.click('#theme');
  for (const [link, heading] of [
    ['Help', 'Exchange help'],
    ['Support', 'Contact support'],
    ['Privacy', 'Privacy'],
    ['Terms of Service', 'Terms of Service'],
    ['Legal', 'Legal notice'],
  ]) {
    await page.locator('footer').getByRole('link', { name: link, exact: true }).click();
    assert.equal(await page.textContent('h1'), heading);
    assert.equal(await page.locator('footer a[aria-current="page"]').textContent(), link);
    if (link === 'Help') {
      await page.getByText('Why is my amount too small?', { exact: true }).click();
      assert(await page.getByText('Use the minimum shown', { exact: false }).isVisible());
    }
    assert.equal(await page.getAttribute('#theme', 'aria-pressed'), 'true');
    await noOverflow(page, heading);
  }
  await page.getByRole('link', { name: 'Back to exchange' }).click();
  await page.locator('#open-trade:enabled').waitFor();
  assert.deepEqual(problems, []);
  await close(context);
});

test('long payouts remain readable on a phone; an oversized reverse preserves the original pair', async () => {
  const { page, context, problems } = await open({ viewport: { width: 320, height: 568 } });
  await page.fill('#amount', '1.123456789');
  await page.locator('#open-trade:enabled').waitFor();
  assert.equal(await page.textContent('#receive'), '168.012962');
  assert(await page.locator('#receive').evaluate((node) => node.scrollWidth <= node.clientWidth));
  await page.fill('#amount', '9'.repeat(40));
  await page.locator('#quote-source[data-state="invalid"]').waitFor();
  assert(await page.isDisabled('#open-trade'));
  assert.equal(await page.inputValue('#amount'), '9'.repeat(40));
  assert.equal(await page.textContent('#from-symbol'), 'SOL');
  assert.match(await page.textContent('#note'), /Too large\. Send at most/);
  assert(problems.includes(`422 ${new URL('api/quote', page.url())}`));
  assert.deepEqual(
    problems.filter((p) => !p.startsWith('422 ') && !p.includes('status of 422')),
    [],
  );
  await close(context);
});
