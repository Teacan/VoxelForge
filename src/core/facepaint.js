// Blockbench-artige Flächenbemalung: jede Voxel-Fläche kann eigene Pixel haben.
// Alle bemalten Flächen liegen als Kacheln in einem gemeinsamen Atlas-Bild.
import * as THREE from 'three';
import { key } from './model.js';
import { makeCanvas } from './materials.js';

export const MAX_ATLAS = 4096;
const EPS = 0.02;

export class FacePaint extends EventTarget {
  constructor(res = 16) {
    super();
    this.res = res;
    this.reset();
    this.matCache = new WeakMap();
  }

  reset() {
    this.tiles = new Map(); // faceId -> { slot, data: Uint8ClampedArray }
    this.free = [];
    this.nextSlot = 0;
    this.perRow = 32;
    this._newCanvas();
  }

  _newCanvas() {
    this.canvas = makeCanvas(this.perRow * this.res);
    this.ctx = this.canvas.getContext('2d', { willReadFrequently: true });
    if (this.texture) this.texture.dispose();
    const t = (this.texture = new THREE.CanvasTexture(this.canvas));
    t.magFilter = t.minFilter = THREE.NearestFilter;
    t.colorSpace = THREE.SRGBColorSpace;
    t.generateMipmaps = false;
  }

  get count() { return this.tiles.size; }
  static faceId(x, y, z, dir) { return key(x, y, z) * 6 + dir; }

  slotOf(faceId) { return this.tiles.get(faceId)?.slot; }
  slotPos(slot) { return [(slot % this.perRow) * this.res, Math.floor(slot / this.perRow) * this.res]; }

  // [u0, vUnten, u1, vOben] für den Mesher
  uvRect(slot) {
    const [x, y] = this.slotPos(slot), W = this.canvas.width, T = this.res;
    return [(x + EPS) / W, 1 - (y + T - EPS) / W, (x + T - EPS) / W, 1 - (y + EPS) / W];
  }

  _alloc() {
    if (this.free.length) return this.free.pop();
    const slot = this.nextSlot++;
    if (slot >= this.perRow * this.perRow) {
      if (this.perRow * 2 * this.res > MAX_ATLAS) { this.nextSlot--; return -1; }
      this.perRow *= 2;
      this._redrawAll();
    }
    return slot;
  }

  _redrawAll() {
    this._newCanvas();
    for (const t of this.tiles.values()) this._blit(t);
    this.emit('layout');
  }

  _blit(t) {
    const [x, y] = this.slotPos(t.slot);
    this.ctx.putImageData(new ImageData(t.data, this.res, this.res), x, y);
  }

  get(faceId) { return this.tiles.get(faceId); }

  /** Kachel holen oder anlegen (vorbelegt mit der Materialtextur) */
  ensure(faceId, baseCanvas) {
    let t = this.tiles.get(faceId);
    if (t) return t;
    const slot = this._alloc();
    if (slot < 0) return null;
    const T = this.res, c = makeCanvas(T), cx = c.getContext('2d');
    cx.imageSmoothingEnabled = false;
    if (baseCanvas) cx.drawImage(baseCanvas, 0, 0, T, T);
    t = { slot, data: cx.getImageData(0, 0, T, T).data };
    this.tiles.set(faceId, t);
    this._blit(t);
    this.texture.needsUpdate = true;
    this.emit('layout');
    return t;
  }

  /** Nach Pixeländerungen an einer Kachel aufrufen */
  flush(faceId) {
    const t = this.tiles.get(faceId);
    if (!t) return;
    this._blit(t);
    this.texture.needsUpdate = true;
  }

  setTile(faceId, data) {
    let t = this.tiles.get(faceId);
    if (!t) {
      const slot = this._alloc();
      if (slot < 0) return;
      t = { slot, data: new Uint8ClampedArray(data) };
      this.tiles.set(faceId, t);
      this.emit('layout');
    } else t.data = new Uint8ClampedArray(data);
    this._blit(t);
    this.texture.needsUpdate = true;
  }

  remove(faceId) {
    const t = this.tiles.get(faceId);
    if (!t) return;
    this.tiles.delete(faceId);
    this.free.push(t.slot);
    const [x, y] = this.slotPos(t.slot);
    this.ctx.clearRect(x, y, this.res, this.res);
    this.texture.needsUpdate = true;
    this.emit('layout');
  }

