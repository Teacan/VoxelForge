// Auswahl-Werkzeug: Teile des Modells markieren, verschieben, kopieren, drehen, spiegeln, löschen.
// Eine verschobene Auswahl „schwebt“: was darunter liegt, kommt zurück, sobald sie weiterwandert.
import * as THREE from 'three';
import { key, unkey } from '../core/model.js';
import { buildGeometry } from '../core/mesher.js';
import { floodSame, raycastCells } from '../core/ops.js';
import { shiftBy, mirrorAt, rotateAt, moveCell, isShift, boundsOf, fitShift, moveTiles, writeTiles } from '../core/moves.js';

const NONE = { cells: new Map(), tiles: new Map(), under: new Map(), underTiles: new Map(), shape: null, off: [0, 0, 0], box: null, pivot: null, fit: [0, 0, 0] };
const AX = ['#ff5d5a', '#62d26d', '#5b9bff'];
const ARROW = 78; // Länge der Pfeile in Bildpunkten
const N6 = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];

export class Selection {
  constructor(app) {
    this.app = app; this.model = app.model; this.vp = app.viewport;
    this.s = NONE;
    this.mode = 'frame'; // frame | same | part | all
    this.visibleOnly = false;
    this.clip = null;
    this.drag = null;
    this._buildScene();
    this.model.addEventListener('change', () => { if (!this.own) this._sync(); });
    app.anim.addEventListener('change', () => this.settle());
  }

  get size() { return this.s.cells.size; }
  get active() { return this.app.state.tool === 'select'; }
  get dragging() { return !!this.drag; }

  // ---------- Zustand ----------
  _set(s) { this.s = s.cells.size ? s : NONE; this._refresh(); }

  _state(cells, extra = {}) {
    const box = boundsOf(cells.keys());
    return { ...NONE, cells, box, shape: {}, pivot: box && box.min.map((v, i) => (v + box.max[i]) / 2), ...extra };
  }

  /** Auswahl liegt fest: was darunter war, ist ab jetzt überschrieben */
  settle() { if (!this.own && this.size) this.s = { ...this.s, tiles: NONE.tiles, under: NONE.under, underTiles: NONE.underTiles }; }

  /** Nach fremden Änderungen: gelöschte Voxel aus der Auswahl nehmen, Materialien nachziehen */
  _sync() {
    if (!this.size) return;
    const cells = new Map();
    let same = true;
    for (const [k, m] of this.s.cells) {
      if (!this._in(k)) { cells.set(k, m); continue; }
      const cur = this.model.voxels.get(k);
      if (cur === undefined) { same = false; continue; }
      if (cur !== m) same = false;
      cells.set(k, cur);
    }
    if (!same) this._set(this._state(cells));
  }

  _in(k) { return this.model.inBounds(...unkey(k)); }

  /** how: new = ersetzen, add = dazunehmen, sub = abziehen */
  choose(keys, how = 'new') {
    const vox = this.model.voxels, cells = how === 'new' ? new Map() : new Map(this.s.cells);
    for (const k of keys) { if (how === 'sub') cells.delete(k); else if (vox.has(k)) cells.set(k, vox.get(k)); }
    this._set(this._state(cells));
    this._say();
  }

  _say() { this.app.status(this.size ? `${this.size.toLocaleString('de')} Voxel ausgewählt` : 'Nichts ausgewählt'); }
  none() { this._set(NONE); this._say(); }
  *_visible() { for (const k of this.model.voxels.keys()) if (!this.vp.hidden(...unkey(k))) yield k; }
  all() { this.choose(this._visible()); }
  invert() { const c = this.s.cells; this.choose([...this._visible()].filter((k) => !c.has(k))); }

  // ---------- Ändern (Voxel + Bemalung in einem Rückgängig-Schritt) ----------
  _begin() { this.txn = { prev: this.s, paint: new Map() }; this.own = true; this.model.begin(); }

  _tile(id, data) {
    const paint = this.app.paint, t = paint.get(id);
    if (!t && !data) return;
    if (!this.txn.paint.has(id)) this.txn.paint.set(id, t ? new Uint8ClampedArray(t.data) : null);
    if (data) paint.setTile(id, data); else paint.remove(id);
  }

