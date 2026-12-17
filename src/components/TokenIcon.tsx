import type { Asset } from '../data/assets';
import { networks } from '../data/assets';

// Simple glyphs drawn in SVG (no third-party logo files).
function Glyph({ symbol }: { symbol: string }) {
  switch (symbol) {
    case 'SOL':
      return (
        <svg viewBox="0 0 24 24" aria-hidden>
          <defs>
            <linearGradient id="solg" x1="0" x2="1" y1="1" y2="0">
              <stop offset="0" stopColor="#9945ff" />
              <stop offset="1" stopColor="#19fb9b" />
            </linearGradient>
          </defs>
          {[6.5, 11, 15.5].map((y, i) => (
            <path key={i} d={i === 1 ? `M7 ${y}h11l-2 2.4H5z` : `M5 ${y + 2.4}h11l2-2.4H7z`} fill="url(#solg)" />
          ))}
        </svg>
      );
    case 'ETH':
      return (
        <svg viewBox="0 0 24 24" aria-hidden>
          <path d="M12 3 6.5 12.2 12 15.4l5.5-3.2z" fill="#fff" />
          <path d="M12 16.5 6.5 13.3 12 21l5.5-7.7z" fill="#fff" opacity=".75" />
          <path d="M12 3v12.4l5.5-3.2z" fill="#c9d0ff" opacity=".6" />
        </svg>
      );
    default:
      return <span className="glyph-text">{symbol === 'BTC' ? '₿' : symbol === 'USDT' ? '₮' : symbol === 'USDC' ? '$' : symbol[0]}</span>;
  }
}

const bg: Record<string, string> = { SOL: '#0b0b12', ETH: '#627eea' };

export function TokenIcon({ asset, size = 28, showNetwork = true }: { asset: Asset; size?: number; showNetwork?: boolean }) {
  const multiNetwork = asset.symbol === 'USDT' || asset.symbol === 'USDC';
  return (
    <span className="token-icon" style={{ width: size, height: size, background: bg[asset.symbol] ?? asset.color, fontSize: size * 0.5 }}>
      <Glyph symbol={asset.symbol} />
      {showNetwork && multiNetwork && (
        <span className="token-net" title={networks[asset.network].name}>
          {networks[asset.network].name[0]}
        </span>
      )}
    </span>
  );
}

// Large tilted "3D" coin for the swap-route panel, built with CSS.
export function Coin3D({ asset }: { asset: Asset }) {
  const base = asset.symbol === 'SOL' ? '#a77cf2' : asset.symbol === 'ETH' ? '#7d8cf0' : asset.color;
  return (
    <span className="coin3d" style={{ ['--c' as string]: base }}>
      <span className="coin3d-face">
        <Glyph symbol={asset.symbol} />
      </span>
    </span>
  );
}
