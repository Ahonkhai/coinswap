// [FBP] fbp-backend · Shared worker diagnostics; subscribers never receive wallet or message objects.
import { channel } from 'node:diagnostics_channel';

export const events = channel('coinswap.bot.ops');
export const local = (entry) => process.stderr.write(JSON.stringify(entry) + '\n');
export function log(event, level, extra) {
  const entry = { event, level, ...extra, at: new Date().toISOString() };
  local(entry);
  if (events.hasSubscribers) events.publish(entry);
}
