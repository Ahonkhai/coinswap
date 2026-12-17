import { useEffect, useRef, useState } from 'react';
import { coins, coinById, assetFor, networks, networkLabel, type Asset, type Coin } from '../data/assets';
import { Coin3D, TokenIcon } from './TokenIcon';

interface Props {
  value: Asset;
  onChange: (a: Asset) => void;
  label: string; // accessible label of the trigger button
  title: string; // "Send coin" / "Receive coin"
}

const Chevron = ({ dir = 'right' }: { dir?: 'right' | 'down' | 'left' }) => (
  <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden style={{ transform: dir === 'down' ? 'rotate(90deg)' : dir === 'left' ? 'rotate(180deg)' : undefined }}>
    <path d="M4.5 3 7.5 6l-3 3" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

export function TokenSelect({ value, onChange, label, title }: Props) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const [drill, setDrill] = useState<Coin | null>(null); // coin whose networks are shown
  const searchRef = useRef<HTMLInputElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLUListElement>(null);

  useEffect(() => {
    if (listRef.current) listRef.current.scrollTop = 0;
  }, [drill]);

  function close() {
    setOpen(false);
    setQ('');
    setDrill(null);
    triggerRef.current?.focus();
  }

  // Keep the page behind the sheet from scrolling while it is open.
  useEffect(() => {
    if (!open) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prev;
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    // On phones, don't pop the keyboard up over the list straight away.
    if (window.matchMedia('(min-width: 821px)').matches) searchRef.current?.focus();
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && (drill ? setDrill(null) : close());
    document.addEventListener('keydown', esc);
    return () => document.removeEventListener('keydown', esc);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, drill]);

  const needle = q.trim().toLowerCase();
  const matches = (c: Coin) =>
    !needle ||
    c.name.toLowerCase().includes(needle) ||
    c.symbol.toLowerCase().includes(needle) ||
    c.networks.some((n) => networks[n].name.toLowerCase().includes(needle) || networks[n].tokenStandard?.toLowerCase().includes(needle));
  const list = coins.filter(matches);
  const verb = title.toLowerCase().startsWith('send') ? 'send' : 'receive';

  function choose(c: Coin) {
    if (c.networks.length > 1) {
      setDrill(c);
      return;
    }
    onChange(assetFor(c.id, c.networks[0]));
    close();
  }

  return (
    <div className="token-select">
      <button ref={triggerRef} type="button" className="token-btn" aria-label={label} aria-haspopup="dialog" onClick={() => setOpen(true)}>
        <TokenIcon asset={value} size={26} showNetwork={false} />
        <span className="token-btn-sym">{value.symbol}</span>
        <Chevron dir="down" />
      </button>

      {open && (
        <div className="picker-backdrop" onMouseDown={(e) => e.target === e.currentTarget && close()}>
          <div className="picker" role="dialog" aria-modal="true" aria-label={title}>
            <span className="picker-handle" aria-hidden />
            <div className="picker-head">
              {drill ? (
                <button type="button" className="picker-back" onClick={() => setDrill(null)} aria-label="Back to coins">
                  <Chevron dir="left" />
                </button>
              ) : (
                <span className="picker-coin"><Coin3D asset={value} silver /></span>
              )}
              <h2>{drill ? `${drill.name} network` : title}</h2>
              <button type="button" className="picker-close" onClick={close} aria-label="Close">
                <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden><path d="M2 2l10 10M12 2 2 12" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" /></svg>
              </button>
            </div>

            {!drill && (
              <label className="picker-search">
                <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden><circle cx="10.5" cy="10.5" r="6.5" fill="none" stroke="currentColor" strokeWidth="2" /><path d="m15.5 15.5 5 5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /></svg>
                <input ref={searchRef} placeholder="Search coin, symbol or network" value={q} onChange={(e) => setQ(e.target.value)} />
              </label>
            )}

            <div className="picker-count">
              {drill ? `${drill.networks.length} ${verb} networks` : `${list.length} ${list.length === 1 ? 'coin' : 'coins'}`}
            </div>

            <ul className="picker-list" ref={listRef}>
              {!drill &&
                list.map((c) => {
                  const a = assetFor(c.id, c.networks[0]);
                  const multi = c.networks.length > 1;
                  const selected = value.coinId === c.id;
                  return (
                    <li key={c.id}>
                      <button type="button" className={selected ? 'selected' : ''} onClick={() => choose(c)} aria-current={selected || undefined}>
                        <TokenIcon asset={a} size={44} showNetwork={false} />
                        <span className="picker-text">
                          <span className="picker-name"><strong>{c.name}</strong> <small>{c.symbol}</small></span>
                          <span className="picker-sub">{multi ? `${c.networks.length} ${verb} networks` : networkLabel(c.id, c.networks[0])}</span>
                        </span>
                        {multi && <Chevron />}
                      </button>
                    </li>
                  );
                })}
              {!drill && list.length === 0 && <li className="picker-empty">No coins match “{q}”.</li>}

              {drill &&
                drill.networks.map((n) => {
                  const a = assetFor(drill.id, n);
                  const selected = value.key === a.key;
                  return (
                    <li key={n}>
                      <button type="button" className={selected ? 'selected' : ''} onClick={() => { onChange(a); close(); }} aria-current={selected || undefined}>
                        <TokenIcon asset={a} size={44} showNetwork />
                        <span className="picker-text">
                          <span className="picker-name"><strong>{networks[n].name}</strong>{networks[n].tokenStandard && <small>{networks[n].tokenStandard}</small>}</span>
                          <span className="picker-sub">{coinById(drill.id).symbol} on {networkLabel(drill.id, n)}</span>
                        </span>
                      </button>
                    </li>
                  );
                })}
              {drill &&
                (drill.unavailable ?? []).map((n) => (
                  <li key={n}>
                    <button type="button" disabled>
                      <TokenIcon asset={{ ...assetFor(drill.id, drill.networks[0]), network: n }} size={44} showNetwork />
                      <span className="picker-text">
                        <span className="picker-name"><strong>{networks[n].name}</strong>{networks[n].tokenStandard && <small>{networks[n].tokenStandard}</small>}</span>
                        <span className="picker-sub">Unavailable</span>
                      </span>
                    </button>
                  </li>
                ))}
            </ul>
          </div>
        </div>
      )}
    </div>
  );
}
