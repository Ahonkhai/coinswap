import { useState, type CSSProperties } from 'react';
import { networks, type Asset } from '../data/assets';
import { brand } from '../config/brand';
import { fmtAmount, type Quote } from '../lib/quote';
import { Coin3D } from './TokenIcon';

interface Props {
  from: Asset;
  to: Asset;
  amount: number;
  quote: Quote | null;
  validUntil: Date | null;
}

// Wireframe globe, tilted, with a dotted orbit ring around it.
function Globe({ className }: { className: string }) {
  const k = [0.12, 0.3, 0.48, 0.66, 0.84];
  return (
    <svg className={className} viewBox="0 0 240 240" aria-hidden>
      <circle className="orbit" cx="120" cy="120" r="116" />
      <circle className="orbit2" cx="120" cy="120" r="109" />
      <g transform="rotate(-24 120 120)">
        <circle cx="120" cy="120" r="100" />
        {k.map((f) => <ellipse key={`m${f}`} cx="120" cy="120" rx={100 * f} ry="100" />)}
        {[-0.75, -0.45, -0.15, 0.15, 0.45, 0.75].map((f) => {
          const y = 120 + f * 100;
          const rx = Math.sqrt(1 - f * f) * 100;
          return <ellipse key={`p${f}`} cx="120" cy={y} rx={rx} ry={rx * 0.18} />;
        })}
      </g>
    </svg>
  );
}

export function RoutePanel({ from, to, amount, quote, validUntil }: Props) {
  const [details, setDetails] = useState(false);
  const cross = from.network !== to.network;
  return (
    <aside className="route" style={{ '--from': from.color, '--to': to.color } as CSSProperties}>
      <Globe className="globe-corner" />
      <div className="route-head">
        <span>Swap route</span>
        <small>{cross ? 'Cross-network' : 'Same network'}</small>
      </div>

      <div className="route-body">
        <Globe className="globe" />
        <div className="route-stop send">
          <Coin3D asset={from} />
          <span className="route-label">Send <strong>{from.symbol}</strong></span>
        </div>
        <svg className="route-arrow" width="14" height="14" viewBox="0 0 14 14" aria-hidden><path d="M2 7h10M8 3l4 4-4 4" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" /></svg>
        <div className="route-stop recv">
          <Coin3D asset={to} />
          <span className="route-label">Receive <strong>{to.symbol}</strong></span>
        </div>

        {details && (
          <div className="details-backdrop" onMouseDown={(e) => e.target === e.currentTarget && setDetails(false)}>
          <div className="details" role="dialog" aria-label="Quote details">
            <div className="details-head">
              <strong>Quote details</strong>
              <button type="button" onClick={() => setDetails(false)} aria-label="Close">✕</button>
            </div>
            <dl>
              <div><dt>You send</dt><dd>{amount > 0 ? `${fmtAmount(amount, from.decimals)} ${from.symbol}` : '—'}</dd></div>
              <div><dt>From network</dt><dd>{networks[from.network].name}</dd></div>
              <div><dt>To network</dt><dd>{networks[to.network].name}</dd></div>
              <div><dt>Rate type</dt><dd>Floating</dd></div>
              <div><dt>Rate</dt><dd>{quote ? `1 ${from.symbol} ≈ ${fmtAmount(quote.rate, 12)} ${to.symbol}` : '—'}</dd></div>
              <div><dt>Swap fee</dt><dd>{brand.feePercent}% (included)</dd></div>
              <div><dt>Network fee</dt><dd>Deducted at payout</dd></div>
              <div className="total"><dt>Estimated receive</dt><dd>{quote ? `${fmtAmount(quote.receive, 12)} ${to.symbol}` : '—'}</dd></div>
            </dl>
            <p>Floating rates follow the market until your deposit is confirmed, so the final amount can differ slightly.</p>
          </div>
          </div>
        )}
      </div>

      <div className="route-foot">
        <div>
          <small>Valid until</small>
          <strong>{validUntil ? validUntil.toISOString().slice(11, 19) + ' UTC' : '—'}</strong>
        </div>
        <button type="button" className="details-btn" onClick={() => setDetails((d) => !d)} aria-expanded={details}>
          Quote details
          <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden><path d="M5 3l4 4-4 4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></svg>
        </button>
      </div>
    </aside>
  );
}
