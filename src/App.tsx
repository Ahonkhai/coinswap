import { useCallback, useEffect, useState, type ReactElement } from 'react';
import { brand } from './config/brand';
import { fetchPrices, initialPrices, type PriceMap } from './lib/prices';
import { SwapCard } from './components/SwapCard';
import { CoinMarks } from './components/CoinMarks';
import { assetByKey, type Asset } from './data/assets';
import { AssetsPage } from './components/AssetsPage';
import { HelpPage } from './components/InfoPage';
import { LegalPage, PrivacyPage, SupportPage, TermsPage } from './components/DocPages';
import { SupportDesk } from './components/SupportDesk';
import { ChatWidget } from './components/ChatWidget';
import { OrderPage } from './components/OrderPage';
import { API_URL, getServerConfig, type ServerConfig } from './lib/api';

type Theme = 'dark' | 'light';

function useHashRoute() {
  const read = () => window.location.hash.replace(/^#\/?/, '') || 'exchange';
  const [route, setRoute] = useState(read);
  useEffect(() => {
    const on = () => {
      setRoute(read());
      window.scrollTo(0, 0);
    };
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  return route;
}

export default function App() {
  const route = useHashRoute();
  const [theme, setTheme] = useState<Theme>(() => (localStorage.getItem('theme') as Theme) || 'dark');
  const [sound, setSound] = useState(() => localStorage.getItem('sound') === 'on');
  const [prices, setPrices] = useState<PriceMap>(initialPrices);
  const [pricesLive, setPricesLive] = useState(false);
  const [quotedAt, setQuotedAt] = useState(() => Date.now());
  const [pair, setPair] = useState<{ from: Asset; to: Asset }>(() => ({ from: assetByKey('SOL'), to: assetByKey('ETH') }));
  const onPairChange = useCallback((from: Asset, to: Asset) => setPair({ from, to }), []);
  // Coin picked from the Assets page's Swap button, pre-selected as "You send".
  const [preset, setPreset] = useState<{ key: string; n: number } | null>(null);

  // Swap server settings (supported coins, whether swaps are open). Refreshed every minute.
  const [server, setServer] = useState<ServerConfig | null>(null);
  useEffect(() => {
    if (!API_URL) return;
    let stop = false;
    const load = () =>
      getServerConfig()
        .then((c) => !stop && setServer(c))
        .catch(() => !stop && setServer(null));
    load();
    const t = setInterval(load, 60_000);
    return () => {
      stop = true;
      clearInterval(t);
    };
  }, []);
  const [quoteProblem, setQuoteProblem] = useState(false);
  const [checking, setChecking] = useState(true); // fetching fresh prices for the selected pair
  const [lastPriceOk, setLastPriceOk] = useState(0);
  const [priceFailed, setPriceFailed] = useState(false);
  // Prices count as down if the feed has failed and we have nothing recent to show.
  const pricesDown = priceFailed && Date.now() - lastPriceOk > brand.quoteTtlSeconds * 2000;
  const statusLine = pricesDown
    ? { text: 'Prices unavailable', tone: 'bad' }
    : checking || !pricesLive
      ? { text: 'Checking prices…', tone: 'checking' }
      : quoteProblem
        ? { text: 'Quote unavailable', tone: 'idle' }
        : { text: 'Quote available', tone: 'ok' };

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem('theme', theme);
  }, [theme]);
  useEffect(() => localStorage.setItem('sound', sound ? 'on' : 'off'), [sound]);

  const markPricesOk = useCallback((p: PriceMap) => {
    setPrices((prev) => ({ ...prev, ...p }));
    setPricesLive(true);
    setPriceFailed(false);
    setLastPriceOk(Date.now());
    setQuotedAt(Date.now());
  }, []);
  const markPricesFailed = useCallback((e: Error) => {
    if (e.name === 'AbortError') return;
    console.warn('Price refresh failed', e);
    setPriceFailed(true);
  }, []);

  // Quiet background refresh of every coin once per quote window.
  useEffect(() => {
    let ctrl = new AbortController();
    const load = () => {
      ctrl.abort();
      ctrl = new AbortController();
      fetchPrices(undefined, ctrl.signal).then(markPricesOk).catch(markPricesFailed);
    };
    load();
    const t = setInterval(load, brand.quoteTtlSeconds * 1000);
    return () => {
      clearInterval(t);
      ctrl.abort();
    };
  }, [markPricesOk, markPricesFailed]);

  // Whenever the pair changes, check that pair's prices right now and hold the
  // quote back until fresh prices are in. A short minimum keeps the
  // "Checking prices" state readable instead of flickering.
  const pairKey = `${pair.from.coingeckoId}|${pair.to.coingeckoId}`;
  useEffect(() => {
    const ctrl = new AbortController();
    const [a, b] = pairKey.split('|');
    setChecking(true);
    const minWait = new Promise((r) => setTimeout(r, 600));
    Promise.all([fetchPrices([a, b], ctrl.signal), minWait])
      .then(([p]) => markPricesOk(p))
      .catch(markPricesFailed)
      .finally(() => !ctrl.signal.aborted && setChecking(false));
    return () => ctrl.abort();
  }, [pairKey, markPricesOk, markPricesFailed]);

  const docPages: Record<string, (() => ReactElement) | undefined> = {
    help: HelpPage,
    support: SupportPage,
    privacy: PrivacyPage,
    terms: TermsPage,
    legal: LegalPage,
  };
  const DocView = docPages[route];
  // Private order links look like #/order/12?t=<key>
  const orderMatch = route.match(/^order\/(\d+)\?t=([^&]+)/);
  const page = orderMatch ? 'order' : /^desk(\?|$)/.test(route) ? 'desk' : DocView ? 'doc' : route === 'assets' ? 'assets' : 'exchange';
  const plain = page === 'doc' || page === 'order' || page === 'desk'; // text pages: flat background, simple header and footer
  const footLinks: [string, string][] = [
    ['help', 'Help'],
    ['support', 'Support'],
    ['privacy', 'Privacy'],
    ['terms', 'Terms of Service'],
    ['legal', 'Legal'],
  ];

  return (
    <div className={`app${plain ? ' plain' : ''}`}>
      {!plain && <Backdrop />}
      {page === 'exchange' && <CoinMarks from={pair.from} to={pair.to} />}
      <header className="top">
        <div className="wrap top-inner">
          <a href="#/" className="logo" aria-label={`${brand.displayName} home`}>
            <svg width="34" height="24" viewBox="0 0 34 24" aria-hidden>
              <circle cx="12" cy="12" r="9" fill="none" stroke="var(--mint)" strokeWidth="2.6" />
              <circle cx="22" cy="12" r="9" fill="none" stroke="var(--mint)" strokeWidth="2.6" />
              <defs>
                <linearGradient id="logo-lens" x1="0" x2="1" y1="0" y2="0">
                  <stop offset="0" stopColor="#f7b2a6" />
                  <stop offset="0.5" stopColor="#e6a3c4" />
                  <stop offset="1" stopColor="#a9b6f2" />
                </linearGradient>
              </defs>
              <path d="M17 4.6a9 9 0 0 1 0 14.8 9 9 0 0 1 0-14.8z" fill="url(#logo-lens)" />
            </svg>
            {brand.name}
          </a>
          {plain ? (
            <nav className="nav-plain">
              <a href="#/">Exchange</a>
            </nav>
          ) : (
            <nav>
              <a href="#/" className={page === 'exchange' ? 'on' : ''}>Exchange</a>
              <a href="#/assets" className={page === 'assets' ? 'on' : ''}>Assets</a>
            </nav>
          )}
          <div className="top-actions">
            {!plain && (
              <a className="tg" href={brand.telegramUrl} target="_blank" rel="noreferrer">
                <svg width="15" height="15" viewBox="0 0 24 24" aria-hidden><path d="M21 4 3 11l6 2.2M21 4l-3 16-6.5-5M21 4 9 13.2m0 0V19l2.5-4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" strokeLinecap="round" /></svg>
                Telegram news
              </a>
            )}
            <div className="theme-switch" role="group" aria-label="Color theme">
              <button className={theme === 'light' ? 'on' : ''} onClick={() => setTheme('light')} aria-label="Light mode" aria-pressed={theme === 'light'}>
                <svg width="13" height="13" viewBox="0 0 24 24" aria-hidden><circle cx="12" cy="12" r="4" fill="none" stroke="currentColor" strokeWidth="2" /><path d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /></svg>
              </button>
              <button className={theme === 'dark' ? 'on' : ''} onClick={() => setTheme('dark')} aria-label="Dark mode" aria-pressed={theme === 'dark'}>
                <svg width="13" height="13" viewBox="0 0 24 24" aria-hidden><path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" /></svg>
              </button>
            </div>
          </div>
        </div>
      </header>

      <main className="wrap">
        {page === 'exchange' && (
          <>
            <h1 className="hero">{brand.headline}</h1>
            {statusLine && (
              <p className={`hero-status ${statusLine.tone}`} role="status">
                <span className="dot" aria-hidden />
                {statusLine.text}
              </p>
            )}
            <SwapCard prices={prices} pricesLive={pricesLive} quotedAt={quotedAt} sound={sound} onPairChange={onPairChange} onQuoteProblem={setQuoteProblem} pricesDown={pricesDown} checking={checking && !pricesDown} server={server} preset={preset} />
          </>
        )}
        {page === 'assets' && (
          <AssetsPage
            prices={prices}
            onSwap={(key) => {
              setPreset({ key, n: Date.now() });
              window.location.hash = '#/';
            }}
          />
        )}
        {page === 'doc' && DocView && <DocView />}
        {orderMatch && <OrderPage id={Number(orderMatch[1])} token={decodeURIComponent(orderMatch[2])} server={server} />}
        {page === 'desk' && <SupportDesk />}
      </main>
      {page !== 'desk' && <ChatWidget />}

      <footer className="foot">
        <div className="wrap foot-inner">
          <span className="foot-brand">{brand.displayName}</span>
          {!plain && (
            <>
              <button className="sound" onClick={() => setSound(!sound)} aria-pressed={sound}>
                <svg width="15" height="15" viewBox="0 0 24 24" aria-hidden>
                  <path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" />
                  {sound ? <path d="M15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" /> : <path d="M15.5 12h0" />}
                </svg>
                {sound ? 'Sound on' : 'Sound off'}
              </button>
              <a className="foot-support" href="#/support">Support</a>
            </>
          )}
          <nav>
            {footLinks
              .filter(([slug]) => plain || slug !== 'support')
              .map(([slug, label]) => (
                <a key={slug} href={`#/${slug}`} className={route === slug ? 'on' : ''} aria-current={route === slug ? 'page' : undefined}>
                  {label}
                </a>
              ))}
            <a href="#/assets" className="foot-assets">Assets</a>
          </nav>
        </div>
      </footer>
    </div>
  );
}

// Fine string-art curves and sparkles behind the page.
function Backdrop() {
  const bundle = (n: number, f: (i: number) => string) => Array.from({ length: n }, (_, i) => <path key={i} d={f(i)} />);
  return (
    <svg className="backdrop" viewBox="0 0 1920 1000" preserveAspectRatio="xMidYMid slice" aria-hidden>
      <g className="strings">
        {bundle(22, (i) => `M-200 ${560 + i * 9} C 150 ${300 + i * 6}, 250 ${20 + i * 3}, 520 ${-40 + i * 2}`)}
        {bundle(22, (i) => `M60 ${-60 + i * 2} C 300 ${10 + i * 4}, 500 ${180 + i * 6}, 760 ${460 + i * 8} S 1300 ${1000 + i * 4}, 1600 ${1100}`)}
        {bundle(22, (i) => `M2120 ${180 + i * 9} C 1800 ${260 + i * 7}, 1500 ${600 + i * 4}, 1250 ${1100 + i * 2}`)}
        {bundle(14, (i) => `M1300 1100 C 1500 ${700 + i * 8}, 1700 ${560 + i * 8}, 2100 ${520 + i * 10}`)}
      </g>
      <g className="sparkles">
        {[[230, 95], [262, 330], [262, 660], [1735, 112], [1644, 436], [1644, 736]].map(([x, y], i) => (
          <path key={i} d={`M${x} ${y - 8} Q ${x} ${y} ${x + 8} ${y} Q ${x} ${y} ${x} ${y + 8} Q ${x} ${y} ${x - 8} ${y} Q ${x} ${y} ${x} ${y - 8}z`} />
        ))}
      </g>
    </svg>
  );
}
