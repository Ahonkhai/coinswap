import assert from 'node:assert/strict';
import { test } from 'node:test';
import { close, open } from './browser.mjs';
import { MAX_AGE } from '../quote-settings.js';

const state = (page, value) => page.locator(`#quote-source[data-state="${value}"]`).waitFor();

test('a lost app download recovers in place without duplicate controls', async () => {
  let calls = 0,
    priceCalls = 0;
  const { page, context } = await open({}, async (p) => {
    p.on('request', (r) => {
      if (new URL(r.url()).pathname === '/api/quote') priceCalls++;
    });
    await p.route('**/assets/exchange-app.js*', (r) => (++calls === 1 ? r.abort('failed') : r.continue()));
  });
  assert.equal(calls, 2);
  assert.equal(priceCalls, 1);
  assert(await page.isEnabled('#open-trade'));
  await page.click('#reverse');
  assert.equal(await page.textContent('#from-symbol'), 'USDC');
  assert.equal(await page.evaluate(() => performance.getEntriesByType('navigation').length), 1);
  await close(context);
});

test('quote controls work without the recovery script, optional art, or modern media listeners', async () => {
  const { page, context } = await open({}, async (p) => {
    await p.route('**/exchange-boot.js', (r) => r.abort('failed'));
    await p.addInitScript(() => {
      MediaQueryList.prototype.addEventListener = undefined;
    });
    await p.route('**/', async (r) => {
      const response = await r.fetch();
      await r.fulfill({
        response,
        body: (await response.text()).replace(/<figure class="mint-panel"[\s\S]*?<\/figure>/, ''),
      });
    });
  });
  assert(await page.isEnabled('#open-trade'));
  await page.fill('#amount', '2');
  await page.click('#open-trade');
  assert.equal(await page.textContent('#trade-receive'), '299.1 USDC');
  await close(context);
});

test('a lost connection clears trade pricing; a reload cannot restore a stored quote', async () => {
  let available = true;
  const { page, context } = await open({}, async (p) => {
    await p.clock.install();
    await p.addInitScript(() =>
      sessionStorage.setItem(
        'coinswap-prices-v1',
        JSON.stringify({
          serverTime: Date.now(),
          savedAt: Date.now(),
          rows: ['SOL', 'USDC'].map((symbol) => ({
            symbol,
            source: 'Kraken',
            time: Date.now(),
            price: '1000000000000',
          })),
        }),
      ),
    );
    await p.route('**/api/quote', (r) => (available ? r.continue() : r.fulfill({ status: 503 })));
  });
  await page.click('#open-trade');
  assert.equal(await page.textContent('#trade-receive'), '149.55 USDC');
  await context.setOffline(true);
  await state(page, 'unavailable');
  assert.equal(await page.textContent('#trade-receive'), '—');
  available = false;
  await context.setOffline(false);
  await page.reload();
  await state(page, 'unavailable');
  assert(await page.isDisabled('#open-trade'));
  assert.equal(await page.textContent('#receive'), '—');
  available = true;
  await page.clock.fastForward(5100);
  await state(page, 'ready');
  assert(await page.isEnabled('#open-trade'));
  await close(context);
});

test('expiry clears trade pricing even while the next request is in flight', async () => {
  let calls = 0,
    release;
  const hold = new Promise((done) => {
    release = done;
  });
  const { page, context } = await open({}, async (p) => {
    await p.clock.install();
    await p.route('**/api/quote', async (r) => {
      if (++calls > 1) {
        await hold;
        return r.fulfill({ status: 503 });
      }
      const q = await (await r.fetch()).json();
      q.expiresAt = q.serverTime + 5000;
      q.observedAt = q.expiresAt - MAX_AGE;
      return r.fulfill({ json: q });
    });
  });
  await page.click('#open-trade');
  assert.equal(await page.textContent('#trade-receive'), '149.55 USDC');
  await page.clock.fastForward(5100);
  await state(page, 'unavailable');
  assert.equal(await page.textContent('#receive'), '—');
  for (const id of ['trade-receive', 'trade-fee', 'trade-rate', 'trade-until'])
    assert.equal(await page.textContent(`#${id}`), '—');
  assert.equal(await page.textContent('#trade-send'), '1.00 SOL');
  assert(await page.isDisabled('#open-trade'));
  release();
  await close(context);
});

test('a late estimate for a replaced amount cannot repopulate the form or review', async () => {
  const { page, context } = await open({}, (p) =>
    p.addInitScript(() => {
      const real = window.fetch;
      window.fetch = async (url, options) => {
        if (!String(url).endsWith('/api/quote') || JSON.parse(options.body).amount !== '2') return real(url, options);
        const res = await real(url, { ...options, signal: undefined });
        await new Promise((done) => {
          window.releaseEstimate = done;
        });
        return res;
      };
    }),
  );
  await page.fill('#amount', '2');
  await page.waitForFunction(() => typeof window.releaseEstimate === 'function');
  assert(await page.isDisabled('#open-trade'));
  await page.fill('#amount', '3');
  await state(page, 'ready');
  await page.evaluate(() => window.releaseEstimate());
  assert.equal(await page.textContent('#receive'), '448.65');
  await page.click('#open-trade');
  assert.equal(await page.textContent('#trade-receive'), '448.65 USDC');
  await close(context);
});

test('a pointer reversal turns both coins once; keyboard and reduced motion keep them still', async () => {
  const { page, context, problems } = await open({
    reducedMotion: 'no-preference',
    viewport: { width: 1280, height: 800 },
  });
  await page.evaluate(() => {
    const animate = Element.prototype.animate;
    window.turns = [];
    Element.prototype.animate = function (frames, options) {
      if (this.matches('.mint-face')) window.turns.push(frames[0].transform);
      return animate.call(this, frames, options);
    };
  });
  await page.click('#reverse');
  assert.equal(await page.textContent('#from-symbol'), 'USDC');
  assert.equal((await page.evaluate(() => window.turns)).filter((t) => t.includes('rotateY')).length, 2);
  await page.keyboard.press('Enter');
  assert.equal(await page.textContent('#from-symbol'), 'SOL');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.click('#reverse');
  assert.equal(await page.evaluate(() => window.turns.length), 2);
  assert.deepEqual(problems, []);
  await close(context);
});
