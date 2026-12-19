import { useCallback, useEffect, useRef, useState } from 'react';
import { API_URL } from '../lib/api';

// Support Desk (#/desk): where the team reads and answers live chats.
// Not linked anywhere on the site. Signing in needs the desk key
// (SUPPORT_AGENT_TOKEN on the server); it is kept only for this browser tab.

interface Conversation {
  id: number;
  last_at: number;
  created_at: number;
  last_body: string | null;
  last_sender: 'customer' | 'agent' | null;
  unread: number;
  closed_by: 'customer' | 'agent' | null;
  closed_at: number | null;
}
interface Closed {
  by: 'customer' | 'agent';
  at: number;
}
interface Msg {
  id: number;
  sender: 'customer' | 'agent';
  body: string;
  at: number;
}

const KEY = 'coinswap-desk-key';
const loadKey = () => {
  try {
    return sessionStorage.getItem(KEY) ?? '';
  } catch {
    return '';
  }
};
const saveKey = (k: string) => {
  try {
    if (k) sessionStorage.setItem(KEY, k);
    else sessionStorage.removeItem(KEY);
  } catch {
    /* private mode */
  }
};

class DeskError extends Error {
  status: number;
  constructor(status: number, msg: string) {
    super(msg);
    this.status = status;
  }
}

async function desk<T>(key: string, path: string, init?: RequestInit): Promise<T> {
  const r = await fetch(`${API_URL}/api/desk${path}`, {
    ...init,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
  });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new DeskError(r.status, (body as { error?: string }).error ?? `http_${r.status}`);
  return body as T;
}

const when = (at: number) => {
  const d = new Date(at);
  const today = new Date().toDateString() === d.toDateString();
  return today ? d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : d.toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
};

const openFromHash = () => {
  const m = window.location.hash.match(/[?&]c=(\d+)/);
  return m ? Number(m[1]) : null;
};

