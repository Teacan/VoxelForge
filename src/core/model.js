// Voxel-Datenmodell mit Undo/Redo (diff-basiert)
const OFF = 512;
const DIM = 1024;

export const key = (x, y, z) => ((x + OFF) * DIM + (y + OFF)) * DIM + (z + OFF);
export const unkey = (k) => {
  const z = (k % DIM) - OFF;
  const r = Math.floor(k / DIM);
  const y = (r % DIM) - OFF;
  const x = Math.floor(r / DIM) - OFF;
  return [x, y, z];
};

export class VoxelModel extends EventTarget {
  constructor() {
    super();
    this.voxels = new Map(); // key -> Materialindex
    this.size = { x: 32, y: 32, z: 32 };
    this.undoStack = [];
    this.redoStack = [];
    this.batch = null;
    this.maxHistory = 200;
    // Geänderte Felder seit dem letzten Abholen (für Teil-Neuberechnung im Viewport)
    this._changed = new Set();
    this._all = true;
  }

  _mark(k) {
    if (this._all) return;
    this._changed.add(k);
    if (this._changed.size > 300000) { this._all = true; this._changed.clear(); }
  }

  // Liefert { all, keys } und setzt die Merkliste zurück
  takeChanges() {
    const r = { all: this._all, keys: this._changed };
    this._all = false;
    this._changed = new Set();
    return r;
  }

  get count() { return this.voxels.size; }

  inBounds(x, y, z) {
    return x >= 0 && y >= 0 && z >= 0 && x < this.size.x && y < this.size.y && z < this.size.z;
  }

  get(x, y, z) { return this.voxels.get(key(x, y, z)); }
  has(x, y, z) { return this.voxels.has(key(x, y, z)); }

  begin() { if (!this.batch) this.batch = new Map(); }

  /** War die Zelle zu Beginn der laufenden Änderung belegt? */
  hadBefore(x, y, z) {
    const k = key(x, y, z);
    return this.batch?.has(k) ? this.batch.get(k) !== undefined : this.voxels.has(k);
  }

  // m === undefined/null => löschen
  set(x, y, z, m) {
    if (!this.inBounds(x, y, z)) return false;
    const k = key(x, y, z);
    const before = this.voxels.get(k);
    const after = m === null ? undefined : m;
    if (before === after) return false;
    const auto = !this.batch;
    if (auto) this.begin();
    if (!this.batch.has(k)) this.batch.set(k, before);
    if (after === undefined) this.voxels.delete(k); else this.voxels.set(k, after);
    this._mark(k);
    if (auto) this.commit();
    return true;
  }

  // extra = { undo, redo }: gehört zum selben Schritt (z. B. mitbewegte Bemalung)
  commit(label = '', extra = null) {
    const b = this.batch;
    this.batch = null;
    const changes = [];
    for (const [k, before] of b || []) {
      const after = this.voxels.get(k);
      if (before !== after) changes.push([k, before, after]);
    }
    if (!changes.length && !extra) return;
    extra ??= this.onCommit?.(changes) ?? null;
    this.undoStack.push({ label, changes, extra });
    if (this.undoStack.length > this.maxHistory) this.undoStack.shift();
    this.redoStack.length = 0;
    this.emit();
  }

  // Abbrechen einer laufenden Änderung (z. B. Vorschau)
  rollback() {
    const b = this.batch;
    this.batch = null;
    if (!b) return;
    for (const [k, before] of b) {
      if (before === undefined) this.voxels.delete(k); else this.voxels.set(k, before);
      this._mark(k);
    }
    this.emit();
  }

  _apply(changes, useAfter) {
    for (const [k, before, after] of changes) {
      const v = useAfter ? after : before;
      if (v === undefined) this.voxels.delete(k); else this.voxels.set(k, v);
      this._mark(k);
    }
  }

  // Eigener Undo-Schritt (z. B. Flächenbemalung)
  pushCustom(label, undo, redo) {
    this.undoStack.push({ label, custom: { undo, redo } });
    if (this.undoStack.length > this.maxHistory) this.undoStack.shift();
    this.redoStack.length = 0;
  }

  undo() {
    const op = this.undoStack.pop();
    if (!op) return null;
    if (op.custom) { op.custom.undo(); this.redoStack.push(op); return op.label; }
    this._apply(op.changes, false);
    op.extra?.undo();
    this.redoStack.push(op);
    this.emit();
    return op.label;
  }

  redo() {
    const op = this.redoStack.pop();
    if (!op) return null;
    if (op.custom) { op.custom.redo(); this.undoStack.push(op); return op.label; }
    this._apply(op.changes, true);
    op.extra?.redo();
    this.undoStack.push(op);
    this.emit();
    return op.label;
  }

  // Ganzen Inhalt ersetzen (als ein Undo-Schritt)
  replaceAll(newMap, label = 'Ersetzen', extra = null) {
    this.begin();
    for (const k of this.voxels.keys()) if (!newMap.has(k)) this.batch.set(k, this.voxels.get(k));
    for (const [k, v] of newMap) {
      if (this.voxels.get(k) !== v && !this.batch.has(k)) this.batch.set(k, this.voxels.get(k));
    }
    this.voxels = new Map(newMap);
    this._all = true;
    this.commit(label, extra);
    this.emit();
  }

  // Projekt laden (Historie leeren)
  load(map, size) {
    this.voxels = new Map(map);
    this._all = true;
    if (size) this.size = { ...size };
    this.undoStack = [];
    this.redoStack = [];
    this.emit();
  }

  bounds() {
    if (!this.voxels.size) return null;
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    for (const k of this.voxels.keys()) {
      const p = unkey(k);
      for (let i = 0; i < 3; i++) { if (p[i] < min[i]) min[i] = p[i]; if (p[i] > max[i]) max[i] = p[i]; }
    }
    return { min, max };
  }

  *entries() {
    for (const [k, m] of this.voxels) { const [x, y, z] = unkey(k); yield [x, y, z, m]; }
  }

  emit() {
    // Änderung ohne Merkliste (z. B. direkt in voxels geschrieben) => alles neu
    if (!this._changed.size) this._all = true;
    this.dispatchEvent(new Event('change'));
  }
}
