// Alle Export-/Importformate
import * as THREE from 'three';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { STLExporter } from 'three/addons/exporters/STLExporter.js';
import { PLYExporter } from 'three/addons/exporters/PLYExporter.js';
import { USDZExporter } from 'three/addons/exporters/USDZExporter.js';
import { buildGeometry } from './mesher.js';
import { key, unkey } from './model.js';
import { FACE, makeCanvas, rgbToHex } from './materials.js';
import { canvasToBytes } from './platform.js';
import { exportRigGLB } from './rig-export.js';

// ---------- Hilfen ----------
function exportCenter(model, opts) {
  const b = model.bounds();
  if (!b || !opts.center) return [0, 0, 0];
  return [(b.min[0] + b.max[0] + 1) / 2, b.min[1], (b.min[2] + b.max[2] + 1) / 2];
}

function transparentSet(lib) {
  const s = new Set();
  lib.list.forEach((m, i) => { if (m.opacity < 1) s.add(i); });
  return s;
}

/** Geometrie fürs Exportieren: zentriert, skaliert, optional Z-oben */
export function exportGeometry(model, lib, opts, extra = {}) {
  const paintBase = lib.list.length * 3;
  const geo = buildGeometry(model.voxels, {
    ao: opts.bakeAO, aoStrength: 0.8, center: exportCenter(model, opts), transparent: transparentSet(lib),
    paint: opts.paint?.count ? opts.paint : null, paintBase, ...extra,
  });
  geo.userData.paintBase = paintBase;
  if (opts.scale !== 1) geo.scale(opts.scale, opts.scale, opts.scale);
  if (opts.zUp) geo.rotateX(Math.PI / 2);
  return geo;
}

/** Alle verwendeten Texturen in ein Atlasbild packen und UVs umrechnen */
export function buildAtlas(lib, geo, paint) {
  const used = new Map(); // canvas -> tileIndex
  const tiles = [];
  const pb = geo.userData.paintBase ?? Infinity;
  const painted = paint && geo.userData.vRanges.some((r) => r.group >= pb);
  for (const r of geo.userData.vRanges) {
    if (r.group >= pb) continue;
    const m = Math.floor(r.group / 3), f = r.group % 3;
    const c = lib.canvasFor(m, f);
    if (!used.has(c)) { used.set(c, tiles.length); tiles.push(c); }
  }
  const T = Math.max(1, ...tiles.map((c) => c.width));
  const cols = Math.max(1, Math.ceil(Math.sqrt(tiles.length)));
  const rows = Math.max(1, Math.ceil(tiles.length / cols));
  // Bemalte Flächen: Mal-Atlas unter die Material-Kacheln hängen
  const matH = rows * T, PW = painted ? paint.canvas.width : 0;
  const W = Math.max(cols * T, PW), H = matH + PW;
  const atlas = makeCanvas(W, H);
  const ctx = atlas.getContext('2d');
  ctx.imageSmoothingEnabled = false;
  tiles.forEach((c, i) => ctx.drawImage(c, (i % cols) * T, Math.floor(i / cols) * T, T, T));
  if (painted) ctx.drawImage(paint.canvas, 0, matH);

  const uv = geo.getAttribute('uv');
  const eps = 0.02;
  for (const r of geo.userData.vRanges) {
    if (r.group >= pb) {
      for (let v = r.start; v < r.start + r.count; v++) {
        const px = uv.getX(v) * PW, py = matH + (1 - uv.getY(v)) * PW;
        uv.setXY(v, px / W, 1 - py / H);
      }
      continue;
    }
    const m = Math.floor(r.group / 3), f = r.group % 3;
    const ti = used.get(lib.canvasFor(m, f));
    const cx = ti % cols, cy = Math.floor(ti / cols);
    for (let v = r.start; v < r.start + r.count; v++) {
      const u0 = uv.getX(v), v0 = uv.getY(v);
      const px = cx * T + eps + u0 * (T - 2 * eps);
      const py = cy * T + eps + (1 - v0) * (T - 2 * eps);
      uv.setXY(v, px / W, 1 - py / H);
    }
  }
  uv.needsUpdate = true;
  return { atlas, cols, rows, T };
}

