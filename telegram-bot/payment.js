// Wallet scans get a bare receiving address, never the payout address. Shared TON invoices need a comment in the scan itself.
export const paymentPayload = ({ address, comment, network }) => {
  if (network !== 'GRAM') return address;
  if (!comment) throw new Error('Missing TON invoice comment');
  return `ton://transfer/${address}?text=${encodeURIComponent(comment)}`;
};
export const support = { text: 'Contact Support', url: 'https://t.me/CswapSupport', style: 'danger' };
