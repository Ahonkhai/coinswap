// Shared DOM helpers: lookup, the motion gate, definition rows and dialog closing.
export const $ = (id) => document.getElementById(id);

const root = document.documentElement;
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
// Every scripted animation carries this id so a reduced-motion change can cancel them together.
export const MOTION = 'coinswap-motion';

// Keyboard actions apply instantly; pointer actions may animate.
document.addEventListener('keydown', () => root.setAttribute('data-keys', ''), true);
document.addEventListener('pointerdown', () => root.removeAttribute('data-keys'), true);
export const canAnimate =
  typeof Element.prototype.animate === 'function' && typeof Element.prototype.getAnimations === 'function';
export const motionAllowed = () => canAnimate && !reduceMotion.matches && !root.hasAttribute('data-keys');
function stopMotion() {
  if (!reduceMotion.matches) return;
  for (const animation of document.getAnimations?.() || []) if (animation.id === MOTION) animation.cancel();
}
if (reduceMotion.addEventListener) reduceMotion.addEventListener('change', stopMotion);
else reduceMotion.addListener?.(stopMotion);

// Rows for a <dl>: [[label, value], …].
export function defRows(entries) {
  const rows = document.createDocumentFragment();
  for (const [label, value] of entries) {
    const row = document.createElement('div');
    const dt = document.createElement('dt');
    const dd = document.createElement('dd');
    dt.textContent = label;
    dd.textContent = value;
    row.append(dt, dd);
    rows.append(row);
  }
  return rows;
}

// Lets the CSS exit transition finish before the native close.
export function closeDialog(dialog) {
  if (!dialog.open || dialog.hasAttribute('data-leaving')) return;
  if (!motionAllowed()) {
    dialog.close();
    return;
  }
  dialog.setAttribute('data-leaving', '');
  const finish = () => {
    if (!dialog.hasAttribute('data-leaving')) return;
    dialog.removeAttribute('data-leaving');
    dialog.close();
  };
  const exit = dialog.getAnimations().find((animation) => animation.transitionProperty === 'opacity');
  if (exit) exit.finished.then(finish, finish);
  else finish();
}

// Native dialogs own focus and Escape; this adds the close button and backdrop click.
export function wireDialog(dialog) {
  dialog.addEventListener('cancel', () => dialog.removeAttribute('data-leaving'));
  dialog.querySelector('.dismiss').addEventListener('click', () => closeDialog(dialog));
  dialog.addEventListener('click', (event) => {
    if (event.target !== dialog) return;
    const box = dialog.getBoundingClientRect();
    const outside =
      event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom;
    if (outside) closeDialog(dialog);
  });
}
