import { $, motionAllowed, MOTION } from './dom.js';
import { bindChime } from './swap-sound.js';
import { routes } from './bot/networks.mjs';
import { paymentPayload } from './payment.js';
import { drawPaymentCard } from './payment-card.js';
import { readRecipient } from './recipient.js';
import { assets, coinArt } from './assets.js';
import { parseAmount } from './quote.js';

async function post(path, body) {
  const response = await fetch(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10000),
    cache: 'no-store',
    redirect: 'error',
  });
  const data = await response.json();
  if (!response.ok) throw Object.assign(new Error(data.title || 'Checkout unavailable.'), { status: response.status });
  return data;
}
export function bindCheckout(currentQuote) {
  const enabled = $('trade-details').dataset.checkout === 'on' && window.isSecureContext;
  const sound = bindChime($('swap-sound'));
  const confirm = $('confirm-web'),
    link = $('order-link'),
    summary = $('order-summary'),
    status = $('checkout-status'),
    invoice = $('invoice');
  let generation = 0,
    timer,
    expiry,
    rendered,
    reader,
    revision,
    pending = false,
    submitted,
    lastStage;
  $('swap-availability').hidden = enabled;
  const clearError = () => {
    $('wallet-error').textContent = '';
  };
  $('swap-wallet').addEventListener('input', clearError);
  $('swap-tag').addEventListener('input', clearError);
  for (const [button, field] of [
    ['copy-deposit', 'invoice-address'],
    ['copy-comment', 'comment-value'],
  ]) {
    $(button).addEventListener('click', async () => {
      if (invoice.hidden) return;
      const id = generation;
      try {
        await navigator.clipboard.writeText($(field).textContent);
        if (id === generation) {
          status.textContent = button === 'copy-deposit' ? 'Deposit address copied.' : 'Comment copied.';
          sound.play('copy');
        }
      } catch {
        if (id === generation) status.textContent = 'Select the text below and copy it.';
      }
    });
  }
  function reset() {
    generation++;
    clearTimeout(timer);
    clearTimeout(expiry);
    rendered = null;
    reader = revision = null;
    confirm.hidden = summary.hidden = true;
    summary.textContent = '';
    $('web-checkout').hidden = true;
    $('order-band').hidden = true;
    $('order-steps').hidden = true;
    lastStage = null;
    link.hidden = true;
    link.removeAttribute('href');
    invoice.hidden = true;
    status.textContent = '';
    $('recipient-address').readOnly = $('recipient-tag').readOnly = false;
    $('trade-details').classList.remove('paying');
    for (const id of [
      'invoice-address',
      'comment-value',
      'invoice-receive',
      'invoice-title',
      'invoice-send',
      'invoice-deadline',
    ])
      $(id).textContent = '';
    $('invoice-qr').width = 0;
  }
  function render(o, input) {
    if (
      !Object.hasOwn(routes, o.network) ||
      o.network !== input.network ||
      routes[o.network].asset !== input.from ||
      o.sendAsset !== input.from ||
      o.receiveAsset !== input.to ||
      o.recipient !== input.address ||
      (o.tag || '') !== input.tag ||
      parseAmount(o.send, assets[input.from].places)?.units !==
        parseAmount(input.amount, assets[input.from].places).units ||
      !o.address ||
      !Number.isSafeInteger(o.payBy) ||
      o.payBy <= Date.now()
    )
      throw new Error('Invalid invoice');
    if (rendered !== o.short) {
      $('invoice-title').textContent = `Order ${o.short}`;
      $('invoice-send').textContent = `Send ${o.send} ${o.sendAsset} on ${routes[o.network].label}.`;
      $('invoice-address').textContent = o.address;
      $('invoice-comment').hidden = $('copy-comment').hidden = !o.comment;
      $('comment-value').textContent = o.comment || '';
      $('invoice-receive').textContent =
        `Receive ≈ ${o.receiveAmount} ${o.receiveAsset} on ${assets[o.receiveAsset].network} at ${o.recipient}${o.tag ? ` · Tag ${o.tag}` : ''}`;
      $('invoice-deadline').textContent =
        `Pay by ${new Date(o.payBy).toLocaleTimeString()}. Bookmark this private page for updates.`;
      const canvas = $('invoice-qr'),
        logo = $('invoice-mark');
      canvas.setAttribute(
        'aria-label',
        `${assets[o.sendAsset].name} (${o.sendAsset}) deposit QR code on ${routes[o.network].label}`,
      );
      drawPaymentCard(canvas, paymentPayload(o), o.network, logo.complete && logo.naturalWidth ? logo : null, {
        amount: o.send,
        short: o.short,
      });
      rendered = o.short;
      expiry = setTimeout(() => {
        invoice.hidden = true;
        status.textContent = 'Payment window closed. Do not send funds.';
      }, o.payBy - Date.now());
    }
    $('trade-details').classList.add('paying');
    invoice.hidden = false;
    status.textContent = 'Check the network before paying. Only pay once.';
  }
  const notices = {
    queued: 'Preparing your deposit address…',
    offline: 'Order updates are offline. Do not send funds. This page will check again.',
    seen: 'Deposit detected. Waiting for network confirmation. Do not send again.',
    partial: 'Partial deposit confirmed. Contact support with your order reference before sending more.',
    received: 'Deposit confirmed. Your manual payout is pending.',
    paid: 'The operator marked your payout as sent.',
    'window-closed': 'Payment window closed. Do not send funds. Deposits already sent are still tracked.',
    expired: 'This order expired. Do not send funds.',
    failed: 'The desk could not open this order. No payment is due. Return to the exchange for a new estimate.',
  };
  const stepFor = { review: 0, queued: 1, awaiting: 1, partial: 1, seen: 2, received: 3, paid: 3 };
  function display(data) {
    const { intent: i, quote: q, stage, ref } = data;
    const band = $('order-band');
    if (lastStage !== stage) {
      if (!lastStage) {
        $('order-coin-from').src = coinArt(i.from, 'near');
        $('order-coin-to').src = coinArt(i.to, 'far');
        $('order-pair').textContent = `${i.from} → ${i.to}`;
      }
      const phase = {
        review: 'Rate confirmation',
        queued: 'Opening your swap',
        awaiting: 'Make your deposit',
        seen: 'Deposit detected',
        partial: 'Partial deposit',
        received: 'Payout pending',
        paid: 'Payout sent',
        offline: 'Waiting for the desk',
        expired: 'Swap expired',
        'window-closed': 'Deposit window closed',
        failed: 'Swap not opened',
      };
      $('order-phase').textContent = phase[stage] || 'Swap status';
      const steps = $('order-steps');
      steps.hidden = !Object.hasOwn(stepFor, stage);
      for (const [idx, marker] of [...steps.children].entries()) {
        if (idx === stepFor[stage]) marker.setAttribute('aria-current', 'step');
        else marker.removeAttribute('aria-current');
        marker.classList.toggle('complete', idx < stepFor[stage] || stage === 'paid');
      }
      band.hidden = false;
      if (motionAllowed())
        band.animate(
          [
            { opacity: 0.55, transform: 'translateY(4px)' },
            { opacity: 1, transform: 'none' },
          ],
          { id: MOTION, duration: 220, easing: 'cubic-bezier(.23,1,.32,1)' },
        );
      if (lastStage && ['awaiting', 'received', 'paid'].includes(stage)) sound.play(stage);
      lastStage = stage;
    }
    summary.textContent = `${ref ? `Order ${ref}\n` : ''}Send ${i.amount} ${i.from} on ${routes[i.network].label}\nReceive ≈ ${q.receive} ${i.to} on ${assets[i.to].network}\nRecipient: ${i.address}${i.tag ? ` · Tag ${i.tag}` : ''}\nIncluded fee: ${q.fee} ${i.to}${data.received && data.received !== '0' ? `\nConfirmed deposit: ${data.received} ${i.from}` : ''}`;
    revision = data.revision;
    confirm.hidden = stage !== 'review';
    confirm.disabled = false;
    summary.hidden = stage === 'awaiting';
    invoice.hidden = true;
    if (stage === 'awaiting' && data.invoice) render(data.invoice, i);
    else {
      clearTimeout(expiry);
      rendered = null;
      status.textContent =
        stage === 'review'
          ? 'Check the current rate below. No deposit address has been issued.'
          : notices[stage] || 'Status unavailable. Do not send funds.';
    }
  }
  async function poll(id, submitting = false) {
    if (id !== generation) return;
    clearTimeout(timer);
    try {
      const data = await post(
        submitting ? '/api/checkout/confirm' : '/api/checkout/status',
        submitting ? { reader, revision } : { reader },
      );
      if (id !== generation) return;
      // A click authorizes this snapshot once, never a replacement quote or a bookmarked review.
      const attempt = submitted;
      submitted = null;
      if (
        !submitting &&
        attempt?.reader === reader &&
        data.stage === 'review' &&
        data.revision === 1 &&
        ['receive', 'rate', 'fee', 'feeUsd'].every((k) => data.quote[k] === attempt.quote[k]) &&
        Object.keys(attempt.input).every((k) => data.intent[k] === attempt.input[k])
      ) {
        revision = data.revision;
        return poll(id, true);
      }
      display(data);
      if (!['review', 'paid', 'expired', 'failed'].includes(data.stage)) timer = setTimeout(() => poll(id), 2500);
    } catch (e) {
      if (id !== generation) return;
      invoice.hidden = confirm.hidden = true;
      status.textContent = e.status ? e.message : 'Cannot verify the order. Do not send funds. Checking again…';
      if (e.status !== 410) timer = setTimeout(() => poll(id), 8000);
    }
  }
  function resume(token) {
    reset();
    reader = token;
    $('trade-details').classList.add('paying');
    $('web-checkout').hidden = false;
    if (submitted && submitted.reader !== token) submitted = null;
    link.href = `#order/${token}`;
    link.hidden = false;
    status.textContent = 'Loading order…';
    poll(generation);
  }
  confirm.addEventListener('click', () => {
    if (!reader || confirm.disabled || confirm.hidden) return;
    confirm.disabled = true;
    status.textContent = 'Confirming your order…';
    poll(++generation, true);
  });
  async function open(q) {
    if (!enabled || !q || pending) return;
    const r = readRecipient(q.to, $('swap-wallet').value, $('swap-tag').value);
    if (r.error) {
      $('wallet-error').textContent = $('swap-wallet').value.trim()
        ? r.error
        : `Enter the ${q.to} address where you want to receive your payout.`;
      $(r.field === 'tag' ? 'swap-tag' : 'swap-wallet').focus();
      return;
    }
    const input = { from: q.from, to: q.to, amount: q.send, network: $('deposit-route').value, ...r };
    pending = true;
    $('submit-swap').disabled = true;
    $('swap-action').textContent = 'Opening swap…';
    $('wallet-error').textContent = '';
    const frozen = Array.from(
      document.querySelectorAll(
        '#trade input, #trade select, #trade button:not(#submit-swap), #open-trade, .mint-choice, #assets-nav',
      ),
    ).filter((node) => !node.disabled);
    frozen.forEach((node) => (node.disabled = true));
    try {
      const result = await post('/api/checkout', input);
      if (!/^[\w-]{32}$/.test(result.reader)) throw new Error('Invalid order link');
      submitted = { reader: result.reader, quote: q, input };
      $('swap-wallet').value = $('swap-tag').value = '';
      location.hash = `order/${result.reader}`;
    } catch (e) {
      $('wallet-error').textContent = e.status ? e.message : 'Could not open the swap. No deposit is due.';
    } finally {
      pending = false;
      frozen.forEach((node) => (node.disabled = false));
      $('submit-swap').disabled = !currentQuote();
      $('open-trade').disabled = !currentQuote();
      $('swap-action').textContent = 'Swap';
    }
  }
  window.addEventListener('pagehide', reset);
  return { reset, resume, open, active: enabled, busy: () => pending };
}
