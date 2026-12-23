// Voxel-Rig: Knochen mit Drehpunkt + Zuordnung der Voxel der Ruhepose.
// Eine Pose (Drehwinkel je Knochen) wird per Rück-Abbildung wieder auf das Voxelraster gelegt (lückenlos).
import * as THREE from 'three';
import { key } from './model.js';
import { refineRig, cellsOf, leafTail, mainAxis, snapAxis, normalize, sideless, withSide } from './rig-auto.js';

const unk = (k) => { const z = (k % 1024) - 512, r = Math.floor(k / 1024); return [Math.floor(r / 1024) - 512, (r % 1024) - 512, z]; };
export const BONE_COLORS = ['#ff5d6c', '#4fb4ff', '#5fd38a', '#ffb84f', '#b98cff', '#4fe0d6', '#ff7fd1', '#d6e04f', '#ff9a5d', '#8ca6ff', '#9be07a', '#e07a9b'];
const D2R = Math.PI / 180;

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const N6 = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
const N26 = [];
for (let x = -1; x <= 1; x++) for (let y = -1; y <= 1; y++) for (let z = -1; z <= 1; z++) { const n = Math.abs(x) + Math.abs(y) + Math.abs(z); if (n) N26.push([x, y, z, [0, 10, 14, 17][n]]); }
export const swapSide = (n) => n.replace(/links|rechts|left|right/gi, (m) => { const t = { links: 'rechts', rechts: 'links', left: 'right', right: 'left' }[m.toLowerCase()]; return m[0] === m[0].toUpperCase() ? t[0].toUpperCase() + t.slice(1) : t; });

// Wie heißt der nächste Knochen, wenn man diesen teilt? [neuer Name für den alten, Name für den neuen]
const NEXT = { Arm: ['Oberarm', 'Unterarm'], Oberarm: [null, 'Unterarm'], Unterarm: [null, 'Hand'], Hand: [null, 'Finger'], Bein: ['Oberschenkel', 'Unterschenkel'], Oberschenkel: [null, 'Unterschenkel'], Unterschenkel: [null, 'Fuß'], Fuß: [null, 'Zehen'] };

export const ease = {
  linear: (t) => t,
  smooth: (t) => t * t * (3 - 2 * t),
  in: (t) => t * t,
  out: (t) => 1 - (1 - t) * (1 - t),
};

export class Rig extends EventTarget {
  constructor() {
    super();
    this.clear();
  }

  clear() {
    this.bones = []; // { id, name, parent (id|null), pivot:[x,y,z], color }
    this.rest = null; // Map key -> Material (Ruhepose)
    this.assign = new Map(); // key -> boneId
    this.nextId = 1;
    this.easing = 'smooth';
    this.fill = true; // Lücken an geknickten Gelenken schließen
    this._joints = null;
  }

  get active() { return !!this.rest && this.bones.length > 0; }
  bone(id) { return this.bones.find((b) => b.id === id); }
  root() { return this.bones.find((b) => b.parent == null) || this.bones[0]; }

  children(id) { return this.bones.filter((b) => b.parent === id); }

  /** Zuordnung wurde direkt geändert: Gelenk-Querschnitte neu bestimmen */
  touch() { this._joints = null; }

  /** Ruhepose festlegen. Bestehende Zuordnungen bleiben, neue Voxel gehören zum selben Knochen wie ihr Nachbar */
  setRest(voxels) {
    const old = this.assign;
    this.rest = new Map(voxels);
    this.assign = new Map();
    let edge = [];
    for (const k of this.rest.keys()) { const b = old.get(k); if (b !== undefined && this.bone(b)) { this.assign.set(k, b); edge.push(k); } }
    while (edge.length && this.assign.size < this.rest.size) {
      const next = [];
      for (const k of edge) { const [x, y, z] = unk(k), b = this.assign.get(k); for (const d of N6) { const n = key(x + d[0], y + d[1], z + d[2]); if (this.rest.has(n) && !this.assign.has(n)) { this.assign.set(n, b); next.push(n); } } }
      edge = next;
    }
    if (this.assign.size < this.rest.size) { const segs = this.segments(); for (const k of this.rest.keys()) if (!this.assign.has(k)) this.assign.set(k, this.nearestBone(unk(k), segs)); }
    this.touch();
    this.changed('rest');
  }

  /** Knochen als Strecken: vom Gelenk zu jedem Kind-Gelenk, bei Endknochen bis zur Spitze */
  segments() {
    const out = [];
    for (const b of this.ordered()) {
      const kids = this.children(b.id);
      if (!kids.length) out.push({ id: b.id, a: b.pivot, b: b.tail || leafTail(this, b.id) });
      else for (const c of kids) out.push({ id: b.id, a: b.pivot, b: c.pivot, child: c.id });
    }
    return out;
  }

  nearestBone(p, segs = this.segments()) {
    let best = this.root()?.id ?? null, bd = Infinity;
    const c = [p[0] + 0.5, p[1] + 0.5, p[2] + 0.5];
    for (const s of segs) {
      const d = sub(s.b, s.a), l = dot(d, d), t = l ? Math.max(0, Math.min(1, dot(sub(c, s.a), d) / l)) : 0;
      const q = Math.hypot(s.a[0] + d[0] * t - c[0], s.a[1] + d[1] * t - c[1], s.a[2] + d[2] * t - c[2]);
      if (q < bd) { bd = q; best = s.id; }
    }
    return best;
  }