  _rollback() {
    this.model.rollback();
    writeTiles(this.app.paint, this.txn.paint);
    this.txn.paint.clear();
    this.s = this.txn.prev;
  }

  _commit(label) {
    const { prev, paint: before } = this.txn, next = this.s, paint = this.app.paint, after = new Map();
    for (const id of before.keys()) { const t = paint.get(id); after.set(id, t ? new Uint8ClampedArray(t.data) : null); }
    this.model.commit(label, {
      undo: () => { writeTiles(paint, before); this._set(prev); },
      redo: () => { writeTiles(paint, after); this._set(next); },
    });
    this.txn = null; this.own = false;
    this._refresh();
  }

  /** Auswahl an ihrer alten Stelle wegnehmen und den neuen Stand einsetzen */
  _place(next) {
    const m = this.model, old = this.s, paint = this.app.paint, painted = paint.count || old.tiles.size || next.tiles.size;
    for (const k of old.cells.keys()) if (this._in(k)) m.set(...unkey(k), old.under.get(k) ?? null);
    const under = new Map(), underTiles = new Map();
    for (const k of next.cells.keys()) if (this._in(k)) { const u = m.voxels.get(k); if (u !== undefined) under.set(k, u); }
    for (const [k, v] of next.cells) if (this._in(k)) m.set(...unkey(k), v);
    if (painted) {
      for (const k of old.cells.keys()) if (this._in(k) && !this._elsewhere(k)) for (let d = 0; d < 6; d++) this._tile(k * 6 + d, old.underTiles.get(k * 6 + d) || null);
      for (const k of next.cells.keys()) if (this._in(k)) for (let d = 0; d < 6; d++) {
        const id = k * 6 + d, t = paint.get(id);
        if (t) underTiles.set(id, new Uint8ClampedArray(t.data));
        this._tile(id, next.tiles.get(id) || null);
      }
    }
    this.s = next.cells.size ? { ...next, under, underTiles } : NONE;
  }

  /** Die Bemalung gilt für alle Frames: nicht wegnehmen, was ein anderer Frame noch zeigt */
  _elsewhere(k) { const a = this.app.anim; return a.count > 1 && a.frames.some((_, i) => i !== a.current && a.frameVoxels(i).has(k)); }

  _tilesOf(cells) {
    const out = new Map(), paint = this.app.paint;
    if (paint.count) for (const k of cells.keys()) for (let d = 0; d < 6; d++) { const t = paint.get(k * 6 + d); if (t) out.set(k * 6 + d, new Uint8ClampedArray(t.data)); }
    return out;
  }

  _moved(T) {
    const s = this.s, cells = new Map(), tiles = s.tiles.size ? s.tiles : this._tilesOf(s.cells);
    for (const [k, m] of s.cells) cells.set(key(...moveCell(T, unkey(k))), m);
    const pure = isShift(T);
    return {
      cells, tiles: moveTiles(tiles, T, this.app.paint.res), under: NONE.under, underTiles: NONE.underTiles,
      shape: pure ? s.shape : {}, off: pure ? s.off.map((v, i) => v + T.o[i]) : [0, 0, 0],
      box: pure ? { min: s.box.min.map((v, i) => v + T.o[i]), max: s.box.max.map((v, i) => v + T.o[i]) } : boundsOf(cells.keys()),
      pivot: pure ? s.pivot.map((v, i) => v + T.o[i]) : s.pivot, fit: s.fit,
    };
  }

  /** Verschiebung so begrenzen, dass immer ein Stück im Arbeitsbereich bleibt */
  _clamp(d) { const b = this.s.box, z = this.model.size; return ['x', 'y', 'z'].map((a, i) => Math.max(-b.max[i], Math.min(z[a] - 1 - b.min[i], Math.round(d[i]))) + 0); }

  _need() { if (this.size) return true; this.app.toast('Erst etwas auswählen (Werkzeug V)', 'info'); return false; }

