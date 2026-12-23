// Feinaufteilung des Auto-Rigs: teilt die groben Teile (Arm, Bein, Körper, Kopf, Schwanz) an den Gelenken
// in Oberarm/Unterarm/Hand/Finger, Oberschenkel/Unterschenkel/Fuß/Zehen, Hüfte/Bauch/Brust und Hals/Kopf.
// Alles rein geometrisch, ohne KI.
import { unkey } from './model.js';

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const along = (a, d, t) => [a[0] + d[0] * t, a[1] + d[1] * t, a[2] + d[2] * t];
export const normalize = (v) => { const l = Math.hypot(...v) || 1; return v.map((x) => x / l); };
const SIDES6 = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
const SIDE_WORD = /\s*(links|rechts|left|right)\b/i;

/** Teilname vor die Seite setzen: („Vorderbein rechts“, „unten“) -> „Vorderbein unten rechts“ */
export function withWord(name, word) {
  const m = name.match(SIDE_WORD);
  return m ? `${name.replace(SIDE_WORD, '')} ${word}${m[0].startsWith(' ') ? m[0] : ' ' + m[0]}`.trim() : `${name} ${word}`;
}
/** Seite übernehmen: („Hand“, „Arm rechts“) -> „Hand rechts“ */
export function withSide(base, from) {
  const m = from.match(SIDE_WORD);
  return m ? `${base} ${m[1].toLowerCase()}` : base;
}
export const sideless = (name) => name.replace(SIDE_WORD, '').trim();

/** fast gerade Richtungen auf die Achse legen, damit Schnitte glatt zwischen zwei Voxel-Schichten liegen */
export function snapAxis(d, cos = 0.95) {
  const i = [0, 1, 2].reduce((m, a) => (Math.abs(d[a]) > Math.abs(d[m]) ? a : m), 0);
  return Math.abs(d[i]) >= cos ? [0, 1, 2].map((a) => (a === i ? Math.sign(d[i]) : 0)) : d;
}

/** Längsrichtung einer Voxelgruppe (Hauptachse), vom Punkt „from“ weg gerichtet */
export function mainAxis(cells, from) {
  const c = [0, 0, 0];
  for (const p of cells) { c[0] += p.c[0]; c[1] += p.c[1]; c[2] += p.c[2]; }
  for (let a = 0; a < 3; a++) c[a] /= cells.length;
  const m = [0, 0, 0, 0, 0, 0]; // xx xy xz yy yz zz
  for (const p of cells) { const x = p.c[0] - c[0], y = p.c[1] - c[1], z = p.c[2] - c[2]; m[0] += x * x; m[1] += x * y; m[2] += x * z; m[3] += y * y; m[4] += y * z; m[5] += z * z; }
  let v = sub(c, from);
  if (Math.hypot(...v) < 0.3) v = [0.1, 1, 0.1];
  const away = v;
  v = normalize(v);
  for (let i = 0; i < 40; i++) {
    const n = [m[0] * v[0] + m[1] * v[1] + m[2] * v[2], m[1] * v[0] + m[3] * v[1] + m[4] * v[2], m[2] * v[0] + m[4] * v[1] + m[5] * v[2]];
    if (Math.hypot(...n) < 1e-9) break;
    v = normalize(n);
  }
  return dot(v, away) < 0 ? v.map((x) => -x) : v;
}

export function cellsOf(rig, id) {
  const out = [];
  for (const [k, b] of rig.assign) if (b === id) { const v = unkey(k); out.push({ k, v, c: [v[0] + 0.5, v[1] + 0.5, v[2] + 0.5] }); }
  return out;
}

/** Mittelpunkt des Querschnitts bei t (entlang der Achse) */
export function sectionCenter(cells, ax, t, fallback) {
  for (const w of [0.6, 1.1, 2]) {
    const s = [0, 0, 0]; let n = 0;
    for (const p of cells) if (Math.abs(dot(p.c, ax) - t) <= w) { s[0] += p.c[0]; s[1] += p.c[1]; s[2] += p.c[2]; n++; }
    if (n) { const c = s.map((v) => v / n); return along(c, ax, t - dot(c, ax)); }
  }
  return [...fallback];
}

