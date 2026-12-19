import { pages, login, enroll } from './views.js';

const $ = (id) => document.getElementById(id);
const content = $('content');
let session = null;
let routeController;
let noticeTimer;
const cancelled = () => new DOMException('Cancelled', 'AbortError');

// All dynamic strings, including strings embedded in compound components, become text nodes.
export function h(tag, cls, ...children) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  for (const child of children.flat(Infinity)) {
    if (child == null || child === false) continue;
    if (child instanceof Node) node.append(child);
    else {
      const t = document.createTextNode('');
      t.textContent = String(child);
      node.append(t);
    }
  }
  return node;
}
export const svgNode = (tag) => document.createElementNS('http://www.w3.org/2000/svg', tag);
export function icon(name) {
  const svg = svgNode('svg'),
    use = svgNode('use');
  svg.setAttribute('class', 'icon');
  svg.setAttribute('aria-hidden', 'true');
  use.setAttribute('href', `./icons.svg#${name}`);
  svg.append(use);
  return svg;
}
export function notice(message) {
  clearTimeout(noticeTimer);
  $('notice').textContent = message;
  noticeTimer = setTimeout(() => {
    $('notice').textContent = '';
  }, 7000);
}
function run(node, fn) {
  if (node.disabled) return;
  node.disabled = true;
  Promise.resolve()
    .then(fn)
    .catch((e) => {
      if (e.name !== 'AbortError') notice(e.message);
    })
    .finally(() => {
      node.disabled = false;
    });
}
export function button(label, fn, cls = '') {
  const b = h('button', cls, label);
  b.type = 'button';
  b.addEventListener('click', () => run(b, fn));
  return b;
}
export function link(label, href, cls = '') {
  const a = h('a', cls, label);
  a.href = href;
  return a;
}
export function field(label, name, opts = {}) {
  const el = h(opts.choices ? 'select' : opts.multiline ? 'textarea' : 'input');
  if (opts.choices)
    for (const item of opts.choices) {
      const [value, title] = Array.isArray(item) ? item : [item, item];
      el.add(new Option(title, value));
    }
  else if (!opts.multiline) el.type = opts.type || 'text';
  el.name = name;
  el.required = opts.required !== false;
  for (const k of [
    'value',
    'checked',
    'disabled',
    'pattern',
    'placeholder',
    'autocomplete',
    'inputMode',
    'maxLength',
    'min',
    'max',
    'step',
  ])
    if (opts[k] != null) el[k] = opts[k];
  return h('label', el.type === 'checkbox' ? 'checkbox' : 'field', h('span', 'field-label', label), el);
}
export const password = (label = 'Password', name = 'password', fresh = false) =>
  field(label, name, { type: 'password', autocomplete: fresh ? 'new-password' : 'current-password', maxLength: 128 });
export const code = () =>
  field('Authenticator code', 'code', {
    inputMode: 'numeric',
    pattern: '[0-9]{6}',
    maxLength: 6,
    autocomplete: 'one-time-code',
  });
