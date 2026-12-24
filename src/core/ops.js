// Voxel-Operationen: Formen, Generatoren, Transformationen
import { key, unkey } from './model.js';

const N6 = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];

// Verbundene Voxel gleicher Farbe (Füllwerkzeug)
export function floodSame(model, x, y, z, limit = 200000) {
  const start = model.get(x, y, z);
  if (start === undefined) return [];
  const seen = new Set([key(x, y, z)]);
  const out = [];
  const stack = [[x, y, z]];
  while (stack.length && out.length < limit) {
    const p = stack.pop();
    out.push(p);
    for (const d of N6) {
      const q = [p[0] + d[0], p[1] + d[1], p[2] + d[2]];
      const k = key(...q);
      if (seen.has(k)) continue;
      seen.add(k);
      if (model.voxels.get(k) === start) stack.push(q);
    }
  }
  return out;
}

// Zusammenhängende, gleich ausgerichtete freie Flächen (für Extrudieren, wie in Blockbench/MagicaVoxel)
export function planeRegion(model, x, y, z, n, sameMaterialOnly = false, limit = 100000) {
  const start = model.get(x, y, z);
  if (start === undefined) return [];
  const axis = n[0] ? 0 : n[1] ? 1 : 2;
  const dirs = N6.filter((d) => d[axis] === 0);
  const open = (p) => {
    const m = model.get(p[0], p[1], p[2]);
    if (m === undefined) return false;
    if (sameMaterialOnly && m !== start) return false;
    return !model.has(p[0] + n[0], p[1] + n[1], p[2] + n[2]);
  };
  const seen = new Set([key(x, y, z)]);
  const out = [];
  const stack = [[x, y, z]];
  while (stack.length && out.length < limit) {
    const p = stack.pop();
    out.push(p);
    for (const d of dirs) {
      const q = [p[0] + d[0], p[1] + d[1], p[2] + d[2]];
      const k = key(...q);
      if (seen.has(k)) continue;
      seen.add(k);
      if (open(q)) stack.push(q);
    }
  }
  return out;
}

export function boxCells(a, b) {
  const out = [];
  const [x0, x1] = [Math.min(a[0], b[0]), Math.max(a[0], b[0])];
  const [y0, y1] = [Math.min(a[1], b[1]), Math.max(a[1], b[1])];
  const [z0, z1] = [Math.min(a[2], b[2]), Math.max(a[2], b[2])];
  for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) for (let z = z0; z <= z1; z++) out.push([x, y, z]);
  return out;
}

/** Zellen eines Pinsels. shape: cube | ball | flat. mode add: der Pinsel sitzt auf der Fläche statt halb darin */
export function brushCells(c, normal, size, shape, mode) {
  if (size <= 1) return [c];
  const ax = Math.max(0, normal.findIndex(Boolean)), o = Math.floor((size - 1) / 2), lo = c.map((v) => v - o), n = [size, size, size];
  if (shape === 'flat') { n[ax] = 1; lo[ax] = c[ax]; } else if (mode === 'add') lo[ax] = normal[ax] < 0 ? c[ax] - size + 1 : c[ax];
  const mid = (size - 1) / 2, r2 = (size / 2) ** 2 + (size === 2 ? 1 : 0), out = [];
  for (let x = 0; x < n[0]; x++) for (let y = 0; y < n[1]; y++) for (let z = 0; z < n[2]; z++) {
    if (shape === 'ball' && (x - mid) ** 2 + (y - mid) ** 2 + (z - mid) ** 2 > r2) continue;
    out.push([lo[0] + x, lo[1] + y, lo[2] + z]);
  }
  return out;
}

// Bresenham in 3D
export function lineCells(a, b) {
  const out = [];
  const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const n = Math.max(Math.abs(d[0]), Math.abs(d[1]), Math.abs(d[2]));
  for (let i = 0; i <= n; i++) {
    const t = n ? i / n : 0;
    out.push([Math.round(a[0] + d[0] * t), Math.round(a[1] + d[1] * t), Math.round(a[2] + d[2] * t)]);
  }
  return out;
}