function atlasMaterial(atlas, vertexColors) {
  const tex = new THREE.CanvasTexture(atlas);
  tex.magFilter = tex.minFilter = THREE.NearestFilter;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.generateMipmaps = false;
  return new THREE.MeshStandardMaterial({ map: tex, vertexColors, roughness: 0.85, name: 'voxel_atlas' });
}

// Farbe-pro-Vertex (für Formate ohne Texturen)
function vertexColorGeometry(model, lib, opts) {
  return exportGeometry(model, lib, opts, { faceColor: (m, kind) => lib.average(m, kind) });
}

const slug = (s) => (s || 'modell').toLowerCase().replace(/[^a-z0-9äöüß_-]+/gi, '_');

// ---------- Exporter-Tabelle ----------
export const EXPORTERS = [
  { id: 'glb', group: '3D-Modelle', name: 'glTF Binary (.glb)', desc: 'Standard für Game-Engines (Unity, Godot, Unreal), Blender, Web. Texturen & Materialien eingebettet.', ext: 'glb' },
  { id: 'rigglb', group: '3D-Modelle', name: 'GLB mit Skelett und Animation', desc: 'Figur mit Knochen aus dem Rig-Werkzeug (Taste K). Posen der Zeitleiste werden zur Animation. Für Godot, Unity, Unreal, Blender.', ext: 'glb' },
  { id: 'gltf', group: '3D-Modelle', name: 'glTF (.gltf)', desc: 'Wie GLB, als lesbares JSON mit eingebetteten Daten.', ext: 'gltf' },
  { id: 'obj', group: '3D-Modelle', name: 'Wavefront OBJ + MTL + PNG', desc: 'Universell: Blender, Blockbench, Maya, 3ds Max, Cinema 4D. Textur-Atlas als PNG.', ext: 'obj' },
  { id: 'usdz', group: '3D-Modelle', name: 'USDZ (.usdz)', desc: 'Apple AR Quick Look, Reality Composer, Pixar USD.', ext: 'usdz' },
  { id: 'ply', group: '3D-Modelle', name: 'PLY mit Vertexfarben', desc: 'MeshLab, CloudCompare, Blender – Farben pro Ecke.', ext: 'ply' },
  { id: 'stl', group: '3D-Druck', name: 'STL (binär)', desc: 'Für 3D-Druck-Slicer (Cura, PrusaSlicer, Bambu Studio).', ext: 'stl' },
  { id: 'vox', group: 'Voxel', name: 'MagicaVoxel (.vox)', desc: 'MagicaVoxel, Qubicle, Goxel, Avoyd, Teardown. Max. 256³.', ext: 'vox' },
  { id: 'schem', group: 'Voxel', name: 'Minecraft Schematic (.schem)', desc: 'WorldEdit / FAWE / Litematica (Sponge v2). Farben → Beton/Wolle.', ext: 'schem' },
  { id: 'mcfunction', group: 'Voxel', name: 'Minecraft Funktion (.mcfunction)', desc: 'Datapack: /function setzt das Modell relativ zur Position.', ext: 'mcfunction' },
  { id: 'json', group: 'Daten', name: 'Voxel-Liste (.json)', desc: 'x/y/z/Farbe – für eigene Engines & Skripte.', ext: 'json' },
  { id: 'csv', group: 'Daten', name: 'Voxel-Liste (.csv)', desc: 'Tabellenformat x;y;z;Material;Farbe.', ext: 'csv' },
  { id: 'atlas', group: 'Bilder', name: 'Textur-Atlas (.png)', desc: 'Alle Texturen in einem Bild (+ JSON mit Kachelpositionen).', ext: 'png' },
  { id: 'stack', group: 'Bilder', name: 'Sprite-Stack (.png)', desc: 'Jede Höhenebene als Bild nebeneinander – für Sprite-Stacking-Spiele.', ext: 'png' },
  { id: 'textures', group: 'Bilder', name: 'Alle Texturen einzeln (.png)', desc: 'Jede Material-Textur als eigene PNG.', ext: 'png' },
];