export function form(label, fn, ...children) {
  const submit = h('button', 'primary', label);
  submit.type = 'submit';
  const f = h('form', 'form', children, submit);
  f.addEventListener('submit', (e) => {
    e.preventDefault();
    run(submit, () => fn(Object.fromEntries(new FormData(f)), f));
  });
  return f;
}
export function download(data, name) {
  const url = URL.createObjectURL(data),
    a = link('', url);
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
export function copyButton(value, label = 'Copy') {
  const b = button(
    icon('copy'),
    async () => {
      await navigator.clipboard.writeText(String(value));
      notice('Copied to clipboard.');
    },
    'icon-button copy',
  );
  b.setAttribute('aria-label', label);
  b.title = label;
  return b;
}
function confirmAction({ title, message, credentials = false, fields = [], submit = title }, signal) {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const dialog = h('dialog', 'dialog'),
      heading = h('h2', '', title);
    dialog.setAttribute('aria-label', title);
    let result;
    const f = form(
      submit,
      (data) => {
        result = data;
        dialog.close();
      },
      heading,
      message && h('p', 'muted', message),
      ...fields,
      credentials && [password(), code()],
    );
    f.append(button('Cancel', () => dialog.close(), 'cancel'));
    dialog.append(f);
    document.body.append(dialog);
    const abort = () => dialog.close();
    signal.addEventListener('abort', abort, { once: true });
    dialog.addEventListener(
      'close',
      () => {
        signal.removeEventListener('abort', abort);
        dialog.remove();
        f.reset();
        if (result && !signal.aborted) resolve(result);
        else reject(cancelled());
      },
      { once: true },
    );
    dialog.showModal();
  });
}
const errors = {
  'engine-offline': 'Chain engine is offline, swaps stay paused.',
  'bad-login': 'The username, password or code was not accepted.',
  'bad-code': 'Use a fresh authenticator code.',
  'reauth-required': 'Confirm this action with your password and a fresh authenticator code.',
  'no-session': 'Your session ended. Sign in again.',
  'rate-limit': 'Too many attempts. Wait before trying again.',
  forbidden: 'Your account cannot do that.',
  'refund-address-required': 'A refund address is required.',
  'address-locked': 'This address is still in its 24-hour waiting period.',
  'telegram-off': 'Telegram is not connected.',
  'telegram-failed': 'Telegram did not confirm delivery.',
};
function client(signal) {
  const ask = (opts) => confirmAction(opts, signal);
  async function api(path, method = 'GET', body = {}, blob = false, retry = true) {
    signal.throwIfAborted();
    const pre = path === 'login' || path.startsWith('enroll/');
    const write = method !== 'GET';
    const headers = write ? { 'content-type': 'application/json' } : {};
    if (write && !pre && session) headers['x-csrf-token'] = session.csrf;
    const response = await fetch(`./api/${path}`, {
      method,
      headers,
      body: write ? JSON.stringify(body) : undefined,
      credentials: 'same-origin',
      redirect: 'error',
      signal,
    });
    if (response.ok) return response.status === 204 ? null : blob ? response.blob() : response.json();
    const p = await response.json();
    signal.throwIfAborted();
    if (response.status === 403 && p.code === 'step-up-required' && retry) {
      const creds = await ask({
        title: 'Verify your identity',
        message: 'Enter your password and a fresh code to continue.',
        credentials: true,
        submit: 'Verify',
      });
      await api('step-up', 'POST', creds, false, false);
      return api(path, method, body, blob, false);
    }
    const text = errors[p.code] || [p.title, p.key, ...(p.problems || [])].filter(Boolean).join(' · ');
    if (response.status === 401 && path !== 'login') {
      session = null;
      location.replace('#/login');
      notice(text);
      throw cancelled();
    }
    throw new Error(text);
  }
  return {
    api,
    ask,
    signal,
    refresh: () => {
      signal.throwIfAborted();
      return route();
    },
    signedIn: (data) => {
      session = data;
      clearTimeout(noticeTimer);
      $('notice').replaceChildren();
      location.replace('#/');
    },
  };
}
const groups = [
  [
    'Workspace',
    [
      ['', 'Overview', 'arrows-exchange-2'],
      ['review', 'Review', 'clipboard'],
      ['orders', 'Orders', 'receipt-2'],
      ['treasury', 'Treasury', 'wallet'],
    ],
  ],
  [
    'Operations',
    [
      ['controls', 'Controls', 'arrows-transfer-up-down'],
      ['risk', 'Risk', 'shield-lock'],
      ['health', 'Health', 'stopwatch'],
      ['audit', 'Audit', 'checks'],
    ],
  ],
  [
    'Access',
    [
      ['team', 'Team', 'shield-lock'],
      ['sessions', 'Sessions', 'clock'],
      ['vault', 'Vault', 'wallet'],
    ],
  ],
];
function menu(open) {
  $('rail').classList.toggle('open', open);
  $('menu').setAttribute('aria-expanded', String(open));
}
function shell(ctx, name, overview) {
  $('rail').hidden = false;
  $('menu').hidden = false;
  $('layout').classList.add('workspace');
  $('network').replaceChildren(h('span', 'network', ctx.session.network));
  $('nav').replaceChildren();
  for (const [label, items] of groups) {
    const section = h('div', 'nav-group', h('p', 'nav-label', label));
    for (const [path, title, symbol] of items) {
      if (path === 'vault' && !ctx.owner) continue;
      const a = link(
        [icon(symbol), h('span', '', title), path === 'review' && h('span', 'count', overview.counts.held)],
        `#/${path}`,
      );
      if (path === name) a.setAttribute('aria-current', 'page');
      section.append(a);
    }
    $('nav').append(section);
  }
  $('account').replaceChildren(
    h(
      'div',
      'identity',
      h('b', 'avatar', ctx.session.admin.username.slice(0, 1).toUpperCase()),
      h('div', '', h('strong', '', ctx.session.admin.username), h('small', '', ctx.session.admin.role)),
    ),
    button(
      'Sign out',
      async () => {
        await ctx.api('logout', 'POST');
        session = null;
        location.replace('#/login');
      },
      'quiet',
    ),
  );
}
async function route() {
  routeController?.abort();
  routeController = new AbortController();
  const ctx = client(routeController.signal);
  menu(false);
  const hash = location.hash.slice(1) || '/';
  const [path, query] = hash.split('?');
  const [, name, id, extra] = path.split('/');
  const publicPage = name === 'login' || name === 'enroll';
  if (publicPage) {
    session = null;
    $('rail').hidden = true;
    $('menu').hidden = true;
    $('network').replaceChildren();
    $('nav').replaceChildren();
    $('account').replaceChildren();
    $('layout').classList.remove('workspace');
  }
  content.replaceChildren(h('p', 'loading', 'Loading…'));
  content.setAttribute('aria-busy', 'true');
  try {
    let view;
    if (name === 'login') view = login(ctx);
    else if (name === 'enroll' && /^[\w-]+$/.test(id || '') && !extra) view = await enroll(ctx, id);
    else {
      session = await ctx.api('session');
      ctx.signal.throwIfAborted();
      ctx.session = session;
      ctx.owner = session.admin.role === 'owner';
      const overview = await ctx.api('overview');
      ctx.signal.throwIfAborted();
      shell(ctx, name, overview);
      if (
        extra ||
        !Object.hasOwn(pages, name) ||
        (id && (name !== 'orders' || !/^o_[\w-]+$/.test(id))) ||
        (name === 'vault' && !ctx.owner)
      )
        throw new Error('Page not available.');
      view = await pages[name](ctx, { id, overview, query: new URLSearchParams(query) });
    }
    ctx.signal.throwIfAborted();
    content.replaceChildren(view);
    document.title = `${view.querySelector('h1')?.textContent || 'Administration'} · Coinswap`;
    window.scrollTo(0, 0);
  } catch (e) {
    if (!ctx.signal.aborted && e.name !== 'AbortError')
      content.replaceChildren(
        h(
          'section',
          'panel',
          h('h1', '', 'Cannot open this page'),
          h('p', '', e.message),
          button('Try again', route),
          link('Overview', '#/'),
        ),
      );
  } finally {
    if (!ctx.signal.aborted) content.setAttribute('aria-busy', 'false');
  }
}
$('skip').onclick = () => content.focus();
$('menu').onclick = () => menu(!$('rail').classList.contains('open'));
window.addEventListener('hashchange', route);
window.addEventListener('pageshow', (e) => {
  if (e.persisted) route();
});
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !document.querySelector('dialog[open]')) menu(false);
  if (
    e.key === '/' &&
    !e.ctrlKey &&
    !e.metaKey &&
    !e.altKey &&
    session &&
    !e.target.matches('input,select,textarea') &&
    !document.querySelector('dialog[open]')
  ) {
    e.preventDefault();
    const search = document.querySelector('[name=q]');
    if (search) search.focus();
    else location.hash = '/orders?focus=search';
  }
});
route();