export function SupportDesk() {
  const [key, setKey] = useState(loadKey);
  const [draftKey, setDraftKey] = useState('');
  const [loginError, setLoginError] = useState('');
  const [convs, setConvs] = useState<Conversation[] | null>(null);
  const [current, setCurrent] = useState<number | null>(openFromHash);
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [closed, setClosed] = useState<Closed | null>(null);
  const [error, setError] = useState('');
  const lastId = useRef(0);
  const listRef = useRef<HTMLDivElement>(null);

  const signOut = useCallback((why = '') => {
    saveKey('');
    setKey('');
    setConvs(null);
    setMsgs([]);
    setLoginError(why);
  }, []);

  const fail = useCallback(
    (e: unknown) => {
      if (e instanceof DeskError && e.status === 401) signOut('That key is not right.');
      else if (e instanceof DeskError && e.status === 429) setError('Too many attempts. Wait a minute.');
      else if (e instanceof DeskError && e.status === 503) setError('The desk is off on the server (SUPPORT_AGENT_TOKEN is not set).');
      else setError('Cannot reach the server. Retrying…');
    },
    [signOut],
  );

  // Follow #/desk?c=<id> links (from Telegram notifications).
  useEffect(() => {
    const on = () => {
      const c = openFromHash();
      if (c) setCurrent(c);
    };
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);

  const loadConvs = useCallback(async () => {
    if (!key) return;
    try {
      const r = await desk<{ conversations: Conversation[] }>(key, '/conversations');
      setConvs(r.conversations);
      setError('');
    } catch (e) {
      fail(e);
    }
  }, [key, fail]);

  const loadMsgs = useCallback(async () => {
    if (!key || !current) return;
    try {
      const r = await desk<{ messages: Msg[]; closed?: Closed | null }>(key, `/conversations/${current}/messages?after=${lastId.current}`);
      if (r.messages.length) {
        lastId.current = r.messages[r.messages.length - 1].id;
        setMsgs((m) => [...m, ...r.messages]);
      }
      const c = r.closed ?? null;
      setClosed((prev) => (prev?.at === c?.at && prev?.by === c?.by ? prev : c));
      setError('');
    } catch (e) {
      if (e instanceof DeskError && e.status === 404) setError(`Chat #${current} was not found.`);
      else fail(e);
    }
  }, [key, current, fail]);

  // Conversation list: every 5 s.
  useEffect(() => {
    if (!key) return;
    loadConvs();
    const t = setInterval(loadConvs, 5000);
    return () => clearInterval(t);
  }, [key, loadConvs]);

  // Open chat: reset, then poll every 3 s.
  useEffect(() => {
    lastId.current = 0;
    setMsgs([]);
    setClosed(null);
    setError('');
    if (!key || !current) return;
    loadMsgs().then(loadConvs);
    const t = setInterval(loadMsgs, 3000);
    return () => clearInterval(t);
  }, [key, current]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight });
  }, [msgs]);

  const signIn = async (e: React.FormEvent) => {
    e.preventDefault();
    const k = draftKey.trim();
    if (!k) return;
    try {
      await desk(k, '/conversations');
      saveKey(k);
      setKey(k);
      setDraftKey('');
      setLoginError('');
    } catch (err) {
      if (err instanceof DeskError && err.status === 401) setLoginError('That key is not right.');
      else if (err instanceof DeskError && err.status === 429) setLoginError('Too many attempts. Wait a minute and try again.');
      else if (err instanceof DeskError && err.status === 503) setLoginError('The desk is off on the server (SUPPORT_AGENT_TOKEN is not set).');
      else setLoginError('Cannot reach the server.');
    }
  };

  const send = async () => {
    const body = text.trim();
    if (!body || !current || sending) return;
    setSending(true);
    try {
      await desk(key, `/conversations/${current}/messages`, { method: 'POST', body: JSON.stringify({ text: body }) });
      setText('');
      await loadMsgs();
      loadConvs();
    } catch (e) {
      if (e instanceof DeskError && e.status === 409) await loadMsgs();
      else fail(e);
    } finally {
      setSending(false);
    }
  };

  const endChat = async () => {
    if (!current || closed) return;
    if (!window.confirm(`End chat #${current}? The customer won't be able to write in it any more.`)) return;
    try {
      const r = await desk<{ closed: Closed }>(key, `/conversations/${current}/close`, { method: 'POST', body: '{}' });
      setClosed(r.closed);
      loadConvs();
    } catch (e) {
      fail(e);
    }
  };

  const pick = (id: number) => {
    setCurrent(id);
    window.history.replaceState(null, '', `#/desk?c=${id}`);
  };

  if (!key) {
    return (
      <section className="desk desk-login">
        <h1>Support Desk</h1>
        <p>For the Coinswap support team only.</p>
        <form onSubmit={signIn}>
          <input
            type="password"
            autoComplete="current-password"
            placeholder="Desk key"
            value={draftKey}
            onChange={(e) => setDraftKey(e.target.value)}
            aria-label="Desk key"
          />
          <button type="submit">Sign in</button>
        </form>
        {loginError && <p className="desk-error">{loginError}</p>}
        <p className="desk-hint">The key stays in this tab only and is forgotten when you close it.</p>
      </section>
    );
  }

  const totalUnread = convs?.reduce((n, c) => n + c.unread, 0) ?? 0;

  return (
    <section className="desk">
      <header className="desk-top">
        <h1>
          Support Desk{totalUnread > 0 && <span className="desk-badge">{totalUnread}</span>}
        </h1>
        <button className="desk-out" onClick={() => signOut()}>
          Sign out
        </button>
      </header>
      {error && <p className="desk-error">{error}</p>}
      <div className={`desk-grid${current ? ' has-current' : ''}`}>
        <nav className="desk-list" aria-label="Chats">
          {convs === null && <p className="desk-empty">Loading…</p>}
          {convs?.length === 0 && <p className="desk-empty">No chats yet.</p>}
          {convs?.map((c) => (
            <button key={c.id} className={`desk-conv${c.id === current ? ' on' : ''}${c.unread ? ' unread' : ''}${c.closed_at ? ' closed' : ''}`} onClick={() => pick(c.id)}>
              <span className="desk-conv-top">
                <b>
                  Chat #{c.id}
                  {c.closed_at && <span className="desk-tag">Ended</span>}
                </b>
                <small>{when(c.last_at)}</small>
              </span>
              <span className="desk-conv-last">
                {c.last_sender === 'agent' && 'You: '}
                {c.last_body}
              </span>
              {c.unread > 0 && <span className="desk-badge">{c.unread}</span>}
            </button>
          ))}
        </nav>
        <div className="desk-thread">
          {!current ? (
            <p className="desk-empty">Pick a chat on the left.</p>
          ) : (
            <>
              <div className="desk-thread-top">
                <button className="desk-back" onClick={() => setCurrent(null)} aria-label="Back to chats">
                  ←
                </button>
                <b>Chat #{current}</b>
                {!closed && msgs.length > 0 && (
                  <button className="desk-end" onClick={() => void endChat()}>
                    End chat
                  </button>
                )}
              </div>
              <div className="desk-msgs" ref={listRef}>
                {msgs.map((m) => (
                  <div key={m.id} className={`chat-msg ${m.sender === 'agent' ? 'mine' : 'theirs'}`}>
                    <p>{m.body}</p>
                    <small>
                      {m.sender === 'agent' ? 'Support' : 'Customer'} · {when(m.at)}
                    </small>
                  </div>
                ))}
              </div>
              {closed ? (
                <p className="desk-closed">
                  {closed.by === 'agent' ? 'You ended this chat' : 'The customer ended this chat'} · {when(closed.at)}
                </p>
              ) : (
              <form
                className="chat-form"
                onSubmit={(e) => {
                  e.preventDefault();
                  send();
                }}
              >
                <textarea
                  rows={2}
                  maxLength={2000}
                  placeholder="Reply to the customer…"
                  value={text}
                  onChange={(e) => setText(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault();
                      send();
                    }
                  }}
                  aria-label="Reply"
                />
                <button type="submit" disabled={sending || !text.trim()}>
                  Send
                </button>
              </form>
              )}
            </>
          )}
        </div>
      </div>
    </section>
  );
}
