// [FBP] fbp-design · Telegram mint plates. Only the caption carries live amounts and rates.
// Each stage has its own shape so a glance tells them apart: a disc for the coin you send, a slanted panel for the
// coin you get, an entry field for the amount, two tickets for the swap. The colour is the coin's own.
export function drawPhoto({ stage, from, to, art }) {
  const canvas = document.createElement('canvas');
  canvas.width = 1000;
  canvas.height = 358;
  const ctx = canvas.getContext('2d');
  const dark = ['draft', 'cover', 'neutral', 'language'].includes(stage);
  const tone = (symbol) => art.assets[symbol].tone;
  const fill = (color, alpha, shape) => {
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.fillStyle = color;
    shape ? ctx.fill(shape) : ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.restore();
  };
  const round = (x, y, w, h, r) => {
    const shape = new Path2D();
    shape.roundRect(x, y, w, h, r);
    return shape;
  };
  const disc = (x, y, r) => {
    const shape = new Path2D();
    shape.arc(x, y, r, 0, 2 * Math.PI);
    return shape;
  };
  fill(
    {
      cover: '#123b32',
      language: '#123b32',
      coin: '#f1f1ec',
      amount: '#f3ecdf',
      quote: '#f1f1ec',
      draft: '#123b32',
      neutral: '#123b32',
      unavailable: '#e9eae4',
    }[stage],
    1,
  );
  const type = (value, x, baseline, size, { mono = false, muted = false } = {}) => {
    ctx.fillStyle = dark ? (muted ? '#bad3c3' : '#f4f7ee') : muted ? '#435b51' : '#152e25';
    ctx.font = mono ? `${size}px Plex` : `600 ${size}px Instrument`;
    ctx.fillText(value, x, baseline);
  };
  const mark = (symbol, x, y, size) => ctx.drawImage(art.icons[symbol], x, y, size, size);
  const coin = (symbol, view, x, y, size) => {
    ctx.save();
    ctx.shadowColor = dark ? '#06161166' : '#20352b40';
    ctx.shadowOffsetY = 6;
    ctx.shadowBlur = 8;
    ctx.drawImage(art.dies[`${symbol}-${view}`], x, y, size, size);
    ctx.restore();
  };
  // A round badge with an arrow: up and out for what leaves you, down and in for what reaches you.
  const badge = (x, y, color, turn) => {
    fill(color, 1, disc(x, y, 21));
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(turn);
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 4.5;
    ctx.lineCap = ctx.lineJoin = 'round';
    ctx.stroke(new Path2D('M-9 0 H9 M2 -7 L9 0 L2 7'));
    ctx.restore();
  };
  // One family of engine-turned lines. The phase drifts between cuts, like a rose lathe.
  function engraving(x, y, rx, ry, tilt, color) {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(tilt);
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.6;
    const cuts = new Path2D();
    for (let ring = 0; ring < 20; ring++) {
      const band = ring / 19;
      for (let i = 0; i < 320; i++) {
        const theta = i * ((2 * Math.PI) / 320);
        const r = 0.69 + 0.26 * band + 0.079 * Math.cos(7 * theta + 3.8 * band);
        const px = rx * r * Math.cos(theta),
          py = ry * r * Math.sin(theta);
        if (i === 0) cuts.moveTo(px, py);
        else cuts.lineTo(px, py);
      }
      cuts.closePath();
    }
    ctx.stroke(cuts);
    ctx.restore();
  }
  const lockup = () => {
    const brand = dark ? art.pearl : art.ink;
    ctx.drawImage(brand, 46, 35, 180, (180 * brand.height) / brand.width);
  };
  switch (stage) {
    case 'language': {
      // A passport-style globe and two speech marks, legible before the reader chooses a language.
      const globe = disc(803, 179, 186);
      fill('#286557', 1, globe);
      ctx.save();
      ctx.clip(globe);
      ctx.translate(803, 179);
      ctx.rotate(-0.25);
      ctx.strokeStyle = '#79b5a3';
      ctx.lineWidth = 3;
      for (const radius of [64, 132, 185]) {
        ctx.beginPath();
        ctx.ellipse(0, 0, radius, 186, 0, 0, 2 * Math.PI);
        ctx.stroke();
      }
      for (const y of [-90, 0, 90]) ctx.stroke(new Path2D(`M-186 ${y} Q0 ${y + 48} 186 ${y}`));
      ctx.restore();
      const speech = (x, y, color) => {
        fill(color, 1, round(x, y, 146, 110, 24));
        fill(color, 1, new Path2D(`M${x + 20} ${y + 101} v33 l37 -33 Z`));
      };
      speech(594, 61, '#f2ce82');
      speech(740, 170, '#e1f0e4');
      ctx.fillStyle = '#123b32';
      ctx.font = '600 72px Instrument';
      ctx.fillText('A', 644, 143);
      // Draw 文 so the JPEG doesn't depend on a CJK font installed on the build host.
      ctx.strokeStyle = '#123b32';
      ctx.lineWidth = 7;
      ctx.lineCap = 'round';
      ctx.stroke(new Path2D('M810 193 l6 9 M781 209 H844 M832 211 Q821 241 781 260 M792 218 Q809 247 844 260'));
      type('Hello', 42, 229, 106);
      type('Hola  /  Bonjour', 48, 288, 38, { muted: true });
      break;
    }
    case 'neutral': {
      engraving(810, 180, 320, 240, -0.28, '#81b19c49');
      coin('BTC', 'far', 686, -25, 320);
      coin('ETH', 'near', 522, 34, 328);
      ctx.drawImage(art.pearl, 46, 154, 355, (355 * art.pearl.height) / art.pearl.width);
      return canvas.toDataURL('image/jpeg', 0.89).split(',')[1];
    }
    case 'cover': {
      engraving(820, 178, 318, 230, -0.28, '#81b19c49');
      coin('ETH', 'far', 751, -22, 272);
      coin('BTC', 'near', 596, 54, 296);
      type('Swap coins', 42, 204, 89);
      type('Choose your send coin below', 46, 268, 34, { muted: true });
      break;
    }
    case 'coin':
      fill(tone(from), 0.1);
      engraving(838, 179, 300, 300, -0.24, tone(from) + '70');
      fill(tone(from), 1, disc(838, 179, 196));
      coin(from, 'near', 672, 13, 332);
      badge(67, 160, tone(from), -Math.PI / 4);
      type('You send', 102, 175, 42, { muted: true });
      type(art.assets[from].name, 42, 282, 87);
      break;
    case 'amount': {
      fill(tone(from), 0.06);
      engraving(852, 253, 326, 150, -0.19, tone(from) + '80');
      for (const offset of [24, 12, 0]) coin(from, 'near', 667 + offset, 33 + offset * 0.5, 296);
      type('How much?', 46, 172, 42, { muted: true });
      const field = round(46, 200, 500, 112, 20);
      fill('#fffdf7', 1, field);
      ctx.strokeStyle = tone(from);
      ctx.lineWidth = 5;
      ctx.stroke(field);
      mark(from, 68, 226, 60);
      type('0.00', 146, 278, 62, { mono: true, muted: true });
      fill(tone(from), 1, round(306, 226, 5, 60, 2));
      ctx.textAlign = 'right';
      type(from, 524, 276, 46, { mono: true });
      ctx.textAlign = 'left';
      break;
    }
    case 'quote': {
      fill(tone(to), 0.1);
      const panel = new Path2D('M690 0 H1000 V358 H570 Z');
      fill(tone(to), 1, panel);
      ctx.save();
      ctx.clip(panel);
      engraving(820, 150, 300, 230, 0.3, '#ffffff55');
      ctx.restore();
      coin(to, 'far', 610, -6, 372);
      badge(67, 160, tone(to), (Math.PI * 3) / 4);
      type('You get', 102, 175, 42, { muted: true });
      mark(to, 46, 215, 68);
      type(to, 132, 286, 92, { mono: true });
      break;
    }
    case 'draft': {
      const ticket = (symbol, title, view, x) => {
        const shape = round(x, 104, 420, 214, 24);
        fill(tone(symbol), 0.3, shape);
        ctx.save();
        ctx.globalAlpha = 0.85;
        ctx.strokeStyle = tone(symbol);
        ctx.lineWidth = 3;
        ctx.stroke(shape);
        ctx.restore();
        type(title, x + 28, 160, 32, { muted: true });
        mark(symbol, x + 28, 204, 62);
        type(symbol, x + 104, 258, 60, { mono: true });
        coin(symbol, view, x + 236, 122, 178);
      };
      ticket(from, 'You send', 'near', 40);
      ticket(to, 'You get', 'far', 540);
      fill('#f4f7ee', 1, disc(500, 211, 34));
      ctx.strokeStyle = '#123b32';
      ctx.lineWidth = 6;
      ctx.lineCap = ctx.lineJoin = 'round';
      ctx.stroke(new Path2D('M485 211 H515 M503 198 L516 211 L503 224'));
      break;
    }
    case 'unavailable':
      type('Prices paused', 42, 263, 101);
      engraving(867, 198, 129, 129, 0, '#68746a52');
      ctx.fillStyle = '#52665c';
      ctx.fillRect(827, 157, 23, 98);
      ctx.fillRect(870, 157, 23, 98);
      break;
  }
  lockup();
  return canvas.toDataURL('image/jpeg', 0.89).split(',')[1];
}