  clear() { this.reset(); this.emit('layout'); }

  /** Auflösung ändern, vorhandene Bemalung wird skaliert */
  setRes(res) {
    const old = [...this.tiles.entries()], oldRes = this.res;
    this.res = res;
    this.tiles = new Map(); this.free = []; this.nextSlot = 0;
    this.perRow = 32;
    while (this.perRow * this.perRow < old.length && this.perRow * 2 * res <= MAX_ATLAS) this.perRow *= 2;
    this._newCanvas();
    const src = makeCanvas(oldRes), sc = src.getContext('2d'), dst = makeCanvas(res), dc = dst.getContext('2d');
    dc.imageSmoothingEnabled = false;
    for (const [id, t] of old) {
      sc.putImageData(new ImageData(t.data, oldRes, oldRes), 0, 0);
      dc.clearRect(0, 0, res, res);
      dc.drawImage(src, 0, 0, res, res);
      const slot = this._alloc();
      if (slot < 0) break;
      const nt = { slot, data: dc.getImageData(0, 0, res, res).data };
      this.tiles.set(id, nt);
      this._blit(nt);
    }
    this.texture.needsUpdate = true;
    this.emit('layout');
  }

  // Materialien für bemalte Flächen (übernehmen Rauheit, Metall, Leuchten, Deckkraft)
  materials(lib) {
    return lib.list.map((m) => {
      let pm = this.matCache.get(m);
      if (!pm) { pm = new THREE.MeshStandardMaterial({ vertexColors: true }); this.matCache.set(m, pm); }
      pm.name = `${m.name}_bemalt`;
      if (pm.map !== this.texture) { pm.map = this.texture; pm.needsUpdate = true; }
      pm.roughness = m.roughness;
      pm.metalness = m.metalness;
      const em = m.emissive > 0;
      if (pm.userData.em !== em) { pm.userData.em = em; pm.needsUpdate = true; }
      pm.emissive.set(em ? 0xffffff : 0x000000);
      pm.emissiveMap = em ? this.texture : null;
      pm.emissiveIntensity = m.emissive;
      pm.transparent = m.opacity < 1;
      pm.opacity = m.opacity;
      pm.depthWrite = m.opacity >= 1;
      pm.alphaTest = 0.02;
      return pm;
    });
  }

  // Durchschnittsfarbe einer Kachel (für Farbe-pro-Ecke-Formate)
  average(faceId) {
    const t = this.tiles.get(faceId);
    if (!t) return null;
    let r = 0, g = 0, b = 0, n = 0;
    for (let i = 0; i < t.data.length; i += 4) if (t.data[i + 3] > 10) { r += t.data[i]; g += t.data[i + 1]; b += t.data[i + 2]; n++; }
    return n ? [r / n, g / n, b / n].map(Math.round) : null;
  }

  serialize(model) {
    const ids = [], chunks = [];
    for (const [id, t] of this.tiles) {
      if (model && !model.voxels.has(Math.floor(id / 6))) continue; // Flächen gelöschter Voxel nicht speichern
      ids.push(id); chunks.push(t.data);
    }
    const all = new Uint8Array(ids.length * this.res * this.res * 4);
    chunks.forEach((c, i) => all.set(c, i * c.length));
    let bin = '';
    for (let i = 0; i < all.length; i += 0x8000) bin += String.fromCharCode.apply(null, all.subarray(i, i + 0x8000));
    return { res: this.res, ids, data: btoa(bin) };
  }

  deserialize(s) {
    this.res = s?.res || 16;
    this.reset();
    if (!s || !s.ids?.length) { this.emit('layout'); return; }
    while (this.perRow * this.perRow < s.ids.length && this.perRow * 2 * this.res <= MAX_ATLAS) this.perRow *= 2;
    this._newCanvas();
    const bin = atob(s.data), size = this.res * this.res * 4;
    s.ids.forEach((id, i) => {
      const slot = this._alloc();
      if (slot < 0) return;
      const data = new Uint8ClampedArray(size);
      for (let j = 0; j < size; j++) data[j] = bin.charCodeAt(i * size + j);
      const t = { slot, data };
      this.tiles.set(id, t);
      this._blit(t);
    });
    this.texture.needsUpdate = true;
    this.emit('layout');
  }

  emit(type) { this.dispatchEvent(new Event(type)); }
}
