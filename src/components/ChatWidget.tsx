import { useCallback, useEffect, useRef, useState } from 'react';
import { API_URL } from '../lib/api';

// Live support chat. Messages go to our own server; the support team answers
// them in the on-site Support Desk (#/desk). No third-party script.

interface Msg {
  id: number;
  sender: 'customer' | 'agent';
  body: string;
  at: number;
}
interface Closed {
  by: 'customer' | 'agent';
  at: number;
}
interface Conv {
  id: number;
  token: string;
}

const KEY = 'coinswap-chat';
const load = (): Conv | null => {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? 'null');
    return v && typeof v.id === 'number' && typeof v.token === 'string' ? v : null;
  } catch {
    return null;
  }
};
const save = (c: Conv | null) => {
  try {
    if (c) localStorage.setItem(KEY, JSON.stringify(c));
    else localStorage.removeItem(KEY);
  } catch {
    /* private mode */
  }
};

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const r = await fetch(`${API_URL}${path}`, { ...init, headers: { 'content-type': 'application/json' } });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error((body as { error?: string }).error ?? `http_${r.status}`), { status: r.status });
  return body as T;
}

const time = (at: number) => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

export function ChatWidget() {
  const [enabled, setEnabled] = useState(false);
  const [open, setOpen] = useState(false);
  const [conv, setConv] = useState<Conv | null>(load);
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const [unread, setUnread] = useState(false);
  const [closed, setClosed] = useState<Closed | null>(null);
  const isClosed = closed !== null;
  const listRef = useRef<HTMLDivElement>(null);
  const lastId = useRef(0);
  const openRef = useRef(open);
  useEffect(() => {
    openRef.current = open;
  }, [open]);

  useEffect(() => {
    if (!API_URL) return;
    api<{ enabled: boolean }>('/api/chat/status').then((s) => setEnabled(s.enabled)).catch(() => {});
  }, []);

  const refresh = useCallback(async () => {
    if (!conv) return;
    try {
      const r = await api<{ messages: Msg[]; closed?: Closed | null }>(`/api/chat/${conv.id}/messages?token=${encodeURIComponent(conv.token)}&after=${lastId.current}`);
      if (r.messages.length) {
        lastId.current = r.messages[r.messages.length - 1].id;
        setMsgs((m) => [...m, ...r.messages.filter((x) => !m.some((y) => y.id === x.id))]);
        if (!openRef.current && r.messages.some((x) => x.sender === 'agent')) setUnread(true);
      }
      const c = r.closed ?? null;
      setClosed((prev) => (prev?.at === c?.at && prev?.by === c?.by ? prev : c)); // same object if unchanged: no re-render loop
    } catch (e) {
      // The chat was removed on the server (or the link is no longer valid): start fresh next time.
      if ((e as { status?: number }).status === 404) {
        startOver();
      }
    }
  }, [conv]); // eslint-disable-line react-hooks/exhaustive-deps

  // Forget the ended chat; the next message starts a new one.
  const startOver = () => {
    save(null);
    setConv(null);
    setMsgs([]);
    setClosed(null);
    setError('');
    lastId.current = 0;
  };

  const endChat = async () => {
    if (!conv || closed) return;
    if (!window.confirm('End this chat? You can always start a new one.')) return;
    try {
      const r = await api<{ closed: Closed }>(`/api/chat/${conv.id}/close`, { method: 'POST', body: JSON.stringify({ token: conv.token }) });
      setClosed(r.closed);
    } catch {
      setError('Could not end the chat. Check your connection and try again.');
    }
  };

  // Check for answers: often while open, now and then while closed (for the unread dot).
  useEffect(() => {
    if (!enabled || !conv) return;
    void refresh();
    if (isClosed) return; // ended: nothing more will arrive
    const t = setInterval(refresh, open ? 4000 : 20000);
    return () => clearInterval(t);
  }, [enabled, conv, open, refresh, isClosed]);

  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight });
  }, [msgs, open]);

  const send = async () => {
    const body = text.trim();
    if (!body || sending) return;
    setSending(true);
    setError('');
    try {
      let c = conv;
      if (!c) {
        c = await api<Conv>('/api/chat', { method: 'POST', body: '{}' });
        save(c);
        setConv(c);
      }
      await api(`/api/chat/${c.id}/messages`, { method: 'POST', body: JSON.stringify({ token: c.token, text: body, page: window.location.hash }) });
      setText('');
      const r = await api<{ messages: Msg[] }>(`/api/chat/${c.id}/messages?token=${encodeURIComponent(c.token)}&after=${lastId.current}`);
      if (r.messages.length) {
        lastId.current = r.messages[r.messages.length - 1].id;
        setMsgs((m) => [...m, ...r.messages.filter((x) => !m.some((y) => y.id === x.id))]);
      }
    } catch (e) {
      const code = (e as Error).message;
      if (code === 'chat_closed') {
        void refresh();
        return;
      }
      setError(code === 'rate_limited' || code === 'too_many_messages' ? 'Too many messages. Please wait a moment.' : 'Message not sent. Check your connection and try again.');
    } finally {
      setSending(false);
    }
  };

  if (!enabled) return null;

  return (
    <div className="chat">
      {open && (
        <section className="chat-panel" role="dialog" aria-label="Live support chat">
          <header className="chat-head">
            <div>
              <strong>Live support</strong>
              <span>We usually reply within minutes</span>
            </div>
            {conv && !closed && msgs.length > 0 && (
              <button type="button" className="chat-end" onClick={() => void endChat()}>
                End chat
              </button>
            )}
            <button type="button" className="chat-x" onClick={() => setOpen(false)} aria-label="Minimize chat">
              <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden><path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" /></svg>
            </button>
          </header>
          <div className="chat-list" ref={listRef} aria-live="polite">
            <p className="chat-msg agent">Hi! Ask us anything about your swap. If you have an order, include its number.</p>
            {msgs.map((m) => (
              <p key={m.id} className={`chat-msg ${m.sender}`}>
                {m.body}
                <time>{time(m.at)}</time>
              </p>
            ))}
          </div>
          {error && <p className="chat-err" role="alert">{error}</p>}
          {closed ? (
            <div className="chat-ended">
              <p>{closed.by === 'agent' ? 'Our support team ended this chat.' : 'You ended this chat.'} Thanks for reaching out!</p>
              <button type="button" onClick={startOver}>
                Start a new chat
              </button>
            </div>
          ) : (
          <form
            className="chat-form"
            onSubmit={(e) => {
              e.preventDefault();
              void send();
            }}
          >
            <textarea
              id="chat-text"
              rows={2}
              maxLength={2000}
              placeholder="Type your message…"
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  void send();
                }
              }}
              aria-label="Your message"
            />
            <button type="submit" disabled={!text.trim() || sending} aria-label="Send message">
              <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden><path d="M2 9l14-6-5 14-2-6-7-2z" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" /></svg>
            </button>
          </form>
          )}
          <p className="chat-note">Never share your seed phrase or private keys. Our team will never ask for them.</p>
        </section>
      )}
      <button
        type="button"
        className="chat-fab"
        onClick={() => {
          setOpen((o) => !o);
          setUnread(false);
        }}
        aria-label={open ? 'Close live support chat' : 'Open live support chat'}
        aria-expanded={open}
      >
        <svg width="24" height="24" viewBox="0 0 24 24" aria-hidden>
          <path d="M4 5.5A2.5 2.5 0 0 1 6.5 3h11A2.5 2.5 0 0 1 20 5.5v8a2.5 2.5 0 0 1-2.5 2.5H10l-4.5 4v-4h0A2.5 2.5 0 0 1 3 13.5v-8z" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" transform="translate(0.5 0)" />
          <circle cx="8.5" cy="9.5" r="1.1" fill="currentColor" />
          <circle cx="12.5" cy="9.5" r="1.1" fill="currentColor" />
          <circle cx="16.5" cy="9.5" r="1.1" fill="currentColor" />
        </svg>
        {unread && <span className="chat-dot" aria-label="New reply" />}
      </button>
    </div>
  );
}
