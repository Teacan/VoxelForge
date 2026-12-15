// Modell-Textur-Map: wickelt alle sichtbaren Voxel-Flächen in EIN Bild ab.
// Gespeichert wird weiterhin pro Fläche (FacePaint) – die Map ist eine Bearbeitungs-Ansicht darauf.
// Gruppierung:
//   islands  – zusammenhängende Flächen in einer Ebene bilden ein Teil (Standard)
//   plane    – alle Flächen derselben Ebene werden zu einem Teil zusammengefügt
//   view     – je Blickrichtung ein Teil (6 Ansichten), verdeckte Flächen teilen sich die Pixel
//   material – wie view, aber je Material getrennt
import { key } from './model.js';
import { FACES } from './mesher.js';
import { makeCanvas } from './materials.js';
import { MAX_ATLAS } from './facepaint.js';

export const MAP_MODES = {
  islands: 'Inseln (zusammenhängende Flächen)',
  plane: 'Ebenen zusammenfügen',
  view: '6 Ansichten (Teile zusammenfügen)',
  material: 'Ansicht je Material',
};
export const DIR_NAMES = ['Rechts (+X)', 'Links (−X)', 'Oben', 'Unten', 'Vorne (+Z)', 'Hinten (−Z)'];

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const unk = (k) => { const z = (k % 1024) - 512, r = Math.floor(k / 1024); return [Math.floor(r / 1024) - 512, (r % 1024) - 512, z]; };

/** Ebenen-Koordinaten einer Fläche: U/V = Zellen in der Fläche, N = Ebene */
export function faceCoords(x, y, z, dir) {
  const f = FACES[dir], P = [x + f.o[0], y + f.o[1], z + f.o[2]];
  return { U: dot(P, f.u), V: dot(P, f.v), N: dot(P, f.n) };
}
/** Umkehrung: Ebene + Zelle -> Voxel */
export function voxelAt(dir, U, V, N) {
  const f = FACES[dir];
  return [0, 1, 2].map((a) => U * f.u[a] + V * f.v[a] + N * f.n[a] - f.o[a]);
}

export function exposedFaces(voxels, transparent = new Set()) {
  const out = [];
  for (const [k, m] of voxels) {
    const [x, y, z] = unk(k);
    for (let d = 0; d < 6; d++) {
      const n = FACES[d].n, nm = voxels.get(key(x + n[0], y + n[1], z + n[2]));
      if (nm !== undefined && (!transparent.has(nm) || (transparent.has(m) && nm === m))) continue;
      out.push({ id: k * 6 + d, k, m, x, y, z, dir: d });
    }
  }
  return out;
}

export class ModelMap {
  constructor(app) {
    this.app = app;
    this.mode = 'islands';
    this.canvas = null;
    this.stale = true;
  }

  get T() { return this.app.paint.res; }

  transparentSet() {
    const s = new Set();
    this.app.materials.list.forEach((m, i) => { if (m.opacity < 1) s.add(i); });
    return s;
  }

