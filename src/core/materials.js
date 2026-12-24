// Materialbibliothek: jedes Material hat Pixel-Texturen für Oben / Seite / Unten
import * as THREE from 'three';

export const FACE = { TOP: 0, SIDE: 1, BOTTOM: 2 };
export const FACE_NAMES = ['Oben', 'Seiten', 'Unten'];

// ---------- Farb-Helfer ----------
export const hexToRgb = (h) => {
  h = h.replace('#', '');
  if (h.length === 3) h = h.split('').map((c) => c + c).join('');
  const n = parseInt(h, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};
export const rgbToHex = (r, g, b) =>
  '#' + [r, g, b].map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('');
export const shade = (hex, f) => {
  const [r, g, b] = hexToRgb(hex);
  return f >= 0 ? rgbToHex(r + (255 - r) * f, g + (255 - g) * f, b + (255 - b) * f) : rgbToHex(r * (1 + f), g * (1 + f), b * (1 + f));
};

export function makeCanvas(w, h = w) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  return c;
}

// Deterministischer Zufall für reproduzierbare Muster
function rng(seed) {
  let s = seed >>> 0 || 1;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
}

// ---------- Prozedurale Textur-Vorlagen ----------
export const PRESETS = {
  flat: 'Einfarbig',
  noise: 'Rauschen',
  outline: 'Rahmen',
  bevel: 'Abgeschrägt',
  bricks: 'Ziegel',
  planks: 'Holzbretter',
  stone: 'Stein',
  metal: 'Metallplatte',
  grass: 'Gras (oben/Seite)',
  ore: 'Erz-Sprenkel',
};

export function paintPreset(canvas, preset, color, face = FACE.SIDE, seed = 7) {
  const ctx = canvas.getContext('2d');
  const W = canvas.width, H = canvas.height;
  const r = rng(seed + face * 101);
  const px = (x, y, c) => { ctx.fillStyle = c; ctx.fillRect(x, y, 1, 1); };
  ctx.clearRect(0, 0, W, H);
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, W, H);
  const jitter = (amt) => { for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) px(x, y, shade(color, (r() - 0.5) * amt)); };

  switch (preset) {
    case 'noise': jitter(0.22); break;
    case 'outline':
      for (let i = 0; i < W; i++) { px(i, 0, shade(color, -0.35)); px(i, H - 1, shade(color, -0.35)); }
      for (let i = 0; i < H; i++) { px(0, i, shade(color, -0.35)); px(W - 1, i, shade(color, -0.35)); }
      break;
    case 'bevel':
      jitter(0.06);
      for (let i = 0; i < W; i++) { px(i, 0, shade(color, 0.3)); px(i, H - 1, shade(color, -0.35)); }
      for (let i = 0; i < H; i++) { px(0, i, shade(color, 0.18)); px(W - 1, i, shade(color, -0.25)); }
      break;
    case 'bricks': {
      jitter(0.12);
      const bh = Math.max(2, Math.round(H / 4)), bw = Math.max(4, Math.round(W / 2));
      const mortar = shade(color, 0.45);
      for (let row = 0; row * bh < H; row++) {
        const y0 = row * bh;
        for (let x = 0; x < W; x++) px(x, y0, mortar);
        const off = row % 2 ? bw / 2 : 0;
        for (let x = off; x < W + bw; x += bw) for (let y = y0; y < Math.min(H, y0 + bh); y++) px(Math.floor(x) % W, y, mortar);
      }
      break;
    }
    case 'planks': {
      const ph = Math.max(2, Math.round(H / 4));
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        const grain = Math.sin((x + (Math.floor(y / ph) * 7)) * 0.9 + y * 0.3) * 0.05;
        px(x, y, shade(color, grain + (r() - 0.5) * 0.08));
      }
      for (let row = 0; row * ph < H; row++) {
        for (let x = 0; x < W; x++) px(x, row * ph + ph - 1, shade(color, -0.35));
        const nx = (row * 5 + 3) % W;
        for (let y = row * ph; y < Math.min(H, row * ph + ph - 1); y++) px(nx, y, shade(color, -0.3));
      }
      break;
    }
    case 'stone': {
      jitter(0.18);
      for (let i = 0; i < W * H / 10; i++) {
        const x = Math.floor(r() * W), y = Math.floor(r() * H);
        px(x, y, shade(color, -0.3)); if (x + 1 < W) px(x + 1, y, shade(color, -0.2));
      }
      break;
    }
    case 'metal':
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) px(x, y, shade(color, (y / H - 0.5) * -0.25 + (r() - 0.5) * 0.04));
      for (let i = 0; i < W; i++) { px(i, 0, shade(color, 0.35)); px(i, H - 1, shade(color, -0.4)); }
      for (let i = 0; i < H; i++) { px(0, i, shade(color, 0.2)); px(W - 1, i, shade(color, -0.3)); }
      [[2, 2], [W - 3, 2], [2, H - 3], [W - 3, H - 3]].forEach(([x, y]) => { px(x, y, shade(color, 0.5)); px(x + 1, y + 1, shade(color, -0.45)); });
      break;
    case 'grass': {
      const green = '#5fa83a', dirt = '#8b5a33';
      if (face === FACE.TOP) { ctx.fillStyle = green; ctx.fillRect(0, 0, W, H); for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) px(x, y, shade(green, (r() - 0.5) * 0.3)); }
      else if (face === FACE.BOTTOM) { for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) px(x, y, shade(dirt, (r() - 0.5) * 0.3)); }
      else {
        for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) px(x, y, shade(dirt, (r() - 0.5) * 0.3));
        const edge = Math.max(2, Math.round(H * 0.22));
        for (let x = 0; x < W; x++) { const d = edge + Math.floor(r() * (H * 0.15)); for (let y = 0; y < d; y++) px(x, y, shade(green, (r() - 0.5) * 0.3)); }
      }
      break;
    }
    case 'ore': {
      jitter(0.15);
      const ore = shade(color, 0.55);
      for (let i = 0; i < Math.max(3, W / 3); i++) {
        const x = Math.floor(r() * (W - 1)), y = Math.floor(r() * (H - 1));
        px(x, y, ore); px(x + 1, y, shade(ore, -0.2)); px(x, y + 1, shade(ore, -0.3));
      }
      break;
    }
    default: break;
  }
}