export async function runExport(id, ctx, opts) {
  const { model, materials: lib, paint } = ctx;
  const name = slug(ctx.projectName);
  opts = { ...opts, paint };
  switch (id) {
    case 'glb': case 'gltf': {
      const geo = exportGeometry(model, lib, opts);
      const cache = new Map();
      const mats = lib.threeArray().concat(paint ? paint.materials(lib) : []).map((m) => {
        if (!cache.has(m)) { const c = m.clone(); c.vertexColors = opts.bakeAO; cache.set(m, c); }
        return cache.get(m);
      });
      lib.list.forEach((m, i) => [0, 1, 2].forEach((f) => (mats[i * 3 + f].name = m.uniform ? m.name : `${m.name}_${['oben', 'seite', 'unten'][f]}`)));
      const mesh = new THREE.Mesh(geo, mats);
      mesh.name = ctx.projectName || 'VoxelModell';
      const scene = new THREE.Scene(); scene.add(mesh);
      const res = await new GLTFExporter().parseAsync(scene, { binary: id === 'glb', onlyVisible: true, maxTextureSize: 4096 });
      return [{ name: `{name}.${id}`, data: id === 'glb' ? new Uint8Array(res) : JSON.stringify(res, null, 1) }];
    }
    case 'rigglb': return [{ name: '{name}.glb', data: await exportRigGLB(ctx, opts) }];
    case 'obj': {
      const geo = exportGeometry(model, lib, opts);
      const { atlas } = buildAtlas(lib, geo, paint);
      const obj = writeOBJ(geo, opts.bakeAO);
      const mtl = `# VoxelForge\nnewmtl voxel_atlas\nKa 1 1 1\nKd 1 1 1\nKs 0 0 0\nNs 10\nd 1\nillum 1\nmap_Kd {name}.png\n`;
      return [
        { name: '{name}.obj', data: obj, fixName: true },
        { name: '{name}.mtl', data: mtl, fixName: true },
        { name: '{name}.png', data: await canvasToBytes(atlas) },
      ];
    }
    case 'usdz': {
      const geo = exportGeometry(model, lib, opts);
      const { atlas } = buildAtlas(lib, geo, paint);
      geo.clearGroups();
      const mesh = new THREE.Mesh(geo, atlasMaterial(atlas, false));
      const scene = new THREE.Scene(); scene.add(mesh);
      const data = await new USDZExporter().parseAsync(scene);
      return [{ name: '{name}.usdz', data }];
    }
    case 'ply': {
      const geo = vertexColorGeometry(model, lib, { ...opts, paint: null });
      geo.clearGroups();
      const mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial());
      const data = await new Promise((res) => new PLYExporter().parse(mesh, res, { binary: true, littleEndian: true, excludeAttributes: ['uv'] }));
      return [{ name: '{name}.ply', data: new Uint8Array(data) }];
    }
    case 'stl': {
      const geo = exportGeometry(model, lib, { ...opts, bakeAO: false, paint: null });
      geo.clearGroups();
      const mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial());
      const dv = new STLExporter().parse(mesh, { binary: true });
      return [{ name: '{name}.stl', data: new Uint8Array(dv.buffer) }];
    }
    case 'vox': return [{ name: '{name}.vox', data: writeVOX(model, lib) }];
    case 'schem': return [{ name: '{name}.schem', data: await writeSchem(model, lib) }];
    case 'mcfunction': return [{ name: '{name}.mcfunction', data: writeMcFunction(model, lib) }];
    case 'json': {
      const b = model.bounds();
      const out = {
        generator: 'VoxelForge', size: model.size, bounds: b,
        materials: lib.list.map((m, i) => ({ index: i, name: m.name, color: rgbToHex(...lib.average(i)) })),
        voxels: [...model.entries()],
      };
      return [{ name: '{name}.json', data: JSON.stringify(out) }];
    }
    case 'csv': {
      let s = 'x;y;z;material;name;color\n';
      for (const [x, y, z, m] of model.entries()) s += `${x};${y};${z};${m};${lib.list[m]?.name};${rgbToHex(...lib.average(m))}\n`;
      return [{ name: '{name}.csv', data: s }];
    }
    case 'atlas': {
      const geo = exportGeometry(model, lib, opts);
      // Atlas aller Materialien (nicht nur verwendete)
      const all = new THREE.BufferGeometry();
      all.userData.vRanges = lib.list.flatMap((_, i) => [0, 1, 2].map((f) => ({ group: i * 3 + f, start: 0, count: 0 })));
      all.setAttribute('uv', new THREE.Float32BufferAttribute([], 2));
      const { atlas, cols, T } = buildAtlas(lib, all);
      geo.dispose();
      const tiles = [];
      const seen = new Map();
      lib.list.forEach((m, i) => [0, 1, 2].forEach((f) => {
        const c = lib.canvasFor(i, f);
        if (!seen.has(c)) seen.set(c, seen.size);
        const ti = seen.get(c);
        tiles.push({ material: m.name, face: ['top', 'side', 'bottom'][f], x: (ti % cols) * T, y: Math.floor(ti / cols) * T, w: T, h: T });
      }));
      return [
        { name: '{name}_atlas.png', data: await canvasToBytes(atlas) },
        { name: '{name}_atlas.json', data: JSON.stringify({ width: atlas.width, height: atlas.height, tiles }, null, 2) },
      ];
    }
    case 'stack': return [{ name: '{name}_stack.png', data: await canvasToBytes(spriteStack(model, lib, opts.stackScale || 1)) }];
    case 'textures': {
      const files = [];
      for (let i = 0; i < lib.list.length; i++) {
        const m = lib.list[i];
        const faces = m.uniform ? [FACE.SIDE] : [0, 1, 2];
        for (const f of faces) files.push({ name: `{name}_${slug(m.name)}${m.uniform ? '' : '_' + ['oben', 'seite', 'unten'][f]}.png`, data: await canvasToBytes(lib.canvasFor(i, f)) });
      }
      return files;
    }
  }
  throw new Error('Unbekanntes Format: ' + id);
}

