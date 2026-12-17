import { assetFor, coinById, networks, networkName, type Asset, type NetworkId } from '../data/assets';

/**
 * "On Solana" under the amount. For coins on several networks it becomes a
 * native dropdown (the phone's own picker on mobile), with switched-off
 * networks listed but disabled.
 */
export function NetworkSelect({ asset, onChange, label }: { asset: Asset; onChange: (a: Asset) => void; label: string }) {
  const coin = coinById(asset.coinId);
  const off = coin.unavailable ?? [];
  if (coin.networks.length + off.length < 2) return <span>On {networks[asset.network].name}</span>;

  return (
    <label className="net-select">
      <span className="visually-hidden">{label}</span>
      <select value={asset.network} onChange={(e) => onChange(assetFor(coin.id, e.target.value as NetworkId))}>
        {coin.networks.map((n) => (
          <option key={n} value={n}>{networkName(coin.id, n)}</option>
        ))}
        {off.map((n) => (
          <option key={n} value={n} disabled>{networkName(coin.id, n)} — unavailable</option>
        ))}
      </select>
      <span className="net-select-face" aria-hidden>
        On {networks[asset.network].name}
        <svg width="9" height="12" viewBox="0 0 9 12"><path d="M1.5 4.5 4.5 1.5l3 3M1.5 7.5l3 3 3-3" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" /></svg>
      </span>
    </label>
  );
}
