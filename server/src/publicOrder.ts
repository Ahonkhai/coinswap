import type { Asset } from './assets.js';
import type { OrderRow } from './db.js';
import { fromUnits } from './amount.js';

// What customers see. Internal details (review reasons, payout errors) stay private.
export const PUBLIC_STATUS: Record<OrderRow['status'], string> = {
  awaiting_deposit: 'awaiting_deposit',
  confirming: 'confirming',
  confirmed: 'exchanging',
  paying: 'sending',
  paid: 'complete',
  review: 'on_hold',
  expired: 'expired',
  refunded: 'refunded',
};

export const assetInfo = (a: Asset) => ({ id: a.id, coin: a.coin, network: a.chain, symbol: a.symbol, decimals: a.decimals });

/** The order as the website shows it. */
export function publicOrder(o: OrderRow, from: Asset, to: Asset, payoutTxid: string | null) {
  const amt = (units: string | null, a: Asset) => (units === null ? null : fromUnits(BigInt(units), a.decimals));
  return {
    id: o.id,
    status: PUBLIC_STATUS[o.status],
    from: assetInfo(from),
    to: assetInfo(to),
    sendAmount: amt(o.send_amount, from),
    estimatedReceive: amt(o.quoted_receive, to),
    // XRP: "rAddr?dt=123" is split into the address and its destination tag.
    depositAddress: o.deposit_address.split('?dt=')[0],
    depositTag: o.deposit_address.split('?dt=')[1] ?? null,
    // TON: "UQ…?memo=<url-encoded>" is split into the address and its comment.
    recipient: o.recipient.split('?dt=')[0].split('?memo=')[0],
    recipientTag: o.recipient.split('?dt=')[1] ?? null,
    recipientMemo: o.recipient.includes('?memo=') ? decodeURIComponent(o.recipient.split('?memo=')[1]) : null,
    depositSeen: amt(o.deposit_seen, from),
    depositAmount: amt(o.deposit_amount, from),
    payoutAmount: amt(o.payout_amount, to),
    payoutTxid,
    createdAt: o.created_at,
    expiresAt: o.expires_at,
    updatedAt: o.updated_at,
  };
}
