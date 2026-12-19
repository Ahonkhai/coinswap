import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chooseAsset, close, noOverflow, open } from './browser.mjs';

const address = '4' + 'aB'.repeat(52) + 'C'; // Synthetic integrated address shape.
test('long Monero address copies exactly, never travels with a quote, and clears on return', async () => {
  const requests = [];
  const { page, context, problems } = await open(
    { viewport: { width: 320, height: 568 }, permissions: ['clipboard-read', 'clipboard-write'] },
    (p) => {
      p.on('request', (r) => requests.push(r.url() + ' ' + (r.postData() || '')));
    },
  );
  await chooseAsset(page, 'to', 'XMR');
  await page.click('#open-trade');
  assert.equal(await page.textContent('#trade-receive'), '0.4985 XMR');
  await page.click('#recipient summary');
  await page.fill('#recipient-address', '0x' + '1'.repeat(40));
  assert.equal(await page.getAttribute('#recipient-address', 'aria-invalid'), 'true');
  assert(await page.isDisabled('#copy-draft'));
  await page.fill('#recipient-address', ' ' + address + ' ');
  await noOverflow(page, 'Monero recipient');
  await page.click('#copy-address');
  await page.waitForFunction(() => document.getElementById('copy-status').textContent === 'Address copied.');
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), address);
  await page.click('#copy-draft');
  await page.waitForFunction(() => document.getElementById('copy-status').textContent === 'Markdown draft copied.');
  const text = await page.evaluate(() => navigator.clipboard.readText());
  assert.match(text, /^- 0\.3% fee\r?$/m);
  assert.ok(text.includes('Floating rate: 1 SOL ≈ 0.5 XMR'));
  assert(
    text.includes('`' + address + '`') &&
      text.includes('`0.4985 XMR` on Monero') &&
      text.includes('one-time deposit address'),
  );
  assert(!requests.some((r) => r.includes(address)));
  assert(
    !(await page.evaluate(
      (a) => JSON.stringify([localStorage, sessionStorage, history.state, location.href]).includes(a),
      address,
    )),
  );
  await page.click('#edit-trade');
  await page.locator('#trade').waitFor();
  await page.goForward();
  await page.locator('#trade-details').waitFor();
  assert.equal(await page.inputValue('#recipient-address'), '');
  assert.deepEqual(problems, []);
  await close(context);
});
test('manual Markdown copy includes the exact XRP tag and disappears when the estimate goes offline', async () => {
  const { page, context } = await open({}, (p) =>
    p.addInitScript(() => Object.defineProperty(navigator, 'clipboard', { value: undefined })),
  );
  await chooseAsset(page, 'to', 'XRP');
  await page.click('#open-trade');
  await page.click('#recipient summary');
  await page.fill('#recipient-address', 'r' + 'A'.repeat(32));
  await page.fill('#recipient-tag', '4294967296');
  assert(await page.isDisabled('#copy-draft'));
  await page.fill('#recipient-tag', '0');
  await page.click('#copy-draft');
  await page.locator('#copy-fallback').waitFor();
  assert((await page.inputValue('#copy-fallback')).includes('Destination tag: `0`'));
  await context.setOffline(true);
  await page.locator('#quote-source[data-state="unavailable"]').waitFor();
  assert(await page.isHidden('#copy-fallback'));
  assert.equal(await page.inputValue('#copy-fallback'), '');
  assert(await page.isDisabled('#copy-draft'));
  assert(await page.isEnabled('#copy-address'));
  await close(context);
});
