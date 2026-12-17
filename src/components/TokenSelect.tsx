import { useEffect, useRef, useState } from 'react';
import { assets, networks, type Asset } from '../data/assets';
import { TokenIcon } from './TokenIcon';

interface Props {
  value: Asset;
  exclude?: string;
  onChange: (a: Asset) => void;
  label: string;
}

export function TokenSelect({ value, exclude, onChange, label }: Props) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', esc);
    };
  }, [open]);

  const needle = q.trim().toLowerCase();
  const list = assets.filter(
    (a) =>
      a.key !== exclude &&
      (!needle ||
        a.symbol.toLowerCase().includes(needle) ||
        a.name.toLowerCase().includes(needle) ||
        networks[a.network].name.toLowerCase().includes(needle)),
  );

  return (
    <div className="token-select" ref={ref}>
      <button type="button" className="token-btn" aria-label={label} aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <TokenIcon asset={value} size={26} />
        <span className="token-btn-sym">{value.symbol}</span>
        <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden><path d="M3 4.5 6 7.5 9 4.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" /></svg>
      </button>
      {open && (
        <div className="token-menu" role="listbox">
          <input autoFocus className="token-search" placeholder="Search coin or network" value={q} onChange={(e) => setQ(e.target.value)} />
          <ul>
            {list.map((a) => (
              <li key={a.key}>
                <button
                  type="button"
                  role="option"
                  aria-selected={a.key === value.key}
                  className={a.key === value.key ? 'active' : ''}
                  onClick={() => {
                    onChange(a);
                    setOpen(false);
                    setQ('');
                  }}
                >
                  <TokenIcon asset={a} size={28} />
                  <span className="token-row-text">
                    <strong>{a.symbol}</strong>
                    <small>{a.name}</small>
                  </span>
                  <span className="chip">{networks[a.network].name}</span>
                </button>
              </li>
            ))}
            {list.length === 0 && <li className="empty">No matches</li>}
          </ul>
        </div>
      )}
    </div>
  );
}