  shift(d) {
    if (!this._need()) return;
    d = this._clamp(d);
    if (!d.some(Boolean)) return;
    this._begin(); this._place(this._moved(shiftBy(d))); this._commit('Auswahl verschieben');
  }

  /** Ragt das Ergebnis hinaus (z. B. unter den Boden), wird es zurückgeschoben. Beim Drehen zählt dieser Schub
   *  nicht mit (fit), damit vier Vierteldrehungen wieder genau am Anfang landen */
  turn(T, label, spin = false) {
    const was = this.s.fit;
    if (spin) T = { m: T.m, o: T.o.map((v, i) => v - T.m[i][1] * was[T.m[i][0]]) };
    let n = this._moved(T);
    const f = fitShift(n.box, this.model.size);
    if (f.some(Boolean)) n = this._moved({ m: T.m, o: T.o.map((v, i) => v + f[i]) });
    n.fit = spin ? f : f.map((v, i) => v + was[i]);
    this._begin(); this._place(n); this._commit(label);
  }

  rotate(axis) { if (this._need()) this.turn(rotateAt(axis, this.s.pivot), 'Auswahl drehen', true); }
  mirror(axis) { if (this._need()) this.turn(mirrorAt(axis, this.s.box.min[axis] + this.s.box.max[axis]), 'Auswahl spiegeln'); }

  remove(label = 'Auswahl löschen') { if (!this._need()) return; this._begin(); this._place(NONE); this._commit(label); this._say(); }

  recolor() {
    if (!this._need()) return;
    const m = this.app.state.material, cells = new Map([...this.s.cells.keys()].map((k) => [k, m]));
    this._begin();
    const old = this.s;
    for (const k of cells.keys()) if (this._in(k)) { this.model.set(...unkey(k), m); if (this.app.paint.count) for (let d = 0; d < 6; d++) this._tile(k * 6 + d, null); }
    this.s = { ...old, cells, tiles: new Map() };
    this._commit('Auswahl färben');
  }

  // ---------- Zwischenablage ----------
  copy(quiet = false) {
    if (!this._need()) return false;
    const lib = this.app.materials.list;
    this.clip = { cells: this.s.cells, tiles: this.s.tiles.size ? this.s.tiles : this._tilesOf(this.s.cells), res: this.app.paint.res, mats: new Map([...new Set(this.s.cells.values())].map((i) => [i, lib[i]])) };
    if (!quiet) this.app.toast(`${this.size.toLocaleString('de')} Voxel kopiert`, 'ok', 1200);
    this.app.updateSelPanel?.();
    return true;
  }

  cut() { if (this.copy(true)) this.remove('Ausschneiden'); }

  paste() {
    const c = this.clip;
    if (!c) return this.app.toast('Die Zwischenablage ist leer (Strg+C kopiert die Auswahl)', 'info');
    if (!this.active) this.app.setTool('select');
    const lib = this.app.materials, to = new Map();
    for (const [i, mat] of c.mats) to.set(i, lib.adopt(mat));
    if ([...to.values()].some((i) => i < 0)) return this.app.toast('Keine freien Materialplätze (255) zum Einfügen', 'error');
    const cells = new Map([...c.cells].map(([k, m]) => [k, to.get(m)]));
    this._insert(cells, c.res === this.app.paint.res ? c.tiles : new Map(), 'Einfügen');
    this.app.status(`${cells.size.toLocaleString('de')} Voxel eingefügt – ziehen oder Pfeiltasten zum Verschieben`);
  }

  /** Kopie genau auf dem Original: sie schwebt, das Original bleibt beim Wegziehen stehen */
  duplicate() {
    if (!this._need()) return;
    this._insert(this.s.cells, this.s.tiles.size ? this.s.tiles : this._tilesOf(this.s.cells), 'Duplizieren', true);
    this.app.status('Kopie liegt auf dem Original – jetzt wegziehen oder mit den Pfeiltasten verschieben');
  }

  _insert(cells, tiles, label, exact = false) {
    let next = this._state(cells, { tiles });
    const f = exact ? [0, 0, 0] : fitShift(next.box, this.model.size);
    if (f.some(Boolean)) { this.s = next; next = this._moved(shiftBy(f)); }
    this.s = NONE;
    this._begin(); this._place(next); this._commit(label);
  }

