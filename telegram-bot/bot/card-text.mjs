// Native Telegram entities give Markdown-style emphasis without interpreting pasted text as markup.
import { assets } from '../assets.js';
import { recipientHint } from '../recipient.js';
import { rateText } from '../market-display.js';
import { feeLabel } from '../quote.js';
export const bold = (text) => ({ type: 'bold', text });
export const code = (text) => ({ type: 'code', text });
// A block quotation holds plain or bold parts only: Telegram does not allow code inside one.
export const quote = (...parts) => ({ type: 'blockquote', parts });
// Shown in the reader's own time zone; `text` is what older apps fall back to.
export const clock = (time, text) => ({
  type: 'date_time',
  text,
  fields: { unix_time: Math.floor(time / 1000), date_time_format: 't' },
});
const richParts = new WeakMap();
// Keep structured parts so translation rebuilds UTF-16 offsets and never touches copyable data or clock fields.
export function localizeRich(content, translate) {
  const parts = richParts.get(content);
  if (!parts) return content;
  const local = (p) =>
    typeof p === 'string'
      ? translate(p)
      : p.parts
        ? { ...p, parts: p.parts.map(local) }
        : p.type === 'bold'
          ? { ...p, text: translate(p.text) }
          : p;
  return rich(...parts.map(local));
}
export function rich(...parts) {
  let text = '';
  const entities = [];
  const add = (part) => {
    if (typeof part === 'string') return void (text += part);
    const offset = text.length;
    if (part.parts) part.parts.forEach(add);
    else text += part.text;
    entities.push({ type: part.type, offset, length: text.length - offset, ...part.fields });
  };
  parts.forEach(add);
  const result = { text, entities };
  richParts.set(result, parts);
  return result;
}
export const utc = (time) => new Date(time).toISOString().replace('T', ' ').slice(0, 19) + ' UTC';
export const pricingParts = (q) => ['\nFloating rate: ', code(rateText(q)), `\n${feeLabel} fee`];
export function quoteDetails(q, notice) {
  return rich(
    notice ? `${notice}\n` : '',
    bold(`${q.send} ${q.from} → about ${q.receive} ${q.to}`),
    ...pricingParts(q),
    `\nValid until ${utc(q.expiresAt)}`,
  );
}
export function draftDetails({ quote: q, recipient }, now) {
  return rich(
    bold('Swap details · Not sent'),
    '\nSend: ',
    code(`${q.send} ${q.from}`),
    ` on ${assets[q.from].network}`,
    ...(now >= q.expiresAt
      ? [`\nReceive: ${q.to} on ${assets[q.to].network}\nPrice expired. Check again.`]
      : [
          '\nReceive about: ',
          code(`${q.receive} ${q.to}`),
          ` on ${assets[q.to].network}`,
          ...pricingParts(q),
          `\nValid until ${utc(q.expiresAt)}`,
        ]),
    ...(recipient ? ['\n\n', bold(`Recipient on ${assets[q.to].network}`), '\n', code(recipient.address)] : []),
    ...(recipient?.tag ? ['\nDestination tag: ', code(recipient.tag)] : []),
    '\n\nNo deposit address issued. Do not send funds.',
  );
}
export function recipientPrompt({ to, hint, quote }, now) {
  return rich(
    bold(`Recipient for ${to} on ${assets[to].network}`),
    '\n',
    hint ? `${hint}\n` : '',
    recipientHint(to),
    to === 'XRP'
      ? '\nSend the address and optional tag separated by one space.'
      : '\nPaste the public address in one message.',
    now >= quote.expiresAt ? '\nThe estimate expired. You can still edit the recipient.' : '',
    '\n\nFormat check only. Telegram keeps chat messages. Never send a private key or recovery phrase.',
  );
}
