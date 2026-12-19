import { assets } from './assets.js';
import { $ } from './dom.js';
import { priceTime, rateText } from './market-display.js';
import { routes } from './bot/networks.mjs';
import { feeLabel } from './quote.js';
import { bindCheckout } from './checkout-view.js';
import { bindDraft } from './draft-view.js';

// Only the send intent survives same-page navigation. Never put amounts or prices in history.
export function bindTradeView(currentQuote) {
  const sheet = $('trade-details');
  const route = '#trade-details';
  const exchangeHeadline = $('headline').textContent;
  const draft = bindDraft(currentQuote);
  const checkout = bindCheckout(currentQuote);
  let intent,
    viewId = 0,
    orderToken;
  function render(q) {
    if (sheet.hidden || orderToken) return;
    if (q && (q.from !== intent.from || q.to !== intent.to || q.send !== intent.send)) q = null;
    $('trade-receive').textContent = q ? `${q.receive} ${q.to}` : '—';
    $('trade-fee').textContent = q ? `${feeLabel} fee` : '—';
    $('trade-rate').textContent = q ? rateText(q) : '—';
    $('trade-until').textContent = q ? priceTime(q.expiresAt) : '—';
    $('trade-provider').textContent = q ? q.basis.replace(/^Lower pair rate: | only$/g, '') : '—';
    $('trade-availability').textContent = q ? '' : 'A current estimate is not available.';
    draft.price(q);
  }
  function navigate() {
    // A bookmark or reload cannot reconstruct a trade from a fragment alone.
    if (location.hash === route && (!intent || history.state?.trade !== viewId))
      history.replaceState(null, '', '#exchange');
    const token = /^#order\/([\w-]{32})$/.exec(location.hash)?.[1];
    const active = location.hash === route || Boolean(token);
    if (active === !sheet.hidden && token === orderToken) return;
    orderToken = token;
    $('quote-desk').hidden = $('assets-nav').hidden = active;
    sheet.hidden = !active;
    const title = token ? 'Swap order' : active ? 'Quote details' : 'Exchange';
    $('headline').textContent = active ? title : exchangeHeadline;
    document.title = `Coinswap — ${title}`;
    checkout.reset();
    draft.reset(active && !token ? intent.to : null);
    $('edit-trade').textContent = token ? 'Back to exchange' : 'Edit amounts';
    if (token) checkout.resume(token);
    else if (active) {
      $('trade-send-icon').src = assets[intent.from].icon;
      $('trade-receive-icon').src = assets[intent.to].icon;
      $('trade-send').textContent = `${intent.send} ${intent.from}`;
      $('trade-send-network').textContent = routes[intent.network].label;
      $('trade-receive-network').textContent = assets[intent.to].network;
      render(currentQuote());
    }
    $(active ? 'headline' : 'amount').focus();
  }
  window.addEventListener('hashchange', navigate);
  window.addEventListener('pageshow', (event) => {
    if (event.persisted && orderToken) checkout.resume(orderToken);
  });
  $('edit-trade').addEventListener('click', () => {
    if (orderToken) location.hash = 'exchange';
    else history.back();
  });
  navigate();
  return {
    render,
    busy: checkout.busy,
    acceptsSwaps: checkout.active,
    submit: checkout.open,
    invalidate() {
      intent = null;
      navigate();
    },
    open({ from, to, send }) {
      if (!sheet.hidden) return;
      intent = { from, to, send, network: $('deposit-route').value };
      history.pushState({ trade: ++viewId }, '', route);
      navigate();
    },
  };
}