// Kugel/Ellipsoid in einer Box (für Kugel-Werkzeug)
export function ellipsoidCells(a, b, hollow = false) {
  const out = [];
  const min = [0, 1, 2].map((i) => Math.min(a[i], b[i])), max = [0, 1, 2].map((i) => Math.max(a[i], b[i]));
  const c = min.map((v, i) => (v + max[i] + 1) / 2);
  const r = min.map((v, i) => (max[i] - v + 1) / 2);
  const inside = (x, y, z) => {
    const dx = (x + 0.5 - c[0]) / r[0], dy = (y + 0.5 - c[1]) / r[1], dz = (z + 0.5 - c[2]) / r[2];
    return dx * dx + dy * dy + dz * dz <= 1;
  };
  for (let x = min[0]; x <= max[0]; x++) for (let y = min[1]; y <= max[1]; y++) for (let z = min[2]; z <= max[2]; z++) {
    if (!inside(x, y, z)) continue;
    if (hollow && inside(x + 1, y, z) && inside(x - 1, y, z) && inside(x, y + 1, z) && inside(x, y - 1, z) && inside(x, y, z + 1) && inside(x, y, z - 1)) continue;
    out.push([x, y, z]);
  }
  return out;
}

// ---------- Generatoren ----------
function noise2(seed) {
  const perm = new Uint8Array(512);
  let s = seed;
  const p = [...Array(256).keys()];
  for (let i = 255; i > 0; i--) { s = (s * 16807) % 2147483647; const j = s % (i + 1); [p[i], p[j]] = [p[j], p[i]]; }
  for (let i = 0; i < 512; i++) perm[i] = p[i & 255];
  const grad = (h, x, y) => ((h & 1) ? x : -x) + ((h & 2) ? y : -y);
  const fade = (t) => t * t * t * (t * (t * 6 - 15) + 10);
  return (x, y) => {
    const X = Math.floor(x) & 255, Y = Math.floor(y) & 255;
    x -= Math.floor(x); y -= Math.floor(y);
    const u = fade(x), v = fade(y);
    const a = perm[X] + Y, b = perm[X + 1] + Y;
    const l1 = grad(perm[a], x, y) + u * (grad(perm[b], x - 1, y) - grad(perm[a], x, y));
    const l2 = grad(perm[a + 1], x, y - 1) + u * (grad(perm[b + 1], x - 1, y - 1) - grad(perm[a + 1], x, y - 1));
    return l1 + v * (l2 - l1);
  };
}

export const GENERATORS = {
  cube: { name: 'Würfel', params: { size: 8 } },
  sphere: { name: 'Kugel', params: { radius: 8, hollow: 0 } },
  cylinder: { name: 'Zylinder', params: { radius: 6, height: 12 } },
  cone: { name: 'Kegel', params: { radius: 7, height: 12 } },
  pyramid: { name: 'Pyramide', params: { size: 15 } },
  torus: { name: 'Torus', params: { radius: 9, thickness: 3 } },
  terrain: { name: 'Landschaft', params: { height: 10, scale: 12, seed: 3 } },
  tree: { name: 'Baum', params: { height: 10, crown: 4, seed: 1 } },
};

