// Shared by the offline renderer and the bot. Only these keys can resolve to local photo files.
import { assets } from '../assets.js';

export const photos = new Map([
  ['cover', { stage: 'cover' }],
  ['language', { stage: 'language' }],
  ['neutral', { stage: 'neutral' }],
  ['unavailable', { stage: 'unavailable' }],
]);
for (const from of Object.keys(assets)) {
  photos.set(from, { stage: 'coin', from });
  photos.set(`amount-${from}`, { stage: 'amount', from });
  photos.set(`quote-${from}`, { stage: 'quote', to: from });
  for (const to of Object.keys(assets)) {
    if (to !== from) photos.set(`draft-${from}-${to}`, { stage: 'draft', from, to });
  }
}
