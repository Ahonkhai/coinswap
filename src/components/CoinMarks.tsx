import { useId } from 'react';
import type { Asset } from '../data/assets';
import { tokenMonoUrl, hasMono } from './TokenIcon';

/**
 * Huge, faint coin drawn in the page background: a thin ring (the coin's
 * edge) with an outline of the coin's logo centred inside it.
 * The logo outline is made with an SVG filter: grow the logo shape by a
 * hair, then cut the original shape out of it, leaving only a thin line.
 */
function Mark({ asset, side }: { asset: Asset; side: 'left' | 'right' }) {
  const id = useId().replace(/:/g, '');
  return (
    <svg key={asset.symbol} className={`coin-mark ${side}`} viewBox="-1 -1 26 26" aria-hidden>
      <defs>
        <filter id={`o${id}`} x="-5%" y="-5%" width="110%" height="110%" colorInterpolationFilters="sRGB">
          <feMorphology in="SourceAlpha" operator="dilate" radius="0.06" result="grown" />
          <feComposite in="grown" in2="SourceAlpha" operator="out" result="line" />
          <feFlood className="coin-mark-color" result="c" />
          <feComposite in="c" in2="line" operator="in" />
        </filter>
      </defs>
      <circle className="coin-mark-ring" cx="12" cy="12" r="12" />
      {hasMono(asset.symbol) && (
        <image href={tokenMonoUrl(asset.symbol)} x="3" y="3" width="18" height="18" filter={`url(#o${id})`} />
      )}
    </svg>
  );
}

export function CoinMarks({ from, to }: { from: Asset; to: Asset }) {
  return (
    <div className="coin-marks" aria-hidden>
      <Mark key={`l-${from.symbol}`} asset={from} side="left" />
      <Mark key={`r-${to.symbol}`} asset={to} side="right" />
    </div>
  );
}
