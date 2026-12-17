import { networks, type Asset } from '../data/assets';
import { TokenIcon } from './TokenIcon';
import { brand } from '../config/brand';

interface Props {
  from: Asset;
  to: Asset;
  secondsLeft: number;
  validUntil: Date | null;
}

export function RoutePanel({ from, to, secondsLeft, validUntil }: Props) {
  const cross = from.network !== to.network;
  return (
    <aside className="route">
      <div className="route-head">
        <span>Swap route</span>
        <span className="chip">{cross ? 'Cross-chain' : 'Same network'}</span>
      </div>

      <div className="route-body">
        <svg className="route-waves" viewBox="0 0 300 200" preserveAspectRatio="none" aria-hidden>
          {[0, 1, 2, 3, 4].map((i) => (
            <path key={i} d={`M0 ${120 + i * 14} Q 75 ${100 + i * 14} 150 ${120 + i * 14} T 300 ${120 + i * 14}`} />
          ))}
        </svg>
        <div className="route-stop">
          <TokenIcon asset={from} size={72} showNetwork={false} />
          <span className="route-label">Send <strong>{from.symbol}</strong></span>
          <span className="route-net">{networks[from.network].name}</span>
        </div>
        <svg className="route-arc" viewBox="0 0 120 40" aria-hidden>
          <path d="M4 32 Q 60 -8 116 32" />
          <circle r="3.5" className="route-dot">
            <animateMotion dur="2.4s" repeatCount="indefinite" path="M4 32 Q 60 -8 116 32" />
          </circle>
        </svg>
        <div className="route-stop">
          <TokenIcon asset={to} size={72} showNetwork={false} />
          <span className="route-label">Receive <strong>{to.symbol}</strong></span>
          <span className="route-net">{networks[to.network].name}</span>
        </div>
      </div>

      <div className="route-foot">
        <div>
          <small>Quote valid until</small>
          <strong>{validUntil ? validUntil.toISOString().slice(11, 19) + ' UTC' : '—'}</strong>
        </div>
        <div className="countdown" aria-label={`Quote refreshes in ${secondsLeft} seconds`}>
          <svg viewBox="0 0 36 36" aria-hidden>
            <circle cx="18" cy="18" r="15" className="cd-track" />
            <circle cx="18" cy="18" r="15" className="cd-fill" style={{ strokeDashoffset: 94.25 * (1 - secondsLeft / brand.quoteTtlSeconds) }} />
          </svg>
          <span>{secondsLeft}s</span>
        </div>
      </div>
    </aside>
  );
}
