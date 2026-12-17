import { useEffect, useState } from 'react';
import { brand } from './config/brand';
import { fetchPrices, initialPrices, type PriceMap } from './lib/prices';
import { SwapCard } from './components/SwapCard';
import { AssetsPage } from './components/AssetsPage';
import { InfoPage, infoSlugs } from './components/InfoPage';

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

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem('theme', theme);
  }, [theme]);
  useEffect(() => localStorage.setItem('sound', sound ? 'on' : 'off'), [sound]);

  // Refresh prices every quote window.
  useEffect(() => {
    let ctrl = new AbortController();
    const load = () => {
      ctrl.abort();
      ctrl = new AbortController();
      fetchPrices(ctrl.signal)
        .then((p) => {
          setPrices(p);
          setPricesLive(true);
          setQuotedAt(Date.now());
        })
        .catch((e) => e.name !== 'AbortError' && console.warn('Price refresh failed', e));
    };
    load();
    const t = setInterval(load, brand.quoteTtlSeconds * 1000);
    return () => {
      clearInterval(t);
      ctrl.abort();
    };
  }, []);

  const page = infoSlugs.includes(route) ? 'info' : route === 'assets' ? 'assets' : 'exchange';

  return (
    <div className="app">
      <div className="bg" aria-hidden />
      <header className="top">
        <div className="wrap top-inner">
          <a href="#/" className="logo">
            <svg width="28" height="28" viewBox="0 0 32 32" aria-hidden>
              <path d="M3 20c4 0 4-3 8-3s4 3 8 3 4-3 8-3" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" />
              <path d="M3 26c4 0 4-3 8-3s4 3 8 3 4-3 8-3" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" opacity=".45" />
              <path d="M9 14 16 5l7 9z" fill="var(--accent)" />
            </svg>
            {brand.name}
          </a>
          <nav>
            <a href="#/" className={page === 'exchange' ? 'on' : ''}>Exchange</a>
            <a href="#/assets" className={page === 'assets' ? 'on' : ''}>Assets</a>
          </nav>
          <div className="top-actions">
            {brand.telegramUrl && <a className="tg" href={brand.telegramUrl} target="_blank" rel="noreferrer">Telegram</a>}
            <button className="icon-btn" onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')} aria-label={`Switch to ${theme === 'dark' ? 'light' : 'dark'} mode`}>
              {theme === 'dark' ? (
                <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden><circle cx="12" cy="12" r="4.5" fill="none" stroke="currentColor" strokeWidth="1.8" /><path d="M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" /></svg>
              ) : (
                <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden><path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" /></svg>
              )}
            </button>
          </div>
        </div>
      </header>

      <main className="wrap">
        {page === 'exchange' && (
          <>
            <section className="hero">
              <h1>Cross-chain swaps, <em>without the detours</em></h1>
              <p>{brand.tagline}. No account, no sign-up.</p>
            </section>
            <SwapCard prices={prices} pricesLive={pricesLive} quotedAt={quotedAt} sound={sound} />
          </>
        )}
        {page === 'assets' && <AssetsPage prices={prices} onSwap={() => (window.location.hash = '#/')} />}
        {page === 'info' && <InfoPage slug={route} />}
      </main>

      <footer className="foot">
        <div className="wrap foot-inner">
          <span className="foot-brand">© {new Date().getFullYear()} {brand.name}</span>
          <button className="sound" onClick={() => setSound(!sound)} aria-pressed={sound}>
            {sound ? 'Sound on' : 'Sound off'}
          </button>
          <nav>
            <a href="#/help">Help</a>
            <a href="#/privacy">Privacy</a>
            <a href="#/terms">Terms</a>
            <a href="#/legal">Legal</a>
          </nav>
        </div>
      </footer>
    </div>
  );
}