/** Endpunkt eines Knochens ohne Kinder: so weit, wie seine Voxel vom Gelenk weg reichen */
export function leafTail(rig, id) {
  const b = rig.bone(id), cells = cellsOf(rig, id);
  if (!cells.length) return [b.pivot[0], b.pivot[1] + 2, b.pivot[2]];
  const c = [0, 0, 0];
  for (const p of cells) for (let a = 0; a < 3; a++) c[a] += p.c[a] / cells.length;
  const d = sub(c, b.pivot);
  if (Math.hypot(...d) < 0.3) return [b.pivot[0], b.pivot[1] + 2, b.pivot[2]];
  const ax = snapAxis(normalize(d));
  let t1 = 1;
  for (const p of cells) t1 = Math.max(t1, dot(sub(p.c, b.pivot), ax) + 0.5);
  return along(b.pivot, ax, t1);
}

// Knochen an der Ebene t abschneiden: alles dahinter wird ein neuer Kind-Knochen
function cut(rig, id, ax, t, name) {
  const cells = cellsOf(rig, id);
  if (ax.some((v) => Math.abs(v) === 1)) t = Math.round(t);
  const far = cells.filter((p) => dot(p.c, ax) >= t);
  if (!far.length || far.length === cells.length) return null;
  return rig.addBone(name, sectionCenter(cells, ax, t, rig.bone(id).pivot), id, far.map((p) => p.k));
}

const FINGERS = ['Daumen', 'Zeigefinger', 'Mittelfinger', 'Ringfinger', 'Kleiner Finger'];

/**
 * Finger finden: Schicht für Schicht von der Spitze zum Handgelenk gehen und merken, wo einzelne Stränge
 * zusammenwachsen. Jeder Strang, der lang genug allein bleibt, ist ein Finger.
 */
function findFingers(cells, ax) {
  const t = (p) => Math.round(dot(p.c, ax) - 0.5);
  const byKey = new Map(cells.map((p) => [p.v.join(), p]));
  const sorted = [...cells].sort((a, b) => t(b) - t(a));
  const len = t(sorted[0]) - t(sorted[sorted.length - 1]) + 1, minLen = Math.max(2, Math.round(len * 0.14));
  const parent = new Map(), info = new Map();
  const find = (p) => { while (parent.get(p) !== p) { parent.set(p, parent.get(parent.get(p))); p = parent.get(p); } return p; };
  const fingers = [];
  for (let i = 0; i < sorted.length;) {
    const layer = t(sorted[i]), list = [];
    while (i < sorted.length && t(sorted[i]) === layer) list.push(sorted[i++]);
    for (const p of list) { parent.set(p, p); info.set(p, { birth: layer, cells: [p], palm: false }); }
    const joined = new Map();
    for (const p of list) for (const d of SIDES6) {
      const q = byKey.get([p.v[0] + d[0], p.v[1] + d[1], p.v[2] + d[2]].join());
      if (!q || !parent.has(q)) continue;
      const a = find(p), b = find(q);
      if (a === b) continue;
      const A = info.get(a), B = info.get(b);
      // nur Stränge zählen, die vor dieser Schicht schon da waren
      const strands = [...(joined.get(a) || [A]), ...(joined.get(b) || [B])].filter((s) => s.birth > layer);
      joined.delete(a); joined.delete(b);
      parent.set(a, b);
      const M = { birth: Math.max(A.birth, B.birth), cells: A.cells.concat(B.cells), palm: A.palm || B.palm };
      info.set(b, M); info.delete(a);
      if (strands.length) joined.set(b, strands);
    }
    for (const [root, strands] of joined) {
      const M = info.get(root);
      const long = strands.filter((s) => s.palm || s.birth - layer >= minLen);
      if (long.length < 2) { if (long.length === 1 && !long[0].palm) M.palm = false; continue; }
      for (const s of long) if (!s.palm) fingers.push({ cells: s.cells.filter((p) => t(p) > layer), base: layer + 1, tip: s.birth });
      M.palm = true;
    }
  }
  return fingers;
}

