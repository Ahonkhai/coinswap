import type { Asset } from '../data/assets';
import { networks } from '../data/assets';

export function TokenIcon({ asset, size = 28, showNetwork = true }: { asset: Asset; size?: number; showNetwork?: boolean }) {
  const multiNetwork = asset.symbol === 'USDT' || asset.symbol === 'USDC';
  return (
    <span className="token-icon" style={{ width: size, height: size, background: asset.color, fontSize: size * 0.38 }}>
      {asset.symbol.slice(0, asset.symbol.length > 3 ? 2 : 1)}
      {showNetwork && multiNetwork && (
        <span className="token-net" title={networks[asset.network].name}>
          {networks[asset.network].name[0]}
        </span>
      )}
    </span>
  );
}