  build(mode = this.mode) {
    this.mode = mode;
    const T = this.T, vox = this.app.model.voxels;
    const faces = exposedFaces(vox, this.transparentSet());
    for (const f of faces) Object.assign(f, faceCoords(f.x, f.y, f.z, f.dir));

    // ---- Teile bilden ----
    const groups = new Map();
    const add = (gk, f) => { let g = groups.get(gk); if (!g) groups.set(gk, (g = [])); g.push(f); };
    if (mode === 'islands') {
      const byPlane = new Map();
      for (const f of faces) { const pk = f.dir + '|' + f.N; let p = byPlane.get(pk); if (!p) byPlane.set(pk, (p = new Map())); p.set(f.U + ',' + f.V, f); }
      let gi = 0;
      for (const cells of byPlane.values()) {
        const seen = new Set();
        for (const [ck, f0] of cells) {
          if (seen.has(ck)) continue;
          const gk = 'i' + gi++, stack = [f0];
          seen.add(ck);
          while (stack.length) {
            const f = stack.pop();
            add(gk, f);
            for (const [du, dv] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
              const nk = f.U + du + ',' + (f.V + dv);
              if (!seen.has(nk) && cells.has(nk)) { seen.add(nk); stack.push(cells.get(nk)); }
            }
          }
        }
      }
    } else for (const f of faces) add(mode === 'plane' ? f.dir + '|' + f.N : mode === 'view' ? 'd' + f.dir : f.dir + '|m' + f.m, f);

    const charts = [];
    for (const list of groups.values()) {
      let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
      for (const f of list) { if (f.U < u0) u0 = f.U; if (f.U > u1) u1 = f.U; if (f.V < v0) v0 = f.V; if (f.V > v1) v1 = f.V; }
      const f0 = list[0];
      charts.push({ faces: list, u0, v1, w: u1 - u0 + 1, h: v1 - v0 + 1, dir: f0.dir, m: f0.m, N: f0.N });
    }
    // feste, gut lesbare Reihenfolge: Richtung, dann Größe
    charts.sort((a, b) => b.h - a.h || b.w - a.w || a.dir - b.dir);

    // ---- Packen (Regal-Verfahren, 1 Zelle Abstand) ----
    const gap = charts.length > 1 ? 1 : 0;
    const area = charts.reduce((s, c) => s + (c.w + gap) * (c.h + gap), 0);
    const maxW = Math.floor(MAX_ATLAS / T);
    let rowW = Math.min(maxW, Math.max(Math.ceil(Math.sqrt(area * 1.1)), ...charts.map((c) => c.w + gap)));
    let x = 0, y = 0, rowH = 0, W = 0;
    for (const c of charts) {
      if (x + c.w > rowW && x > 0) { x = 0; y += rowH + gap; rowH = 0; }
      c.x = x; c.y = y;
      x += c.w + gap; rowH = Math.max(rowH, c.h); W = Math.max(W, c.x + c.w);
    }
    const H = y + rowH;
    if (!charts.length) { W = 1; }
    if (W * T > MAX_ATLAS || Math.max(1, H) * T > MAX_ATLAS) {
      throw new Error(`Die Map wäre ${W * T}×${H * T} px groß (max. ${MAX_ATLAS}). Wähle weniger Pixel pro Block oder „6 Ansichten".`);
    }
    this.cw = Math.max(1, W); this.ch = Math.max(1, H);
    const n = this.cw * this.ch;
    this.cellFaces = new Array(n);
    this.cellChart = new Int32Array(n).fill(-1);
    this.faceCell = new Map();
    charts.forEach((c, ci) => {
      for (const f of c.faces) {
        const cx = c.x + (f.U - c.u0), cy = c.y + (c.v1 - f.V), i = cy * this.cw + cx;
        (this.cellFaces[i] || (this.cellFaces[i] = [])).push(f);
        this.cellChart[i] = ci;
        this.faceCell.set(f.id, i);
      }
    });
    // in Ansichten: vorderste Fläche (größtes N) zuerst
    for (const l of this.cellFaces) if (l && l.length > 1) l.sort((a, b) => b.N - a.N);
    this.charts = charts;
    this.faceCount = faces.length;

    if (!this.canvas || this.canvas.width !== this.cw * T || this.canvas.height !== this.ch * T) {
      this.canvas = makeCanvas(this.cw * T, this.ch * T);
    }
    this.ctx = this.canvas.getContext('2d', { willReadFrequently: true });
    this.compose();
    this.stale = false;
    this.version = (this.version || 0) + 1;
    return this;
  }