// ---------- Bibliothek ----------
export class MaterialLibrary extends EventTarget {
  constructor() {
    super();
    this.list = [];
  }

  create({ name, color = '#cccccc', size = 16, preset = 'flat', uniform = true, roughness = 0.85, metalness = 0, emissive = 0, opacity = 1 } = {}) {
    const m = {
      uid: Math.random().toString(36).slice(2, 10),
      name: name || `Material ${this.list.length + 1}`,
      color, size, uniform, roughness, metalness, emissive, opacity, preset,
      canvases: [makeCanvas(size), makeCanvas(size), makeCanvas(size)],
    };
    m.canvases.forEach((c, f) => paintPreset(c, preset, color, f));
    if (preset === 'grass') m.uniform = false;
    this._initThree(m);
    return m;
  }

  add(opts) {
    if (this.list.length >= 255) return -1;
    const m = this.create(opts);
    this.list.push(m);
    this.emit('list');
    return this.list.length - 1;
  }

  /** Viele Farben auf einmal (Palette). Liefert, wie viele neu dazugekommen sind */
  addColors(list) {
    const have = new Set(this.list.map((_, i) => rgbToHex(...this.average(i))));
    let n = 0;
    for (const { color, name } of list) {
      if (have.has(color) || this.list.length >= 255) continue;
      have.add(color); n++;
      this.list.push(this.create({ name: name || color.toUpperCase(), color }));
    }
    if (n) this.emit('list');
    return n;
  }

  /** Index eines Materials aus der Zwischenablage; fehlt es (anderes Projekt), wird es angelegt */
  adopt(src) {
    const same = (m) => m === src || (m.name === src.name && m.color === src.color && m.size === src.size && m.uniform === src.uniform && m.roughness === src.roughness && m.metalness === src.metalness && m.emissive === src.emissive && m.opacity === src.opacity);
    const i = this.list.indexOf(src), j = i >= 0 ? i : this.list.findIndex(same);
    if (j >= 0) return j;
    const n = this.add({ ...src, preset: 'flat' });
    if (n < 0) return -1;
    this.list[n].canvases.forEach((c, f) => { const x = c.getContext('2d'); x.clearRect(0, 0, c.width, c.height); x.drawImage(src.canvases[f], 0, 0); });
    this.touch(n);
    return n;
  }

  duplicate(i) {
    const src = this.list[i];
    const m = this.create({ ...src, name: src.name + ' Kopie', size: src.size });
    m.canvases.forEach((c, f) => { c.getContext('2d').clearRect(0, 0, c.width, c.height); c.getContext('2d').drawImage(src.canvases[f], 0, 0); });
    this._syncTextures(m);
    this.list.splice(i + 1, 0, m);
    this.emit('list');
    return i + 1;
  }

  _initThree(m) {
    m.textures = m.canvases.map((c) => {
      const t = new THREE.CanvasTexture(c);
      t.magFilter = THREE.NearestFilter;
      t.minFilter = THREE.NearestFilter;
      t.colorSpace = THREE.SRGBColorSpace;
      t.generateMipmaps = false;
      return t;
    });
    m.materials = m.textures.map((t) => new THREE.MeshStandardMaterial({ map: t, vertexColors: true }));
    this.applyProps(m);
  }

