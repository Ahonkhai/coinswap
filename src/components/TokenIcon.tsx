import type { CSSProperties } from 'react';
import { native, networks, type Asset } from '../data/assets';

// Round coin icons use the classic colour-circle style: icons/tokens/classic
// (cryptocurrency-icons, CC0) plus an official-style Solana icon. Coins that
// set lacks, the network badges, and the single-colour logos come from
// @web3icons/core (MIT). Everything is copied into public/icons.
// Absolute, so the logo URLs also work inside CSS variables when the site is built with a relative base ('./').
const base = new URL(import.meta.env.BASE_URL, document.baseURI).href;
const CLASSIC = new Set(['BTC', 'ADA', 'DAI', 'DOGE', 'ETH', 'LTC', 'SOL', 'USDT', 'USDC', 'XRP']);
export const tokenIconUrl = (symbol: string) =>
  CLASSIC.has(symbol)
    ? `${base}icons/tokens/classic/${symbol}.svg`
    : symbol === 'GRAM'
      ? `${base}icons/networks/ton.svg` // Gram is shown with the TON logo
      : `${base}icons/tokens/background/${symbol}.svg`;
export const tokenMonoUrl = (symbol: string) => `${base}icons/tokens/mono/${symbol}.svg`;
const networkIconUrl = (network: string) => `${base}icons/networks/${network}.svg`;

// Single-colour versions exist for every coin except these; their 3D coin shows the full logo instead.
const NO_MONO = new Set(['SHIB']);
export const hasMono = (symbol: string) => !NO_MONO.has(symbol);
const NETWORK_ICONS = new Set(['ethereum', 'tron', 'bsc', 'solana', 'polygon', 'arbitrum', 'base', 'avalanche', 'ton']);

/** Show a network badge when the coin is a token or bridged onto another chain (not on its own chain). */
function needsBadge(asset: Asset) {
  return native[asset.coinId] !== asset.network && NETWORK_ICONS.has(asset.network);
}

export function TokenIcon({ asset, size = 28, showNetwork = true }: { asset: Asset; size?: number; showNetwork?: boolean }) {
  return (
    <span className="token-icon" style={{ width: size, height: size }}>
      <img src={tokenIconUrl(asset.symbol)} alt="" width={size} height={size} draggable={false} />
      {showNetwork && needsBadge(asset) && (
        <img className="token-net" src={networkIconUrl(asset.network)} alt={networks[asset.network].name} title={networks[asset.network].name} draggable={false} />
      )}
    </span>
  );
}

// Reeded coin edge: a stack of 1px offset shadows alternating light/dark.
const EDGE = Array.from({ length: 16 }, (_, i) => {
  const shade = i % 2 ? 'color-mix(in srgb, var(--c) 62%, #000)' : 'color-mix(in srgb, var(--c) 82%, #000)';
  return `${i + 1}px ${(i + 1) * 0.15}px 0 ${shade}`;
}).join(', ');

// Large tilted metallic coin, with the real logo embossed on its face.
export function Coin3D({ asset, silver = false }: { asset: Asset; silver?: boolean }) {
  const mono = !NO_MONO.has(asset.symbol);
  return (
    <span className="coin3d" style={{ '--c': silver ? '#aeb6c2' : asset.color } as CSSProperties}>
      <span className="coin-edge" style={{ boxShadow: EDGE }} />
      <span className="coin-face">
        <span className="coin-ring" />
        <span className="coin-glyph">
          {mono ? (
            <span className="coin-logo" style={{ '--logo': `url("${tokenMonoUrl(asset.symbol)}")` } as CSSProperties} />
          ) : (
            <img className="coin-logo-full" src={tokenIconUrl(asset.symbol)} alt="" draggable={false} />
          )}
        </span>
        <span className="coin-sheen" />
      </span>
    </span>
  );
}
