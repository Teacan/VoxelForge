// Verschieben, Drehen (90°) und Spiegeln von Voxeln samt ihrer Pixel-Bemalung.
// Eine Bewegung T beschreibt, wohin Zelle p wandert: q[i] = Vorzeichen * p[Achse] + Versatz
import { key, unkey } from './model.js';
import { FACES } from './mesher.js';

const SAME = [[0, 1], [1, 1], [2, 1]];

export const shiftBy = (d) => ({ m: SAME, o: [...d] });
/** Spiegeln: p[axis] -> sum - p[axis] */
export const mirrorAt = (axis, sum) => ({ m: SAME.map((e, i) => (i === axis ? [i, -1] : e)), o: [0, 1, 2].map((i) => (i === axis ? sum : 0)) });
/** Vierteldrehung um c (in Zellen, halbe Werte erlaubt). Viermal dieselbe Drehung ergibt wieder genau den Anfang */
export function rotateAt(axis, c) {
  const [i, j] = axis === 0 ? [1, 2] : axis === 1 ? [2, 0] : [0, 1];
  const ci = c[i], cj = (c[i] + c[j]) % 1 ? c[j] - 0.5 : c[j]; // ungerade + gerade Breite: auf das Raster rücken
  const m = SAME.map((e) => e), o = [0, 0, 0];
  m[i] = [j, -1]; o[i] = ci + cj;
  m[j] = [i, 1]; o[j] = cj - ci;
  return { m, o };
}

export const moveCell = (T, p) => [T.m[0][1] * p[T.m[0][0]] + T.o[0], T.m[1][1] * p[T.m[1][0]] + T.o[1], T.m[2][1] * p[T.m[2][0]] + T.o[2]];
export const isShift = (T) => T.m.every(([a, s], i) => a === i && s === 1);

export function boundsOf(keys) {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (const k of keys) {
    const p = unkey(k);
    for (let i = 0; i < 3; i++) { if (p[i] < min[i]) min[i] = p[i]; if (p[i] > max[i]) max[i] = p[i]; }
  }
  return min[0] === Infinity ? null : { min, max };
}

/** Versatz, der einen Kasten in den Arbeitsbereich zurückholt (0, wenn er größer ist als der Bereich) */
export const fitShift = (b, size) => ['x', 'y', 'z'].map((a, i) => (b.max[i] - b.min[i] + 1 > size[a] ? 0 : b.min[i] < 0 ? -b.min[i] : b.max[i] >= size[a] ? size[a] - 1 - b.max[i] : 0));

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const dirOf = (n) => FACES.findIndex((f) => f.n[0] === n[0] && f.n[1] === n[1] && f.n[2] === n[2]);
const spot = (f, px, py, N) => { const u = (px + 0.5) / N, v = 1 - (py + 0.5) / N; return [0, 1, 2].map((i) => f.o[i] + f.u[i] * u + f.v[i] * v); };

/** Wohin wandern Seite und Pixel? Liefert { dir, at } (at = null: Pixel bleiben, wie sie sind) */
function turnFace(T, d, N) {
  if (isShift(T)) return { dir: d, at: null };
  const f = FACES[d], dir = dirOf(T.m.map(([a, s]) => s * f.n[a] + 0)), g = FACES[dir], at = new Uint32Array(N * N);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const p = spot(f, x, y, N), q = T.m.map(([a, s], i) => (s < 0 ? 1 - p[a] : p[a]) - g.o[i]);
    at[Math.min(N - 1, Math.floor((1 - dot(q, g.v)) * N)) * N + Math.min(N - 1, Math.floor(dot(q, g.u) * N))] = y * N + x;
  }
  return { dir, at };
}

/** Bemalung (Flächennummer -> Pixel) mitbewegen */
export function moveTiles(tiles, T, N) {
  const out = new Map(), turn = [];
  for (const [id, data] of tiles) {
    const d = id % 6, t = (turn[d] ??= turnFace(T, d, N)), k = key(...moveCell(T, unkey((id - d) / 6)));
    let px = data;
    if (t.at) {
      const src = new Uint32Array(data.buffer, data.byteOffset, N * N), dst = new Uint32Array(N * N);
      for (let i = 0; i < dst.length; i++) dst[i] = src[t.at[i]];
      px = new Uint8ClampedArray(dst.buffer);
    }
    out.set(k * 6 + t.dir, px);
  }
  return out;
}

/** Bemalung für „Verdoppeln“: jede Fläche wird zu vier Flächen mit je einem Viertel des Bildes */
export function doubleTiles(tiles, N) {
  const out = new Map();
  for (const [id, data] of tiles) {
    const d = id % 6, f = FACES[d], p = unkey((id - d) / 6), ax = d >> 1;
    for (let c = 0; c < 4; c++) {
      const a = [0, 0, 0]; a[ax] = d & 1 ? 0 : 1; a[(ax + 1) % 3] = c & 1; a[(ax + 2) % 3] = c >> 1;
      const px = new Uint8ClampedArray(N * N * 4);
      for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
        const s = spot(f, x, y, N).map((v, i) => (v + a[i]) / 2 - f.o[i]);
        const sx = Math.min(N - 1, Math.floor(dot(s, f.u) * N)), sy = Math.min(N - 1, Math.floor((1 - dot(s, f.v)) * N));
        for (let i = 0; i < 4; i++) px[(y * N + x) * 4 + i] = data[(sy * N + sx) * 4 + i];
      }
      out.set(key(p[0] * 2 + a[0], p[1] * 2 + a[1], p[2] * 2 + a[2]) * 6 + d, px);
    }
  }
  return out;
}

export const allTiles = (paint) => new Map([...paint.tiles].map(([id, t]) => [id, new Uint8ClampedArray(t.data)]));

/** Bemalung setzen (null = entfernen) */
export const writeTiles = (paint, map) => { for (const [id, data] of map) if (data) paint.setTile(id, data); else paint.remove(id); };

/** Ganze Bemalung austauschen. Liefert { undo, redo } für den Rückgängig-Schritt, keep(id) = Kachel behalten */
export function swapTiles(paint, next, keep = () => false) {
  const before = new Map(), after = new Map();
  for (const [id, t] of paint.tiles) if (!next.has(id) && !keep(id)) { before.set(id, new Uint8ClampedArray(t.data)); after.set(id, null); }
  for (const [id, data] of next) { const t = paint.get(id); before.set(id, t ? new Uint8ClampedArray(t.data) : null); after.set(id, data); }
  if (!after.size) return null;
  writeTiles(paint, after);
  return { undo: () => writeTiles(paint, before), redo: () => writeTiles(paint, after) };
}
