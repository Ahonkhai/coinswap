// [FBP] fbp-backend · Owner-only Telegram controls, independent of the owner's customer swap card.
import { controls } from '../core/operations.mjs';
import { bold, code, rich } from './card-text.mjs';

export const settingsButton = [[{ text: 'Manage settings', callback_data: 'ops:open' }]];
export function withAdminControls(handle, { api, operations, adminId, logsChatId, deskMode, refreshAdmission }) {
  let current;
  async function show(confirmPause = false) {
    const previous = current?.id;
    const actions = new Map();
    const row = (label, action) => {
      const data = `ops:${actions.size}`;
      actions.set(data, action);
      return [{ text: label, callback_data: data }];
    };
    const keys = Object.keys(controls).filter(
      (k) => (deskMode || !['orders', 'opened'].includes(k)) && (k !== 'group' || logsChatId),
    );
    const keyboard = confirmPause
      ? [row('Confirm pause', { key: 'orders', value: false }), row('Keep accepting orders', {})]
      : keys.map((key) => {
          const value = !operations.enabled(key);
          const label =
            key === 'orders'
              ? value
                ? 'Resume new orders'
                : 'Pause new orders'
              : `${value ? 'Enable' : 'Mute'} ${controls[key]}`;
          return row(label, key === 'orders' && !value ? { confirm: true } : { key, value });
        });
    const content = confirmPause
      ? rich(
          bold('Pause new orders?'),
          '\nNew deposit instructions will not be issued. Existing deposits and payouts stay active.',
        )
      : rich(
          bold('Desk settings'),
          ...keys.map((key) => `\n${controls[key]}: ${operations.enabled(key) ? 'on' : 'off'}`),
          '\nLogs destination: ',
          code(logsChatId ? String(logsChatId) : 'not configured'),
          deskMode
            ? '\n\nDeposit and recovery alerts stay on for the owner.'
            : '\n\nQuote-only mode. No deposits are accepted.',
        );
    const message = await api.text(adminId, content, keyboard);
    current = { id: message.message_id, actions };
    if (previous) api.remove(adminId, previous);
  }
  return async (update) => {
    const tap = update.callback_query,
      msg = tap ? tap.message : update.message;
    const actor = tap ? tap.from : msg?.from;
    if (!adminId || msg?.chat?.type !== 'private' || msg.chat.id !== adminId || actor?.id !== adminId || actor.is_bot)
      return handle(update);
    if (!tap) return msg.text?.trim() === '/settings' ? show() : handle(update);
    if (!tap.data?.startsWith('ops:')) return handle(update);
    const open = tap.data === 'ops:open';
    const action = !open && current?.id === msg.message_id ? current.actions.get(tap.data) : null;
    if (!open && !action) return api.answer(tap.id, 'Use the newest settings panel.', adminId);
    // Consume a mutating button before any I/O. A stale/replayed tap cannot toggle a switch twice.
    current?.actions.clear();
    if (action?.key) {
      operations.set(action.key, action.value);
      if (action.key === 'orders') refreshAdmission();
    }
    const ack = Promise.allSettled([api.answer(tap.id)]);
    await show(action?.confirm);
    await ack;
  };
}
