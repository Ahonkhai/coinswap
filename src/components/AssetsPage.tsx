import { assets, networks } from '../data/assets';
import type { PriceMap } from '../lib/prices';
import { fmtUsd } from '../lib/quote';
import { TokenIcon } from './TokenIcon';
import { brand } from '../config/brand';

export function AssetsPage({ prices, onSwap }: { prices: PriceMap; onSwap: (key: string) => void }) {
  return (
    <section className="page">
      <h1>Supported assets</h1>
      <p className="lead">Live prices for every coin and network listed on {brand.displayName}.</p>
      <div className="table-wrap">
        <table className="assets">
          <thead>
            <tr>
              <th>Asset</th>
              <th>Network</th>
              <th className="num">Price</th>
              <th className="num">24h</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {assets.map((a) => {
              const p = prices[a.coingeckoId];
              const ch = p?.change24h ?? 0;
              return (
                <tr key={a.key}>
                  <td>
                    <span className="asset-cell">
                      <TokenIcon asset={a} size={30} />
                      <span>
                        <strong>{a.symbol}</strong>
                        <small>{a.name}</small>
                      </span>
                    </span>
                  </td>
                  <td><span className="chip">{networks[a.network].name}</span></td>
                  <td className="num">{p?.usd ? fmtUsd(p.usd) : '—'}</td>
                  <td className={`num ${ch > 0 ? 'up' : ch < 0 ? 'down' : ''}`}>{p?.usd ? `${ch > 0 ? '+' : ''}${ch.toFixed(2)}%` : '—'}</td>
                  <td className="num"><button className="link-btn" onClick={() => onSwap(a.key)}>Swap</button></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