function splitHand(rig, id, ax, notes) {
  const hand = rig.bone(id), cells = cellsOf(rig, id);
  if (cells.length < 6) return;
  const ts = cells.map((p) => dot(p.c, ax)), t0 = Math.min(...ts) - 0.5, t1 = Math.max(...ts) + 0.5, len = t1 - t0;
  if (len < 4) return;
  const found = findFingers(cells, ax);
  const mid = (f) => { const c = [0, 0, 0]; for (const p of f.cells) for (let a = 0; a < 3; a++) c[a] += p.c[a] / f.cells.length; return c; };
  found.forEach((f) => (f.mid = mid(f)));
  // Reihenfolge quer zur Hand: Daumen und Zeigefinger liegen vorne (+z), der kleine Finger hinten
  if (found.length >= 2) {
    const spread = [0, 1, 2].map((a) => { const v = found.map((f) => f.mid[a]); return Math.abs(ax[a]) > 0.8 ? -1 : Math.max(...v) - Math.min(...v); });
    const s = spread.indexOf(Math.max(...spread));
    found.sort((a, b) => a.mid[s] - b.mid[s]);
    const reach = (f) => f.tip + f.base;
    if (s === 2 || reach(found[found.length - 1]) < reach(found[0])) found.reverse();
  }
  let names;
  const n = found.length;
  if (n === 2) names = ['Daumen', 'Finger'];
  else if (n === 3) names = ['Daumen', 'Zeigefinger', 'Mittelfinger'];
  else if (n === 4) names = found[0].tip <= found[1].tip - len * 0.15 || found[0].base < found[1].base - 1 ? ['Daumen', 'Zeigefinger', 'Mittelfinger', 'Kleiner Finger'] : FINGERS.slice(1);
  else if (n === 5) names = FINGERS;
  else names = found.map((_, i) => `Finger ${i + 1}`);
  if (n >= 2) {
    found.forEach((f, i) => {
      const fid = rig.addBone(withSide(names[i], hand.name), sectionCenter(f.cells, ax, f.base, f.mid), id, f.cells.map((p) => p.k));
      // lange Finger bekommen ein zweites Glied
      const L = f.tip - f.base + 1;
      if (L >= 6) cut(rig, fid, ax, f.base + Math.round(L * 0.5), withWord(rig.bone(fid).name, 'vorn'));
    });
    notes.fingers = Math.max(notes.fingers || 0, n);
  } else {
    // Fäustling/Klotz: wenigstens die vordere Handhälfte beweglich machen
    if (cut(rig, id, ax, t0 + len * 0.5, withSide('Finger', hand.name))) notes.mitten = true;
  }
}

function splitArm(rig, id, detail, notes) {
  const b = rig.bone(id), cells = cellsOf(rig, id);
  const ax = snapAxis(mainAxis(cells, b.pivot));
  const t0 = dot(b.pivot, ax), t1 = Math.max(...cells.map((p) => dot(p.c, ax))) + 0.5, len = t1 - t0;
  if (len < 4) return;
  const flat = Math.abs(ax[0]) > 0.8; // waagerecht (T-Pose): Gelenk sitzt an der Achsel, sonst oben auf der Schulter
  const side = b.name;
  b.name = withSide('Oberarm', side);
  const lower = cut(rig, id, ax, t0 + len * (flat ? 0.41 : 0.45), withSide('Unterarm', side));
  if (!lower || len < 6) return;
  const hand = cut(rig, lower, ax, t0 + len * (flat ? 0.75 : 0.77), withSide('Hand', side));
  if (hand && detail === 'fingers') splitHand(rig, hand, ax, notes);
}

