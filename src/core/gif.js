// Kompakter GIF89a-Encoder (animiert, Endlosschleife, optionale Transparenz)
// Farben: gemeinsame Palette aus allen Frames (Häufigkeit in 4-Bit-Buckets)

export function encodeGIF(frames, width, height, { delayMs = 50, transparent = false } = {}) {
  // --- Palette ---
  const hist = new Uint32Array(4096), sums = new Float64Array(4096 * 3);
  for (const f of frames) {
    for (let i = 0; i < f.length; i += 4) {
      if (transparent && f[i + 3] < 128) continue;
      const k = ((f[i] >> 4) << 8) | ((f[i + 1] >> 4) << 4) | (f[i + 2] >> 4);
      hist[k]++; sums[k * 3] += f[i]; sums[k * 3 + 1] += f[i + 1]; sums[k * 3 + 2] += f[i + 2];
    }
  }
  const maxCols = transparent ? 255 : 256;
  const buckets = [...hist.keys()].filter((k) => hist[k]).sort((a, b) => hist[b] - hist[a]).slice(0, maxCols);
  const pal = buckets.map((k) => [sums[k * 3] / hist[k], sums[k * 3 + 1] / hist[k], sums[k * 3 + 2] / hist[k]].map(Math.round));
  while (pal.length < 256) pal.push([0, 0, 0]);
  const transIndex = transparent ? 255 : -1;
  const lookup = new Int16Array(4096).fill(-1);
  const nearest = (k) => {
    if (lookup[k] >= 0) return lookup[k];
    const r = ((k >> 8) << 4) + 8, g = (((k >> 4) & 15) << 4) + 8, b = ((k & 15) << 4) + 8;
    let best = 0, bd = Infinity;
    for (let i = 0; i < buckets.length; i++) {
      const p = pal[i], d = (p[0] - r) ** 2 + (p[1] - g) ** 2 + (p[2] - b) ** 2;
      if (d < bd) { bd = d; best = i; }
    }
    return (lookup[k] = best);
  };

  const out = [];
  const u8 = (v) => out.push(v & 255);
  const u16 = (v) => { u8(v); u8(v >> 8); };
  const str = (s) => [...s].forEach((c) => u8(c.charCodeAt(0)));

  str('GIF89a'); u16(width); u16(height);
  u8(0xf7); u8(0); u8(0);
  for (const p of pal) { u8(p[0]); u8(p[1]); u8(p[2]); }
  // Endlosschleife
  u8(0x21); u8(0xff); u8(11); str('NETSCAPE2.0'); u8(3); u8(1); u16(0); u8(0);

  const delay = Math.max(2, Math.round(delayMs / 10));
  for (const f of frames) {
    u8(0x21); u8(0xf9); u8(4);
    u8(transparent ? (2 << 2) | 1 : 0); u16(delay); u8(transparent ? transIndex : 0); u8(0);
    u8(0x2c); u16(0); u16(0); u16(width); u16(height); u8(0);
    const idx = new Uint8Array(width * height);
    for (let i = 0, p = 0; i < f.length; i += 4, p++) {
      if (transparent && f[i + 3] < 128) { idx[p] = transIndex; continue; }
      idx[p] = nearest(((f[i] >> 4) << 8) | ((f[i + 1] >> 4) << 4) | (f[i + 2] >> 4));
    }
    u8(8);
    const data = lzw(idx, 8);
    for (let i = 0; i < data.length; i += 255) {
      const n = Math.min(255, data.length - i);
      u8(n);
      for (let j = 0; j < n; j++) out.push(data[i + j]);
    }
    u8(0);
  }
  u8(0x3b);
  return new Uint8Array(out);
}

function lzw(indices, minCode) {
  const clear = 1 << minCode, eoi = clear + 1;
  let codeSize = minCode + 1, next = eoi + 1;
  let dict = new Map();
  const out = [];
  let cur = 0, bits = 0;
  const write = (code) => {
    cur |= code << bits; bits += codeSize;
    while (bits >= 8) { out.push(cur & 255); cur >>>= 8; bits -= 8; }
  };
  write(clear);
  let prefix = indices[0];
  for (let i = 1; i < indices.length; i++) {
    const k = indices[i];
    const key = (prefix << 8) | k;
    const hit = dict.get(key);
    if (hit !== undefined) { prefix = hit; continue; }
    write(prefix);
    if (next === 4096) {
      write(clear);
      dict = new Map(); next = eoi + 1; codeSize = minCode + 1;
    } else {
      if (next >= 1 << codeSize) codeSize++;
      dict.set(key, next++);
    }
    prefix = k;
  }
  write(prefix);
  write(eoi);
  if (bits > 0) out.push(cur & 255);
  return out;
}
