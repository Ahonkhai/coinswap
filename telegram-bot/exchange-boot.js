// A file URL cannot use the same-origin quote service.
if (location.protocol === 'file:') {
  const status = document.getElementById('quote-source');
  status.dataset.state = 'unavailable';
  status.textContent = 'Quotes unavailable offline';
} else {
  const status = document.getElementById('quote-source');
  const note = document.getElementById('note');
  const backoff = [750, 2000, 5000];
  let attempts = 0,
    timer,
    pending;

  function release() {
    clearTimeout(timer);
    document.removeEventListener('DOMContentLoaded', interrupted);
    if (pending) pending.onerror = pending.onload = null;
    pending = null;
    window.removeEventListener('online', load);
    status.dataset.state = 'loading';
    status.textContent = 'Checking prices…';
    note.textContent = '';
  }
  function interrupted() {
    if (window.coinswapStarting) return;
    clearTimeout(timer);
    if (pending) {
      pending.onload = pending.onerror = null;
      pending.remove();
      pending = null;
    }
    const delay = backoff[attempts];
    status.textContent = delay ? 'Reconnecting' : 'Controls unavailable';
    status.dataset.state = delay ? 'loading' : 'unavailable';
    note.textContent = delay ? 'Reconnecting to the exchange…' : 'The exchange could not connect.';
    if (delay) timer = setTimeout(load, delay);
  }
  function load() {
    if (window.coinswapStarting || pending) return;
    clearTimeout(timer);
    document.removeEventListener('DOMContentLoaded', interrupted);
    pending = document.createElement('script');
    attempts++;
    pending.src = 'assets/exchange-app.js';
    pending.onerror = pending.onload = interrupted;
    timer = setTimeout(interrupted, 8000);
    document.head.append(pending);
  }
  // The primary script starts itself, even if this recovery script is missing.
  document.addEventListener('coinswap:starting', release, { once: true });
  document.addEventListener('DOMContentLoaded', interrupted, { once: true });
  window.addEventListener('online', load);
  timer = setTimeout(interrupted, 8000);
}