  /**
   * Alle Voxel neu verteilen: jeder gehört zu dem Knochen, der auf dem Weg DURCH die Figur am nächsten liegt.
   * So springt die Zuordnung nicht über Lücken (Finger, Beine, Arm neben dem Körper).
   */
  autoAssign() {
    if (!this.rest) return;
    const segs = this.segments(), done = new Map(), buckets = [];
    const push = (d, k, id) => { (buckets[d] || (buckets[d] = [])).push(k, id); };
    // bei gleicher Entfernung: erst der Eltern-Knochen, dann der auf der eigenen Seite – so bleibt links = rechts
    const cx = this.centerX(), depth = new Map(), sideOf = new Map();
    for (const b of this.ordered()) { depth.set(b.id, (depth.get(b.parent) ?? -1) + 1); sideOf.set(b.id, /links|left/i.test(b.name) ? 1 : /rechts|right/i.test(b.name) ? -1 : 0); }
    const rank = (id, k) => depth.get(id) * 2 + (sideOf.get(id) * (unk(k)[0] + 0.5 - cx) < 0 ? 1 : 0);
    const cols = (x) => (Number.isInteger(x) ? (x < cx ? [x - 1] : x > cx ? [x] : [x - 1, x]) : [Math.floor(x)]);
    for (const s of segs) {
      const n = Math.max(1, Math.ceil(Math.hypot(...sub(s.b, s.a)) * 2));
      let any = false;
      for (let i = 0; i <= n - (s.child ? 1 : 0); i++) {
        const t = i / n, y = Math.floor(s.a[1] + (s.b[1] - s.a[1]) * t), z = Math.floor(s.a[2] + (s.b[2] - s.a[2]) * t);
        for (const x of cols(Math.round((s.a[0] + (s.b[0] - s.a[0]) * t) * 1e6) / 1e6)) { const k = key(x, y, z); if (this.rest.has(k)) { push(i === 0 ? 1 : 0, k, s.id); any = true; } }
      }
      if (any) continue;
      let best = null, bd = Infinity; // Knochen liegt neben der Figur: beim nächsten Voxel anfangen
      for (const k of this.rest.keys()) { const p = unk(k), d = Math.hypot(p[0] + 0.5 - s.a[0], p[1] + 0.5 - s.a[1], p[2] + 0.5 - s.a[2]); if (d < bd) { bd = d; best = k; } }
      if (best !== null) push(Math.round(bd * 10), best, s.id);
    }
    for (let d = 0; d < buckets.length; d++) {
      const b = buckets[d];
      if (!b) continue;
      const now = new Map();
      for (let i = 0; i < b.length; i += 2) {
        const k = b[i], id = b[i + 1];
        if (done.has(k)) continue;
        const o = now.get(k);
        if (o === undefined || (o !== id && rank(id, k) < rank(o, k))) now.set(k, id);
      }
      for (const [k, id] of now) {
        done.set(k, id);
        const [x, y, z] = unk(k);
        for (const [dx, dy, dz, w] of N26) { const n = key(x + dx, y + dy, z + dz); if (this.rest.has(n) && !done.has(n)) push(d + w, n, id); }
      }
      buckets[d] = null;
    }
    for (const k of this.rest.keys()) if (!done.has(k)) done.set(k, this.nearestBone(unk(k), segs));
    this.assign = done;
    this.refreshTails();
    this.touch();
    this.changed('assign');
  }

  refreshTails() {
    for (const b of this.bones) { if (this.children(b.id).length) delete b.tail; else b.tail = leafTail(this, b.id); }
  }

  /** Mitte der Figur (x), an der links und rechts gespiegelt wird */
  centerX() {
    let s = 0, n = 0;
    for (const b of this.bones) { const t = this.twin(b.id); if (t && t.id > b.id) { s += (b.pivot[0] + t.pivot[0]) / 2; n++; } }
    return n ? Math.round((s / n) * 2) / 2 : this.root()?.pivot[0] ?? 0;
  }

  /** Gegenstück auf der anderen Körperseite (über „links“/„rechts“ im Namen) */
  twin(id) {
    const b = this.bone(id); if (!b) return null;
    const n = swapSide(b.name).toLowerCase();
    return n === b.name.toLowerCase() ? null : this.bones.find((x) => x.id !== id && x.name.toLowerCase() === n) || null;
  }

  mirrorPoint(p) { return [2 * this.centerX() - p[0], p[1], p[2]]; }

  uniqueName(name, except = null) {
    const has = (n) => this.bones.some((b) => b.id !== except && b.name.toLowerCase() === n.toLowerCase());
    if (!has(name)) return name;
    const base = sideless(name).replace(/\s+\d+$/, '');
    for (let i = 2; ; i++) { const n = withSide(`${base} ${i}`, name); if (!has(n)) return n; }
  }

