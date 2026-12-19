// Quote form and asset picker. Trade details use the same server estimate.
import { assets, coinArt } from './assets.js';
import { paintPair } from './pair-art.js';
import { $, closeDialog, defRows, wireDialog } from './dom.js';
import { watchQuote } from './market-view.js';
import { depositNetwork, fiatEstimate, priceTime, rateText } from './market-display.js';
import { feeLabel, parseAmount } from './quote.js';
import { bindTradeView } from './trade-view.js';
import { routesFor, routes, unavailableNetworks } from './bot/networks.mjs';

const amount = $('amount');
const picker = $('picker');
const details = $('details');
const search = $('search');
const commaDecimal = new Intl.NumberFormat()
  .formatToParts(1.5)
  .some((part) => part.type === 'decimal' && part.value === ',');
const sides = ['from', 'to'];
const pair = { from: 'SOL', to: 'USDC' };
let picking = 'from';
let networkCoin = '';
const directory = Object.entries(assets).sort(([, a], [, b]) => a.name.localeCompare(b.name, 'en'));
const searchable = (text) => text.toLowerCase().replace(/-/g, '');
// A reversal remembers the amount it replaced. Reversing again puts that exact amount back,
// instead of the slightly smaller figure left after two conversions each round down.
let pinned = null;

const tradeView = bindTradeView(() => quotes.current());
$('trade-fee-label').textContent = 'Swap fee';
const quotes = watchQuote((q, status) => {
  const value = q?.receive || '';
  $('receive').value = q ? (value.includes('.') ? value : value + '.00') : '—';
  $('receive').dataset.size = value.length > 12 ? 'long' : value.length > 6 ? 'medium' : '';
  $('receive').title = q ? `${value} ${q.to}` : '';
  $('rate').textContent = q ? rateText(q) : '—';
  $('quote-fee').textContent = q ? `${feeLabel} fee` : '—';
  $('from-fiat').textContent = q ? fiatEstimate(BigInt(q.sendCents)) : '—';
  $('to-fiat').textContent = q ? fiatEstimate(BigInt(q.receiveCents)) : '—';
  $('quote-until').textContent = q ? priceTime(q.expiresAt) : '—';
  $('open-trade').disabled = !q || tradeView.busy();
  $('submit-swap').disabled = !tradeView.acceptsSwaps || !q || tradeView.busy();
  amount.setAttribute('aria-invalid', String(status.state === 'invalid'));
  const source = $('quote-source');
  source.dataset.state = status.state;
  source.textContent = q
    ? q.state === 'cached'
      ? 'Cached prices'
      : q.state === 'limited'
        ? 'Limited price coverage'
        : 'Prices current'
    : status.state === 'loading'
      ? 'Checking prices…'
      : status.state === 'invalid'
        ? 'Quote unavailable'
        : 'Prices unavailable';
  if ($('note').textContent !== (status.message || '')) $('note').textContent = status.message || '';
  tradeView.render(q);
});

function updateAmount(delay = 0) {
  tradeView.invalidate();
  const places = assets[pair.from].places;
  const parsed = parseAmount(amount.value, places, commaDecimal);
  if (!parsed?.units) {
    // An empty field is not a formatting error, so it gets its own wording.
    const message = parsed
      ? 'Enter an amount greater than zero.'
      : amount.value.trim() === ''
        ? 'Enter an amount to see an estimate.'
        : `Enter an amount like 1.00, with up to ${places} decimal places.`;
    quotes.change(null, message);
  } else quotes.change({ ...pair, amount: parsed.text }, null, delay);
}