// ---------- OBJ ----------
function writeOBJ(geo, withColors) {
  const p = geo.getAttribute('position'), n = geo.getAttribute('normal'), uv = geo.getAttribute('uv'), c = geo.getAttribute('color'), idx = geo.getIndex();
  const L = ['# VoxelForge OBJ', 'mtllib {name}.mtl', 'o VoxelModell'];
  const f = (v) => +v.toFixed(5);
  for (let i = 0; i < p.count; i++) {
    let line = `v ${f(p.getX(i))} ${f(p.getY(i))} ${f(p.getZ(i))}`;
    if (withColors) line += ` ${f(c.getX(i))} ${f(c.getY(i))} ${f(c.getZ(i))}`;
    L.push(line);
  }
  for (let i = 0; i < uv.count; i++) L.push(`vt ${f(uv.getX(i))} ${f(uv.getY(i))}`);
  for (let i = 0; i < n.count; i++) L.push(`vn ${n.getX(i)} ${n.getY(i)} ${n.getZ(i)}`);
  L.push('usemtl voxel_atlas', 's off');
  for (let i = 0; i < idx.count; i += 3) {
    const a = idx.getX(i) + 1, b = idx.getX(i + 1) + 1, d = idx.getX(i + 2) + 1;
    L.push(`f ${a}/${a}/${a} ${b}/${b}/${b} ${d}/${d}/${d}`);
  }
  return L.join('\n') + '\n';
}

// ---------- MagicaVoxel .vox ----------
export function writeVOX(model, lib) {
  const b = model.bounds() || { min: [0, 0, 0], max: [0, 0, 0] };
  const sx = Math.min(256, b.max[0] - b.min[0] + 1), sy = Math.min(256, b.max[2] - b.min[2] + 1), sz = Math.min(256, b.max[1] - b.min[1] + 1);
  const vox = [];
  for (const [x, y, z, m] of model.entries()) {
    const vx = x - b.min[0], vy = z - b.min[2], vz = y - b.min[1];
    if (vx < 256 && vy < 256 && vz < 256) vox.push([vx, sy - 1 - vy, vz, Math.min(255, m + 1)]);
  }
  const chunk = (id, content, children = new Uint8Array()) => {
    const out = new Uint8Array(12 + content.length + children.length);
    const dv = new DataView(out.buffer);
    for (let i = 0; i < 4; i++) out[i] = id.charCodeAt(i);
    dv.setUint32(4, content.length, true); dv.setUint32(8, children.length, true);
    out.set(content, 12); out.set(children, 12 + content.length);
    return out;
  };
  const size = new Uint8Array(12); const sdv = new DataView(size.buffer);
  sdv.setUint32(0, sx, true); sdv.setUint32(4, sy, true); sdv.setUint32(8, sz, true);
  const xyzi = new Uint8Array(4 + vox.length * 4);
  new DataView(xyzi.buffer).setUint32(0, vox.length, true);
  vox.forEach((v, i) => xyzi.set(v, 4 + i * 4));
  const rgba = new Uint8Array(1024);
  for (let i = 0; i < 255; i++) {
    const c = i < lib.list.length ? lib.average(i) : [128, 128, 128];
    rgba.set([c[0], c[1], c[2], 255], i * 4);
  }
  const children = [chunk('SIZE', size), chunk('XYZI', xyzi), chunk('RGBA', rgba)];
  const total = children.reduce((a, c) => a + c.length, 0);
  const all = new Uint8Array(total); let o = 0; for (const c of children) { all.set(c, o); o += c.length; }
  const main = chunk('MAIN', new Uint8Array(), all);
  const out = new Uint8Array(8 + main.length);
  out.set([86, 79, 88, 32]); new DataView(out.buffer).setUint32(4, 150, true);
  out.set(main, 8);
  return out;
}