function splitLeg(rig, id, kind, figureH) {
  const b = rig.bone(id), cells = cellsOf(rig, id), name = b.name, human = kind === 'human';
  const y0 = Math.min(...cells.map((p) => p.v[1])), h = b.pivot[1] - y0;
  if (h < 4) return;
  const Y = [0, -1, 0]; // Achse zeigt nach unten
  let lower = id;
  if (!human || h >= figureH * 0.3) {
    const k = cut(rig, id, Y, -(y0 + h * (human ? 0.57 : 0.5)), human ? withSide('Unterschenkel', name) : withWord(name, 'unten'));
    if (k) { lower = k; if (human) b.name = withSide('Oberschenkel', name); }
  }
  // Fuß: unten ragt die Figur weiter nach vorne als am Schienbein
  const low = cellsOf(rig, lower), top = Math.max(...low.map((p) => p.v[1]));
  if (top - y0 < 3) return;
  const front = new Map(), back = new Map();
  for (const p of low) { front.set(p.v[1], Math.max(front.get(p.v[1]) ?? -Infinity, p.v[2])); back.set(p.v[1], Math.min(back.get(p.v[1]) ?? Infinity, p.v[2])); }
  const shin = []; for (let y = Math.round(y0 + (top - y0) * 0.35); y <= top; y++) if (front.has(y)) shin.push(front.get(y));
  shin.sort((a, c) => a - c);
  const zShin = shin[shin.length >> 1] ?? 0, depth = zShin - (back.get(Math.round((y0 + top) / 2)) ?? zShin) + 1, tol = Math.max(1, Math.round(depth * 0.15));
  let ankle = y0;
  while (ankle < y0 + h * 0.3 && (front.get(ankle) ?? -Infinity) >= zShin + tol) ankle++;
  const sticksOut = ankle > y0;
  if (!sticksOut) ankle = y0 + Math.max(1, Math.round(h * (human ? 0.1 : 0.15)));
  const foot = cut(rig, lower, Y, -ankle, human ? withSide('Fuß', name) : /bein/i.test(name) ? name.replace(/bein/i, (m) => (m[0] === 'B' ? 'Pfote' : 'pfote')) : withWord(name, 'Fuß'));
  if (!foot || !sticksOut || !human) return;
  const fc = cellsOf(rig, foot), z1 = Math.max(...fc.map((p) => p.v[2])) + 1, L = z1 - Math.min(...fc.map((p) => p.v[2]));
  if (L >= 6) cut(rig, foot, [0, 0, 1], z1 - Math.max(1, Math.round(L * 0.24)), withSide('Zehen', name));
}

function splitTorso(rig, info) {
  const root = rig.bone(info.root), cells = cellsOf(rig, info.root);
  if (!cells.length) return;
  const top = info.neckY + 1, hip = Math.max(info.legTop + 1, Math.round(info.min[1] + info.size[1] * 0.47)), h = top - hip;
  root.name = 'Hüfte';
  const layer = cells.filter((p) => p.v[1] >= hip && p.v[1] < hip + Math.max(1, h * 0.3));
  if (layer.length) root.pivot = [root.pivot[0], hip, layer.reduce((s, p) => s + p.c[2], 0) / layer.length];
  if (h < 3) return;
  const limbs = rig.bones.filter((b) => b.parent === info.root && !/^(Bein|Ober|Unter|Hüfte)/.test(b.name) || /^Arm /.test(b.name));
  const Y = [0, 1, 0];
  let chest = info.root;
  if (h >= 6) chest = cut(rig, info.root, Y, hip + h * 0.22, 'Bauch') ?? chest;
  chest = cut(rig, chest, Y, hip + h * 0.5, 'Brust') ?? chest;
  for (const b of rig.bones) if (/^(Bauch|Brust)$/.test(b.name)) b.pivot[0] = root.pivot[0]; // Wirbelsäule bleibt in der Mitte
  for (const l of limbs) l.parent = chest;
}

