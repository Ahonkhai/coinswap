// [FBP] fbp-backend · Fixed-host Telegram transport; never expose URLs containing the token.
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { photos } from './photo-catalog.mjs';
import { paymentImage } from './payment-image.mjs';
import { log } from '../core/log.mjs';

function messageFields(content, field) {
  if (typeof content === 'string') return { [field]: content };
  return { [field]: content.text, [field === 'caption' ? 'caption_entities' : 'entities']: content.entities };
}

// The WHATWG FormData serializer rewrites every line feed in a field value to CRLF. Entity offsets are counted in the
// \n build, so a caption sent that way lands one character late per line and the emphasis looks mangled. Bodies are
// therefore written byte for byte, line feeds included.
function multipart(fields, file) {
  const boundary = `----coinswap${randomBytes(8).toString('hex')}`;
  const encoder = new TextEncoder();
  const pieces = [];
  for (const [name, value] of Object.entries(fields))
    pieces.push(encoder.encode(`--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`));
  pieces.push(
    encoder.encode(
      `--${boundary}\r\nContent-Disposition: form-data; name="${file.field}"; filename="${file.name}"\r\n` +
        `Content-Type: ${file.type}\r\n\r\n`,
    ),
    file.bytes,
    encoder.encode(`\r\n--${boundary}--\r\n`),
  );
  return { body: new Blob(pieces), contentType: `multipart/form-data; boundary=${boundary}` };
}

export class TelegramError extends Error {
  constructor(status, retryAfter = 0) {
    super('Telegram request failed');
    this.status = status;
    this.retryAfter = Number.isSafeInteger(retryAfter) && retryAfter > 0 ? retryAfter : 0;
  }
}

export function telegram(token, signal, fetcher = fetch) {
  const files = new Map();
  async function call(method, body, contentType) {
    const raw = contentType || body instanceof FormData;
    const deadline = AbortSignal.timeout(method === 'getUpdates' ? 35_000 : 15_000);
    const res = await fetcher(`https://api.telegram.org/bot${token}/${method}`, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.any([signal, deadline]),
      // A FormData body names its own boundary.
      headers: body instanceof FormData ? undefined : { 'content-type': contentType ?? 'application/json' },
      body: raw ? body : JSON.stringify(body),
    });
    const data = await res.json().catch(() => null);
    if (!res.ok || data?.ok !== true)
      throw new TelegramError(data?.error_code ?? res.status, data?.parameters?.retry_after);
    return data.result;
  }
  // Cleanup is best effort: Telegram can reject old/deleted messages. Never replay a delivered card for that.
  function remove(id, messageId) {
    void call('deleteMessage', { chat_id: id, message_id: messageId }).catch((error) => {
      if (!signal.aborted) log('card-delete-failed', 'warn', { status: error.status ?? 0 });
    });
  }
  return {
    async username() {
      const me = await call('getMe', {});
      if (me?.is_bot !== true || typeof me.username !== 'string' || !/^[A-Za-z][A-Za-z0-9_]{4,31}$/.test(me.username))
        throw new TelegramError(502);
      return me.username;
    },
    async privateGroup(id) {
      const chat = await call('getChat', { chat_id: id });
      return (
        chat?.id === id &&
        ['group', 'supergroup'].includes(chat.type) &&
        !chat.username &&
        !chat.active_usernames?.length
      );
    },
    setCommands: (commands) => call('setMyCommands', { scope: { type: 'all_private_chats' }, commands }),
    updates: (offset) =>
      call('getUpdates', { offset, limit: 20, timeout: 25, allowed_updates: ['message', 'callback_query'] }),
    async answer(id, text) {
      try {
        await call('answerCallbackQuery', { callback_query_id: id, text });
      } catch (error) {
        // A late/already answered tap can't show a toast. The current card can still be updated.
        if (!(error instanceof TelegramError) || error.status !== 400) throw error;
      }
    },
    text: (id, content, keyboard, protectedLog = false) =>
      call('sendMessage', {
        chat_id: id,
        ...messageFields(content, 'text'),
        ...(keyboard ? { reply_markup: { inline_keyboard: keyboard } } : {}),
        ...(protectedLog && { protect_content: true, link_preview_options: { is_disabled: true } }),
      }),
    async document(chatId, bytes, filename, caption) {
      const payload = new FormData();
      payload.set('chat_id', String(chatId));
      payload.set('caption', caption);
      payload.set('document', new Blob([bytes], { type: 'application/octet-stream' }), filename);
      await call('sendDocument', payload);
    },
    remove,
    async photo(id, previousId, key, caption, keyboard, silent = false) {
      const dynamic = typeof key === 'object' && typeof key?.payment === 'string';
      if (!dynamic && !photos.has(key)) key = 'neutral';
      const cached = !dynamic && files.get(key);
      const body = { chat_id: id, ...messageFields(caption, 'caption'), reply_markup: { inline_keyboard: keyboard } };
      if (silent) body.disable_notification = true;
      if (cached) body.photo = cached;
      let payload = body,
        type;
      if (!cached) {
        const bytes = dynamic
          ? await paymentImage(key.payment, key.network, key)
          : await readFile(new URL(`./photos/${key}.jpg`, import.meta.url));
        ({ body: payload, contentType: type } = multipart(
          Object.fromEntries(
            Object.entries(body).map(([name, field]) => [
              name,
              typeof field === 'object' ? JSON.stringify(field) : String(field),
            ]),
          ),
          {
            field: 'photo',
            name: dynamic ? 'payment.png' : `${key}.jpg`,
            type: dynamic ? 'image/png' : 'image/jpeg',
            bytes,
          },
        ));
      }
      const result = await call('sendPhoto', payload, type);
      if (!Number.isSafeInteger(result?.message_id) || result.message_id <= 0) throw new TelegramError(502);
      const fileId = result.photo?.at(-1)?.file_id;
      if (!dynamic && typeof fileId === 'string' && fileId) files.set(key, fileId);
      if (previousId) remove(id, previousId);
      return result.message_id;
    },
  };
}