export function readVOX(bytes) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const id = (o) => String.fromCharCode(bytes[o], bytes[o + 1], bytes[o + 2], bytes[o + 3]);
  if (id(0) !== 'VOX ') throw new Error('Keine .vox-Datei');
  let o = 8;
  const models = []; let size = null; let palette = null;
  const walk = (start, end) => {
    let p = start;
    while (p < end) {
      const cid = id(p), n = dv.getUint32(p + 4, true), m = dv.getUint32(p + 8, true);
      const c = p + 12;
      if (cid === 'MAIN') walk(c + n, c + n + m);
      else if (cid === 'SIZE') size = [dv.getUint32(c, true), dv.getUint32(c + 4, true), dv.getUint32(c + 8, true)];
      else if (cid === 'XYZI') {
        const cnt = dv.getUint32(c, true); const vox = [];
        for (let i = 0; i < cnt; i++) vox.push([bytes[c + 4 + i * 4], bytes[c + 5 + i * 4], bytes[c + 6 + i * 4], bytes[c + 7 + i * 4]]);
        models.push({ size, vox });
      } else if (cid === 'RGBA') {
        palette = [];
        for (let i = 0; i < 256; i++) palette.push([bytes[c + i * 4], bytes[c + i * 4 + 1], bytes[c + i * 4 + 2]]);
      }
      p = c + n + m;
    }
  };
  walk(o, bytes.length);
  if (!palette) palette = Array.from({ length: 256 }, (_, i) => [(i * 37) % 256, (i * 91) % 256, (i * 173) % 256]);
  return { models, palette };
}

// ---------- Minecraft ----------
const MC_COLORS = {
  white: [207, 213, 214], orange: [224, 97, 1], magenta: [169, 48, 159], light_blue: [36, 137, 199],
  yellow: [241, 175, 21], lime: [94, 169, 24], pink: [214, 101, 143], gray: [55, 58, 62],
  light_gray: [125, 125, 115], cyan: [21, 119, 136], purple: [100, 32, 156], blue: [45, 47, 143],
  brown: [96, 60, 32], green: [73, 91, 36], red: [142, 33, 33], black: [8, 10, 15],
};
function mcBlock(rgb, mode = 'concrete') {
  let best = 'white', bd = Infinity;
  for (const [n, c] of Object.entries(MC_COLORS)) {
    const d = (c[0] - rgb[0]) ** 2 + (c[1] - rgb[1]) ** 2 + (c[2] - rgb[2]) ** 2;
    if (d < bd) { bd = d; best = n; }
  }
  return `minecraft:${best}_${mode}`;
}

function writeMcFunction(model, lib) {
  const b = model.bounds(); if (!b) return '';
  const L = ['# VoxelForge – Modell relativ zur Ausführungsposition'];
  for (const [x, y, z, m] of model.entries()) L.push(`setblock ~${x - b.min[0]} ~${y - b.min[1]} ~${z - b.min[2]} ${mcBlock(lib.average(m))}`);
  return L.join('\n') + '\n';
}

// Minimaler NBT-Schreiber
class NBT {
  constructor() { this.b = []; }
  u8(v) { this.b.push(v & 255); }
  i16(v) { this.u8(v >> 8); this.u8(v); }
  i32(v) { this.u8(v >> 24); this.u8(v >> 16); this.u8(v >> 8); this.u8(v); }
  str(s) { const e = new TextEncoder().encode(s); this.i16(e.length); e.forEach((x) => this.u8(x)); }
  tag(type, name) { this.u8(type); this.str(name); }
}