  // ---------- Maus ----------
  onDown(hit, e) {
    const how = e.shiftKey || e.ctrlKey ? 'add' : e.altKey ? 'sub' : 'new', at = { x: e.clientX, y: e.clientY };
    const ax = how === 'new' ? this._pickArrow(e) : null;
    if (ax !== null) return this._startMove({ ax }, e);
    if (hit?.voxel && how === 'new' && this.s.cells.has(key(...hit.voxel))) return this._startMove({ hit }, e);
    if (this.mode === 'frame') { this.drag = { type: 'frame', how, at, hit }; return; }
    if (!hit?.voxel) { if (how === 'new') this.none(); return; }
    this.choose(this._group(hit.voxel), how);
  }

  _group(v) {
    const m = this.model, keyOf = (l) => l.map((p) => key(...p)), seen = (k) => !this.vp.hidden(...unkey(k));
    if (this.mode === 'all') { const mat = m.get(...v); return [...m.voxels].filter(([k, x]) => x === mat && seen(k)).map(([k]) => k); }
    if (this.mode === 'same') return keyOf(floodSame(m, ...v, 2e6)).filter(seen);
    const out = new Set([key(...v)]), st = [v]; // ganzes zusammenhängendes Teil, egal welche Farbe
    while (st.length) {
      const p = st.pop();
      for (const d of N6) { const q = [p[0] + d[0], p[1] + d[1], p[2] + d[2]], k = key(...q); if (!out.has(k) && m.voxels.has(k)) { out.add(k); st.push(q); } }
    }
    return [...out].filter(seen);
  }

  _startMove(o, e) {
    const d = { type: 'move', ...o, at: { x: e.clientX, y: e.clientY }, off: [0, 0, 0] };
    if (o.ax !== undefined) {
      const c = this._center(), a = new THREE.Vector3().setComponent(o.ax, 1);
      d.along = (ev) => { // Punkt auf der Achse, der dem Mausstrahl am nächsten liegt
        const r = this.vp.ray(ev), w = c.clone().sub(r.origin), b = a.dot(r.direction), n = 1 - b * b;
        return n < 1e-4 ? null : (b * r.direction.dot(w) - a.dot(w)) / n;
      };
      d.t0 = d.along(e) ?? 0;
    } else {
      const n = new THREE.Vector3(...o.hit.normal);
      d.plane = new THREE.Plane().setFromNormalAndCoplanarPoint(n, o.hit.point || new THREE.Vector3(...o.hit.voxel));
      d.p0 = this.vp.ray(e).intersectPlane(d.plane, new THREE.Vector3());
      d.lock = o.hit.normal.findIndex(Boolean);
    }
    this.drag = d;
  }

  onMove(e, hit) {
    const d = this.drag;
    if (!d) {
      const ax = this._pickArrow(e), on = hit?.voxel && this.s.cells.has(key(...hit.voxel));
      this.arrows.forEach((g, i) => g.children.forEach((m) => m.material.color.set(i === ax ? '#ffffff' : AX[i])));
      this.vp.renderer.domElement.style.cursor = ax !== null ? 'grab' : on ? 'move' : '';
      return;
    }
    if (!d.moved && Math.hypot(e.clientX - d.at.x, e.clientY - d.at.y) < 5) return;
    if (d.type === 'frame') { d.moved = true; d.to = { x: e.clientX, y: e.clientY }; this._band(d); return; }
    let off = [0, 0, 0];
    if (d.ax !== undefined) { const t = d.along(e); if (t === null) return; off[d.ax] = t - d.t0; } else {
      const p = this.vp.ray(e).intersectPlane(d.plane, new THREE.Vector3());
      if (!p || !d.p0) return;
      off = p.sub(d.p0).toArray(); off[d.lock] = 0;
    }
    if (!d.moved) { d.moved = true; this._begin(); this.vp.renderer.domElement.style.cursor = 'grabbing'; }
    this.s = this.txn.prev;
    off = this._clamp(off);
    if (off.join() === d.off.join()) { this.s = d.last || this.s; return; }
    d.off = off;
    this._rollback();
    this.model.begin();
    this._place(this._moved(shiftBy(off)));
    d.last = this.s;
    this.vp.needsUpdate = true;
    this._refresh();
    this.app.status(`Verschoben: ${off.map((v, i) => `${'XYZ'[i]} ${v > 0 ? '+' : ''}${v}`).join('  ')}`);
  }

