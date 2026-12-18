// Voxel-Rig: Knochen mit Drehpunkt + Zuordnung der Voxel der Ruhepose.
// Eine Pose (Drehwinkel je Knochen) wird per Rück-Abbildung wieder auf das Voxelraster gelegt (lückenlos).
import * as THREE from 'three';
import { key } from './model.js';

const unk = (k) => { const z = (k % 1024) - 512, r = Math.floor(k / 1024); return [Math.floor(r / 1024) - 512, (r % 1024) - 512, z]; };
export const BONE_COLORS = ['#ff5d6c', '#4fb4ff', '#5fd38a', '#ffb84f', '#b98cff', '#4fe0d6', '#ff7fd1', '#d6e04f', '#ff9a5d', '#8ca6ff', '#9be07a', '#e07a9b'];
const D2R = Math.PI / 180;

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
  }

  get active() { return !!this.rest && this.bones.length > 0; }
  bone(id) { return this.bones.find((b) => b.id === id); }
  root() { return this.bones.find((b) => b.parent == null) || this.bones[0]; }

  /** Ruhepose festlegen. Bestehende Zuordnungen bleiben, neue Voxel bekommen den nächsten Knochen */
  setRest(voxels) {
    const old = this.assign;
    this.rest = new Map(voxels);
    this.assign = new Map();
    for (const k of this.rest.keys()) {
      const b = old.get(k);
      this.assign.set(k, b !== undefined && this.bone(b) ? b : this.nearestBone(unk(k)));
    }
    this.changed('rest');
  }

  nearestBone(p) {
    let best = this.root()?.id ?? null, bd = Infinity;
    for (const b of this.bones) {
      const d = (b.pivot[0] - p[0] - 0.5) ** 2 + (b.pivot[1] - p[1] - 0.5) ** 2 + (b.pivot[2] - p[2] - 0.5) ** 2;
      if (d < bd) { bd = d; best = b.id; }
    }
    return best;
  }

  addBone(name, pivot, parent = null, voxelKeys = null) {
    const id = this.nextId++;
    this.bones.push({ id, name: name || `Knochen ${id}`, parent, pivot: [...pivot], color: BONE_COLORS[(id - 1) % BONE_COLORS.length] });
    if (voxelKeys) for (const k of voxelKeys) this.assign.set(k, id);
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

  /** Welt-Matrizen aller Knochen für eine Pose { boneId: [rx,ry,rz] in Grad } */
  matrices(pose = {}) {
    const mats = new Map(), tmp = new THREE.Matrix4(), e = new THREE.Euler();
    for (const b of this.ordered()) {
      const r = pose[b.id] || [0, 0, 0], p = b.pivot;
      const local = new THREE.Matrix4().makeTranslation(p[0], p[1], p[2]);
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
    for (const b of this.ordered()) {
      const g = groups.get(b.id);
      if (!g) continue;
      const M = mats.get(b.id);
      if (Rig.isIdentity(M)) {
        for (const k of g.keys) { voxels.set(k, this.rest.get(k)); owner.set(k, k); }
        continue;
      }
      // gedrehte Begrenzung
      const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
      for (let c = 0; c < 8; c++) {
        v.set(c & 1 ? g.max[0] : g.min[0], c & 2 ? g.max[1] : g.min[1], c & 4 ? g.max[2] : g.min[2]).applyMatrix4(M);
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
        if (this.assign.get(sk) !== b.id) continue;
        const ck = key(x, y, z);
        voxels.set(ck, this.rest.get(sk));
        owner.set(ck, sk);
      }
    }
    return { voxels, owner };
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
      out[id] = ra.map((v, i) => {
        let d = rb[i] - v;
        d = ((((d + 180) % 360) + 360) % 360) - 180; // kürzester Weg
        return v + d * t;
      });
    }
    return out;
  }

  remapMaterials(fn) {
    if (!this.rest) return;
    for (const [k, m] of [...this.rest]) { const n = fn(m); if (n == null) { this.rest.delete(k); this.assign.delete(k); } else this.rest.set(k, n); }
  }

  changed(what) { this.dispatchEvent(new CustomEvent('change', { detail: what })); }

  // ---------- Speichern ----------
  serialize() {
    if (!this.rest) return null;
    const rest = [], assign = [];
    for (const [k, m] of this.rest) { const p = unk(k); rest.push(p[0], p[1], p[2], m); assign.push(this.assign.get(k) ?? 0); }
    return { bones: this.bones, rest, assign, nextId: this.nextId, easing: this.easing };
  }

  deserialize(s) {
    this.clear();
    if (s && s.rest) {
      this.bones = s.bones || [];
      this.nextId = s.nextId || this.bones.reduce((m, b) => Math.max(m, b.id + 1), 1);
      this.easing = s.easing || 'smooth';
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
   */
  autoRig(voxels, kind = 'auto') {
    this.clear();
    this.rest = new Map(voxels);
    const keys = [...voxels.keys()], P = new Map(keys.map((k) => [k, unk(k)]));
    if (!keys.length) return { ok: false, msg: 'Das Modell ist leer.' };
    let min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    for (const p of P.values()) for (let a = 0; a < 3; a++) { min[a] = Math.min(min[a], p[a]); max[a] = Math.max(max[a], p[a]); }
    const size = [0, 1, 2].map((a) => max[a] - min[a] + 1);
    if (kind === 'auto') kind = size[2] > size[1] * 1.15 && size[2] > size[0] ? 'animal' : 'human';
    if (kind === 'single') {
      const id = this.addBone('Körper', [(min[0] + max[0] + 1) / 2, min[1], (min[2] + max[2] + 1) / 2], null, keys);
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
      // Rumpf-Breite an der Hüfte (bzw. unterste Rumpfschicht)
      const hip = layers.get(hipY) || layers.get(hipY + 1) || [];
      let [tx0, tx1] = hip.length ? extent(hip, 0) : [min[0], max[0]];
      if (!legComps) { // ohne Beine: schmalste Schicht in der Mitte
        let bw = Infinity;
        for (let y = Math.round(min[1] + size[1] * 0.2); y < neckY; y++) { const l = layers.get(y); if (!l) continue; const e = extent(l, 0); if (e[1] - e[0] < bw) { bw = e[1] - e[0]; [tx0, tx1] = e; } }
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
    this.changed('bones');
    return result;
  }
}
