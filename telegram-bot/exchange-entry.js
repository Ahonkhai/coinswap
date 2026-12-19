// The build inlines this entire import. A late download and its retry can both
// execute, but only the first one may install handlers or start a price poll.
if (location.protocol !== 'file:' && !window.coinswapStarting) {
  window.coinswapStarting = true;
  document.dispatchEvent(new Event('coinswap:starting'));
  import('./swap.js').catch((error) => {
    console.error('Quote controls initialization:', error);
    document.getElementById('open-trade').disabled = true;
    const status = document.getElementById('quote-source');
    status.dataset.state = 'unavailable';
    status.textContent = 'Controls unavailable';
    document.getElementById('note').textContent =
      'This browser could not start the exchange. Try an up-to-date browser.';
  });
}