  onUp() {
    const d = this.drag;
    this.drag = null;
    if (!d) return;
    this.vp.renderer.domElement.style.cursor = '';
    if (d.type === 'frame') {
      this.band.style.display = 'none';
      if (d.moved) this.choose(this._inFrame(d.at, d.to), d.how);
      else if (d.hit?.voxel) this.choose([key(...d.hit.voxel)], d.how);
      else if (d.how === 'new') this.none();
      return;
    }
    if (!d.moved) return;
    if (d.off.some(Boolean)) return this._commit('Auswahl verschieben');
    this._rollback(); this.txn = null; this.own = false; this._refresh();
  }

  /** laufendes Ziehen abbrechen, sonst Auswahl aufheben */
  escape() {
    const d = this.drag;
    if (!d) return this.none();
    this.drag = null; this.band.style.display = 'none';
    if (this.txn) { this._rollback(); this.txn = null; this.own = false; this._refresh(); }
  }

  /** Pfeiltasten: Richtung so, wie man gerade auf das Modell schaut */
  arrowKey(code, n) {
    const e = this.vp.camera.matrixWorld.elements, flat = (x, z) => (Math.abs(x) >= Math.abs(z) ? [Math.sign(x) || 1, 0, 0] : [0, 0, Math.sign(z)]);
    const right = flat(e[0], e[2]), fwd = [right[2], 0, -right[0]];
    const d = { ArrowRight: right, ArrowLeft: right.map((v) => -v), ArrowUp: fwd, ArrowDown: fwd.map((v) => -v), PageUp: [0, 1, 0], PageDown: [0, -1, 0] }[code];
    if (d) this.shift(d.map((v) => v * n));
  }

  _band(d) {
    const r = this.vp.container.getBoundingClientRect(), s = this.band.style;
    s.display = 'block';
    s.left = Math.min(d.at.x, d.to.x) - r.left + 'px'; s.top = Math.min(d.at.y, d.to.y) - r.top + 'px';
    s.width = Math.abs(d.at.x - d.to.x) + 'px'; s.height = Math.abs(d.at.y - d.to.y) + 'px';
  }

  _inFrame(a, b) {
    const r = this.vp.renderer.domElement.getBoundingClientRect(), nx = (x) => ((x - r.left) / r.width) * 2 - 1, ny = (y) => 1 - ((y - r.top) / r.height) * 2;
    const x0 = nx(Math.min(a.x, b.x)), x1 = nx(Math.max(a.x, b.x)), y0 = ny(Math.max(a.y, b.y)), y1 = ny(Math.min(a.y, b.y));
    const cam = this.vp.camera, v = new THREE.Vector3(), out = [], m = this.model;
    cam.updateMatrixWorld();
    const eye = cam.isOrthographicCamera ? null : cam.position, back = cam.getWorldDirection(new THREE.Vector3()).negate(), far = 2000;
    for (const k of m.voxels.keys()) {
      const p = unkey(k);
      if (this.vp.hidden(...p)) continue;
      v.set(p[0] + 0.5, p[1] + 0.5, p[2] + 0.5).project(cam);
      if (v.x < x0 || v.x > x1 || v.y < y0 || v.y > y1 || v.z > 1 || v.z < -1) continue;
      if (this.visibleOnly) {
        // sichtbar = eine freie Fläche zeigt zur Kamera und nichts steht davor
        const c = new THREE.Vector3(p[0] + 0.5, p[1] + 0.5, p[2] + 0.5), o = eye || c.clone().addScaledVector(back, far), dir = o.clone().sub(c);
        const seen = [0, 1, 2].some((i) => {
          const s = Math.sign(dir.getComponent(i)); if (!s || Math.abs(dir.getComponent(i)) < 0.5) return false;
          const q = [...p]; q[i] += s;
          if (this.vp.solid(...q)) return false;
          const f = c.clone(); f.setComponent(i, f.getComponent(i) + s * 0.499);
          const h = raycastCells(o.toArray(), f.sub(o).toArray(), m.size, (x, y, z) => this.vp.solid(x, y, z));
          return h && h.voxel[0] === p[0] && h.voxel[1] === p[1] && h.voxel[2] === p[2];
        });
        if (!seen) continue;
      }
      out.push(k);
    }
    return out;
  }