/** Gibt Liste [x,y,z,slot] zurück. slot: 0 = Hauptmaterial, 1 = Zweitmaterial */
export function generate(type, p, size) {
  const out = [];
  const cx = Math.floor(size.x / 2), cz = Math.floor(size.z / 2);
  switch (type) {
    case 'cube': {
      const s = p.size, o = [cx - Math.floor(s / 2), 0, cz - Math.floor(s / 2)];
      for (const c of boxCells(o, [o[0] + s - 1, s - 1, o[2] + s - 1])) out.push([...c, 0]);
      break;
    }
    case 'sphere': {
      const r = p.radius;
      for (const c of ellipsoidCells([cx - r, 0, cz - r], [cx + r - 1, 2 * r - 1, cz + r - 1], !!p.hollow)) out.push([...c, 0]);
      break;
    }
    case 'cylinder': case 'cone': {
      for (let y = 0; y < p.height; y++) {
        const r = type === 'cone' ? p.radius * (1 - y / p.height) : p.radius;
        for (let x = -p.radius; x < p.radius; x++) for (let z = -p.radius; z < p.radius; z++) {
          if ((x + 0.5) ** 2 + (z + 0.5) ** 2 <= r * r) out.push([cx + x, y, cz + z, 0]);
        }
      }
      break;
    }
    case 'pyramid': {
      const s = p.size;
      for (let y = 0; y * 2 < s; y++) {
        for (let x = y; x < s - y; x++) for (let z = y; z < s - y; z++) out.push([cx - Math.floor(s / 2) + x, y, cz - Math.floor(s / 2) + z, 0]);
      }
      break;
    }
    case 'torus': {
      const R = p.radius, t = p.thickness;
      for (let x = -R - t; x <= R + t; x++) for (let z = -R - t; z <= R + t; z++) for (let y = -t; y <= t; y++) {
        const q = Math.hypot(Math.hypot(x, z) - R, y);
        if (q <= t) out.push([cx + x, y + t, cz + z, 0]);
      }
      break;
    }
    case 'terrain': {
      const n = noise2(p.seed * 1000 + 7);
      for (let x = 0; x < size.x; x++) for (let z = 0; z < size.z; z++) {
        const h = n(x / p.scale, z / p.scale) * 0.7 + n(x / (p.scale / 2.3), z / (p.scale / 2.3)) * 0.3;
        const top = Math.max(1, Math.min(size.y, Math.round((h + 0.6) * p.height)));
        for (let y = 0; y < top; y++) out.push([x, y, z, y === top - 1 ? 1 : 0]);
      }
      break;
    }
    case 'tree': {
      let s = p.seed * 9301 + 49297;
      const rnd = () => ((s = (s * 9301 + 49297) % 233280) / 233280);
      for (let y = 0; y < p.height; y++) out.push([cx, y, cz, 0]);
      const cr = p.crown, cy = p.height;
      for (let x = -cr; x <= cr; x++) for (let y = -cr; y <= cr; y++) for (let z = -cr; z <= cr; z++) {
        const d = Math.hypot(x, y * 1.2, z);
        if (d <= cr && (d < cr - 1 || rnd() > 0.35)) out.push([cx + x, cy + y, cz + z, 1]);
      }
      break;
    }
  }
  return out;
}

// ---------- Transformationen (geben neue Map zurück) ----------
function remap(model, fn) {
  const out = new Map();
  for (const [k, m] of model.voxels) {
    const p = fn(unkey(k));
    if (model.inBounds(...p)) out.set(key(...p), m);
  }
  return out;
}