async function writeSchem(model, lib) {
  const b = model.bounds() || { min: [0, 0, 0], max: [0, 0, 0] };
  const W = b.max[0] - b.min[0] + 1, H = b.max[1] - b.min[1] + 1, Lz = b.max[2] - b.min[2] + 1;
  const palette = new Map([['minecraft:air', 0]]);
  const ids = new Array(W * H * Lz).fill(0);
  for (const [x, y, z, m] of model.entries()) {
    const name = mcBlock(lib.average(m));
    if (!palette.has(name)) palette.set(name, palette.size);
    ids[((y - b.min[1]) * Lz + (z - b.min[2])) * W + (x - b.min[0])] = palette.get(name);
  }
  const data = [];
  for (let v of ids) { while (v & ~0x7f) { data.push((v & 0x7f) | 0x80); v >>>= 7; } data.push(v); }
  const n = new NBT();
  n.tag(10, 'Schematic');
  n.tag(3, 'Version'); n.i32(2);
  n.tag(3, 'DataVersion'); n.i32(3465);
  n.tag(2, 'Width'); n.i16(W);
  n.tag(2, 'Height'); n.i16(H);
  n.tag(2, 'Length'); n.i16(Lz);
  n.tag(3, 'PaletteMax'); n.i32(palette.size);
  n.tag(10, 'Palette');
  for (const [k, v] of palette) { n.tag(3, k); n.i32(v); }
  n.u8(0);
  n.tag(7, 'BlockData'); n.i32(data.length); data.forEach((x) => n.u8(x));
  n.tag(11, 'Offset'); n.i32(3); n.i32(0); n.i32(0); n.i32(0);
  n.u8(0);
  const raw = new Uint8Array(n.b);
  const cs = new Blob([raw]).stream().pipeThrough(new CompressionStream('gzip'));
  return new Uint8Array(await new Response(cs).arrayBuffer());
}

// ---------- Sprite-Stack ----------
function spriteStack(model, lib, scale) {
  const b = model.bounds() || { min: [0, 0, 0], max: [0, 0, 0] };
  const W = b.max[0] - b.min[0] + 1, D = b.max[2] - b.min[2] + 1, H = b.max[1] - b.min[1] + 1;
  const c = makeCanvas(W * H * scale, D * scale);
  const ctx = c.getContext('2d');
  for (const [x, y, z, m] of model.entries()) {
    ctx.fillStyle = rgbToHex(...lib.average(m, FACE.TOP));
    ctx.fillRect(((y - b.min[1]) * W + (x - b.min[0])) * scale, (z - b.min[2]) * scale, scale, scale);
  }
  return c;
}

// ---------- Importe ----------
export function imageToVoxels(img, { depth = 1, maxColors = 48, alphaCut = 20 } = {}) {
  const c = makeCanvas(img.width, img.height);
  const ctx = c.getContext('2d');
  ctx.drawImage(img, 0, 0);
  const d = ctx.getImageData(0, 0, img.width, img.height).data;
  const colors = new Map();
  const pixels = [];
  for (let y = 0; y < img.height; y++) for (let x = 0; x < img.width; x++) {
    const i = (y * img.width + x) * 4;
    if (d[i + 3] < alphaCut) continue;
    // auf 5 Bit/Kanal quantisieren, um Materialien zu begrenzen
    const q = [d[i] >> 3 << 3, d[i + 1] >> 3 << 3, d[i + 2] >> 3 << 3];
    const h = rgbToHex(...q);
    colors.set(h, (colors.get(h) || 0) + 1);
    pixels.push([x, img.height - 1 - y, h]);
  }
  const top = [...colors.entries()].sort((a, b) => b[1] - a[1]).slice(0, maxColors).map((e) => e[0]);
  const nearest = (h) => {
    if (top.includes(h)) return h;
    const r = parseInt(h.slice(1), 16);
    let best = top[0], bd = Infinity;
    for (const t of top) { const s = parseInt(t.slice(1), 16); const dd = (((r >> 16) - (s >> 16)) ** 2) + ((((r >> 8) & 255) - ((s >> 8) & 255)) ** 2) + (((r & 255) - (s & 255)) ** 2); if (dd < bd) { bd = dd; best = t; } }
    return best;
  };
  return { palette: top, voxels: pixels.map(([x, y, h]) => [x, y, nearest(h)]), width: img.width, height: img.height, depth };
}

export { key, unkey };
