// Textur-Generator: rechnet aus dem Modell eine fertige Grundtextur für alle sichtbaren Flächen.
// Grundfarbe/-textur je Material + Umgebungsverdeckung (AO) + Kanten + Rauschen + optional Licht.
// Ergebnis landet als Flächen-Bemalung (FacePaint) – sichtbar im 3D-Modell, in der Textur-Map und in allen Exporten.
import { key } from './model.js';
import { FACES } from './mesher.js';
import { exposedFaces } from './uvmap.js';
import { makeCanvas } from './materials.js';

export const TEXGEN_DEFAULTS = {
  keep: false, // vorhandene Bemalung als Grundlage behalten
  ao: 0.45, // Abdunkeln in Ecken und Kehlen
  edges: 0.35, // Kanten aufhellen (> 0) – mit outline dunkel
  outline: false, // Außenkanten als dunkle Linie (Cartoon/Pixel-Look)
  noise: 0.08, // Pixel-Rauschen
  blockVar: 0.05, // Helligkeits-Unterschied je Block
  light: 0, // Licht von oben einbacken (für unbeleuchtete Spiele)
  gradient: 0, // nach unten dunkler (über die Modellhöhe)
  seed: 1,
};

// deterministisches Rauschen
const hash = (a, b, c, d) => {
  let h = (a * 374761393 + b * 668265263 + c * 2147483647 + d * 1274126177) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
};

/**
 * @returns {{faces: number, changed: number, skipped: number, undo: Map, redo: Map}}
 */
export function generateTexture(app, o = {}) {
  o = { ...TEXGEN_DEFAULTS, ...o };
  const vox = app.model.voxels, lib = app.materials, paint = app.paint, T = paint.res;
  const transparent = new Set(); lib.list.forEach((m, i) => { if (m.opacity < 1) transparent.add(i); });
  const faces = exposedFaces(vox, transparent);
  const solid = (x, y, z) => { const m = vox.get(key(x, y, z)); return m !== undefined && !transparent.has(m); };
  const b = app.model.bounds();
  const yMin = b ? b.min[1] : 0, yMax = b ? b.max[1] + 1 : 1;

  // Materialtexturen einmal je Material/Flächenart auf T×T bringen
  const baseCache = new Map();
  const baseFor = (m, kind) => {
    const k = m + '|' + kind;
    if (baseCache.has(k)) return baseCache.get(k);
    const c = makeCanvas(T, T), g = c.getContext('2d', { willReadFrequently: true });
    g.imageSmoothingEnabled = false;
    const src = lib.canvasFor(m, kind);
    if (src) g.drawImage(src, 0, 0, src.width, src.height, 0, 0, T, T);
    const d = g.getImageData(0, 0, T, T).data;
    baseCache.set(k, d);
    return d;
  };

  const LIGHT = [0.86, 0.8, 1.0, 0.62, 0.92, 0.74]; // je Richtung: rechts, links, oben, unten, vorne, hinten
  const undo = new Map(), redo = new Map();
  let changed = 0, skipped = 0;
  const tile = new Uint8ClampedArray(T * T * 4);
  const R = Math.max(1, Math.round(T / 8)); // Kantenbreite in Pixeln

  // Paint-Ereignisse bündeln (sonst baut die Ansicht für jede Fläche neu)
  const emit = paint.emit;
  paint.emit = () => {};
  try {
    for (const f of faces) {
      const F = FACES[f.dir], n = F.n, u = F.u, v = F.v;
      const p = [f.x, f.y, f.z];
      const at = (a, bb, c) => solid(p[0] + a[0] * c[0] + bb[0] * c[1] + n[0] * c[2], p[1] + a[1] * c[0] + bb[1] * c[1] + n[1] * c[2], p[2] + a[2] * c[0] + bb[2] * c[1] + n[2] * c[2]);
      // Nachbarn vor der Fläche (Kehlen → AO) und in der Ebene (Außenkanten)
      const occ = { pu: at(u, v, [1, 0, 1]), mu: at(u, v, [-1, 0, 1]), pv: at(u, v, [0, 1, 1]), mv: at(u, v, [0, -1, 1]) };
      const occC = { pp: at(u, v, [1, 1, 1]), pm: at(u, v, [1, -1, 1]), mp: at(u, v, [-1, 1, 1]), mm: at(u, v, [-1, -1, 1]) };
      // Außenkante: Nachbar in der Ebene fehlt und davor ist auch nichts
      const edge = { pu: !at(u, v, [1, 0, 0]) && !occ.pu, mu: !at(u, v, [-1, 0, 0]) && !occ.mu, pv: !at(u, v, [0, 1, 0]) && !occ.pv, mv: !at(u, v, [0, -1, 0]) && !occ.mv };

      const old = paint.get(f.id);
      const src = o.keep && old ? old.data : baseFor(f.m, F.kind);
      const bv = 1 + (hash(f.x, f.y, f.z, o.seed) - 0.5) * 2 * o.blockVar;
      for (let py = 0; py < T; py++) {
        const w = 1 - (py + 0.5) / T; // 0 unten … 1 oben (entlang v)
        for (let px = 0; px < T; px++) {
          const s = (px + 0.5) / T; // 0 … 1 entlang u
          const i = (py * T + px) * 4;
          let k = bv;
          // AO: weiche Abdunklung an Kehlen (Nachbar davor) und Ecken
          if (o.ao > 0) {
            let a = 0;
            const g = (d) => Math.max(0, 1 - d / 0.5) ** 1.6;
            if (occ.pu) a = Math.max(a, g(1 - s));
            if (occ.mu) a = Math.max(a, g(s));
            if (occ.pv) a = Math.max(a, g(1 - w));
            if (occ.mv) a = Math.max(a, g(w));
            const cg = (du, dv) => Math.max(0, 1 - Math.hypot(du, dv) / 0.55) ** 1.6;
            if (occC.pp && !occ.pu && !occ.pv) a = Math.max(a, cg(1 - s, 1 - w));
            if (occC.pm && !occ.pu && !occ.mv) a = Math.max(a, cg(1 - s, w));
            if (occC.mp && !occ.mu && !occ.pv) a = Math.max(a, cg(s, 1 - w));
            if (occC.mm && !occ.mu && !occ.mv) a = Math.max(a, cg(s, w));
            k *= 1 - o.ao * 0.75 * a;
          }
          // Außenkanten: heller Rand oder dunkle Umrisslinie
          const onEdge = (edge.pu && px >= T - R) || (edge.mu && px < R) || (edge.pv && py < R) || (edge.mv && py >= T - R);
          if (onEdge) k *= o.outline ? 0.35 : 1 + o.edges * 0.6;
          if (o.light > 0) k *= 1 - o.light * (1 - LIGHT[f.dir]);
          if (o.gradient > 0) { const h = (f.y + (F.v[1] ? w : 0.5) - yMin) / Math.max(1, yMax - yMin); k *= 1 - o.gradient * 0.5 * (1 - h); }
          if (o.noise > 0) k *= 1 + (hash(f.x * 31 + px, f.y * 17 + py, f.z * 13 + f.dir, o.seed + 7) - 0.5) * 2 * o.noise;
          tile[i] = Math.min(255, src[i] * k);
          tile[i + 1] = Math.min(255, src[i + 1] * k);
          tile[i + 2] = Math.min(255, src[i + 2] * k);
          tile[i + 3] = src[i + 3] || 255;
        }
      }
      undo.set(f.id, old ? new Uint8ClampedArray(old.data) : null);
      paint.setTile(f.id, tile);
      if (!paint.get(f.id)) { skipped++; continue; }
      redo.set(f.id, new Uint8ClampedArray(tile));
      changed++;
    }
  } finally {
    paint.emit = emit;
    paint.emit('layout');
  }
  return { faces: faces.length, changed, skipped, undo, redo };
}