export const transforms = {
  mirror(model, axis) {
    const b = model.bounds(); if (!b) return model.voxels;
    const s = b.min[axis] + b.max[axis];
    return remap(model, (p) => { p[axis] = s - p[axis]; return p; });
  },
  // Spiegeln-Kopieren: Hälfte auf die andere Seite übertragen
  symmetrize(model, axis) {
    const mid = model.size[['x', 'y', 'z'][axis]] - 1;
    const out = new Map(model.voxels);
    for (const [k, m] of model.voxels) {
      const p = unkey(k); p[axis] = mid - p[axis];
      const kk = key(...p);
      if (!out.has(kk)) out.set(kk, m);
    }
    return out;
  },
  rotate(model, axis) {
    const b = model.bounds(); if (!b) return model.voxels;
    const c = b.min.map((v, i) => (v + b.max[i]) / 2);
    const [i, j] = axis === 0 ? [1, 2] : axis === 1 ? [2, 0] : [0, 1];
    return remap(model, (p) => {
      const q = [...p];
      const a = p[i] - c[i], bb = p[j] - c[j];
      q[i] = Math.round(c[i] - bb); q[j] = Math.round(c[j] + a);
      return q;
    });
  },
  shift(model, d) { return remap(model, (p) => [p[0] + d[0], p[1] + d[1], p[2] + d[2]]); },
  center(model) {
    const b = model.bounds(); if (!b) return model.voxels;
    const dx = Math.floor((model.size.x - (b.max[0] - b.min[0] + 1)) / 2) - b.min[0];
    const dz = Math.floor((model.size.z - (b.max[2] - b.min[2] + 1)) / 2) - b.min[2];
    return remap(model, (p) => [p[0] + dx, p[1] - b.min[1], p[2] + dz]);
  },
  hollow(model) {
    const out = new Map();
    for (const [k, m] of model.voxels) {
      const [x, y, z] = unkey(k);
      const enclosed = N6.every((d) => model.has(x + d[0], y + d[1], z + d[2]));
      if (!enclosed) out.set(k, m);
    }
    return out;
  },
  scale2(model) {
    const out = new Map();
    for (const [k, m] of model.voxels) {
      const [x, y, z] = unkey(k);
      for (const c of boxCells([x * 2, y * 2, z * 2], [x * 2 + 1, y * 2 + 1, z * 2 + 1])) if (model.inBounds(...c)) out.set(key(...c), m);
    }
    return out;
  },
  halve(model) {
    const out = new Map();
    for (const [k, m] of model.voxels) {
      const [x, y, z] = unkey(k);
      out.set(key(Math.floor(x / 2), Math.floor(y / 2), Math.floor(z / 2)), m);
    }
    return out;
  },
  replace(model, from, to) {
    const out = new Map();
    for (const [k, m] of model.voxels) out.set(k, m === from ? to : m);
    return out;
  },
};

/**
 * Strahl durch das Zellengitter: erste Zelle, für die solid(x, y, z) wahr ist.
 * o/d = Ursprung und Richtung [x, y, z], size = {x, y, z}. Liefert { voxel, normal } oder null.
 */
export function raycastCells(o, d, size, solid) {
  const S = [size.x, size.y, size.z];
  let t0 = 0, t1 = Infinity, axis = -1;
  for (let i = 0; i < 3; i++) {
    if (Math.abs(d[i]) < 1e-12) { if (o[i] < 0 || o[i] >= S[i]) return null; continue; }
    let a = -o[i] / d[i], b = (S[i] - o[i]) / d[i];
    if (a > b) [a, b] = [b, a];
    if (a > t0) { t0 = a; axis = i; }
    if (b < t1) t1 = b;
  }
  if (t0 >= t1) return null;
  const c = [0, 0, 0], step = [0, 0, 0], next = [0, 0, 0], delta = [0, 0, 0];
  for (let i = 0; i < 3; i++) {
    step[i] = d[i] > 0 ? 1 : -1;
    c[i] = Math.min(S[i] - 1, Math.max(0, Math.floor(o[i] + d[i] * t0)));
    if (i === axis) c[i] = step[i] > 0 ? 0 : S[i] - 1;
    const flat = Math.abs(d[i]) < 1e-12;
    delta[i] = flat ? Infinity : Math.abs(1 / d[i]);
    next[i] = flat ? Infinity : (c[i] + (step[i] > 0 ? 1 : 0) - o[i]) / d[i];
  }
  for (;;) {
    if (solid(c[0], c[1], c[2])) {
      const normal = [0, 0, 0];
      if (axis >= 0) normal[axis] = -step[axis];
      return { voxel: c, normal };
    }
    axis = next[0] < next[1] ? (next[0] < next[2] ? 0 : 2) : (next[1] < next[2] ? 1 : 2);
    c[axis] += step[axis];
    if (c[axis] < 0 || c[axis] >= S[axis]) return null;
    next[axis] += delta[axis];
  }
}
