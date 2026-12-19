// QR Model 2, byte mode, error correction M. Each row describes one version:
// data codewords, number of RS blocks, parity codewords per block, alignment centers.
const versions = [
  [16, 1, 10, []],
  [28, 1, 16, [6, 18]],
  [44, 1, 26, [6, 22]],
  [64, 2, 18, [6, 26]],
  [86, 2, 24, [6, 30]],
  [108, 4, 16, [6, 34]],
  [124, 4, 18, [6, 22, 38]],
  [154, 4, 22, [6, 24, 42]],
  [182, 5, 22, [6, 26, 46]],
  [216, 5, 26, [6, 28, 50]],
];

function dataCodewords(bytes, version, capacity) {
  const data = new Uint8Array(capacity);
  let pos = 0;
  function append(value, width) {
    for (let bit = width - 1; bit >= 0; bit--, pos++) {
      data[pos >>> 3] |= ((value >>> bit) & 1) << (7 - (pos & 7));
    }
  }
  append(4, 4); // Byte mode, followed by a byte count (not a character count).
  append(bytes.length, version < 10 ? 8 : 16);
  for (const byte of bytes) append(byte, 8);
  append(0, 4); // A single byte segment always leaves exactly four bits to the next byte.
  for (let i = pos / 8, pad = 0xec; i < capacity; i++, pad ^= 0xec ^ 0x11) data[i] = pad;
  return data;
}

// Polynomial multiplication in GF(2^8), modulo x^8+x^4+x^3+x^2+1.
function multiply(a, b) {
  let result = 0;
  while (b) {
    if (b & 1) result ^= a;
    a = (a << 1) ^ (a & 128 ? 0x11d : 0);
    b >>>= 1;
  }
  return result;
}

function generator(degree) {
  const poly = new Uint8Array(degree + 1);
  poly[0] = 1;
  for (let i = 0, root = 1; i < degree; i++, root = multiply(root, 2)) {
    for (let j = i + 1; j > 0; j--) poly[j] ^= multiply(poly[j - 1], root);
  }
  return poly;
}

function parity(block, poly) {
  const rem = new Uint8Array(poly.length - 1);
  for (const byte of block) {
    const lead = byte ^ rem[0];
    rem.copyWithin(0, 1);
    rem[rem.length - 1] = 0;
    for (let j = 0; j < rem.length; j++) rem[j] ^= multiply(poly[j + 1], lead);
  }
  return rem;
}

function interleave(data, count, degree) {
  const poly = generator(degree);
  const blocks = [],
    checks = [];
  const shortSize = Math.floor(data.length / count);
  const shortCount = count - (data.length % count);
  let offset = 0;
  for (let i = 0; i < count; i++) {
    const length = shortSize + Number(i >= shortCount);
    const block = data.subarray(offset, offset + length);
    blocks.push(block);
    checks.push(parity(block, poly));
    offset += length;
  }
  const words = new Uint8Array(data.length + count * degree);
  let pos = 0;
  for (let j = 0; j <= shortSize; j++) {
    for (const block of blocks) if (j < block.length) words[pos++] = block[j];
  }
  for (let j = 0; j < degree; j++) {
    for (const check of checks) words[pos++] = check[j];
  }
  return words;
}

function bch(value, degree, polynomial) {
  let rem = value;
  for (let i = 0; i < degree; i++) rem = (rem << 1) ^ (rem >>> (degree - 1) ? polynomial : 0);
  return (value << degree) | rem;
}

function formatBits(size, mask, set) {
  // ECC M is 00, so the unprotected five bits contain just the mask ID.
  const word = bch(mask, 10, 0x537) ^ 0x5412;
  const bit = (i) => (word >>> i) & 1;
  for (let i = 0; i < 6; i++) set(8, i, bit(i));
  set(8, 7, bit(6));
  set(8, 8, bit(7));
  set(7, 8, bit(8));
  for (let i = 9; i < 15; i++) set(14 - i, 8, bit(i));
  for (let i = 0; i < 8; i++) set(size - 1 - i, 8, bit(i));
  for (let i = 8; i < 15; i++) set(8, size - 15 + i, bit(i));
  set(8, size - 8, 1);
}