  /**
   * Gelenk einfügen: der Teil hinter dieser Stelle wird ein neuer Kind-Knochen.
   * Geschnitten wird dort, wo der Körperteil am dünnsten ist (quer durch Arm, Bein, Finger, Hals …).
   * @param seed Schlüssel des angeklickten Voxels (Ruhepose)
   * @param opts.normal Flächenrichtung am Klick (Ruhepose), damit das Gelenk in der Mitte des Körperteils landet
   * @param opts.half nur die angeklickte Körperhälfte abtrennen (x der Mitte)
   * @returns {{ok:boolean, id?:number, msg?:string}}
   */
  splitAt(id, seed, { normal = null, half = null } = {}) {
    const b = this.bone(id), cells = cellsOf(this, id);
    if (!b || cells.length < 2) return { ok: false, msg: 'Dieser Knochen hat zu wenige Voxel.' };
    const byKey = new Map(cells.map((p) => [p.k, p]));
    const grow = (start, ok) => {
      const seen = new Set([start]), st = [start];
      while (st.length) { const [x, y, z] = unk(st.pop()); for (const d of N6) { const n = key(x + d[0], y + d[1], z + d[2]); if (!seen.has(n) && byKey.has(n) && ok(byKey.get(n))) { seen.add(n); st.push(n); } } }
      return seen;
    };
    if (!byKey.has(seed)) { const q = unk(seed); let bd = Infinity; for (const p of cells) { const d = Math.hypot(...sub(p.v, q)); if (d < bd) { bd = d; seed = p.k; } } }
    if (normal) { // vom Klick durch den Körperteil hindurch: mittleres Voxel nehmen
      const d = snapAxis(normal, 0).map((v) => -v), line = [seed]; let v = unk(seed);
      for (;;) { v = [v[0] + d[0], v[1] + d[1], v[2] + d[2]]; const k = key(...v); if (!byKey.has(k)) break; line.push(k); }
      seed = line[line.length >> 1];
    }
    const mid = byKey.get(seed).c, cand = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
    for (const d of [sub(mid, b.pivot), mainAxis(cells, b.pivot)]) if (Math.hypot(...d) > 1 - 1e-6) { const n = normalize(d); if (Math.max(...n.map(Math.abs)) < 0.93) cand.push(n); }
    let ax = null, slab = null;
    for (const c of cand) { const t = dot(mid, c), g = grow(seed, (p) => Math.abs(dot(p.c, c) - t) <= 0.6); if (!slab || g.size < slab.size * 0.95) { ax = c; slab = g; } }
    const list = [...slab].map((k) => byKey.get(k));
    let center = [0, 1, 2].map((a) => list.reduce((s, p) => s + p.c[a], 0) / list.length);
    const cx = this.centerX(), central = Math.abs(mid[0] - cx) <= 2;
    // Welche Seite wird abgetrennt? Vom Gelenk weg. Seitlich am Rumpf: die, die nicht zur Körpermitte führt (Arm, Bein)
    const out = dot(sub(center, b.pivot), ax), main = ax.findIndex((v) => Math.abs(v) > 0.93);
    let sgn = Math.sign(out) || 1;
    if (!central && !this.twin(id) && !sideless(b.name).match(/^(Arm|Ober|Unter|Hand|Bein|Fuß|Finger)/)) {
      const toBody = (g) => { const t = dot(mid, ax); for (const k of grow(seed, (p) => (dot(p.c, ax) - t) * g >= -0.6)) if (Math.abs(unk(k)[0] + 0.5 - cx) < 1) return true; return false; };
      const plus = toBody(1), minus = toBody(-1);
      if (plus !== minus) sgn = plus ? -1 : 1;
      else if (main === 0) sgn = mid[0] > cx ? 1 : -1;
      else if (main === 1) sgn = this._relY(mid[1]) < 0.6 ? -1 : 1;
      if (main === 0 && plus === minus) sgn *= Math.sign(ax[0]); else if (main === 1 && plus === minus) sgn *= Math.sign(ax[1]);
    } else if (central && Math.abs(out) < 1) sgn = main === 1 ? Math.sign(ax[1]) : sgn;
    ax = ax.map((v) => v * sgn || 0);
    const straight = ax.some((v) => Math.abs(v) === 1);
    let t = dot(mid, ax) - (straight ? 0.5 : 0);
    center = center.map((v, a) => v + ax[a] * (t - dot(center, ax)));
    if (b.parent != null && Math.hypot(...sub(center, b.pivot)) < 1) return { ok: false, msg: 'Zu nah am vorhandenen Gelenk – klicke weiter davon weg.' };
    let far = grow(seed, (p) => dot(p.c, ax) >= t);
    if (half !== null) { const s = Math.sign(mid[0] - half); far = new Set([...far].filter((k) => (unk(k)[0] + 0.5 - half) * s > 0)); const inside = list.filter((p) => (p.c[0] - half) * s > 0); if (Math.abs(ax[0]) < 0.5) center[0] = inside.reduce((q, p) => q + p.c[0], 0) / inside.length; }
    if (far.size >= cells.length) return { ok: false, msg: 'Zu nah am vorhandenen Gelenk – klicke weiter davon weg.' };
    // Kinder, die am abgetrennten Teil hängen, ziehen mit um
    const kids = this.children(id).filter((c) => {
      let near = 0, stay = 0;
      for (const p of cellsOf(this, c.id)) for (const d of N6) { const n = key(p.v[0] + d[0], p.v[1] + d[1], p.v[2] + d[2]); if (far.has(n)) near++; else if (byKey.has(n)) stay++; }
      return near || stay ? near > stay : dot(c.pivot, ax) > t;
    });
    const nid = this.addBone(this._nameFor(b, center, central), center.map((v) => Math.round(v * 2) / 2), id, far);
    for (const c of kids) c.parent = nid;
    this.refreshTails();
    this.touch();
    this.changed('bones');
    return { ok: true, id: nid };
  }

  /** Höhe als Anteil der Figur (0 = Boden, 1 = Scheitel) */
  _relY(y) {
    let y0 = Infinity, y1 = -Infinity;
    for (const k of this.rest.keys()) { const v = unk(k)[1]; if (v < y0) y0 = v; if (v > y1) y1 = v; }
    return (y - y0) / (y1 - y0 + 1);
  }

