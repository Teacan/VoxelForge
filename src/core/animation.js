// Animation: mehrere Frames (je ein vollständiger Voxel-Stand). Der aktive Frame lebt in app.model,
// alle anderen liegen hier. Jeder Frame hat seinen eigenen Rückgängig-Verlauf.
import { key } from './model.js';

export class Animation extends EventTarget {
  constructor(model) {
    super();
    this.model = model;
    this.reset();
  }

  reset() {
    this.frames = [{ voxels: null, hold: 1, undo: [], redo: [] }];
    this.current = 0;
    this.fps = 8;
    this.loop = true;
    this.pingpong = false;
    this.onion = { on: false, before: 1, after: 1, opacity: 0.35 };
    this.version = 0; // steigt bei jeder Frame-Änderung (für Caches)
  }

  get count() { return this.frames.length; }

  /** Voxel-Map eines Frames (für den aktiven Frame die Live-Daten) */
  frameVoxels(i) {
    return i === this.current ? this.model.voxels : this.frames[i]?.voxels || new Map();
  }

  _store() {
    const f = this.frames[this.current];
    f.voxels = null; // aktiver Frame: Live-Daten stehen im Modell
    f.undo = this.model.undoStack;
    f.redo = this.model.redoStack;
  }

  _park() {
    // aktiven Frame aus dem Modell herauslösen
    const f = this.frames[this.current];
    f.voxels = this.model.voxels;
    f.undo = this.model.undoStack;
    f.redo = this.model.redoStack;
  }

  _activate(i) {
    const f = this.frames[i];
    this.current = i;
    this.model.voxels = f.voxels || new Map();
    this.model.undoStack = f.undo || [];
    this.model.redoStack = f.redo || [];
    f.voxels = null;
    this.model.batch = null;
    this.model._all = true;
    this.model.emit();
  }

  go(i) {
    i = Math.max(0, Math.min(this.count - 1, i));
    if (i === this.current) return;
    this._park();
    this._activate(i);
    this.changed();
  }

  /** Neuer Frame hinter dem aktiven; copy = Inhalt übernehmen */
  add(copy = true) {
    this._park();
    const src = this.frames[this.current].voxels;
    const cur = this.frames[this.current];
    const pose = copy && cur.pose ? JSON.parse(JSON.stringify(cur.pose)) : undefined;
    this.frames.splice(this.current + 1, 0, { voxels: copy ? new Map(src) : new Map(), hold: 1, undo: [], redo: [], pose });
    this._activate(this.current + 1);
    this.changed();
  }

  remove(i = this.current) {
    if (this.count <= 1) return false;
    this._park();
    const cur = this.current;
    this.frames.splice(i, 1);
    this._activate(cur > i ? cur - 1 : cur === i ? Math.min(i, this.count - 1) : cur);
    this.changed();
    return true;
  }

  move(i, dir) {
    const j = i + dir;
    if (j < 0 || j >= this.count) return;
    this._park();
    const cur = this.current;
    [this.frames[i], this.frames[j]] = [this.frames[j], this.frames[i]];
    const nc = cur === i ? j : cur === j ? i : cur;
    this._activate(nc);
    this.changed();
  }

  /** Frame-Liste komplett ersetzen (z. B. Zwischenframes); active = Frame-Objekt, das aktiv sein soll */
  replaceFrames(list, active) {
    this._park();
    this.frames = list;
    let i = list.indexOf(active);
    if (i < 0) i = Math.min(this.current, list.length - 1);
    this._activate(i);
    this.changed();
  }

  isKey(i) { const f = this.frames[i]; return !!(f && f.pose && !f.tween); }

  /** Reihenfolge, in der abgespielt wird (mit Halten und Ping-Pong) */
  sequence() {
    const seq = [];
    this.frames.forEach((f, i) => { for (let h = 0; h < Math.max(1, f.hold | 0); h++) seq.push(i); });
    if (this.pingpong && this.count > 2) {
      for (let i = this.count - 2; i > 0; i--) for (let h = 0; h < Math.max(1, this.frames[i].hold | 0); h++) seq.push(i);
    }
    return seq;
  }

  /** gemeinsame Begrenzung aller Frames */
  bounds() {
    let min = null, max = null;
    for (let i = 0; i < this.count; i++) {
      for (const k of this.frameVoxels(i).keys()) {
        const z = (k % 1024) - 512, r = Math.floor(k / 1024), y = (r % 1024) - 512, x = Math.floor(r / 1024) - 512;
        if (!min) { min = [x, y, z]; max = [x, y, z]; continue; }
        if (x < min[0]) min[0] = x; if (y < min[1]) min[1] = y; if (z < min[2]) min[2] = z;
        if (x > max[0]) max[0] = x; if (y > max[1]) max[1] = y; if (z > max[2]) max[2] = z;
      }
    }
    return min ? { min, max } : null;
  }

  changed() { this.version++; this.dispatchEvent(new Event('change')); }

  // ---------- Speichern ----------
  serialize() {
    if (this.count <= 1 && !this.frames[0].pose) return { fps: this.fps, loop: this.loop, pingpong: this.pingpong, onion: this.onion };
    const frames = this.frames.map((f, i) => {
      const extra = f.pose ? { pose: f.pose, tween: !!f.tween } : {};
      if (i === this.current) return { hold: f.hold, live: true, ...extra };
      const v = [];
      for (const [k, m] of f.voxels || []) {
        const z = (k % 1024) - 512, r = Math.floor(k / 1024), y = (r % 1024) - 512, x = Math.floor(r / 1024) - 512;
        v.push(x, y, z, m);
      }
      return { hold: f.hold, voxels: v, ...extra };
    });
    return { fps: this.fps, loop: this.loop, pingpong: this.pingpong, onion: this.onion, current: this.current, frames };
  }

  /** nach model.load aufrufen: das Modell enthält dann den aktiven Frame */
  deserialize(s) {
    this.reset();
    if (!s) { this.changed(); return; }
    this.fps = s.fps || 8;
    this.loop = s.loop !== false;
    this.pingpong = !!s.pingpong;
    if (s.onion) this.onion = { ...this.onion, ...s.onion };
    if (Array.isArray(s.frames) && s.frames.length >= 1) {
      this.frames = s.frames.map((f) => {
        const extra = f.pose ? { pose: f.pose, tween: !!f.tween } : {};
        if (f.live) return { voxels: null, hold: f.hold || 1, undo: this.model.undoStack, redo: this.model.redoStack, ...extra };
        const map = new Map();
        for (let i = 0; i < (f.voxels || []).length; i += 4) map.set(key(f.voxels[i], f.voxels[i + 1], f.voxels[i + 2]), f.voxels[i + 3]);
        return { voxels: map, hold: f.hold || 1, undo: [], redo: [], ...extra };
      });
      this.current = Math.max(0, Math.min(this.frames.length - 1, s.current | 0));
    }
    this.changed();
  }

  /** Materialindex-Verschiebung nach Löschen eines Materials in allen geparkten Frames nachziehen */
  remapMaterials(fn) {
    for (const f of this.frames) {
      if (!f.voxels) continue;
      for (const [k, m] of [...f.voxels]) { const n = fn(m); if (n === null || n === undefined) f.voxels.delete(k); else if (n !== m) f.voxels.set(k, n); }
    }
  }
}