  applyProps(m) {
    m.materials.forEach((mat) => {
      mat.roughness = m.roughness;
      mat.metalness = m.metalness;
      mat.emissive = new THREE.Color(m.emissive > 0 ? 0xffffff : 0x000000);
      mat.emissiveMap = m.emissive > 0 ? mat.map : null;
      mat.emissiveIntensity = m.emissive;
      mat.transparent = m.opacity < 1;
      mat.opacity = m.opacity;
      mat.alphaTest = 0.02;
      mat.depthWrite = m.opacity >= 1;
      mat.needsUpdate = true;
    });
  }

  // Leinwand, die für eine Fläche tatsächlich verwendet wird
  canvasFor(i, face) {
    const m = this.list[i];
    return m.uniform ? m.canvases[FACE.SIDE] : m.canvases[face];
  }

  // Für THREE: Material-Array in der Reihenfolge index*3+fläche
  threeArray() {
    const arr = [];
    for (const m of this.list) {
      for (let f = 0; f < 3; f++) {
        const mat = m.uniform ? m.materials[FACE.SIDE] : m.materials[f];
        mat.map = m.uniform ? m.textures[FACE.SIDE] : m.textures[f];
        if (mat.emissiveMap) mat.emissiveMap = mat.map;
        arr.push(mat);
      }
    }
    return arr;
  }

  _syncTextures(m) { m.textures.forEach((t) => (t.needsUpdate = true)); }

  touch(i) {
    const m = this.list[i];
    if (!m) return;
    this._syncTextures(m);
    m._avg = null;
    this.emit('texture', i);
  }

  resize(i, size) {
    const m = this.list[i];
    m.canvases = m.canvases.map((old) => {
      const c = makeCanvas(size);
      const ctx = c.getContext('2d');
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(old, 0, 0, size, size);
      return c;
    });
    m.size = size;
    m.textures.forEach((t) => t.dispose());
    m.materials.forEach((x) => x.dispose());
    this._initThree(m);
    this.emit('list');
  }

  remove(i) {
    this.list.splice(i, 1);
    this.emit('list');
  }

  move(from, to) {
    const [m] = this.list.splice(from, 1);
    this.list.splice(to, 0, m);
    this.emit('list');
  }

  // Durchschnittsfarbe (für Farbe-pro-Voxel-Formate wie .vox, STL, PLY)
  average(i, face = FACE.SIDE) {
    const m = this.list[i];
    if (!m) return [200, 200, 200];
    m._avg = m._avg || [];
    if (m._avg[face]) return m._avg[face];
    const c = this.canvasFor(i, face);
    const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    let r = 0, g = 0, b = 0, n = 0;
    for (let p = 0; p < d.length; p += 4) if (d[p + 3] > 10) { r += d[p]; g += d[p + 1]; b += d[p + 2]; n++; }
    const res = n ? [r / n, g / n, b / n].map(Math.round) : hexToRgb(m.color);
    m._avg[face] = res;
    return res;
  }

  serialize() {
    return this.list.map((m) => ({
      name: m.name, color: m.color, size: m.size, uniform: m.uniform,
      roughness: m.roughness, metalness: m.metalness, emissive: m.emissive, opacity: m.opacity,
      textures: m.canvases.map((c) => c.toDataURL('image/png')),
    }));
  }

  async deserialize(arr) {
    const list = [];
    for (const s of arr) {
      const m = this.create({ ...s, preset: 'flat' });
      m.uniform = s.uniform;
      await Promise.all(m.canvases.map((c, f) => new Promise((res) => {
        if (!s.textures || !s.textures[f]) return res();
        const img = new Image();
        img.onload = () => { const ctx = c.getContext('2d'); ctx.clearRect(0, 0, c.width, c.height); ctx.drawImage(img, 0, 0); res(); };
        img.onerror = res;
        img.src = s.textures[f];
      })));
      this._syncTextures(m);
      list.push(m);
    }
    this.list = list;
    this.emit('list');
  }

  emit(type, detail) { this.dispatchEvent(new CustomEvent(type, { detail })); this.dispatchEvent(new CustomEvent('any', { detail: type })); }
}

// Neutrale, einfarbige Grundmaterialien – Texturen malst du selbst im Textur-Tab
export const DEFAULT_MATERIALS = [
  { name: 'Weiß', color: '#f0f0f0' },
  { name: 'Hellgrau 1', color: '#d6d6d6' },
  { name: 'Hellgrau 2', color: '#b8b8b8' },
  { name: 'Grau', color: '#999999' },
  { name: 'Mittelgrau', color: '#7a7a7a' },
  { name: 'Dunkelgrau 1', color: '#5c5c5c' },
  { name: 'Dunkelgrau 2', color: '#404040' },
  { name: 'Anthrazit', color: '#262626' },
];