  // ---------- Ansicht ----------
  _buildScene() {
    this.group = new THREE.Group(); this.group.visible = false;
    this.fill = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial({ color: '#4d8dff', transparent: true, opacity: 0.38, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -2 }));
    this.fill.renderOrder = 7;
    this.frame = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(1, 1, 1)), new THREE.LineBasicMaterial({ color: '#8fb8ff', depthTest: false, transparent: true, opacity: 0.8 }));
    this.frame.renderOrder = 11;
    this.gizmo = new THREE.Group();
    const rod = new THREE.CylinderGeometry(0.018, 0.018, 0.8, 8).translate(0, 0.45, 0), tip = new THREE.ConeGeometry(0.075, 0.22, 14).translate(0, 0.95, 0);
    this.arrows = AX.map((color, i) => {
      const g = new THREE.Group();
      for (const geo of [rod, tip]) { const m = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color, depthTest: false, transparent: true })); m.renderOrder = 31; g.add(m); }
      if (i === 0) g.rotation.z = -Math.PI / 2; else if (i === 2) g.rotation.x = Math.PI / 2;
      this.gizmo.add(g);
      return g;
    });
    this.group.add(this.fill, this.frame, this.gizmo);
    this.vp.scene.add(this.group);
    this.band = document.createElement('div');
    this.band.className = 'sel-band';
    this.vp.container.append(this.band);
  }

  _center() { const b = this.s.box; return new THREE.Vector3(...b.min.map((v, i) => (v + b.max[i] + 1) / 2)); }

  _refresh() {
    const s = this.s;
    this.group.visible = this.active && s.cells.size > 0;
    if (this.group.visible) {
      if (this._shape !== s.shape) {
        this._shape = s.shape; this._shapeOff = s.off;
        this.fill.geometry.dispose();
        this.fill.geometry = buildGeometry(s.cells, { ao: false });
        this.fill.geometry.clearGroups();
      }
      this.fill.position.set(...s.off.map((v, i) => v - this._shapeOff[i]));
      this.frame.position.copy(this._center());
      this.frame.scale.set(...s.box.max.map((v, i) => v - s.box.min[i] + 1.06));
      this.gizmo.position.copy(this.frame.position);
    }
    this.app.updateSelPanel?.();
  }

  onTool() { this._refresh(); if (!this.active) { this.settle(); this.vp.renderer.domElement.style.cursor = ''; } }

  /** vor jedem Bild: Pfeile bleiben auf dem Schirm gleich groß */
  onFrame() { if (this.group.visible) this.gizmo.scale.setScalar(this.vp.unitAt(this.gizmo.position) * ARROW); }

  _pickArrow(e) {
    if (!this.group.visible) return null;
    const c = this._center(), len = this.vp.unitAt(c) * ARROW, a = this.vp.toScreen(c);
    let best = null, bd = 8;
    if (!a) return null;
    for (let i = 0; i < 3; i++) {
      const b = this.vp.toScreen(c.clone().setComponent(i, c.getComponent(i) + len * 1.06));
      if (!b) continue;
      const dx = b.x - a.x, dy = b.y - a.y, l = dx * dx + dy * dy;
      if (l < 100) continue; // zeigt genau zur Kamera
      const t = ((e.clientX - a.x) * dx + (e.clientY - a.y) * dy) / l;
      if (t < 0.12 || t > 1.05) continue;
      const d = Math.hypot(a.x + dx * t - e.clientX, a.y + dy * t - e.clientY);
      if (d < bd) { bd = d; best = i; }
    }
    return best;
  }
}
