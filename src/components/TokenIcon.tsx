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
    default: {
      const ch: Record<string, string> = { BTC: '₿', USDT: '₮', USDC: '$', DOGE: 'Ð', LTC: 'Ł', TRX: 'T', BNB: 'B' };
      return <span className="glyph-text">{ch[symbol] ?? symbol[0]}</span>;
    }
  }
}

const iconBg: Record<string, string> = { SOL: '#0b0b12', ETH: '#627eea', BTC: '#f7931a', DOGE: '#c2a633' };

export function TokenIcon({ asset, size = 28, showNetwork = true }: { asset: Asset; size?: number; showNetwork?: boolean }) {
  const multiNetwork = asset.symbol === 'USDT' || asset.symbol === 'USDC';
  return (
    <span className="token-icon" style={{ width: size, height: size, background: iconBg[asset.symbol] ?? asset.color, fontSize: size * 0.6 }}>
      <Glyph symbol={asset.symbol} />
      {showNetwork && multiNetwork && (
        <span className="token-net" title={networks[asset.network].name}>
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