  /** Passender Name für einen abgetrennten Teil (Arm -> Oberarm + Unterarm, Körper -> Arm/Bein/Kopf …) */
  _nameFor(b, center, central) {
    const base = sideless(b.name).replace(/\s+\d+$/, ''), sided = sideless(b.name) !== b.name.trim();
    if (!sided && /^(Körper|Hüfte|Bauch|Brust|Hals)$/i.test(base)) {
      const h = this._relY(center[1]);
      if (central) return this.uniqueName(base === 'Hals' || h >= 0.87 ? 'Kopf' : h >= 0.8 ? 'Hals' : h >= 0.6 ? 'Brust' : 'Bauch');
      return this.uniqueName(withSide(h < 0.55 ? 'Bein' : h < 0.88 ? 'Arm' : 'Teil', center[0] > this.centerX() ? 'x links' : 'x rechts'));
    }
    // gibt es den nächsten Teil schon (z. B. den Fuß), ist es ein zusätzliches Gelenk im selben Teil
    const there = NEXT[base] && base !== 'Hand' && this.bones.some((x) => x.name.toLowerCase() === withSide(NEXT[base][1], b.name).toLowerCase()), next = there ? null : NEXT[base];
    if (next?.[0]) b.name = this.uniqueName(withSide(next[0], b.name), b.id);
    return this.uniqueName(withSide(next ? next[1] : base, sided || central ? b.name : center[0] > this.centerX() ? 'x links' : 'x rechts'));
  }

  /** Gelenk verschieben; resplit = die Grenze zum Eltern-Knochen wandert mit */
  movePivot(id, to, resplit = true) {
    const b = this.bone(id);
    if (!b) return;
    const from = b.pivot, par = this.bone(b.parent);
    b.pivot = [...to];
    if (resplit && par) {
      const own = cellsOf(this, id);
      if (own.length) {
        const c = [0, 1, 2].map((a) => own.reduce((s, p) => s + p.c[a], 0) / own.length), d = sub(c, from);
        const ax = Math.hypot(...d) < 0.5 ? null : snapAxis(normalize(d), 0.9);
        const shift = ax ? dot(sub(to, from), ax) : 0;
        if (shift >= 0.5) for (const p of own) { if (dot(sub(p.c, to), ax) < 0 && dot(sub(p.c, from), ax) >= -0.5) this.assign.set(p.k, par.id); }
        else if (shift <= -0.5) {
          const off = (p, o) => { const v = sub(p.c, o), t = dot(v, ax); return Math.hypot(v[0] - ax[0] * t, v[1] - ax[1] * t, v[2] - ax[2] * t); };
          let R = 1; for (const p of own) if (dot(sub(p.c, from), ax) < 3) R = Math.max(R, off(p, from));
          for (const p of cellsOf(this, par.id)) if (dot(sub(p.c, to), ax) >= 0 && dot(sub(p.c, from), ax) < 1 && off(p, to) <= R + 1) this.assign.set(p.k, id);
        }
        // nichts übrig lassen: ein Knochen ohne Voxel wäre unsichtbar
        if (!cellsOf(this, id).length) for (const p of own) this.assign.set(p.k, id);
      }
    }
    this.refreshTails();
    this.touch();
    this.changed('pivot');
  }

  /** Querschnitte an den Gelenken: Voxel, an denen sich Knochen und Eltern-Knochen berühren (nur in Gelenknähe) */
  joints() {
    if (this._joints) return this._joints;
    const out = new Map(), cells = new Map();
    for (const [k, id] of this.assign) { let l = cells.get(id); if (!l) cells.set(id, (l = [])); l.push(k); }
    for (const b of this.bones) {
      const own = cells.get(b.id);
      if (b.parent == null || !own) continue;
      const P = b.pivot, c = [0, 0, 0];
      for (const k of own) { const p = unk(k); c[0] += p[0] + 0.5; c[1] += p[1] + 0.5; c[2] += p[2] + 0.5; }
      const ax = normalize(sub(c.map((v) => v / own.length), P));
      let R = 1.5; const pairs = [];
      for (const k of own) {
        const p = unk(k), v = [p[0] + 0.5 - P[0], p[1] + 0.5 - P[1], p[2] + 0.5 - P[2]], t = dot(v, ax);
        if (t < 3) R = Math.max(R, Math.hypot(v[0] - ax[0] * t, v[1] - ax[1] * t, v[2] - ax[2] * t));
        for (const d of N6) { const n = key(p[0] + d[0], p[1] + d[1], p[2] + d[2]); if (this.assign.get(n) === b.parent) pairs.push(k, n); }
      }
      const set = new Set(), min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
      for (const k of pairs) {
        const p = unk(k);
        if (Math.hypot(p[0] + 0.5 - P[0], p[1] + 0.5 - P[1], p[2] + 0.5 - P[2]) > R + 1) continue;
        set.add(k);
        for (let a = 0; a < 3; a++) { min[a] = Math.min(min[a], p[a]); max[a] = Math.max(max[a], p[a] + 1); }
      }
      if (set.size) out.set(b.id, { set, min, max, R });
    }
    return (this._joints = out);
  }

  addBone(name, pivot, parent = null, voxelKeys = null) {
    const id = this.nextId++;
    this.bones.push({ id, name: name || `Knochen ${id}`, parent, pivot: [...pivot], color: BONE_COLORS[(id - 1) % BONE_COLORS.length] });
    if (voxelKeys) for (const k of voxelKeys) this.assign.set(k, id);
    this.touch();
    this.changed('bones');
    return id;
  }

  removeBone(id) {
    const b = this.bone(id);
    if (!b || this.bones.length <= 1) return false;
    const heir = b.parent ?? this.bones.find((x) => x.id !== id)?.id;
    for (const c of this.bones) if (c.parent === id) c.parent = b.parent ?? null;
    this.bones = this.bones.filter((x) => x.id !== id);
    if (!this.bones.some((x) => x.parent == null)) this.bones[0].parent = null;
    for (const [k, v] of this.assign) if (v === id) this.assign.set(k, heir);
    this.refreshTails();
    this.touch();
    this.changed('bones');
    return true;
  }

  /** Knochen in Eltern-vor-Kind-Reihenfolge */
  ordered() {
    const out = [], seen = new Set();
    const visit = (b) => {
      if (seen.has(b.id)) return;
      seen.add(b.id);
      if (b.parent != null && this.bone(b.parent) && !seen.has(b.parent)) visit(this.bone(b.parent));
      out.push(b);
    };
    this.bones.forEach(visit);
    return out;
  }