function splitNeck(rig, info) {
  const head = rig.bones.find((b) => b.name === 'Kopf');
  if (!head) return;
  const cells = cellsOf(rig, head.id), y0 = Math.min(...cells.map((p) => p.v[1])), y1 = Math.max(...cells.map((p) => p.v[1]));
  if (y1 - y0 < 5) return;
  const layers = new Map();
  for (const p of cells) { const l = layers.get(p.v[1]) || { x0: Infinity, x1: -Infinity, z1: -Infinity, n: 0 }; l.x0 = Math.min(l.x0, p.v[0]); l.x1 = Math.max(l.x1, p.v[0]); l.z1 = Math.max(l.z1, p.v[2]); l.n++; layers.set(p.v[1], l); }
  const w = (y) => { const l = layers.get(y); return l ? l.x1 - l.x0 + 1 : Infinity; };
  const wide = Math.max(...[...layers.values()].map((l) => l.x1 - l.x0 + 1));
  let min = Infinity; for (let y = y0; y <= y0 + (y1 - y0) * 0.4; y++) min = Math.min(min, w(y));
  if (min > wide * 0.85) return; // kein Hals erkennbar
  let jaw = y0; while (w(jaw) > min) jaw++;
  while (jaw <= y1 && w(jaw) <= Math.max(min + 1, min * 1.12)) jaw++;
  if (jaw <= y0 || jaw > y0 + (y1 - y0) * 0.5) return;
  // Kinn ragt vor den Hals: gehört zum Kopf
  const zNeck = layers.get(y0).z1 + 1;
  const neck = cells.filter((p) => p.v[1] < jaw && p.v[2] <= zNeck);
  if (!neck.length) return;
  const id = rig.addBone('Hals', [...head.pivot], head.parent, neck.map((p) => p.k));
  rig.bone(id).pivot = sectionCenter(neck, [0, 1, 0], y0, head.pivot);
  rig.bone(id).pivot[0] = head.pivot[0];
  head.parent = id;
  head.pivot = sectionCenter(neck, [0, 1, 0], jaw, head.pivot);
  head.pivot[0] = rig.bone(id).pivot[0];
}

function splitAnimal(rig, info) {
  const root = rig.bone(info.root), cells = cellsOf(rig, info.root);
  const z0 = Math.min(...cells.map((p) => p.v[2])), z1 = Math.max(...cells.map((p) => p.v[2])) + 1;
  if (z1 - z0 >= 10) {
    const kids = rig.bones.filter((b) => b.parent === info.root);
    const chest = cut(rig, info.root, [0, 0, 1], (z0 + z1) / 2, 'Brust');
    if (chest) for (const k of kids) if (k.pivot[2] > (z0 + z1) / 2) k.parent = chest;
    root.pivot = [root.pivot[0], root.pivot[1], z0 + (z1 - z0) * 0.25];
  }
  const tail = rig.bones.find((b) => b.name === 'Schwanz');
  if (tail) {
    let id = tail.id;
    for (let i = 2; i <= 3; i++) {
      const c = cellsOf(rig, id); if (c.length < 2) break;
      const b = rig.bone(id), ax = snapAxis(mainAxis(c, b.pivot)), t = dot(b.pivot, ax), L = Math.max(...c.map((p) => dot(p.c, ax))) + 0.5 - t;
      if (L < 4) break;
      const n = cut(rig, id, ax, t + Math.max(2, L / (4 - i + 1)), `Schwanz ${i}`);
      if (!n) break;
      id = n;
    }
  }
}

/**
 * @param detail 'full' = alle großen Gelenke, 'fingers' = zusätzlich einzelne Finger
 * @param info Ergebnis der groben Zerlegung { root, legTop, neckY, min, max, size }
 * @returns {{fingers?: number, mitten?: boolean}}
 */
export function refineRig(rig, kind, detail, info) {
  const notes = {};
  const legs = rig.bones.filter((b) => /bein/i.test(b.name)), arms = rig.bones.filter((b) => /^Arm /.test(b.name));
  if (kind === 'human') {
    splitTorso(rig, info);
    splitNeck(rig, info);
    for (const a of arms) splitArm(rig, a.id, detail, notes);
  } else splitAnimal(rig, info);
  for (const l of legs) splitLeg(rig, l.id, kind, info.size[1]);
  for (const b of rig.bones) if (!rig.bones.some((x) => x.parent === b.id)) b.tail = leafTail(rig, b.id);
  return notes;
}
