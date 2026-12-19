import { assets } from './assets.js';
import { rateText } from './market-display.js';
import { feeLabel } from './quote.js';

// Callers supply a current quote and an optional format-checked public recipient, never a funding destination.
export function markdown(q, recipient, sendNetwork = assets[q.from].network) {
  return [
    `**Coinswap estimate · ${q.from} → ${q.to}**`,
    `- Send: \`${q.send} ${q.from}\` on ${sendNetwork}`,
    `- Estimated receive: \`${q.receive} ${q.to}\` on ${assets[q.to].network}`,
    `- Floating rate: ${rateText(q)}`,
    `- ${feeLabel} fee`,
    `- Valid until: ${new Date(q.expiresAt).toISOString().replace('T', ' ').slice(0, 19)} UTC`,
    ...(recipient ? [`- Recipient (${assets[q.to].network}): \`${recipient.address}\``] : []),
    ...(recipient?.tag ? [`- Destination tag: \`${recipient.tag}\``] : []),
    '',
    'Do not send funds.',
    q.from === 'GRAM'
      ? 'Unsigned draft. A confirmed order is required for the TON deposit address and order comment.'
      : 'Unsigned draft. A confirmed order is required for a one-time deposit address.',
  ].join('\n');
}