function layout(version, centers, words) {
  const size = 17 + 4 * version;
  const base = new Uint8Array(size * size),
    reserved = new Uint8Array(size * size);
  function set(x, y, value) {
    base[y * size + x] = value;
    reserved[y * size + x] = 1;
  }
  for (let i = 0; i < size; i++) {
    set(i, 6, 1 - (i & 1));
    set(6, i, 1 - (i & 1));
  }
  for (const [cx, cy] of [
    [3, 3],
    [size - 4, 3],
    [3, size - 4],
  ]) {
    for (let y = Math.max(0, cy - 4); y <= Math.min(size - 1, cy + 4); y++) {
      for (let x = Math.max(0, cx - 4); x <= Math.min(size - 1, cx + 4); x++) {
        const ring = Math.max(Math.abs(x - cx), Math.abs(y - cy));
        set(x, y, ring !== 2 && ring !== 4);
      }
    }
  }
  for (const cy of centers) {
    for (const cx of centers) {
      // Alignment patterns may overlap timing tracks but never the three finders.
      if ((cx === 6 && (cy === 6 || cy === size - 7)) || (cy === 6 && cx === size - 7)) continue;
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) set(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
      }
    }
  }
  formatBits(size, 0, set); // Reserve both copies before placing data.
  if (version >= 7) {
    const info = bch(version, 12, 0x1f25);
    for (let i = 0; i < 18; i++) {
      const x = size - 11 + (i % 3),
        y = Math.floor(i / 3),
        bit = (info >>> i) & 1;
      set(x, y, bit);
      set(y, x, bit);
    }
  }
  let bit = 0,
    upward = true;
  for (let right = size - 1; right > 0; right -= 2) {
    if (right === 6) right--; // Timing column splits a stripe.
    for (let row = 0; row < size; row++) {
      const y = upward ? size - 1 - row : row;
      for (let x = right; x >= right - 1; x--) {
        const index = y * size + x;
        if (reserved[index]) continue;
        if (bit < words.length * 8) base[index] = (words[bit >>> 3] >>> (7 - (bit & 7))) & 1;
        bit++; // Trailing remainder modules start at zero and are masked like data.
      }
    }
    upward = !upward;
  }
  return { size, base, reserved };
}

const masks = [
  (x, y) => (x + y) % 2 === 0,
  (x, y) => y % 2 === 0,
  (x) => x % 3 === 0,
  (x, y) => (x + y) % 3 === 0,
  (x, y) => (Math.floor(y / 2) + Math.floor(x / 3)) % 2 === 0,
  (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
  (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0,
  (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
];

function linePenalty(modules, start, stride, size) {
  const runs = [0]; // Even runs are light; odd runs are dark.
  let index = 0,
    score = 0;
  for (let i = 0; i < size; i++) {
    if (modules[start + i * stride] !== (index & 1)) runs[++index] = 0;
    runs[index]++;
  }
  for (const length of runs) if (length >= 5) score += length - 2; // N1

  // N3: count finder-like 1:1:3:1:1 runs at any scale. Beyond the symbol is light.
  runs[0] += size;
  if (index & 1) runs[++index] = 0;
  runs[index] += size;
  for (let i = 1; i + 5 <= index; i += 2) {
    const unit = runs[i];
    if (runs[i + 1] !== unit || runs[i + 2] !== 3 * unit || runs[i + 3] !== unit || runs[i + 4] !== unit) continue;
    const left = runs[i - 1],
      right = runs[i + 5];
    if (left >= 4 * unit && right >= unit) score += 40;
    if (right >= 4 * unit && left >= unit) score += 40;
  }
  return score;
}

function penalty(modules, size) {
  let score = 0,
    dark = 0;
  for (let y = 0; y < size; y++) {
    score += linePenalty(modules, y * size, 1, size) + linePenalty(modules, y, size, size);
    for (let x = 0; x < size; x++) {
      const i = y * size + x,
        v = modules[i];
      dark += v;
      if (x && y && modules[i - 1] === v && modules[i - size] === v && modules[i - size - 1] === v) score += 3; // N2
    }
  }
  const area = size * size;
  return score + 10 * Math.max(0, Math.ceil(Math.abs(dark * 20 - area * 10) / area) - 1); // N4
}

export function qrMatrix(text) {
  if (typeof text !== 'string') throw new TypeError('Expected QR text');
  if (text.length > 213) throw new RangeError('Text exceeds QR version 10-M');
  const bytes = new TextEncoder().encode(text);
  const version = versions.findIndex(([capacity], i) => bytes.length + (i < 9 ? 2 : 3) <= capacity) + 1;
  if (!version) throw new RangeError('Text exceeds QR version 10-M');
  const [capacity, blocks, degree, centers] = versions[version - 1];
  const words = interleave(dataCodewords(bytes, version, capacity), blocks, degree);
  const { size, base, reserved } = layout(version, centers, words);
  let best = Infinity,
    modules;
  for (let mask = 0; mask < masks.length; mask++) {
    const candidate = base.slice(),
      flip = masks[mask];
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const i = y * size + x;
        if (!reserved[i] && flip(x, y)) candidate[i] ^= 1;
      }
    }
    formatBits(size, mask, (x, y, value) => {
      candidate[y * size + x] = value;
    });
    const score = penalty(candidate, size);
    if (score < best) {
      best = score;
      modules = candidate;
    }
  }
  return { size, modules };
}

export function qrPath({ size, modules }, margin = 4) {
  if (!Number.isSafeInteger(margin) || margin < 0) throw new RangeError('Expected a nonnegative module margin');
  const runs = [];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size;) {
      if (!modules[y * size + x]) {
        x++;
        continue;
      }
      const start = x++;
      while (x < size && modules[y * size + x]) x++;
      const width = x - start;
      runs.push(`M${start + margin} ${y + margin}h${width}v1h-${width}z`);
    }
  }
  return runs.join('');
}

export function qrSvg(text, margin = 4) {
  const matrix = qrMatrix(text);
  const path = qrPath(matrix, margin),
    side = matrix.size + 2 * margin;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${side} ${side}" shape-rendering="crispEdges"><path d="${path}"/></svg>`;
}
