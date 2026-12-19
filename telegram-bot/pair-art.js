import { assets, coinArt } from './assets.js';
import { $, motionAllowed, MOTION } from './dom.js';

const stage = $('exchange-stage');
const slots = ['from', 'to'].map((side) => {
  const button = $(`mint-${side}`);
  const image = button?.querySelector('img');
  const outline = $(`outline-${side}`);
  const label = button?.querySelector('b');
  const view = side === 'from' ? 'near' : 'far';
  let shown;
  let turn;

  function useFlatIcon() {
    if (!shown || !image.complete || image.naturalWidth || image.getAttribute('src') !== coinArt(shown, view)) return;
    button.classList.add('flat-icon');
    image.src = assets[shown].icon;
  }
  image?.addEventListener('error', useFlatIcon);
  return (symbol) => {
    if (symbol === shown) return;
    const changed = Boolean(shown);
    shown = symbol;
    const src = coinArt(symbol, view);
    stage?.style.setProperty(`--${side}-tone`, assets[symbol].tone);
    outline?.setAttribute('href', `assets/token-outlines.svg#${symbol}`);
    // Artwork is an enhancement. A cached layout without it must still quote.
    if (!button || !image || !label) return;
    button.style.setProperty('--face-mask', `url("${src}")`);
    button.classList.remove('flat-icon');
    button.setAttribute('aria-label', `Change ${side === 'from' ? 'send' : 'receive'} coin, ${symbol}`);
    label.textContent = symbol;
    if (image.getAttribute('src') !== src) image.src = src;
    else useFlatIcon();
    turn?.cancel();
    if (changed && motionAllowed()) {
      const direction = side === 'from' ? -1 : 1;
      turn = image.parentElement.animate(
        [
          {
            opacity: 0.74,
            transform: `perspective(380px) translateX(${direction * 4}px) rotateY(${direction * 18}deg)`,
          },
          { opacity: 1, transform: 'none' },
        ],
        { id: MOTION, duration: 180, easing: 'cubic-bezier(0,0,.38,.9)' },
      );
    }
  };
});

export function paintPair(from, to) {
  slots[0](from);
  slots[1](to);
}