function updatePair(from, to, pin = null, routeId = $('deposit-route').value) {
  const previous = { ...pair };
  pair.from = from;
  pair.to = to;
  pinned = pin;
  const select = $('deposit-route');
  select.replaceChildren(
    ...routesFor[from].map((r) => new Option(r.label, r.id)),
    ...(unavailableNetworks[from] || []).map((label) => {
      const option = new Option(`${label} — unavailable`, '');
      option.disabled = true;
      return option;
    }),
  );
  if (routes[routeId]?.asset === from) select.value = routeId;
  $('network-choice').hidden = select.options.length <= 1;
  for (const side of sides) {
    const symbol = pair[side];
    $(side).setAttribute('aria-label', `Choose ${side === 'from' ? 'send' : 'receive'} asset, ${symbol}`);
    $(`${side}-symbol`).textContent = symbol;
    $(`${side}-icon`).src = assets[symbol].icon;
    $(`${side}-network`).textContent = side === 'from' ? routes[select.value].label : assets[symbol].network;
  }
  if (!$('network-choice').hidden)
    $('selected-network-mark').setAttribute('href', networkMark(routes[select.value].label));
  if (previous.to !== to) $('swap-wallet').value = $('swap-tag').value = '';
  $('swap-wallet-label').textContent = `${to} receiving address`;
  $('wallet-coin').src = assets[to].icon;
  $('wallet-network').textContent = `${assets[to].network} network`;
  $('swap-wallet').placeholder = `Your ${to} wallet address`;
  $('swap-tag-row').hidden = to !== 'XRP';
  $('wallet-error').textContent = '';
  if (previous.from === to && previous.to === from) $('reverse').classList.toggle('is-reversed');
  $('route-details').setAttribute('aria-label', `Route details: ${from} to ${to}`);
  // Only the send side has alternative deposit networks; the receive side is fixed by the address format.
  if ($('route-kind'))
    $('route-kind').textContent =
      depositNetwork(from) !== assets[from].network
        ? 'Multi-network'
        : assets[from].network === assets[to].network
          ? 'Same network'
          : 'Cross-network';
  paintPair(from, to);
  updateAmount();
}

function renderOptions() {
  const filter = searchable(search.value.trim());
  const other = picking === 'from' ? 'to' : 'from';
  const list = document.createDocumentFragment();
  for (const [symbol, asset] of directory) {
    const networks = picking === 'from' ? routesFor[symbol].map((r) => r.label) : [asset.network];
    const matches = networks.filter((label) => searchable(label).includes(filter));
    if (!searchable(`${symbol} ${asset.name}`).includes(filter) && !matches.length) continue;
    const row = $('option-template').content.firstElementChild.cloneNode(true);
    row.dataset.symbol = symbol;
    row.querySelector('img').src = asset.icon;
    row.querySelector('b').textContent = asset.name;
    row.querySelector('.option-symbol').textContent = symbol;
    row.querySelector('small').textContent =
      networks.length === 1
        ? `${networks[0]} network`
        : filter && matches.length === 1
          ? `${matches[0]} · ${networks.length} networks`
          : `${networks.length} send networks`;
    row.classList.toggle('has-networks', networks.length > 1);
    row.disabled = pair[other] === symbol;
    const state = row.disabled
      ? other === 'from'
        ? 'Send side'
        : 'Receive side'
      : pair[picking] === symbol
        ? 'Selected'
        : '';
    row.querySelector('.option-state').textContent = state;
    row.setAttribute('aria-pressed', String(pair[picking] === symbol));
    list.append(row);
  }
  $('no-results').hidden = list.childElementCount !== 0;
  const count = list.childElementCount;
  $('asset-count').textContent = `${count} ${count === 1 ? 'coin' : 'coins'}${filter ? ' found' : ''}`;
  $('options').replaceChildren(list);
}

const networkMark = (label) => `assets/network-marks.svg#${label.split(' ')[0].toLowerCase()}`;

function pickerPage(symbol = '') {
  networkCoin = symbol;
  search.closest('label').hidden = Boolean(symbol);
  $('picker-back').hidden = !symbol;
  $('picker-coin').src = coinArt(symbol || pair[picking], picking === 'from' ? 'near' : 'far');
  $('picker-title').textContent = symbol ? `${symbol} send network` : picking === 'from' ? 'Send coin' : 'Receive coin';
  $('options').setAttribute('aria-label', symbol ? 'Deposit networks' : 'Available assets');
  if (!symbol) {
    renderOptions();
  } else {
    const list = document.createDocumentFragment();
    function append(label, id) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'network-option';
      const mark = $('network-option-template').content.cloneNode(true);
      mark.querySelector('use').setAttribute('href', networkMark(label));
      mark.querySelector('strong').textContent = label;
      mark.querySelector('small').textContent = id ? `Deposit credit: ${routes[id].settles}` : 'Unavailable';
      button.append(mark);
      button.disabled = !id;
      if (id) {
        button.dataset.route = id;
        button.setAttribute('aria-pressed', String(symbol === pair.from && id === $('deposit-route').value));
      }
      list.append(button);
    }
    for (const route of routesFor[symbol]) append(route.label, route.id);
    for (const label of unavailableNetworks[symbol] || []) append(label);
    $('asset-count').textContent = 'Match the network in your sending wallet.';
    $('no-results').hidden = true;
    $('options').replaceChildren(list);
    const options = $('options');
    (options.querySelector('[aria-pressed="true"]') || options.firstElementChild).focus();
  }
  if (!symbol) $('options').scrollTop = 0;
}

