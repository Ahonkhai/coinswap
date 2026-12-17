import type { CSSProperties } from 'react';
import type { Asset } from '../data/assets';
import { networks } from '../data/assets';

// Coin glyphs drawn in SVG (no third-party logo files).
// `mono` renders in currentColor, for embossing on the 3D coins.
function Glyph({ symbol, mono = false }: { symbol: string; mono?: boolean }) {
  switch (symbol) {
    case 'SOL':
      return (
        <svg viewBox="0 0 24 24" aria-hidden>
          {!mono && (
            <defs>
              <linearGradient id="solg" x1="0" x2="1" y1="1" y2="0">
                <stop offset="0" stopColor="#9945ff" />
                <stop offset="1" stopColor="#19fb9b" />
              </linearGradient>
            </defs>
          )}
          {[6.5, 11, 15.5].map((y, i) => (
            <path key={i} d={i === 1 ? `M7 ${y}h11l-2 2.4H5z` : `M5 ${y + 2.4}h11l2-2.4H7z`} fill={mono ? 'currentColor' : 'url(#solg)'} />
          ))}
        </svg>
      );
    case 'ETH':
      return (
        <svg viewBox="0 0 24 24" aria-hidden>
          <path d="M12 2.5 6.3 12.1 12 15.5l5.7-3.4z" fill={mono ? 'currentColor' : '#fff'} />
          <path d="M12 16.6 6.3 13.2 12 21.5l5.7-8.3z" fill={mono ? 'currentColor' : '#fff'} opacity=".8" />
          <path d="M12 2.5v13l5.7-3.4z" fill={mono ? '#000' : '#c9d0ff'} opacity={mono ? 0.12 : 0.6} />
          <path d="M12 16.6v4.9l5.7-8.3z" fill={mono ? '#000' : '#c9d0ff'} opacity={mono ? 0.12 : 0.6} />
        </svg>
      );
    case 'XRP':
      return (
        <svg viewBox="0 0 24 24" aria-hidden fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
          <path d="M5 5.5 9.5 10a3.5 3.5 0 0 0 5 0L19 5.5M5 18.5 9.5 14a3.5 3.5 0 0 1 5 0l4.5 4.5" style={mono ? undefined : { stroke: '#fff' }} />
        </svg>
      );
    case 'SUI':
      return (
        <svg viewBox="0 0 24 24" aria-hidden>
          <path d="M12 3.5c3 3.6 6 7 6 10.3a6 6 0 0 1-12 0C6 10.5 9 7.1 12 3.5z" fill="none" stroke={mono ? 'currentColor' : '#fff'} strokeWidth="2" />
          <path d="M9 14.5c1.6 1.4 4.4 1.4 6 0" fill="none" stroke={mono ? 'currentColor' : '#fff'} strokeWidth="1.8" strokeLinecap="round" />
        </svg>
      );
    case 'XMR':
      return (
        <svg viewBox="0 0 24 24" aria-hidden>
          <path d="M3.5 15V5.5L12 13l8.5-7.5V15" fill="none" stroke={mono ? 'currentColor' : '#fff'} strokeWidth="2.6" strokeLinejoin="round" />
          {!mono && <path d="M2 15h6l4 3.5 4-3.5h6a10 10 0 0 1-20 0z" fill="#4c4c4c" />}
        </svg>
      );
    case 'USDC':
      return (
        <svg viewBox="0 0 24 24" aria-hidden fill="none" stroke={mono ? 'currentColor' : '#fff'} strokeLinecap="round">
          <path d="M8.5 4.6a8 8 0 0 0 0 14.8M15.5 4.6a8 8 0 0 1 0 14.8" strokeWidth="1.8" />
          <path d="M14.3 9.6c-.3-1-1.2-1.6-2.3-1.6-1.4 0-2.4.8-2.4 1.9 0 2.6 4.9 1.4 4.9 4.1 0 1.1-1 2-2.5 2-1.3 0-2.3-.7-2.5-1.7M12 6.5V8M12 16v1.5" strokeWidth="1.7" />
        </svg>
      );
    case 'USDT':
      return (
        <svg viewBox="0 0 24 24" aria-hidden fill={mono ? 'currentColor' : '#fff'}>
          <path d="M5.5 5.5h13v3h-5v2.1c3 .2 5.2.9 5.2 1.7s-2.2 1.5-5.2 1.7V19h-3v-5c-3-.2-5.2-.9-5.2-1.7s2.2-1.5 5.2-1.7V8.5h-5zm8 6.2v1.2c2.1-.1 3.6-.4 3.6-.6s-1.5-.5-3.6-.6zm-3 0c-2.1.1-3.6.4-3.6.6s1.5.5 3.6.6z" />
        </svg>
      );
    case 'AVAX':
      return (
        <svg viewBox="0 0 24 24" aria-hidden fill={mono ? 'currentColor' : '#fff'}>
          <path d="M11 5.2a1.1 1.1 0 0 1 2 0l1.6 2.8-5.5 9.6H5.4a1.1 1.1 0 0 1-1-1.7zM15.8 10.2a1.1 1.1 0 0 1 1.9 0l2.9 5.1a1.1 1.1 0 0 1-1 1.7h-5.8a1.1 1.1 0 0 1-1-1.7z" />
        </svg>
      );
    default: {
      const ch: Record<string, string> = { BTC: '₿', DOGE: 'Ð', LTC: 'Ł', TRX: 'T', BNB: 'B', ADA: '₳', SHIB: 'S' };
      return <span className="glyph-text">{ch[symbol] ?? symbol[0]}</span>;
    }
  }
}

const iconBg: Record<string, string> = {
  SOL: '#0b0b12', ETH: '#627eea', BTC: '#f7931a', DOGE: '#c2a633', XRP: '#23292f', XMR: '#ff6600',
  SUI: '#4da2ff', USDT: '#26a17b', USDC: '#2775ca', AVAX: '#e84142', ADA: '#0033ad', BNB: '#f0b90b', SHIB: '#e5733a', LTC: '#345d9d',
};

export { Glyph };

export function TokenIcon({ asset, size = 28, showNetwork = true }: { asset: Asset; size?: number; showNetwork?: boolean }) {
  const multiNetwork = ['USDT', 'USDC', 'ETH'].includes(asset.symbol);
  return (
    <span className="token-icon" style={{ width: size, height: size, background: iconBg[asset.symbol] ?? asset.color, fontSize: size * 0.6 }}>
      <Glyph symbol={asset.symbol} />
      {showNetwork && multiNetwork && (
        <span className="token-net" title={networks[asset.network].name} style={{ fontSize: Math.max(7, size * 0.2) }}>
          {networks[asset.network].name[0]}
        </span>
      )}
    </span>
  );
}

// Reeded coin edge: a stack of 1px offset shadows alternating light/dark.
const EDGE = Array.from({ length: 16 }, (_, i) => {
  const shade = i % 2 ? 'color-mix(in srgb, var(--c) 62%, #000)' : 'color-mix(in srgb, var(--c) 82%, #000)';
  return `${i + 1}px ${(i + 1) * 0.15}px 0 ${shade}`;
}).join(', ');

// Large tilted metallic coin for the swap-route panel, built with CSS.
export function Coin3D({ asset }: { asset: Asset }) {
  return (
    <span className="coin3d" style={{ '--c': asset.color } as CSSProperties}>
      <span className="coin-edge" style={{ boxShadow: EDGE }} />
      <span className="coin-face">
        <span className="coin-ring" />
        <span className="coin-glyph">
          <Glyph symbol={asset.symbol} mono />
        </span>
        <span className="coin-sheen" />
      </span>
    </span>
  );
}
