// 3D-Arbeitsbereich: Kamera, Raster, Werkzeuge
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { ViewHelper } from 'three/addons/helpers/ViewHelper.js';
import { buildGeometry, FACES } from '../core/mesher.js';
import { FacePaint } from '../core/facepaint.js';
import { faceCoords, voxelAt } from '../core/uvmap.js';
import { hexToRgb, rgbToHex } from '../core/materials.js';
import { floodSame, planeRegion, boxCells, lineCells, ellipsoidCells, raycastCells, brushCells } from '../core/ops.js';
import { key, unkey } from '../core/model.js';

const CHUNK_BITS = 4; // Blöcke von 16³

const SHAPE_TOOLS = new Set(['box', 'line', 'sphere']);
const FREE_TOOLS = new Set(['place', 'erase', 'paint']); // Freihand, mit Pinselgröße
const EDIT_TOOLS = new Set(['place', 'erase', 'extrude', ...SHAPE_TOOLS]); // ein Klick zu viel ändert die Form

// Schutz vor Versehen: ms = Sperre für den nächsten Klick auf dieselbe Stelle, px = Weg, ab dem ein Klick zum Ziehen wird
const CLICK_GUARD = { off: { ms: 0, px: 0 }, normal: { ms: 200, px: 5 }, strong: { ms: 400, px: 10 } };