function choose(side) {
  picking = side;
  search.value = '';
  pickerPage();
  picker.showModal();
  if (matchMedia('(pointer: fine)').matches) search.focus();
}

function summary(entries) {
  const list = document.createElement('dl');
  list.className = 'summary';
  list.append(defRows(entries));
  return list;
}

function showPanel(title, ...content) {
  $('panel-title').textContent = title;
  $('panel-body').replaceChildren(...content);
  details.showModal();
}

const panels = {
  route: () => {
    const networks = summary([
      ['Send network', routes[$('deposit-route').value].label],
      ['Receive network', assets[pair.to].network],
    ]);
    for (const [index, side] of sides.entries()) {
      const icon = new Image(32, 32);
      icon.src = assets[pair[side]].icon;
      icon.alt = '';
      networks.children[index].prepend(icon);
    }
    showPanel('Route details', networks);
  },
};

$('deposit-route').addEventListener('change', () => {
  $('from-network').textContent = routes[$('deposit-route').value].label;
  $('selected-network-mark').setAttribute('href', networkMark(routes[$('deposit-route').value].label));
  tradeView.invalidate();
});
amount.addEventListener('input', () => {
  pinned = null;
  updateAmount(180);
});
amount.addEventListener('blur', () => {
  const parsed = parseAmount(amount.value, assets[pair.from].places, commaDecimal);
  if (parsed) amount.value = parsed.text;
});
$('from').addEventListener('click', () => choose('from'));
$('to').addEventListener('click', () => choose('to'));
$('assets-nav').addEventListener('click', () => choose('from'));
$('picker-back').addEventListener('click', () => {
  const symbol = networkCoin;
  pickerPage();
  $('options').querySelector(`[data-symbol="${symbol}"]`).focus();
});
search.addEventListener('input', renderOptions);
$('clear-search').addEventListener('click', () => {
  search.value = '';
  renderOptions();
  search.focus();
});
picker.addEventListener('keydown', (event) => {
  const inSearch = event.target === search;
  const inList = $('options').contains(event.target);
  if (!inSearch && !inList) return;
  if (!['ArrowDown', 'ArrowUp', ...(inList ? ['Home', 'End'] : [])].includes(event.key)) return;
  const options = [...$('options').querySelectorAll('button:enabled')];
  if (!options.length) return;
  event.preventDefault();
  const index = options.indexOf(event.target);
  const next =
    event.key === 'Home'
      ? 0
      : event.key === 'End'
        ? options.length - 1
        : event.key === 'ArrowDown'
          ? Math.min(index + 1, options.length - 1)
          : index < 0
            ? options.length - 1
            : Math.max(index - 1, 0);
  options[next].focus();
});
$('options').addEventListener('click', (event) => {
  const row = event.target.closest('button');
  if (!row || row.disabled || picker.hasAttribute('data-leaving')) return;
  const symbol = networkCoin || row.dataset.symbol;
  if (picking === 'from' && !networkCoin && routesFor[symbol].length > 1) {
    pickerPage(symbol);
    return;
  }
  updatePair(picking === 'from' ? symbol : pair.from, picking === 'to' ? symbol : pair.to, null, row.dataset.route);
  closeDialog(picker);
});
$('reverse').addEventListener('click', () => {
  const result = quotes.current();
  let pin = null;
  if (result) {
    const back = pinned?.send === result.send ? pinned.text : result.receive;
    const reversed = parseAmount(back, assets[pair.to].places);
    if (!reversed) {
      $('note').textContent =
        'The payout is too long for the send field. Enter a smaller amount to reverse this quote.';
      return;
    }
    pin = { send: reversed.text, text: result.send };
    amount.value = back;
  }
  updatePair(pair.to, pair.from, pin);
});
for (const side of sides) $(`mint-${side}`)?.addEventListener('click', () => choose(side));
$('trade').addEventListener('submit', (event) => {
  event.preventDefault();
  if (!tradeView.acceptsSwaps || tradeView.busy()) return;
  const result = quotes.current();
  const parsed = parseAmount(amount.value, assets[pair.from].places, commaDecimal);
  if (!result || result.send !== parsed?.text || result.from !== pair.from || result.to !== pair.to) return;
  amount.value = result.send;
  tradeView.submit(result);
});
$('open-trade').addEventListener('click', () => {
  const q = quotes.current();
  if (q && !tradeView.busy()) tradeView.open(q);
});
for (const button of document.querySelectorAll('[data-panel]')) {
  button.addEventListener('click', panels[button.dataset.panel]);
}
wireDialog(picker);
wireDialog(details);
$('back').addEventListener('click', () => closeDialog(details));
updatePair(pair.from, pair.to);