  /** Bild aus Bemalung + Materialtexturen neu zusammensetzen */
  compose() {
    const T = this.T, ctx = this.ctx, lib = this.app.materials, paint = this.app.paint;
    const W = this.canvas.width, H = this.canvas.height;
    const mat = makeCanvas(W, H), mctx = mat.getContext('2d', { willReadFrequently: true });
    mctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, W, H);
    for (let i = 0; i < this.cellFaces.length; i++) {
      const l = this.cellFaces[i];
      if (!l) continue;
      const f = l[0], px = (i % this.cw) * T, py = Math.floor(i / this.cw) * T;
      const src = lib.canvasFor(f.m, FACES[f.dir].kind);
      if (src) mctx.drawImage(src, 0, 0, src.width, src.height, px, py, T, T);
    }
    this.matImg = mctx.getImageData(0, 0, W, H);
    ctx.putImageData(this.matImg, 0, 0);
    for (let i = 0; i < this.cellFaces.length; i++) {
      const l = this.cellFaces[i];
      if (!l) continue;
      const t = paint.get(l[0].id);
      if (t) ctx.putImageData(new ImageData(t.data, T, T), (i % this.cw) * T, Math.floor(i / this.cw) * T);
    }
    this.base = ctx.getImageData(0, 0, W, H);
  }

  /** Geänderte Pixel der Map in die Flächen zurückschreiben. rect = [x0,y0,x1,y1] in Pixeln (optional) */
  writeBack(rect) {
    const T = this.T, W = this.canvas.width, paint = this.app.paint;
    let cx0 = 0, cy0 = 0, cx1 = this.cw - 1, cy1 = this.ch - 1;
    if (rect) {
      cx0 = Math.max(0, Math.floor(rect[0] / T)); cy0 = Math.max(0, Math.floor(rect[1] / T));
      cx1 = Math.min(this.cw - 1, Math.floor(rect[2] / T)); cy1 = Math.min(this.ch - 1, Math.floor(rect[3] / T));
      if (cx1 < cx0 || cy1 < cy0) return 0;
    }
    const x0 = cx0 * T, y0 = cy0 * T, w = (cx1 - cx0 + 1) * T, h = (cy1 - cy0 + 1) * T;
    const cur = this.ctx.getImageData(x0, y0, w, h).data, base = this.base.data, mi = this.matImg.data;
    let changed = 0;
    const tile = new Uint8ClampedArray(T * T * 4);
    for (let cy = cy0; cy <= cy1; cy++) for (let cx = cx0; cx <= cx1; cx++) {
      const ci = cy * this.cw + cx, faces = this.cellFaces[ci];
      if (!faces) continue;
      let diff = false, isMat = true;
      for (let yy = 0; yy < T; yy++) {
        const gy = cy * T + yy, ly = gy - y0;
        for (let xx = 0; xx < T; xx++) {
          const gx = cx * T + xx, gi = (gy * W + gx) * 4, li = (ly * w + (gx - x0)) * 4, ti = (yy * T + xx) * 4;
          for (let c = 0; c < 4; c++) {
            const v = cur[li + c];
            tile[ti + c] = v;
            if (v !== base[gi + c]) diff = true;
            if (v !== mi[gi + c]) isMat = false;
          }
        }
      }
      if (!diff) continue;
      changed++;
      const m0 = faces[0].m, k0 = FACES[faces[0].dir].kind;
      for (const f of faces) {
        if (isMat && f.m === m0 && FACES[f.dir].kind === k0) paint.remove(f.id);
        else paint.setTile(f.id, tile);
      }
      // Basis aktualisieren
      for (let yy = 0; yy < T; yy++) {
        const gy = cy * T + yy;
        base.set(tile.subarray(yy * T * 4, (yy + 1) * T * 4), (gy * W + cx * T) * 4);
      }
    }
    return changed;
  }

  /** Map-Pixel -> Info (Teil, Fläche, Voxel) */
  info(px, py) {
    const T = this.T, cx = Math.floor(px / T), cy = Math.floor(py / T);
    if (cx < 0 || cy < 0 || cx >= this.cw || cy >= this.ch) return null;
    const i = cy * this.cw + cx, l = this.cellFaces[i];
    if (!l) return null;
    return { chart: this.cellChart[i], faces: l, face: l[0] };
  }

  /** Fläche + Pixel (aus dem 3D-Treffer) -> Map-Pixel */
  locate(faceId, px, py) {
    const i = this.faceCell.get(faceId);
    if (i === undefined) return null;
    return [(i % this.cw) * this.T + px, Math.floor(i / this.cw) * this.T + py];
  }

  chartAt(px, py) { const r = this.info(px, py); return r ? r.chart : -1; }

  /** Pixel liegt auf einer Modellfläche? */
  inside(px, py) {
    const T = this.T, cx = Math.floor(px / T), cy = Math.floor(py / T);
    return cx >= 0 && cy >= 0 && cx < this.cw && cy < this.ch && !!this.cellFaces[cy * this.cw + cx];
  }

  /** Pixel aus der reinen Materialtextur (für den Radierer) */
  matPixel(px, py) {
    const i = (py * this.canvas.width + px) * 4, d = this.matImg.data;
    return [d[i], d[i + 1], d[i + 2], d[i + 3]];
  }

  /** Bild (z. B. aus Aseprite) in die Map laden */
  loadImage(img) {
    const ctx = this.ctx;
    ctx.save();
    ctx.imageSmoothingEnabled = false;
    // nur Flächen-Zellen übernehmen
    const tmp = makeCanvas(this.canvas.width, this.canvas.height), tc = tmp.getContext('2d', { willReadFrequently: true });
    tc.imageSmoothingEnabled = false;
    tc.drawImage(img, 0, 0, this.canvas.width, this.canvas.height);
    const src = tc.getImageData(0, 0, tmp.width, tmp.height), dst = ctx.getImageData(0, 0, tmp.width, tmp.height);
    for (let y = 0; y < tmp.height; y++) for (let x = 0; x < tmp.width; x++) {
      if (!this.inside(x, y)) continue;
      const i = (y * tmp.width + x) * 4;
      for (let c = 0; c < 4; c++) dst.data[i + c] = src.data[i + c];
    }
    ctx.putImageData(dst, 0, 0);
    ctx.restore();
    return this.writeBack();
  }
}