/** Tiles setzen/entfernen (für Rückgängig/Wiederholen) */
export function applyTiles(paint, tiles) {
  const emit = paint.emit;
  paint.emit = () => {};
  try { for (const [id, d] of tiles) { if (d) paint.setTile(id, d); else paint.remove(id); } } finally { paint.emit = emit; paint.emit('layout'); }
}

/**
 * Vorlage zum Malen in Aseprite/Photoshop: die Map mit Hilfslinien
 * (Blockraster fein, Teile-Umrisse kräftig, leere Bereiche schachbrett-grau).
 */
export function guideOverlay(map, { grid = true, outlines = true, checker = true } = {}) {
  const T = map.T, W = map.canvas.width, H = map.canvas.height;
  const c = makeCanvas(W, H), g = c.getContext('2d');
  g.imageSmoothingEnabled = false;
  if (checker) {
    for (let cy = 0; cy < map.ch; cy++) for (let cx = 0; cx < map.cw; cx++) {
      if (map.cellFaces[cy * map.cw + cx]) continue;
      g.fillStyle = (cx + cy) % 2 ? '#2a2d34' : '#33363e';
      g.fillRect(cx * T, cy * T, T, T);
    }
  }
  g.drawImage(map.canvas, 0, 0);
  const chart = (cx, cy) => (cx < 0 || cy < 0 || cx >= map.cw || cy >= map.ch ? -1 : map.cellChart[cy * map.cw + cx]);
  for (let cy = 0; cy < map.ch; cy++) for (let cx = 0; cx < map.cw; cx++) {
    const ci = chart(cx, cy);
    if (ci < 0) continue;
    const x = cx * T, y = cy * T;
    if (grid && T >= 4) {
      g.fillStyle = 'rgba(0,0,0,0.18)';
      g.fillRect(x, y, T, 1); g.fillRect(x, y, 1, T);
    }
    if (outlines) {
      g.fillStyle = 'rgba(255,200,40,0.95)';
      if (chart(cx, cy - 1) !== ci) g.fillRect(x, y, T, 1);
      if (chart(cx, cy + 1) !== ci) g.fillRect(x, y + T - 1, T, 1);
      if (chart(cx - 1, cy) !== ci) g.fillRect(x, y, 1, T);
      if (chart(cx + 1, cy) !== ci) g.fillRect(x + T - 1, y, 1, T);
    }
  }
  return c;
}