  /** Welt-Matrizen aller Knochen für eine Pose { boneId: [rx,ry,rz (Grad), optional tx,ty,tz (Voxel)] } */
  matrices(pose = {}) {
    const mats = new Map(), tmp = new THREE.Matrix4(), e = new THREE.Euler();
    for (const b of this.ordered()) {
      const r = pose[b.id] || [0, 0, 0], p = b.pivot;
      const local = new THREE.Matrix4().makeTranslation(p[0] + (r[3] || 0), p[1] + (r[4] || 0), p[2] + (r[5] || 0));
      e.set(r[0] * D2R, r[1] * D2R, r[2] * D2R, 'YXZ');
      local.multiply(tmp.makeRotationFromEuler(e));
      local.multiply(tmp.makeTranslation(-p[0], -p[1], -p[2]));
      const parent = b.parent != null ? mats.get(b.parent) : null;
      mats.set(b.id, parent ? parent.clone().multiply(local) : local);
    }
    return mats;
  }

  static isIdentity(m) {
    const e = m.elements, I = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    return e.every((v, i) => Math.abs(v - I[i]) < 1e-6);
  }

  /** Pose auf das Raster legen -> { voxels, owner: Map Zelle -> Ruhepose-Schlüssel } */
  apply(pose = {}) {
    const voxels = new Map(), owner = new Map();
    if (!this.rest) return { voxels, owner };
    const mats = this.matrices(pose);
    // Voxel je Knochen + Begrenzung
    const groups = new Map();
    for (const [k, b] of this.assign) {
      let g = groups.get(b);
      if (!g) groups.set(b, (g = { keys: [], min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] }));
      g.keys.push(k);
      const p = unk(k);
      for (let a = 0; a < 3; a++) { if (p[a] < g.min[a]) g.min[a] = p[a]; if (p[a] + 1 > g.max[a]) g.max[a] = p[a] + 1; }
    }
    const v = new THREE.Vector3(), inv = new THREE.Matrix4();
    // Voxel-Teil mit einer Matrix auf das Raster legen (Rück-Abbildung je Zielzelle)
    const stamp = (box, M, test, onlyEmpty) => {
      const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
      for (let c = 0; c < 8; c++) {
        v.set(c & 1 ? box.max[0] : box.min[0], c & 2 ? box.max[1] : box.min[1], c & 4 ? box.max[2] : box.min[2]).applyMatrix4(M);
        lo[0] = Math.min(lo[0], v.x); lo[1] = Math.min(lo[1], v.y); lo[2] = Math.min(lo[2], v.z);
        hi[0] = Math.max(hi[0], v.x); hi[1] = Math.max(hi[1], v.y); hi[2] = Math.max(hi[2], v.z);
      }
      inv.copy(M).invert();
      const ie = inv.elements;
      for (let x = Math.floor(lo[0]); x < Math.ceil(hi[0]); x++) for (let y = Math.floor(lo[1]); y < Math.ceil(hi[1]); y++) for (let z = Math.floor(lo[2]); z < Math.ceil(hi[2]); z++) {
        const cx = x + 0.5, cy = y + 0.5, cz = z + 0.5;
        const sx = Math.floor(ie[0] * cx + ie[4] * cy + ie[8] * cz + ie[12]);
        const sy = Math.floor(ie[1] * cx + ie[5] * cy + ie[9] * cz + ie[13]);
        const sz = Math.floor(ie[2] * cx + ie[6] * cy + ie[10] * cz + ie[14]);
        const sk = key(sx, sy, sz);
        if (!test(sk)) continue;
        const ck = key(x, y, z);
        if (onlyEmpty && voxels.has(ck)) continue;
        voxels.set(ck, this.rest.get(sk));
        owner.set(ck, sk);
      }
    };
    for (const b of this.ordered()) {
      const g = groups.get(b.id);
      if (!g) continue;
      const M = mats.get(b.id);
      if (Rig.isIdentity(M)) { for (const k of g.keys) { voxels.set(k, this.rest.get(k)); owner.set(k, k); } continue; }
      stamp(g, M, (sk) => this.assign.get(sk) === b.id, false);
    }
    // Geknickte Gelenke: der Querschnitt schwenkt vom Eltern-Knochen zum Kind und füllt dabei den offenen Keil
    if (this.fill) {
      const q = new THREE.Quaternion(), q0 = new THREE.Quaternion(), e = new THREE.Euler(), tmp = new THREE.Matrix4(), M = new THREE.Matrix4();
      for (const b of this.bones) {
        const r = pose[b.id];
        if (b.parent == null || !r || !mats.has(b.parent)) continue;
        q0.setFromEuler(e.set(r[0] * D2R, r[1] * D2R, r[2] * D2R, 'YXZ'));
        const angle = 2 * Math.acos(Math.min(1, Math.abs(q0.w)));
        if (angle < 0.03) continue;
        const j = this.joints().get(b.id);
        if (!j) continue;
        const n = Math.min(48, Math.max(1, Math.ceil((angle * j.R) / 0.8))), p = b.pivot;
        for (let i = 0; i <= n; i++) {
          M.copy(mats.get(b.parent)).multiply(tmp.makeTranslation(p[0] + ((r[3] || 0) * i) / n, p[1] + ((r[4] || 0) * i) / n, p[2] + ((r[5] || 0) * i) / n));
          M.multiply(tmp.makeRotationFromQuaternion(q.identity().slerp(q0, i / n))).multiply(tmp.makeTranslation(-p[0], -p[1], -p[2]));
          stamp(j, M, (sk) => j.set.has(sk), true);
        }
      }
    }
    // Beim Runden auf das Raster lösen sich manchmal einzelne Voxel ab: Krümel ohne Nachbarn weglassen
    for (const [ck, sk] of owner) if (ck !== sk && this._crumb(owner, ck) && !this._crumb(this.rest, sk)) { voxels.delete(ck); owner.delete(ck); }
    return { voxels, owner };
  }

  /** Gehört die Zelle zu einem losen Rest aus höchstens drei Voxeln? */
  _crumb(map, k) {
    const seen = [k];
    for (let i = 0; i < seen.length; i++) for (const d of [1, -1, 1024, -1024, 1048576, -1048576]) { const n = seen[i] + d; if (map.has(n) && !seen.includes(n)) { if (seen.length === 3) return false; seen.push(n); } }
    return true;
  }

  /** Drehpunkt eines Knochens in einer Pose (für Anzeige) */
  posedPivot(id, mats) {
    const b = this.bone(id), M = mats.get(id);
    return new THREE.Vector3(...b.pivot).applyMatrix4(M);
  }

  /** Punkt aus der Pose zurück in die Ruhepose (für Drehpunkt setzen) */
  toRest(point, boneId, pose) {
    const M = this.matrices(pose).get(boneId);
    return M ? point.clone().applyMatrix4(M.clone().invert()) : point.clone();
  }

  static lerpPose(a = {}, b = {}, t) {
    const out = {};
    for (const id of new Set([...Object.keys(a), ...Object.keys(b)])) {
      const ra = a[id] || [0, 0, 0], rb = b[id] || [0, 0, 0];
      out[id] = Array.from({ length: Math.max(ra.length, rb.length) }, (_, i) => {
        const v = ra[i] || 0;
        let d = (rb[i] || 0) - v;
        if (i < 3) d = ((((d + 180) % 360) + 360) % 360) - 180; // Winkel: kürzester Weg, ab 3: Verschiebung
        return v + d * t;
      });
    }
    return out;
  }

  remapMaterials(fn) {
    if (!this.rest) return;
    for (const [k, m] of [...this.rest]) { const n = fn(m); if (n == null) { this.rest.delete(k); this.assign.delete(k); } else this.rest.set(k, n); }
    this.touch();
  }

  changed(what) { if (!this._quiet) this.dispatchEvent(new CustomEvent('change', { detail: what })); }

  // ---------- Rückgängig ----------
  /** Stand merken. Die Zuordnung wird dabei geteilt – wer sie danach ändert, muss vorher ownAssign() rufen */
  snapshot() { return { bones: JSON.stringify(this.bones), assign: this.assign, rest: this.rest, nextId: this.nextId, easing: this.easing, fill: this.fill }; }
  ownAssign() { this.assign = new Map(this.assign); }
  restore(s) {
    this.bones = JSON.parse(s.bones); this.assign = s.assign; this.rest = s.rest;
    this.nextId = s.nextId; this.easing = s.easing; this.fill = s.fill;
    this.touch();
    this.changed('undo');
  }

  // ---------- Speichern ----------
  serialize() {
    if (!this.rest) return null;
    const rest = [], assign = [];
    for (const [k, m] of this.rest) { const p = unk(k); rest.push(p[0], p[1], p[2], m); assign.push(this.assign.get(k) ?? 0); }
    return { bones: this.bones, rest, assign, nextId: this.nextId, easing: this.easing, fill: this.fill };
  }

  deserialize(s) {
    this.clear();
    if (s && s.rest) {
      this.bones = s.bones || [];
      this.nextId = s.nextId || this.bones.reduce((m, b) => Math.max(m, b.id + 1), 1);
      this.easing = s.easing || 'smooth';
      this.fill = !!s.fill; // ältere Projekte bleiben, wie sie gespeichert wurden
      this.rest = new Map();
      for (let i = 0, j = 0; i < s.rest.length; i += 4, j++) {
        const k = key(s.rest[i], s.rest[i + 1], s.rest[i + 2]);
        this.rest.set(k, s.rest[i + 3]);
        this.assign.set(k, s.assign[j]);
      }
    }
    this.changed('load');
  }

  // ---------- Auto-Rig ----------
  /**
   * Zerlegt eine Figur in Körper, Kopf, Arme, Beine (Mensch) bzw. Rumpf, Kopf, Beine, Schwanz (Tier).
   * Blickrichtung des Modells: +Z (vorne), oben: +Y.
   * detail: 'simple' (ein Knochen je Arm/Bein), 'full' (Ellbogen, Hände, Knie, Füße, Wirbelsäule), 'fingers' (dazu Finger)
   */
  autoRig(voxels, kind = 'auto', detail = 'simple') {
    this._quiet = true;
    let res;
    try {
      res = this._autoRigParts(voxels, kind);
      if (res.ok && res.kind !== 'single' && detail !== 'simple') Object.assign(res, refineRig(this, res.kind, detail, res.info));
      if (res.ok) { res.bones = this.bones.length; this.refreshTails(); }
    } finally { this._quiet = false; }
    this.touch();
    this.changed('bones');
    return res;
  }

  _autoRigParts(voxels, kind) {
    this.clear();
    this.rest = new Map(voxels);
    const keys = [...voxels.keys()], P = new Map(keys.map((k) => [k, unk(k)]));
    if (!keys.length) return { ok: false, msg: 'Das Modell ist leer.' };
    let min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    for (const p of P.values()) for (let a = 0; a < 3; a++) { min[a] = Math.min(min[a], p[a]); max[a] = Math.max(max[a], p[a]); }
    const size = [0, 1, 2].map((a) => max[a] - min[a] + 1);
    if (kind === 'auto') kind = size[2] > size[1] * 1.15 && size[2] > size[0] ? 'animal' : 'human';
    if (kind === 'single') {
      const id = this.addBone('Körper', [(min[0] + max[0] + 1) / 2, min[1] + Math.round(size[1] / 2), (min[2] + max[2] + 1) / 2], null, keys);
      return { ok: true, kind, bones: 1, root: id };
    }

    // Schichten (y) und ihre zusammenhängenden Teile in XZ
    const layers = new Map();
    for (const [k, p] of P) { let l = layers.get(p[1]); if (!l) layers.set(p[1], (l = [])); l.push(k); }
    const comps = (list) => {
      const set = new Set(list), seen = new Set(), out = [];
      for (const k0 of list) {
        if (seen.has(k0)) continue;
        const c = [], st = [k0]; seen.add(k0);
        while (st.length) {
          const k = st.pop(); c.push(k);
          const [x, y, z] = P.get(k);
          for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const n = key(x + dx, y, z + dz); if (set.has(n) && !seen.has(n)) { seen.add(n); st.push(n); } }
        }
        out.push(c);
      }
      return out.filter((c) => c.length >= 1);
    };
    const centroid = (list) => { const s = [0, 0, 0]; for (const k of list) { const p = P.get(k); s[0] += p[0]; s[1] += p[1]; s[2] += p[2]; } return s.map((v) => v / list.length + 0.5); };
    const extent = (list, a) => { let lo = Infinity, hi = -Infinity; for (const k of list) { const v = P.get(k)[a]; lo = Math.min(lo, v); hi = Math.max(hi, v); } return [lo, hi]; };

    // Beine: unterste Schichten mit mehreren Teilen
    let legTop = min[1] - 1, legComps = null;
    for (let y = min[1]; y <= min[1] + size[1] * 0.6; y++) {
      const cs = comps(layers.get(y) || []).filter((c) => c.length >= 1);
      if (cs.length >= 2) { legTop = y; if (!legComps || cs.length >= legComps.length) legComps = cs; } else if (legTop >= min[1]) break;
    }
    const hipY = legTop + 1; // erste Schicht, in der die Beine zusammenkommen
    if (kind === 'human' && legComps) {
      // Mensch: die oberste Schicht mit genau zwei Teilen zählt (Zehen und Ferse können am Boden getrennt sein)
      for (let y = legTop; legComps.length !== 2 && y >= min[1]; y--) { const cs = comps(layers.get(y) || []); if (cs.length === 2) legComps = cs; }
      if (legComps.length === 2) {
        // Berühren sich die Oberschenkel, ist die Figur in der Mitte noch dünn: weiter bis zum Schritt
        const mid = (centroid(legComps[0])[0] + centroid(legComps[1])[0]) / 2, cols = [Math.floor(mid - 0.01), Math.floor(mid)];
        const thin = (y) => {
          const n = new Map();
          for (const k of layers.get(y) || []) { const x = P.get(k)[0]; n.set(x, (n.get(x) || 0) + 1); }
          return n.size > 0 && Math.min(...cols.map((x) => n.get(x) || 0)) < Math.max(...n.values()) * 0.8;
        };
        // ... aber nicht bis dorthin, wo daneben Hände oder Kleidung anfangen
        const span = (y) => { const [a, b] = extent(layers.get(y) || [], 0); return b - a + 1; }, hipW = span(hipY);
        while (legTop + 1 < min[1] + size[1] * 0.55 && span(legTop + 1) <= hipW * 1.2 && comps(layers.get(legTop + 1) || []).length <= 2 && thin(legTop + 1)) legTop++;
      }
    }
    const assign = new Map();
    const body = this.addBone(kind === 'animal' ? 'Rumpf' : 'Körper', [(min[0] + max[0] + 1) / 2, legTop + 1, (min[2] + max[2] + 1) / 2]);
    const result = { ok: true, kind, bones: 1, root: body };
    for (const k of keys) assign.set(k, body);

    // Beine anlegen (je unterer Teil ein Bein), Zuordnung nach nächstem Bein-Schwerpunkt
    if (legComps && legTop >= min[1]) {
      const legs = legComps.filter((c) => c.length >= 1).map((c) => ({ c, ctr: centroid(c) }));
      legs.sort((a, b) => (kind === 'animal' ? b.ctr[2] - a.ctr[2] || a.ctr[0] - b.ctr[0] : a.ctr[0] - b.ctr[0]));
      const nameOf = (i, l) => {
        if (kind === 'human' && legs.length === 2) return i === 0 ? 'Bein rechts' : 'Bein links';
        if (kind === 'animal' && legs.length === 4) return ['Vorderbein rechts', 'Vorderbein links', 'Hinterbein rechts', 'Hinterbein links'][i];
        return `Bein ${i + 1}`;
      };
      legs.forEach((l, i) => { l.id = this.addBone(nameOf(i, l), [l.ctr[0], legTop + 1, l.ctr[2]], body); });
      for (const k of keys) {
        const p = P.get(k);
        if (p[1] > legTop) continue;
        let best = null, bd = Infinity;
        for (const l of legs) { const d = (l.ctr[0] - p[0] - 0.5) ** 2 + (l.ctr[2] - p[2] - 0.5) ** 2; if (d < bd) { bd = d; best = l; } }
        assign.set(k, best.id);
      }
      result.bones += legs.length;
    }

    const above = keys.filter((k) => P.get(k)[1] > legTop);
    result.info = { root: body, legTop, neckY: max[1], min, max, size };
    if (kind === 'human') {
      // Hals: schmalste Schicht im oberen Drittel
      const width = (y) => { const l = layers.get(y); if (!l) return 0; const [a, b] = extent(l, 0); return b - a + 1; };
      // Kopf beginnt dort, wo die Figur im oberen Teil deutlich schmaler wird (Hals/Schultern)
      let neckY = null;
      // T-Pose: eine Schicht im oberen Teil ist viel breiter als der Rumpf
      let tpose = null;
      {
        const ws = []; let yA = null;
        for (let y = legTop + 1; y <= max[1]; y++) { ws.push(width(y)); if (yA === null || width(y) > width(yA)) yA = y; }
        const torso = ws.slice(0, Math.max(1, yA - legTop - 1)).sort((a, b) => a - b)[Math.max(0, (yA - legTop - 1) >> 1)] || 0;
        if (torso && yA > min[1] + size[1] * 0.5 && yA < max[1] && width(yA) > torso * 2.2) {
          let low = yA; while (low - 1 > legTop + 1 && width(low - 1) > torso * 1.4) low--;
          let thin = Infinity; const half = (yA + max[1]) / 2;
          for (let y = yA + 1; y <= Math.max(yA + 1, half); y++) if (width(y)) thin = Math.min(thin, width(y));
          neckY = yA; while (neckY + 1 < max[1] && width(neckY + 1) > thin * 1.3) neckY++;
          tpose = { low, pit: extent(layers.get(low - 1) || layers.get(low), 0) };
        }
      }
      const yTop = max[1], yFrom = Math.max(legTop + 2, Math.round(min[1] + size[1] * 0.5));
      for (let y = yFrom; y <= yTop && !tpose; y++) { const w = width(y), wb = width(y - 1); if (w > 0 && w < wb * 0.85) { neckY = y - 1; break; } }
      if (neckY == null) neckY = Math.round(max[1] - size[1] * 0.22); // kein deutlicher Hals
      result.info.neckY = neckY;
      // Rumpf-Breite an der Hüfte (bzw. unterste Rumpfschicht)
      const hip = layers.get(hipY) || layers.get(hipY + 1) || [];
      let [tx0, tx1] = hip.length ? extent(hip, 0) : [min[0], max[0]];
      if (!legComps) { // ohne Beine: schmalste Schicht in der Mitte
        let bw = Infinity;
        for (let y = Math.round(min[1] + size[1] * 0.2); y < neckY; y++) { const l = layers.get(y); if (!l) continue; const e = extent(l, 0); if (e[1] - e[0] < bw) { bw = e[1] - e[0]; [tx0, tx1] = e; } }
      }
      // Klötzchen-Figur: Arme liegen ohne Lücke am Rumpf an, der Oberkörper ist überall gleich breit – dann gilt die Breite der Beine
      const armless = !above.some((k) => { const p = P.get(k); return p[1] <= neckY && (p[0] < tx0 || p[0] > tx1); });
      if (legComps && !tpose && armless) {
        const e = legComps.map((c) => extent(c, 0)), lx0 = Math.min(...e.map((v) => v[0])), lx1 = Math.max(...e.map((v) => v[1])), lw = lx1 - lx0 + 1;
        let bw = Infinity; for (let y = hipY; y <= neckY; y++) bw = Math.min(bw, width(y));
        if (tx1 - tx0 + 1 >= lw * 1.4 && bw >= (tx1 - tx0 + 1) * 0.9) [tx0, tx1] = [lx0, lx1];
      }
      if (tpose) [tx0, tx1] = tpose.pit; // Schultergelenk über der Achsel
      const headKeys = above.filter((k) => P.get(k)[1] > neckY);
      if (headKeys.length) {
        const c = centroid(headKeys);
        const head = this.addBone('Kopf', [c[0], neckY + 1, c[2]], body);
        headKeys.forEach((k) => assign.set(k, head));
        result.bones++;
      }
      const arms = { r: [], l: [] };
      for (const k of above) {
        const p = P.get(k);
        if (p[1] > neckY || (tpose && p[1] < tpose.low)) continue;
        if (p[0] < tx0) arms.r.push(k); else if (p[0] > tx1) arms.l.push(k);
      }
      for (const [side, list] of Object.entries(arms)) {
        if (list.length < 2) continue;
        const [y0, y1] = extent(list, 1), c = centroid(list);
        const sx = side === 'r' ? tx0 : tx1 + 1;
        // T-Pose: Gelenk in der Mitte des waagerechten Arms, sonst oben an der Schulter
        const arm = this.addBone(side === 'r' ? 'Arm rechts' : 'Arm links', [sx, tpose ? c[1] : y1 + 0.5, c[2]], body);
        list.forEach((k) => assign.set(k, arm));
        result.bones++;
      }
    } else if (kind === 'animal') {
      // Kopf: vorderes Viertel oberhalb der Beine, Schwanz: hinterstes Stück, wenn schmal
      const [z0, z1] = extent(above, 2);
      const len = z1 - z0 + 1;
      const headFrom = z1 - Math.max(1, Math.round(len * 0.25)) + 1;
      const headKeys = above.filter((k) => P.get(k)[2] >= headFrom && P.get(k)[1] > legTop + 1);
      if (headKeys.length) {
        const c = centroid(headKeys);
        const head = this.addBone('Kopf', [c[0], c[1], headFrom], body);
        headKeys.forEach((k) => assign.set(k, head));
        result.bones++;
      }
      const tailTo = z0 + Math.max(1, Math.round(len * 0.15)) - 1;
      const tailKeys = above.filter((k) => P.get(k)[2] <= tailTo);
      const bodyW = extent(above, 0);
      if (tailKeys.length && tailKeys.length < above.length * 0.12) {
        const tw = extent(tailKeys, 0);
        if (tw[1] - tw[0] < (bodyW[1] - bodyW[0]) * 0.6) {
          const c = centroid(tailKeys);
          const tail = this.addBone('Schwanz', [c[0], c[1], tailTo + 1], body);
          tailKeys.forEach((k) => assign.set(k, tail));
          result.bones++;
        }
      }
    }
    this.assign = assign;
    return result;
  }
}