export class Viewport {
  constructor(container, app) {
    this.app = app;
    this.container = container;
    this.model = app.model;
    this.lib = app.materials;

    const r = (this.renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true }));
    r.setPixelRatio(Math.min(devicePixelRatio, 2));
    r.shadowMap.enabled = true;
    r.shadowMap.type = THREE.PCFSoftShadowMap;
    r.toneMapping = THREE.ACESFilmicToneMapping;
    r.toneMappingExposure = 1.05;
    container.appendChild(r.domElement);

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color('#1b1e25');
    r.setClearColor('#1b1e25');

    this.persp = new THREE.PerspectiveCamera(45, 1, 0.1, 2000);
    this.ortho = new THREE.OrthographicCamera(-20, 20, 20, -20, -2000, 2000);
    this.camera = this.persp;

    this.hemi = new THREE.HemisphereLight('#dfe8ff', '#3a3326', 1.4);
    this.sun = new THREE.DirectionalLight('#fff4e0', 2.2);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    this.sun.shadow.bias = -0.0005;
    this.sun.shadow.normalBias = 0.02;
    this.scene.add(this.hemi, this.sun, this.sun.target);

    // Modell in Blöcke (CHUNK³) geteilt: bei Änderungen werden nur betroffene Blöcke neu berechnet
    this.chunkGroup = new THREE.Group();
    this.scene.add(this.chunkGroup);
    this.chunks = new Map(); // Blocknummer -> { keys:Set, mesh }
    this.materials = [];

    this.helpers = new THREE.Group();
    this.scene.add(this.helpers);

    // Cursor
    this.cursor = new THREE.LineSegments(
      new THREE.EdgesGeometry(new THREE.BoxGeometry(1.02, 1.02, 1.02)),
      new THREE.LineBasicMaterial({ color: '#ffffff', depthTest: false, transparent: true }),
    );
    this.cursor.renderOrder = 10;
    this.cursorFill = new THREE.Mesh(new THREE.BoxGeometry(1.01, 1.01, 1.01), new THREE.MeshBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.18, depthWrite: false }));
    this.cursor.add(this.cursorFill);
    this.cursor.visible = false;
    this.scene.add(this.cursor);
    // Vorschau der Spiegelbilder (höchstens 7 bei drei Achsen), hängt am Cursor
    const mLine = new THREE.LineBasicMaterial({ color: '#ffffff', depthTest: false, transparent: true, opacity: 0.75 });
    const mFill = new THREE.MeshBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.12, depthWrite: false });
    this.cursorMirrors = Array.from({ length: 7 }, () => {
      const g = new THREE.LineSegments(this.cursor.geometry, mLine);
      g.renderOrder = 10; g.visible = false;
      g.add(new THREE.Mesh(this.cursorFill.geometry, mFill));
      this.cursor.add(g);
      return g;
    });

    this.raycaster = new THREE.Raycaster();
    this.ndc = new THREE.Vector2();
    this.groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);

    this._setupControls();
    this.rebuildHelpers();
    this.frame(true);

    this.drag = null;
    this.needsRebuild = true; // alles neu (Materialien, Ansicht, ganzes Modell)
    this.needsUpdate = false; // nur geänderte Blöcke
    this.clock = new THREE.Clock();

    const el = r.domElement;
    el.addEventListener('pointerdown', (e) => this.onDown(e));
    el.addEventListener('pointermove', (e) => this.onMove(e));
    el.addEventListener('pointerup', (e) => this.onUp(e));
    el.addEventListener('pointercancel', (e) => this.onUp(e));
    el.addEventListener('pointerleave', () => { if (!this.app.sel?.dragging) this.cursor.visible = false; });
    el.addEventListener('contextmenu', (e) => e.preventDefault());

    this.model.addEventListener('change', () => (this.needsUpdate = true));
    this.lib.addEventListener('any', () => (this.needsRebuild = true));
    app.paint.addEventListener('layout', () => (this.needsRebuild = true));

    new ResizeObserver(() => this.resize()).observe(container);
    this.resize();
    this.loop();
  }

  _setupControls() {
    const target = this.controls ? this.controls.target.clone() : null;
    if (this.controls) this.controls.dispose();
    const c = (this.controls = new OrbitControls(this.camera, this.renderer.domElement));
    c.enableDamping = true;
    c.dampingFactor = 0.12;
    c.mouseButtons = { LEFT: null, MIDDLE: THREE.MOUSE.PAN, RIGHT: THREE.MOUSE.ROTATE };
    c.zoomToCursor = true;
    this.applyMouse();
    if (target) c.target.copy(target);
    this.viewHelper = new ViewHelper(this.camera, this.renderer.domElement);
    this.viewHelper.center = c.target;
  }

  // Maus-Empfindlichkeit aus den Einstellungen (100 % = ruhige Grundwerte)
  applyMouse() {
    const m = this.app.state.mouse, c = this.controls;
    c.rotateSpeed = 0.6 * m.camera;
    c.panSpeed = 0.8 * m.camera;
    c.zoomSpeed = 0.7 * m.zoom;
  }

  setOrtho(on) {
    const prev = this.camera;
    const next = on ? this.ortho : this.persp;
    if (prev === next) return;
    next.position.copy(prev.position);
    next.quaternion.copy(prev.quaternion);
    if (on) {
      const dist = prev.position.distanceTo(this.controls.target);
      const h = dist * Math.tan(THREE.MathUtils.degToRad(this.persp.fov / 2));
      this.ortho.zoom = 1;
      this._orthoHalf = h;
    }
    this.camera = next;
    this._setupControls();
    this.resize();
  }

  // Raster, Begrenzung, Boden
  rebuildHelpers() {
    this.app.refs?.relayout();
    this.helpers.clear();
    const s = this.model.size;
    const grid = new THREE.Group();
    const lines = [];
    for (let x = 0; x <= s.x; x++) lines.push(x, 0, 0, x, 0, s.z);
    for (let z = 0; z <= s.z; z++) lines.push(0, 0, z, s.x, 0, z);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(lines, 3));
    grid.add(new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: '#3a4150', transparent: true, opacity: 0.8 })));
    // Achsen
    const axis = (a, b, col) => {
      const ag = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(...a), new THREE.Vector3(...b)]);
      grid.add(new THREE.Line(ag, new THREE.LineBasicMaterial({ color: col })));
    };
    axis([0, 0.002, 0], [s.x, 0.002, 0], '#e2524f');
    axis([0, 0.002, 0], [0, 0.002, s.z], '#4f8fe2');
    axis([0, 0, 0], [0, s.y, 0], '#5fc46a');
    this.gridObj = grid;
    this.helpers.add(grid);
    this.centerObj = this._centerMark(s);
    this.helpers.add(this.centerObj);
    this.symObj = null; // wurde mit helpers.clear() entfernt
    this.sliceObj = null;
    queueMicrotask(() => { this.updateSymPlanes(); this.app.fixSlice?.(); this.updateSlicePlane(); });

    const box = new THREE.LineSegments(
      new THREE.EdgesGeometry(new THREE.BoxGeometry(s.x, s.y, s.z)),
      new THREE.LineBasicMaterial({ color: '#59617a', transparent: true, opacity: 0.35 }),
    );
    box.position.set(s.x / 2, s.y / 2, s.z / 2);
    this.boundsObj = box;
    this.helpers.add(box);

    const shadowPlane = new THREE.Mesh(new THREE.PlaneGeometry(s.x * 3, s.z * 3), new THREE.ShadowMaterial({ opacity: 0.25 }));
    shadowPlane.rotation.x = -Math.PI / 2;
    shadowPlane.position.set(s.x / 2, -0.001, s.z / 2);
    shadowPlane.receiveShadow = true;
    this.helpers.add(shadowPlane);

    const m = Math.max(s.x, s.y, s.z);
    this.sun.position.set(s.x / 2 + m * 0.8, m * 1.6, s.z / 2 + m * 0.6);
    this.sun.target.position.set(s.x / 2, 0, s.z / 2);
    const sc = this.sun.shadow.camera;
    sc.left = sc.bottom = -m * 1.2; sc.right = sc.top = m * 1.2; sc.near = 0.1; sc.far = m * 5;
    sc.updateProjectionMatrix();
    this.applyViewOptions();
  }

  /** Mittelpunkt der Arbeitsfläche: mittlere Felder, kleines Kreuz und ein Punkt, der immer gleich groß und auch durchs Modell zu sehen ist */
  _centerMark(s) {
    const g = new THREE.Group(), color = '#ffc24d', cx = s.x / 2, cz = s.z / 2;
    // gerade Breite: die Mitte liegt zwischen zwei Feldern, ungerade: auf einem Feld
    const w = s.x % 2 ? 1 : 2, d = s.z % 2 ? 1 : 2;
    const plane = new THREE.PlaneGeometry(Math.min(w, s.x), Math.min(d, s.z));
    const fill = new THREE.Mesh(plane, new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.28, side: THREE.DoubleSide, depthWrite: false }));
    const edge = new THREE.LineSegments(new THREE.EdgesGeometry(plane), new THREE.LineBasicMaterial({ color }));
    for (const o of [fill, edge]) { o.rotation.x = -Math.PI / 2; o.position.set(cx, 0.006, cz); g.add(o); }
    const ax = Math.min(s.x / 2, w / 2 + Math.max(1, s.x * 0.04)), az = Math.min(s.z / 2, d / 2 + Math.max(1, s.z * 0.04));
    const cross = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute([cx - ax, 0.006, cz, cx + ax, 0.006, cz, cx, 0.006, cz - az, cx, 0.006, cz + az], 3));
    g.add(new THREE.LineSegments(cross, new THREE.LineBasicMaterial({ color })));
    if (!this._dotTex) {
      const c = document.createElement('canvas'); c.width = c.height = 64;
      const x = c.getContext('2d');
      x.beginPath(); x.arc(32, 32, 30, 0, 7); x.fillStyle = 'rgba(16,18,23,.85)'; x.fill();
      x.beginPath(); x.arc(32, 32, 21, 0, 7); x.fillStyle = color; x.fill();
      this._dotTex = new THREE.CanvasTexture(c); this._dotTex.colorSpace = THREE.SRGBColorSpace;
    }
    const at = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute([cx, 0.01, cz], 3));
    const dot = (opts, order) => { const p = new THREE.Points(at, new THREE.PointsMaterial({ map: this._dotTex, size: 11, sizeAttenuation: false, transparent: true, depthWrite: false, ...opts })); p.renderOrder = order; g.add(p); };
    dot({ depthTest: false, opacity: 0.45 }, 9); // schwach durch das Modell hindurch
    dot({ opacity: 1 }, -1); // frei sichtbar: volle Farbe
    return g;
  }

  applyViewOptions() {
    const st = this.app.state;
    if (this.centerObj) this.centerObj.visible = st.showCenter !== false;
    if (this.gridObj) this.gridObj.visible = st.showGrid;
    if (this.boundsObj) this.boundsObj.visible = st.showBounds;
    this.materials.forEach((m) => (m.wireframe = st.wireframe));
    this.needsRebuild = true;
  }

  frame(initial = false) {
    const b = this.model.bounds();
    const s = this.model.size;
    let center, radius;
    if (b && !initial) {
      center = new THREE.Vector3((b.min[0] + b.max[0] + 1) / 2, (b.min[1] + b.max[1] + 1) / 2, (b.min[2] + b.max[2] + 1) / 2);
      radius = Math.max(b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]) + 4;
    } else {
      center = new THREE.Vector3(s.x / 2, Math.min(s.y, 8) / 2, s.z / 2);
      radius = Math.max(s.x, s.z) * 0.9;
    }
    const dir = initial ? new THREE.Vector3(1, 0.85, 1.25).normalize() : this.camera.position.clone().sub(this.controls.target).normalize();
    this.controls.target.copy(center);
    this.camera.position.copy(center).addScaledVector(dir, radius * 1.6);
    if (this.camera.isOrthographicCamera) { this._orthoHalf = radius * 0.8; this.camera.zoom = 1; this.resize(); }
    this.controls.update();
  }

  // Blender-Ansichten: vorne/rechts/oben
  setView(name) {
    const t = this.controls.target, d = this.camera.position.distanceTo(t);
    const dirs = { front: [0, 0, 1], back: [0, 0, -1], right: [1, 0, 0], left: [-1, 0, 0], top: [0, 1, 0.0001], bottom: [0, -1, 0.0001], iso: [1, 0.82, 1] };
    const v = new THREE.Vector3(...dirs[name]).normalize();
    this.camera.position.copy(t).addScaledVector(v, d);
    this.controls.update();
  }

  resize() {
    const w = this.container.clientWidth, h = this.container.clientHeight;
    if (!w || !h) return;
    this.renderer.setSize(w, h);
    this.persp.aspect = w / h;
    this.persp.updateProjectionMatrix();
    const half = this._orthoHalf || 20;
    this.ortho.left = -half * (w / h); this.ortho.right = half * (w / h);
    this.ortho.top = half; this.ortho.bottom = -half;
    this.ortho.updateProjectionMatrix();
  }

  // Ausstehende Änderungen sichtbar machen (ganz oder nur betroffene Blöcke)
  rebuild() {
    const ch = this.model.takeChanges();
    const full = this.needsRebuild || ch.all || ch.keys.size > this.model.count / 3;
    this.needsRebuild = false;
    this.needsUpdate = false;
    if (full) this._fullRebuild();
    else if (ch.keys.size) this._partialRebuild(ch.keys);
    this.app.onMeshRebuilt?.(this.model.count);
  }

  _chunkOf(x, y, z) {
    return (((x >> CHUNK_BITS) + 64) * 128 + ((y >> CHUNK_BITS) + 64)) * 128 + ((z >> CHUNK_BITS) + 64);
  }

  _meshOpts() {
    const transparent = new Set();
    this.lib.list.forEach((m, i) => { if (m.opacity < 1) transparent.add(i); });
    return { ao: this.app.state.ao, transparent, paint: this.app.paint, paintBase: this.lib.list.length * 3 };
  }

  _fullRebuild() {
    this.materials = this.lib.threeArray().concat(this.app.paint.materials(this.lib));
    this.materials.forEach((m) => (m.wireframe = this.app.state.wireframe));
    this._opts = this._meshOpts();
    for (const c of this.chunks.values()) if (c.mesh) { this.chunkGroup.remove(c.mesh); c.mesh.geometry.dispose(); }
    this.chunks.clear();
    for (const k of this.model.voxels.keys()) {
      const [x, y, z] = unkey(k);
      const ci = this._chunkOf(x, y, z);
      let c = this.chunks.get(ci);
      if (!c) { c = { keys: new Set(), mesh: null }; this.chunks.set(ci, c); }
      c.keys.add(k);
    }
    for (const ci of this.chunks.keys()) this._buildChunk(ci);
  }

  _partialRebuild(keys) {
    const vox = this.model.voxels, dirty = new Set();
    for (const k of keys) {
      const [x, y, z] = unkey(k);
      const ci = this._chunkOf(x, y, z);
      let c = this.chunks.get(ci);
      if (vox.has(k)) {
        if (!c) { c = { keys: new Set(), mesh: null }; this.chunks.set(ci, c); }
        c.keys.add(k);
      } else if (c) c.keys.delete(k);
      // Nachbarn (verdeckte Flächen, Schatten in Ecken) können im Nachbarblock liegen
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) dirty.add(this._chunkOf(x + dx, y + dy, z + dz));
    }
    for (const ci of dirty) if (this.chunks.has(ci)) this._buildChunk(ci);
  }

  _buildChunk(ci) {
    const c = this.chunks.get(ci);
    if (c.mesh) { this.chunkGroup.remove(c.mesh); c.mesh.geometry.dispose(); c.mesh = null; }
    if (!c.keys.size) { this.chunks.delete(ci); return; }
    const geo = buildGeometry(this._seen(), { ...this._opts, keys: c.keys });
    if (!geo.index.count) { geo.dispose(); return; } // ganz ausgeblendet oder verdeckt
    const mesh = new THREE.Mesh(geo, this.materials);
    mesh.castShadow = mesh.receiveShadow = true;
    this.chunkGroup.add(mesh);
    c.mesh = mesh;
  }

  // ---------- Schnittansicht: Teile ausblenden, um innen zu arbeiten ----------
  hidden(x, y, z) {
    const s = this.app.state.slice;
    if (!s.on) return false;
    const v = s.axis === 0 ? x : s.axis === 1 ? y : z;
    return s.single ? v !== s.pos : s.flip ? v < s.pos : v > s.pos;
  }

  /** belegt und nicht ausgeblendet */
  solid(x, y, z) { return this.model.has(x, y, z) && !this.hidden(x, y, z); }

  /** Voxel, wie der Netz-Bau sie sieht (ausgeblendete fehlen, damit die Schnittfläche geschlossen ist) */
  _seen() {
    const v = this.model.voxels, s = this.app.state.slice;
    if (!s.on) return v;
    const at = s.axis === 2 ? (k) => (k % 1024) - 512 : s.axis === 1 ? (k) => (Math.floor(k / 1024) % 1024) - 512 : (k) => Math.floor(k / 1048576) - 512;
    const out = s.single ? (k) => at(k) !== s.pos : s.flip ? (k) => at(k) < s.pos : (k) => at(k) > s.pos;
    return { get: (k) => (out(k) ? undefined : v.get(k)) };
  }

  /** Nach einer Änderung am Schnitt. from = bisherige Ebene: nur Blöcke dazwischen neu bauen */
  sliceChanged(from) {
    const s = this.app.state.slice;
    this.updateSlicePlane();
    this.cursor.visible = false;
    if (from === undefined || this.needsRebuild || this.needsUpdate) { this.needsRebuild = true; return; }
    const lo = (Math.min(from, s.pos) - 1) >> CHUNK_BITS, hi = (Math.max(from, s.pos) + 1) >> CHUNK_BITS;
    for (const ci of [...this.chunks.keys()]) {
      const c = [Math.floor(ci / 16384) - 64, (Math.floor(ci / 128) % 128) - 64, (ci % 128) - 64][s.axis];
      if (c >= lo && c <= hi) this._buildChunk(ci);
    }
  }

  updateSlicePlane() {
    if (this.sliceObj) { this.helpers.remove(this.sliceObj); this.sliceObj.traverse((o) => { o.geometry?.dispose(); o.material?.dispose(); }); this.sliceObj = null; }
    const s = this.app.state.slice;
    if (!s.on) return;
    const z = this.model.size, dims = [z.x, z.y, z.z], [u, v] = [[1, 2], [0, 2], [0, 1]][s.axis], lines = [], at = s.single || s.flip ? s.pos : s.pos + 1;
    const line = (u0, v0, u1, v1) => { for (const [a, b] of [[u0, v0], [u1, v1]]) { const p = [0, 0, 0]; p[s.axis] = at; p[u] = a; p[v] = b; lines.push(...p); } };
    line(0, 0, dims[u], 0); line(0, dims[v], dims[u], dims[v]); line(0, 0, 0, dims[v]); line(dims[u], 0, dims[u], dims[v]);
    const g = new THREE.Group(), add = (pts, opacity) => g.add(new THREE.LineSegments(new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(pts, 3)), new THREE.LineBasicMaterial({ color: '#ffc24d', transparent: true, opacity })));
    add(lines.splice(0), 0.9);
    if (s.single) { // Zeichenraster der Ebene
      for (let i = 1; i < dims[u]; i++) line(i, 0, i, dims[v]);
      for (let i = 1; i < dims[v]; i++) line(0, i, dims[u], i);
      if (lines.length) add(lines, 0.22);
    }
    this.sliceObj = g;
    this.helpers.add(g);
  }

  // ---------- Bildschirm <-> Raum ----------
  ray(e) {
    const r = this.renderer.domElement.getBoundingClientRect();
    this.ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    this.raycaster.setFromCamera(this.ndc, this.camera);
    return this.raycaster.ray.clone();
  }

  toScreen(v) {
    const q = v.clone().project(this.camera), r = this.renderer.domElement.getBoundingClientRect();
    return q.z > 1 ? null : { x: r.left + ((q.x + 1) / 2) * r.width, y: r.top + ((1 - q.y) / 2) * r.height };
  }

  /** Welt-Einheiten pro Bildpunkt an dieser Stelle */
  unitAt(p) {
    const c = this.camera, h = this.renderer.domElement.clientHeight || 1;
    return c.isOrthographicCamera ? (c.top - c.bottom) / c.zoom / h : (2 * c.position.distanceTo(p) * Math.tan((c.fov * Math.PI) / 360)) / h;
  }

  loop() {
    requestAnimationFrame(() => this.loop());
    if (!this.container.offsetParent) return; // Tab nicht sichtbar
    const dt = this.clock.getDelta();
    if (this.needsRebuild || this.needsUpdate) this.rebuild();
    if (this.viewHelper.animating) this.viewHelper.update(dt);
    this.controls.update();
    const wf = this.app.state.wireframe;
    this.materials.forEach((m) => (m.wireframe = wf));
    this.renderer.autoClear = false;
    this.renderer.clear();
    this.app.rigUI?.onFrame();
    this.app.sel?.onFrame();
    this.renderScene();
    this.viewHelper.render(this.renderer);
  }

  // ---------- Treffer ----------
  pick(e) {
    if (this.needsUpdate) this.rebuild(); // Treffer immer gegen den aktuellen Stand
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.ndc.set(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
    this.raycaster.setFromCamera(this.ndc, this.camera);
    const hit = this.raycaster.intersectObjects(this.chunkGroup.children, false)[0];
    if (hit) {
      const n = hit.face.normal;
      const nn = [Math.round(n.x), Math.round(n.y), Math.round(n.z)];
      const v = [Math.floor(hit.point.x - nn[0] * 0.5), Math.floor(hit.point.y - nn[1] * 0.5), Math.floor(hit.point.z - nn[2] * 0.5)];
      let add = [v[0] + nn[0], v[1] + nn[1], v[2] + nn[2]];
      if (this.app.state.slice.single && this.hidden(...add)) add = v; // eine Ebene: über vorhandene Voxel hinweg weiterzeichnen
      return { voxel: v, normal: nn, add, point: hit.point };
    }
    const p = new THREE.Vector3(), s = this.app.state.slice;
    if (s.on && s.single) { // auf der freien Ebene zeichnen
      const side = this.raycaster.ray.origin.getComponent(s.axis) >= s.pos + 0.5 ? 1 : -1, n = [0, 0, 0]; n[s.axis] = side;
      const pl = new THREE.Plane(new THREE.Vector3(...n), -side * (side > 0 ? s.pos : s.pos + 1));
      if (!this.raycaster.ray.intersectPlane(pl, p)) return null;
      const c = p.toArray().map(Math.floor); c[s.axis] = s.pos;
      return this.model.inBounds(...c) ? { voxel: null, normal: n, add: c } : null;
    }
    if (this.raycaster.ray.intersectPlane(this.groundPlane, p)) {
      const c = [Math.floor(p.x), 0, Math.floor(p.z)];
      if (this.model.inBounds(...c) && !this.hidden(...c)) return { voxel: null, normal: [0, 1, 0], add: c };
    }
    return null;
  }

  // Treffer gegen den Stand VOR dem laufenden Strich: gerade gelöschte Blöcke verdecken weiterhin,
  // was hinter ihnen liegt. So trägt ein Strich nur die sichtbare Schicht ab.
  pickStroke(x, y) {
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.ndc.set(((x - rect.left) / rect.width) * 2 - 1, -((y - rect.top) / rect.height) * 2 + 1);
    this.raycaster.setFromCamera(this.ndc, this.camera);
    const { origin, direction } = this.raycaster.ray;
    return raycastCells(origin.toArray(), direction.toArray(), this.model.size, (a, b, c) => this.model.hadBefore(a, b, c) && !this.hidden(a, b, c));
  }

  // Strahl mit der angeklickten Fläche schneiden: Achse, Zellen-Koordinate, Lage der Fläche auf der Achse
  pickOnPlane(e, axis, coord, face) {
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.ndc.set(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
    this.raycaster.setFromCamera(this.ndc, this.camera);
    const n = new THREE.Vector3(); n.setComponent(axis, 1);
    const plane = new THREE.Plane(n, -face);
    const p = new THREE.Vector3();
    if (!this.raycaster.ray.intersectPlane(plane, p)) return null;
    const c = [Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)];
    c[axis] = coord;
    return c;
  }

  // ---------- Bearbeiten mit Symmetrie ----------
  // Spiegel-Summe je Achse: gespiegelt wird p -> S - p (S = Größe-1 = Mitte des Arbeitsbereichs, oder eigene Mitte)
  symSum() {
    const s = this.model.size, c = this.app.state.symCenter || {};
    return [c.x ?? s.x - 1, c.y ?? s.y - 1, c.z ?? s.z - 1];
  }

  symCells(c) {
    const sym = this.app.state.symmetry;
    if (!sym.x && !sym.y && !sym.z) return [c];
    const S = this.symSum();
    let out = [c];
    if (sym.x) out = out.flatMap((p) => [p, [S[0] - p[0], p[1], p[2]]]);
    if (sym.y) out = out.flatMap((p) => [p, [p[0], S[1] - p[1], p[2]]]);
    if (sym.z) out = out.flatMap((p) => [p, [p[0], p[1], S[2] - p[2]]]);
    // doppelte Zellen (direkt auf der Spiegelebene) nur einmal
    const seen = new Set();
    return out.filter((p) => { const k = p.join(','); if (seen.has(k)) return false; seen.add(k); return true; });
  }

  /** sichtbare Spiegelebenen (rot = X, grün = Y, blau = Z) */
  updateSymPlanes() {
    if (this.symObj) { this.helpers.remove(this.symObj); this.symObj.traverse((o) => { o.geometry?.dispose(); o.material?.dispose(); }); this.symObj = null; }
    const st = this.app.state, sym = st.symmetry;
    this.needsUpdate = true;
    if (st.showSymPlanes === false || !(sym.x || sym.y || sym.z)) return;
    const s = this.model.size, S = this.symSum(), g = new THREE.Group();
    const add = (axis, color) => {
      const dims = [s.x, s.y, s.z];
      const [u, v] = axis === 0 ? [2, 1] : axis === 1 ? [0, 2] : [0, 1];
      const geo = new THREE.PlaneGeometry(dims[u], dims[v]);
      const mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.1, side: THREE.DoubleSide, depthWrite: false }));
      const edge = new THREE.LineSegments(new THREE.EdgesGeometry(geo), new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.75 }));
      const grp = new THREE.Group(); grp.add(mesh, edge);
      if (axis === 0) grp.rotation.y = Math.PI / 2;
      if (axis === 1) grp.rotation.x = -Math.PI / 2;
      const c = [s.x / 2, s.y / 2, s.z / 2]; c[axis] = (S[axis] + 1) / 2;
      grp.position.set(...c);
      g.add(grp);
    };
    if (sym.x) add(0, '#e2524f');
    if (sym.y) add(1, '#5fc46a');
    if (sym.z) add(2, '#4f8fe2');
    this.symObj = g;
    this.helpers.add(g);
  }

  apply(cells, mode) {
    const m = this.app.state.material;
    let changed = false, outside = 0;
    for (const c0 of cells) {
      if (!this.model.inBounds(...c0) || this.hidden(...c0)) continue; // ohne Original kein Spiegelbild, Ausgeblendetes bleibt unberührt
      const fresh = !this.model.has(...c0);
      for (const c of this.symCells(c0)) {
        if (this.hidden(...c)) continue;
        // Neu gesetzte Blöcke werden genau gespiegelt, auch wenn drüben schon etwas anderes steht
        if (mode === 'add') {
          if (!this.model.inBounds(...c)) outside++;
          else if (fresh || !this.model.has(...c)) changed = this.model.set(...c, m) || changed;
        } else if (mode === 'erase') changed = this.model.set(...c, null) || changed;
        else if (mode === 'paint') { if (this.model.has(...c)) changed = this.model.set(...c, m) || changed; }
      }
    }
    this.symOutside = outside;
    return changed;
  }

  effectiveMode(e) {
    const st = this.app.state;
    if (st.tool === 'place') return e.shiftKey ? 'erase' : 'add';
    if (st.tool === 'erase') return 'erase';
    if (st.tool === 'paint') return 'paint';
    if (SHAPE_TOOLS.has(st.tool)) return e.shiftKey ? 'erase' : st.mode;
    return st.mode;
  }

  onDown(e) {
    if (e.button !== 0) return;
    if (this.viewHelper.handleClick(e)) return;
    const hit = this.pick(e), st = this.app.state;
    // Rig: Gelenke und Drehringe liegen auch neben der Figur
    if (st.tool === 'rig') { this.renderer.domElement.setPointerCapture(e.pointerId); this.app.rigUI?.onDown(hit, e); return; }
    if (st.tool === 'select') { this.renderer.domElement.setPointerCapture(e.pointerId); this.app.sel?.onDown(hit, e); return; }
    if (!hit) return;
    // Zu schneller zweiter Klick auf dieselbe Stelle (prellende Taste, versehentlicher Doppelklick)
    const guard = CLICK_GUARD[st.mouse.guard], lp = this._lastPress;
    if (EDIT_TOOLS.has(st.tool) && !e.ctrlKey) {
      if (lp && e.timeStamp - lp.t < guard.ms && Math.hypot(e.clientX - lp.x, e.clientY - lp.y) < 8) return;
      this._lastPress = { t: e.timeStamp, x: e.clientX, y: e.clientY };
    }
    if (st.tool === 'brush') { this.renderer.domElement.setPointerCapture(e.pointerId); if (st.brushUnit === 'pixel') this.brushDown(hit, e); else this.voxelDown(hit, e); return; }
    const tool = e.ctrlKey ? 'pick' : st.tool;
    const mode = this.effectiveMode(e);
    this.renderer.domElement.setPointerCapture(e.pointerId);

    if (tool === 'pick') {
      if (hit.voxel) this.app.selectMaterial(this.model.get(...hit.voxel));
      return;
    }
    if (tool === 'fill') {
      if (!hit.voxel) return;
      this.model.begin();
      const cells = floodSame(this.model, ...hit.voxel);
      this.apply(cells, 'paint');
      this.model.commit('Füllen');
      return;
    }
    if (tool === 'extrude') {
      if (!hit.voxel) return;
      const look = { voxels: this.model.voxels, get: (x, y, z) => (this.hidden(x, y, z) ? undefined : this.model.get(x, y, z)), has: (x, y, z) => this.solid(x, y, z) };
      const region = planeRegion(look, ...hit.voxel, hit.normal, st.extrudeSameMat);
      this.drag = { tool, region, normal: hit.normal, startY: e.clientY, layers: 0, origin: hit.voxel, push: e.shiftKey };
      this.model.begin();
      this._applyExtrude(e.shiftKey ? -1 : 1);
      return;
    }

    const axis = hit.normal[0] ? 0 : hit.normal[1] ? 1 : 2;
    const start = mode === 'add' ? hit.add : (hit.voxel || hit.add);
    if (mode !== 'add' && !hit.voxel) return;
    // Ebene der angeklickten Fläche – sonst springt die Zelle bei schrägem Blick schon beim Antippen
    const face = mode === 'add' ? start[axis] + (hit.normal[axis] > 0 ? 0 : 1) : start[axis] + (hit.normal[axis] > 0 ? 1 : 0);
    this.drag = { tool, mode, axis, face, start, end: start, normal: hit.normal, last: start.join(), x: e.clientX, y: e.clientY, sx: e.clientX, sy: e.clientY, moved: false };
    this.model.begin();
    if (SHAPE_TOOLS.has(tool)) this._applyShape();
    else {
      this.apply(this._brush([start], hit.normal, mode), mode); this.needsUpdate = true;
      this.app.status(this.symOutside && st.buildSize < 2 ? 'Das Spiegelbild liegt außerhalb des Arbeitsbereichs – mit „Mitte“ liegt die Spiegelebene wieder in der Mitte' : '');
    }
  }

  _applyExtrude(layers) {
    const d = this.drag;
    this.model.rollback();
    this.model.begin();
    d.layers = layers;
    const n = d.normal, cells = [];
    if (layers > 0) {
      for (const p of d.region) for (let i = 1; i <= layers; i++) cells.push([p[0] + n[0] * i, p[1] + n[1] * i, p[2] + n[2] * i]);
      const m = this.app.state.material;
      for (const p of d.region) {
        const src = this.model.get(...p);
        for (let i = 1; i <= layers; i++) {
          const c = [p[0] + n[0] * i, p[1] + n[1] * i, p[2] + n[2] * i];
          for (const sc of this.symCells(c)) if (!this.hidden(...sc)) this.model.set(...sc, this.app.state.extrudeKeepMat ? src : m);
        }
      }
    } else if (layers < 0) {
      for (const p of d.region) for (let i = 0; i < -layers; i++) cells.push([p[0] - n[0] * i, p[1] - n[1] * i, p[2] - n[2] * i]);
      this.apply(cells, 'erase');
    }
    this.app.status(`Extrudieren: ${layers > 0 ? '+' : ''}${layers} Ebene(n), ${d.region.length} Flächen`);
    this.needsUpdate = true;
  }

  /** Freihand-Strich auf Pinselgröße verbreitern */
  _brush(cells, normal, mode) {
    const { buildSize: n, buildShape } = this.app.state;
    if (n < 2) return cells;
    const seen = new Set(), out = [];
    for (const c of cells) for (const b of brushCells(c, normal, n, buildShape, mode)) { const k = key(...b); if (!seen.has(k)) { seen.add(k); out.push(b); } }
    return out;
  }

  _shapeCells() {
    const d = this.drag;
    const depth = Math.max(1, this.app.state.shapeDepth | 0);
    const dirSign = d.mode === 'add' ? 1 : -1;
    const ext = (c) => { const e = [...c]; e[d.axis] += d.normal[d.axis] * dirSign * (depth - 1); return e; };
    if (d.tool === 'box') return boxCells(d.start, ext(d.end));
    if (d.tool === 'line') {
      const base = lineCells(d.start, d.end);
      if (depth === 1) return base;
      return base.flatMap((c) => boxCells(c, ext(c)));
    }
    if (d.tool === 'sphere') {
      const a = d.start, b = d.end;
      const ext2 = [...b];
      if (depth > 1) ext2[d.axis] = a[d.axis] + d.normal[d.axis] * dirSign * (depth - 1);
      else {
        const span = Math.round((Math.abs(b[(d.axis + 1) % 3] - a[(d.axis + 1) % 3]) + Math.abs(b[(d.axis + 2) % 3] - a[(d.axis + 2) % 3])) / 2);
        ext2[d.axis] = a[d.axis] + d.normal[d.axis] * dirSign * span;
      }
      return ellipsoidCells(a, ext2, this.app.state.hollowShapes);
    }
    return [];
  }

  _applyShape() {
    this.model.rollback();
    this.model.begin();
    const cells = this._shapeCells();
    this.apply(cells, this.drag.mode);
    const d = this.drag;
    const size = [0, 1, 2].map((i) => Math.abs(d.end[i] - d.start[i]) + 1);
    this.app.status(`${size.join(' × ')}  ·  ${cells.length} Voxel`);
    this.needsUpdate = true;
  }

  onMove(e) {
    // Loslassen verpasst (Fensterwechsel o. Ä.): Strich beenden, nicht beim Überfahren weiterarbeiten
    if (!(e.buttons & 1) && (this.drag || this.stroke || this.vstroke || this.app.rigUI?.dragging || this.app.sel?.dragging)) this.onUp(e);
    if (this.app.state.tool === 'brush') { if (this.app.state.brushUnit === 'pixel') this.brushMove(e); else this.voxelMove(e); return; }
    if (this.app.state.tool === 'rig') { this.app.rigUI?.onMove(e); return; }
    if (this.app.state.tool === 'select') {
      const hit = this.app.sel.dragging ? null : this.pick(e);
      this.updateCursor(hit?.voxel ? hit : null, 'paint', false);
      if (hit?.voxel) this.app.setCoords(hit.voxel, this.model.get(...hit.voxel));
      this.app.sel.onMove(e, hit);
      return;
    }
    const d = this.drag;
    if (d) {
      if (d.tool === 'extrude') {
        const layers = Math.trunc((d.startY - e.clientY) / 20) + (d.push ? -1 : 1);
        if (layers !== d.layers && layers !== 0) this._applyExtrude(layers);
        return;
      }
      // Kleines Zittern beim Klicken ist noch kein Ziehen
      if (!d.moved) {
        if (Math.hypot(e.clientX - d.sx, e.clientY - d.sy) < CLICK_GUARD[this.app.state.mouse.guard].px) return;
        d.moved = true;
      }
      if (SHAPE_TOOLS.has(d.tool)) {
        const c = this.pickOnPlane(e, d.axis, d.start[d.axis], d.face);
        if (c && c.join() !== d.end.join()) { d.end = c; this._applyShape(); }
        this.updateCursor(c ? { voxel: c, add: c } : null, d.mode);
        return;
      }
      // Freihand
      if (d.mode === 'add') {
        const c = this.pickOnPlane(e, d.axis, d.start[d.axis], d.face);
        if (c && c.join() !== d.last) {
          d.last = c.join();
          const lc = lineCells(d.prev || d.start, c);
          d.prev = c;
          if (this.apply(this._brush(lc, d.normal, 'add'), 'add')) this.needsUpdate = true;
        }
        this.updateCursor(c ? { add: c } : null, 'add');
      } else {
        // Weg seit der letzten Meldung abtasten, damit schnelle Striche keine Lücken lassen
        const dx = e.clientX - d.x, dy = e.clientY - d.y, n = Math.max(1, Math.ceil(Math.hypot(dx, dy) / 3));
        let hit = null;
        for (let i = 1; i <= n; i++) {
          hit = this.pickStroke(d.x + (dx * i) / n, d.y + (dy * i) / n);
          if (!hit || hit.voxel.join() === d.last) continue;
          d.last = hit.voxel.join();
          if (this.apply(this._brush([hit.voxel], hit.normal, d.mode), d.mode)) this.needsUpdate = true;
        }
        d.x = e.clientX; d.y = e.clientY;
        this.updateCursor(hit, d.mode);
      }
      return;
    }
    const hit = this.pick(e);
    const tool = e.ctrlKey ? 'pick' : this.app.state.tool;
    const mode = ['pick', 'fill', 'extrude'].includes(tool) ? 'paint' : this.effectiveMode(e);
    this.updateCursor(hit, mode, tool !== 'pick');
    if (hit) {
      const v = hit.voxel || hit.add;
      const m = hit.voxel ? this.model.get(...hit.voxel) : undefined;
      this.app.setCoords(v, m);
    }
  }


  // ================= Mal-Modus (wie Blockbench) =================
  // Trefferpunkt -> Fläche + Pixel
  facePixel(hit) {
    if (!hit?.voxel || !hit.point) return null;
    const dir = FACES.findIndex((f) => f.n[0] === hit.normal[0] && f.n[1] === hit.normal[1] && f.n[2] === hit.normal[2]);
    const f = FACES[dir], v = hit.voxel, T = this.app.paint.res;
    const lx = hit.point.x - (v[0] + f.o[0]), ly = hit.point.y - (v[1] + f.o[1]), lz = hit.point.z - (v[2] + f.o[2]);
    const u = lx * f.u[0] + ly * f.u[1] + lz * f.u[2];
    const w = lx * f.v[0] + ly * f.v[1] + lz * f.v[2];
    const px = Math.min(T - 1, Math.max(0, Math.floor(u * T)));
    const py = Math.min(T - 1, Math.max(0, Math.floor((1 - w) * T)));
    return { voxel: v, dir, px, py };
  }

  // Symmetrie: gespiegelte Flächen + Pixel
  symFaces(fp) {
    const sym = this.app.state.symmetry, T = this.app.paint.res, S = this.symSum();
    let out = [{ ...fp, voxel: [...fp.voxel] }];
    const mir = (axis) => {
      out = out.flatMap((p) => {
        const q = { ...p, voxel: [...p.voxel] };
        q.voxel[axis] = S[axis] - p.voxel[axis];
        const faceAxis = p.dir >> 1; // 0:x 1:y 2:z
        if (faceAxis === axis) q.dir = p.dir ^ 1;
        if (axis === 1 || (axis === 2 && faceAxis === 1)) q.py = T - 1 - p.py;
        else q.px = T - 1 - p.px;
        return [p, q];
      });
    };
    if (sym.x) mir(0);
    if (sym.y) mir(1);
    if (sym.z) mir(2);
    return out.filter((p) => this.model.has(...p.voxel));
  }

  faceKind(dir) { return FACES[dir].kind; }

  baseCanvas(fp) {
    const m = this.model.get(...fp.voxel);
    return m === undefined ? null : this.lib.canvasFor(m, this.faceKind(fp.dir));
  }

  tileFor(fp, create) {
    const paint = this.app.paint;
    const id = FacePaint.faceId(...fp.voxel, fp.dir);
    let t = paint.get(id);
    if (!this.stroke.before.has(id)) this.stroke.before.set(id, t ? new Uint8ClampedArray(t.data) : null);
    if (!t && create) {
      t = paint.ensure(id, this.baseCanvas(fp));
      if (!t) { this.app.toast('Maximale Anzahl bemalter Flächen erreicht', 'error'); return null; }
    }
    return t ? { id, t } : null;
  }

  // Pixel der Grundtextur (für Radierer & Pipette)
  basePixel(fp, x, y) {
    const c = this.baseCanvas(fp);
    if (!c) return [0, 0, 0, 0];
    const T = this.app.paint.res, sx = Math.floor((x / T) * c.width), sy = Math.floor((y / T) * c.height);
    return c.getContext('2d').getImageData(sx, sy, 1, 1).data;
  }

  brushDown(hit, e) {
    const fp = this.facePixel(hit);
    if (!fp) return;
    const st = this.app.state;
    let mode = st.brushMode;
    if (e.shiftKey) mode = 'erase';
    if (e.altKey || e.ctrlKey) mode = 'pick';
    if (mode === 'pick') { this.pickPaintColor(fp); return; }
    this.stroke = { mode, before: new Map(), last: null, screen: [e.clientX, e.clientY] };
    this.paintAt(fp);
    if (mode === 'fill') this.brushUp();
  }

  brushMove(e) {
    const hit = this.pick(e);
    const fp = this.facePixel(hit);
    this.updateCursor(hit?.voxel ? hit : null, 'paint');
    if (fp) this.app.setCoords(fp.voxel, this.model.get(...fp.voxel), `Pixel ${fp.px}, ${fp.py}`);
    if (!this.stroke || this.stroke.mode === 'fill') return;
    // Lücken bei schnellen Bewegungen schließen: in kleinen Bildschirmschritten abtasten
    const ls = this.stroke.screen;
    this.stroke.screen = [e.clientX, e.clientY];
    if (ls) {
      const dx = e.clientX - ls[0], dy = e.clientY - ls[1], n = Math.floor(Math.hypot(dx, dy) / 1.5);
      for (let i = 1; i < n; i++) {
        const sub = this.facePixel(this.pick({ clientX: ls[0] + (dx * i) / n, clientY: ls[1] + (dy * i) / n }));
        if (sub) this.brushTo(sub);
      }
    }
    if (fp) this.brushTo(fp);
  }

  // ---- Ebenen-Koordinaten: Pixel einer Fläche als durchgehendes Raster über alle Blöcke derselben Ebene ----
  toGlobal(fp) {
    const T = this.app.paint.res, c = faceCoords(...fp.voxel, fp.dir);
    return { dir: fp.dir, N: c.N, gx: c.U * T + fp.px, gy: -(c.V + 1) * T + fp.py };
  }

  fromGlobal(dir, N, gx, gy) {
    const T = this.app.paint.res, cu = Math.floor(gx / T), cv = Math.floor(gy / T);
    const voxel = voxelAt(dir, cu, -cv - 1, N);
    if (!this.faceVisible(voxel, dir)) return null;
    return { voxel, dir, px: gx - cu * T, py: gy - cv * T };
  }

  faceVisible(v, dir) {
    const m = this.model.get(...v);
    if (m === undefined) return false;
    const n = FACES[dir].n, nm = this.model.get(v[0] + n[0], v[1] + n[1], v[2] + n[2]);
    if (nm === undefined) return true;
    const tr = (i) => (this.lib.list[i]?.opacity ?? 1) < 1;
    return tr(nm) && !(tr(m) && nm === m);
  }

  brushTo(fp) {
    const l = this.stroke.last;
    const a = l && this.toGlobal(l), b = this.toGlobal(fp);
    if (a && a.dir === b.dir && a.N === b.N) {
      // Linie im durchgehenden Ebenen-Raster – auch über Blockgrenzen hinweg
      let x0 = a.gx, y0 = a.gy; const x1 = b.gx, y1 = b.gy;
      const dx = Math.abs(x1 - x0), dy = -Math.abs(y1 - y0), sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1;
      let err = dx + dy;
      for (let guard = 0; guard < 4096; guard++) {
        if (x0 !== a.gx || y0 !== a.gy) this.paintGlobal({ dir: b.dir, N: b.N, gx: x0, gy: y0 });
        if (x0 === x1 && y0 === y1) break;
        const e2 = 2 * err;
        if (e2 >= dy) { err += dy; x0 += sx; }
        if (e2 <= dx) { err += dx; y0 += sy; }
      }
      this.stroke.last = fp;
    } else this.paintAt(fp);
  }

  paintAt(fp0, noLast) {
    if (this.stroke.mode === 'fill') this.fillRegion(fp0);
    else this.paintGlobal(this.toGlobal(fp0));
    if (!noLast) this.stroke.last = fp0;
  }

  // Pinselabdruck um einen Punkt im Ebenen-Raster
  paintGlobal(g) {
    const st = this.app.state, bs = st.brushSize, o = Math.floor((bs - 1) / 2);
    const byFace = new Map();
    for (let y = 0; y < bs; y++) for (let x = 0; x < bs; x++) {
      const fp = this.fromGlobal(g.dir, g.N, g.gx - o + x, g.gy - o + y);
      if (!fp) continue;
      for (const q of this.symFaces(fp)) {
        const id = FacePaint.faceId(...q.voxel, q.dir);
        let e = byFace.get(id);
        if (!e) byFace.set(id, (e = { fp: q, px: [] }));
        e.px.push(q.px, q.py);
      }
    }
    for (const e of byFace.values()) this.putPixels(e.fp, e.px);
  }

  putPixels(fp, list) {
    const st = this.app.state, s = this.stroke, paint = this.app.paint, T = paint.res;
    if (s.mode === 'erase' && !paint.get(FacePaint.faceId(...fp.voxel, fp.dir))) return;
    const tf = this.tileFor(fp, true);
    if (!tf) return;
    const [r, g, b] = hexToRgb(st.paintColor), A = st.paintAlpha, a = A / 255, d = tf.t.data;
    const done = s.done || (s.done = new Set());
    for (let j = 0; j < list.length; j += 2) {
      const x = list[j], y = list[j + 1];
      if (x < 0 || y < 0 || x >= T || y >= T) continue;
      const i = (y * T + x) * 4;
      if (s.mode === 'erase') { const p = this.basePixel(fp, x, y); d[i] = p[0]; d[i + 1] = p[1]; d[i + 2] = p[2]; d[i + 3] = p[3]; continue; }
      if (a < 1) { const dk = tf.id * 4096 + y * T + x; if (done.has(dk)) continue; done.add(dk); } // halbtransparent: pro Strich nur einmal
      if (a >= 1 || !d[i + 3]) { d[i] = r; d[i + 1] = g; d[i + 2] = b; d[i + 3] = A; }
      else { d[i] = d[i] * (1 - a) + r * a; d[i + 1] = d[i + 1] * (1 - a) + g * a; d[i + 2] = d[i + 2] * (1 - a) + b * a; d[i + 3] = Math.min(255, d[i + 3] + A); }
    }
    paint.flush(tf.id);
  }

  // Füllen: alle zusammenhängenden Flächen derselben Ebene mit gleichem Material
  fillRegion(fp0) {
    const T = this.app.paint.res, m0 = this.model.get(...fp0.voxel), g0 = this.toGlobal(fp0);
    const start = faceCoords(...fp0.voxel, fp0.dir), seen = new Set([start.U + ',' + start.V]);
    const stack = [[start.U, start.V]], all = [];
    for (let y = 0; y < T; y++) for (let x = 0; x < T; x++) all.push(x, y);
    let n = 0;
    while (stack.length && n < 20000) {
      const [U, V] = stack.pop();
      const voxel = voxelAt(fp0.dir, U, V, g0.N);
      if (!this.faceVisible(voxel, fp0.dir) || this.model.get(...voxel) !== m0) continue;
      n++;
      for (const q of this.symFaces({ voxel, dir: fp0.dir, px: 0, py: 0 })) this.putPixels(q, all);
      for (const [du, dv] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const k = U + du + ',' + (V + dv);
        if (!seen.has(k)) { seen.add(k); stack.push([U + du, V + dv]); }
      }
    }
  }

  pickPaintColor(fp) {
    const t = this.app.paint.get(FacePaint.faceId(...fp.voxel, fp.dir));
    let p;
    if (t) { const i = (fp.py * this.app.paint.res + fp.px) * 4; p = t.data.slice(i, i + 4); }
    else p = this.basePixel(fp, fp.px, fp.py);
    if (p[3]) this.app.setPaintColor(rgbToHex(p[0], p[1], p[2]));
  }

  // ---- Ganze Voxel färben (Material passend zur Pinselfarbe) ----
  voxelDown(hit, e) {
    if (!hit?.voxel) return;
    const st = this.app.state;
    let mode = st.brushMode;
    if (e.shiftKey) mode = 'erase';
    if (e.altKey || e.ctrlKey) mode = 'pick';
    if (mode === 'pick') { const fp = this.facePixel(hit); if (fp) this.pickPaintColor(fp); return; }
    this.vstroke = { mode, mat: mode === 'erase' ? null : this.app.colorMaterial(st.paintColor), tiles: new Map(), screen: [e.clientX, e.clientY], last: null };
    this.model.begin();
    this.voxelPaint(hit.voxel);
    if (mode === 'fill') this.voxelUp();
  }

  voxelMove(e) {
    const hit = this.pick(e);
    this.updateCursor(hit?.voxel ? hit : null, 'paint');
    if (hit?.voxel) this.app.setCoords(hit.voxel, this.model.get(...hit.voxel));
    const s = this.vstroke;
    if (!s || s.mode === 'fill') return;
    const ls = s.screen;
    s.screen = [e.clientX, e.clientY];
    if (ls) {
      const dx = e.clientX - ls[0], dy = e.clientY - ls[1], n = Math.floor(Math.hypot(dx, dy) / 3);
      for (let i = 1; i < n; i++) { const h = this.pick({ clientX: ls[0] + (dx * i) / n, clientY: ls[1] + (dy * i) / n }); if (h?.voxel) this.voxelPaint(h.voxel); }
    }
    if (hit?.voxel) this.voxelPaint(hit.voxel);
  }

  voxelPaint(v) {
    const s = this.vstroke, m = this.model, paint = this.app.paint;
    const k0 = v.join(',');
    if (s.last === k0 && s.mode !== 'fill') return;
    s.last = k0;
    const cells = [];
    if (s.mode === 'fill') {
      // alle verbundenen Voxel mit gleichem Material
      const m0 = m.get(...v), seen = new Set([k0]), st = [v];
      while (st.length && cells.length < 200000) {
        const c = st.pop();
        cells.push(c);
        for (const [dx, dy, dz] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]) {
          const n = [c[0] + dx, c[1] + dy, c[2] + dz], nk = n.join(',');
          if (!seen.has(nk) && m.get(...n) === m0) { seen.add(nk); st.push(n); }
        }
      }
    } else {
      const bs = Math.max(1, this.app.state.brushSize | 0), o = Math.floor((bs - 1) / 2), r2 = (bs / 2) ** 2 + 0.5;
      for (let x = 0; x < bs; x++) for (let y = 0; y < bs; y++) for (let z = 0; z < bs; z++) {
        const dx = x - o - (bs % 2 ? 0 : 0.5), dy = y - o - (bs % 2 ? 0 : 0.5), dz = z - o - (bs % 2 ? 0 : 0.5);
        if (bs > 2 && dx * dx + dy * dy + dz * dz > r2) continue;
        cells.push([v[0] - o + x, v[1] - o + y, v[2] - o + z]);
      }
    }
    for (const c0 of cells) for (const c of (s.mode === 'fill' ? [c0] : this.symCells(c0))) {
      if (!this.solid(...c)) continue;
      if (s.mode !== 'erase') m.set(...c, s.mat);
      // Pixel-Bemalung des Voxels entfernen, damit die neue Farbe sichtbar ist
      for (let d = 0; d < 6; d++) {
        const id = FacePaint.faceId(...c, d), t = paint.get(id);
        if (!t) continue;
        if (!s.tiles.has(id)) s.tiles.set(id, new Uint8ClampedArray(t.data));
        paint.remove(id);
      }
    }
  }

  voxelUp() {
    const s = this.vstroke, m = this.model, paint = this.app.paint;
    this.vstroke = null;
    if (!s) return;
    const n0 = m.undoStack.length;
    m.commit('Voxel färben');
    const op = m.undoStack.length > n0 ? m.undoStack.pop() : null;
    if (!op && !s.tiles.size) return;
    const tiles = s.tiles;
    m.pushCustom(s.mode === 'erase' ? 'Bemalung entfernen' : 'Voxel färben',
      () => { if (op) { m._apply(op.changes, false); m.emit(); } for (const [id, data] of tiles) paint.setTile(id, data); },
      () => { if (op) { m._apply(op.changes, true); m.emit(); } for (const id of tiles.keys()) paint.remove(id); });
    this.app.addRecentPaintColor?.();
    this.app.scheduleAutosave();
  }

  brushUp() {
    const s = this.stroke;
    this.stroke = null;
    if (!s || !s.before.size) return;
    const paint = this.app.paint;
    const after = new Map();
    for (const id of s.before.keys()) { const t = paint.get(id); after.set(id, t ? new Uint8ClampedArray(t.data) : null); }
    const apply = (map) => { for (const [id, data] of map) { if (data) paint.setTile(id, data); else paint.remove(id); } };
    this.model.pushCustom(s.mode === 'erase' ? 'Bemalung radieren' : 'Malen', () => apply(s.before), () => apply(after));
    this.app.addRecentPaintColor?.();
    this.app.scheduleAutosave();
  }

  updateCursor(hit, mode, mirror = true) {
    if (!hit) { this.cursor.visible = false; return; }
    const c = mode === 'add' ? hit.add : hit.voxel;
    if (!c) { this.cursor.visible = false; return; }
    this.cursor.visible = true;
    // Größe des Pinsels zeigen
    const free = FREE_TOOLS.has(this.app.state.tool) && this.app.state.buildSize > 1, wide = this.app.state.tool === 'brush' && this.app.state.brushUnit === 'voxel' && this.app.state.brushMode !== 'fill' && this.app.state.brushMode !== 'pick' && this.app.state.brushSize > 1;
    if (free || wide) { this._bigCursor(c, hit.normal || this.drag?.normal || [0, 1, 0], mode, wide, mirror); return; }
    this.cursor.scale.setScalar(1);
    this.cursor.position.set(c[0] + 0.5, c[1] + 0.5, c[2] + 0.5);
    const col = mode === 'add' ? '#7dffa8' : mode === 'erase' ? '#ff6b6b' : '#7fc8ff';
    this.cursor.material.color.set(col);
    this.cursorFill.material.color.set(col);
    // Gegenstücke an den Spiegelebenen zeigen
    const st = this.app.state;
    if (st.tool === 'rig' || (st.tool === 'brush' && (st.brushMode === 'fill' || st.brushMode === 'pick'))) mirror = false;
    const twins = mirror ? this.symCells(c).slice(1).filter((p) => this.model.inBounds(...p) && (mode === 'add' || this.drag || this.model.has(...p))) : [];
    this.cursorMirrors.forEach((g, i) => {
      g.visible = i < twins.length;
      if (g.visible) g.position.set(twins[i][0] - c[0], twins[i][1] - c[1], twins[i][2] - c[2]);
    });
    this.cursorMirrors[0].material.color.set(col);
    this.cursorMirrors[0].children[0].material.color.set(col);
  }

  _bigCursor(c, normal, mode, wide, mirror) {
    const st = this.app.state, cells = brushCells(c, normal, wide ? st.brushSize : st.buildSize, st.buildShape === 'flat' && !wide ? 'flat' : 'cube', mode);
    const a = cells[0], b = cells[cells.length - 1], dim = a.map((v, i) => b[i] - v + 1), mid = a.map((v, i) => v + dim[i] / 2);
    this.cursor.scale.set(...dim);
    this.cursor.position.set(...mid);
    const col = mode === 'add' ? '#7dffa8' : mode === 'erase' ? '#ff6b6b' : '#7fc8ff';
    for (const o of [this.cursor, this.cursorFill, this.cursorMirrors[0], this.cursorMirrors[0].children[0]]) o.material.color.set(col);
    const S = this.symSum(), sym = [st.symmetry.x, st.symmetry.y, st.symmetry.z];
    let pts = [mid];
    if (mirror) sym.forEach((on, i) => { if (on) pts = pts.flatMap((p) => { const q = [...p]; q[i] = S[i] + 1 - p[i]; return q[i] === p[i] ? [p] : [p, q]; }); });
    this.cursorMirrors.forEach((g, i) => { const p = pts[i + 1]; g.visible = !!p; if (p) g.position.set(...p.map((v, j) => (v - mid[j]) / dim[j])); });
  }

  onUp(e) {
    if (this.app.sel?.dragging) { this.app.sel.onUp(); return; }
    if (this.stroke) { this.brushUp(); return; }
    if (this.vstroke) { this.voxelUp(); return; }
    if (this.app.rigUI?.dragging) { this.app.rigUI.onUp(); return; }
    const d = this.drag;
    if (!d) return;
    this.drag = null;
    const labels = { place: 'Zeichnen', erase: 'Radieren', paint: 'Bemalen', box: 'Box', line: 'Linie', sphere: 'Kugel', extrude: 'Extrudieren' };
    this.model.commit(labels[d.tool] || 'Bearbeiten');
    this.renderer.domElement.releasePointerCapture?.(e.pointerId);
    this.app.status('');
  }

  // Szene zeichnen, ggf. mit Referenzbild als Bildschirm-Hintergrund
  renderScene() {
    const r = this.renderer;
    r.autoClear = false;
    r.clear();
    const hasBg = this.beforeRender?.();
    const bg = this.scene.background;
    if (hasBg) this.scene.background = null;
    r.render(this.scene, this.camera);
    this.scene.background = bg;
  }

  screenshot(scale = 1) {
    const slice = this.app.state.slice, cut = slice.on;
    if (cut) { slice.on = false; this.needsRebuild = true; } // immer das ganze Modell zeigen
    this.rebuild();
    // Bild für die KI-Kontrolle: Hilfsmarkierungen gehören nicht zum Modell
    const hide = [this.centerObj, this.symObj, this.sliceObj, this.cursor, this.app.rigUI?.group, this.app.sel?.group].filter((o) => o?.visible);
    hide.forEach((o) => (o.visible = false));
    this.renderScene();
    const url = this.renderer.domElement.toDataURL('image/png');
    hide.forEach((o) => (o.visible = true));
    if (cut) { slice.on = true; this.needsRebuild = true; }
    return url;
  }
}
