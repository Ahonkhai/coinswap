import { $ } from './dom.js';
import { assets } from './assets.js';
import { readRecipient, recipientHint } from './recipient.js';
import { markdown } from './draft-markdown.js';
import { routes } from './bot/networks.mjs';

export function bindDraft(currentQuote) {
  const address = $('recipient-address'),
    tag = $('recipient-tag'),
    fallback = $('copy-fallback');
  let symbol,
    priced = false,
    generation = 0,
    manualKind;
  function clearCopy() {
    generation++;
    manualKind = null;
    fallback.hidden = true;
    fallback.value = '';
    $('copy-status').textContent = '';
    $('copy-address-label').textContent = 'Copy address';
  }
  const read = () =>
    address.value.trim() || tag.value.trim() ? readRecipient(symbol, address.value, tag.value) : null;
  function sync() {
    const r = read();
    $('recipient-state').textContent = r?.error ? 'Needs attention' : r ? 'In draft' : 'Optional';
    $('recipient-error').textContent = r?.error || '';
    address.setAttribute('aria-invalid', String(r?.field === 'address'));
    tag.setAttribute('aria-invalid', String(r?.field === 'tag'));
    $('copy-address').disabled = !r?.address;
    $('copy-draft').disabled = !priced || !!r?.error;
  }
  async function copy(value, kind) {
    clearCopy();
    manualKind = kind;
    const id = generation;
    try {
      await navigator.clipboard.writeText(value);
      if (id === generation) {
        if (kind === 'address') $('copy-address-label').textContent = 'Address copied';
        $('copy-status').textContent = kind === 'address' ? 'Address copied.' : 'Markdown draft copied.';
      }
    } catch {
      // Clipboard access can be unavailable on HTTP or denied. Offer exactly what would have been copied.
      if (id !== generation) return;
      $('copy-status').textContent = 'Clipboard unavailable. Select and copy the text below.';
      fallback.value = value;
      fallback.hidden = false;
      fallback.focus();
      fallback.select();
    }
  }
  for (const input of [address, tag])
    input.addEventListener('input', () => {
      clearCopy();
      sync();
    });
  $('copy-address').addEventListener('click', () => {
    const r = read();
    if (r?.address) copy(r.address, 'address');
  });
  $('copy-draft').addEventListener('click', () => {
    const q = currentQuote(),
      r = read();
    if (q && q.to === symbol && !r?.error) copy(markdown(q, r, routes[$('deposit-route').value].label), 'draft');
  });
  function reset(to) {
    symbol = to;
    priced = false;
    clearCopy();
    address.value = tag.value = '';
    $('recipient').open = false;
    $('tag-field').hidden = to !== 'XRP';
    if (to) {
      $('recipient-label').textContent = `${to} receive address on ${assets[to].network}`;
      $('recipient-hint').textContent = recipientHint(to);
    }
    sync();
  }
  window.addEventListener('pagehide', () => reset(symbol));
  return {
    reset,
    price(q) {
      priced = !!q;
      // Never leave a selectable stale price on screen, even if the clipboard permission prompt was pending.
      if (manualKind === 'draft') clearCopy();
      sync();
    },
  };
}
