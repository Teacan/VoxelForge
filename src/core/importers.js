// Import der gängigsten Voxel- und 3D-Formate.
// Jeder Leser liefert { voxels: [[x, y, z, r, g, b], ...], info } mit Y nach oben.
// 3D-Modelle (Meshes) liefern { mesh: THREE.Object3D } und werden danach voxelisiert.
import * as THREE from 'three';

export const IMPORT_FORMATS = [
  { ext: ['vox'], name: 'MagicaVoxel', desc: 'MagicaVoxel, Goxel, Avoyd, Teardown, FileToVox – inkl. mehrerer Objekte' },
  { ext: ['qb'], name: 'Qubicle Binary', desc: 'Qubicle, Voxel Builder, StarMade, Cube World-Tools' },
  { ext: ['qbt'], name: 'Qubicle Binary Tree', desc: 'Qubicle 3' },
  { ext: ['gox'], name: 'Goxel', desc: 'Goxel-Projekte (alle Ebenen)' },
  { ext: ['kv6'], name: 'Voxlap KV6', desc: 'Ace of Spades, Voxlap, SLAB6' },
  { ext: ['kvx'], name: 'Build Engine KVX', desc: 'Duke Nukem 3D, Shadow Warrior, EDuke32, Blood' },
  { ext: ['binvox'], name: 'binvox', desc: 'Forschung/ML-Voxelgitter (ohne Farben)' },
  { ext: ['schem'], name: 'Sponge Schematic', desc: 'WorldEdit / FAWE (v1–v3)' },
  { ext: ['schematic'], name: 'MCEdit Schematic', desc: 'Alte WorldEdit/MCEdit-Dateien' },
  { ext: ['litematic'], name: 'Litematica', desc: 'Litematica-Mod (alle Regionen)' },
  { ext: ['nbt'], name: 'Minecraft Struktur', desc: 'Strukturblock-Dateien (.nbt)' },
  { ext: ['bbmodel'], name: 'Blockbench', desc: 'Blockbench-Modelle inkl. Texturfarben' },
  { ext: ['json', 'csv'], name: 'Voxel-Liste', desc: 'JSON/CSV (z. B. aus VoxelForge exportiert)' },
  { ext: ['glb', 'gltf'], name: 'glTF / GLB', desc: '3D-Modell → Voxel (mit Texturfarben)', mesh: true },
  { ext: ['obj'], name: 'Wavefront OBJ', desc: '3D-Modell → Voxel (Material-/Vertexfarben)', mesh: true },
  { ext: ['fbx'], name: 'FBX', desc: '3D-Modell → Voxel', mesh: true },
  { ext: ['stl'], name: 'STL', desc: '3D-Druck-Modell → Voxel', mesh: true },
  { ext: ['ply'], name: 'PLY', desc: '3D-Modell → Voxel (mit Vertexfarben)', mesh: true },
  { ext: ['3mf'], name: '3MF', desc: '3D-Druck-Modell → Voxel', mesh: true },
  { ext: ['dae'], name: 'Collada', desc: '3D-Modell → Voxel', mesh: true },
];
export const IMPORT_EXTS = IMPORT_FORMATS.flatMap((f) => f.ext);
export const isMeshFormat = (ext) => !!IMPORT_FORMATS.find((f) => f.ext.includes(ext))?.mesh;

const NEUTRAL = [160, 160, 160];

// ---------- Hilfen ----------
const txt = (b) => new TextDecoder().decode(b);
const tag4 = (b, o) => String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]);

async function decompress(bytes, format) {
  const s = new Blob([bytes]).stream().pipeThrough(new DecompressionStream(format));
  return new Uint8Array(await new Response(s).arrayBuffer());
}
async function maybeGunzip(bytes) {
  return bytes[0] === 0x1f && bytes[1] === 0x8b ? decompress(bytes, 'gzip') : bytes;
}

async function decodePNG(bytes) {
  const bmp = await createImageBitmap(new Blob([bytes], { type: 'image/png' }), { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
  const c = document.createElement('canvas');
  c.width = bmp.width; c.height = bmp.height;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(bmp, 0, 0);
  return ctx.getImageData(0, 0, c.width, c.height);
}

// ---------- Einstieg ----------
export async function readVoxelFile(name, bytes) {
  const ext = name.toLowerCase().split('.').pop();
  switch (ext) {
    case 'vox': return readVOXScene(bytes);
    case 'qb': return readQB(bytes);
    case 'qbt': return readQBT(bytes);
    case 'gox': return readGOX(bytes);
    case 'kv6': return readKV6(bytes);
    case 'kvx': return readKVX(bytes);
    case 'binvox': return readBinvox(bytes);
    case 'schem': case 'schematic': case 'litematic': case 'nbt': return readMinecraft(bytes, ext);
    case 'bbmodel': return { mesh: await readBBModel(bytes), unitScale: true, info: 'Blockbench' };
    case 'json': return readJSONList(bytes);
    case 'csv': return readCSV(bytes);
    case 'glb': case 'gltf': case 'obj': case 'fbx': case 'stl': case 'ply': case '3mf': case 'dae':
      return { mesh: await loadMesh(ext, bytes), info: ext.toUpperCase() };
    default: throw new Error(`Format .${ext} wird nicht unterstützt`);
  }
}

// ================= MagicaVoxel (mit Szenengraph) =================
function readVOXScene(bytes) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (tag4(bytes, 0) !== 'VOX ') throw new Error('Keine .vox-Datei');
  const models = [], nodes = new Map();
  let size = null, palette = null;
  let p = 8;
  const rdStr = () => { const n = dv.getInt32(p, true); p += 4; const s = txt(bytes.subarray(p, p + n)); p += n; return s; };
  const rdDict = () => { const n = dv.getInt32(p, true); p += 4; const d = {}; for (let i = 0; i < n; i++) { const k = rdStr(); d[k] = rdStr(); } return d; };
  // MAIN überspringen, Kinder linear lesen
  if (tag4(bytes, 8) === 'MAIN') p = 8 + 12 + dv.getInt32(12, true);
  while (p < bytes.length - 12) {
    const id = tag4(bytes, p), n = dv.getInt32(p + 4, true), m = dv.getInt32(p + 8, true);
    const c = p + 12, end = c + n + m;
    p = c;
    if (id === 'SIZE') size = [dv.getInt32(c, true), dv.getInt32(c + 4, true), dv.getInt32(c + 8, true)];
    else if (id === 'XYZI') {
      const cnt = dv.getInt32(c, true), v = new Uint8Array(bytes.buffer, bytes.byteOffset + c + 4, cnt * 4);
      models.push({ size, v });
    } else if (id === 'RGBA') {
      palette = [];
      for (let i = 0; i < 256; i++) palette.push([bytes[c + i * 4], bytes[c + i * 4 + 1], bytes[c + i * 4 + 2]]);
    } else if (id === 'nTRN') {
      const nid = dv.getInt32(p, true); p += 4; const attr = rdDict();
      const child = dv.getInt32(p, true); p += 12; // child, reserved, layer
      const frames = dv.getInt32(p, true); p += 4;
      const f = frames > 0 ? rdDict() : {};
      nodes.set(nid, { type: 'T', child, t: (f._t || '0 0 0').split(' ').map(Number), r: f._r !== undefined ? +f._r : null, hidden: attr._hidden === '1' });
    } else if (id === 'nGRP') {
      const nid = dv.getInt32(p, true); p += 4; rdDict();
      const cnt = dv.getInt32(p, true); p += 4;
      const ch = []; for (let i = 0; i < cnt; i++) { ch.push(dv.getInt32(p, true)); p += 4; }
      nodes.set(nid, { type: 'G', ch });
    } else if (id === 'nSHP') {
      const nid = dv.getInt32(p, true); p += 4; rdDict();
      const cnt = dv.getInt32(p, true); p += 4;
      const ms = []; for (let i = 0; i < cnt; i++) { ms.push(dv.getInt32(p, true)); p += 4; rdDict(); }
      nodes.set(nid, { type: 'S', ms });
    }
    p = end;
  }
  if (!models.length) throw new Error('Keine Modelle in der Datei');
  if (!palette) palette = defaultVoxPalette();
  const out = [];
  // Rotation aus _r: Bits 0-1 Index der ersten Zeile, 2-3 der zweiten, 4-6 Vorzeichen
  const rotM = (r) => {
    if (r === null) return [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
    const i0 = r & 3, i1 = (r >> 2) & 3, i2 = 3 - i0 - i1;
    const s = [(r >> 4) & 1 ? -1 : 1, (r >> 5) & 1 ? -1 : 1, (r >> 6) & 1 ? -1 : 1];
    const M = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
    M[0][i0] = s[0]; M[1][i1] = s[1]; M[2][i2] = s[2];
    return M;
  };
  const mul = (A, B) => A.map((row) => [0, 1, 2].map((j) => row[0] * B[0][j] + row[1] * B[1][j] + row[2] * B[2][j]));
  const app = (M, v) => M.map((row) => row[0] * v[0] + row[1] * v[1] + row[2] * v[2]);
  const emit = (mi, M, T) => {
    const { size: s, v } = models[mi];
    const h = [Math.floor(s[0] / 2), Math.floor(s[1] / 2), Math.floor(s[2] / 2)];
    for (let i = 0; i < v.length; i += 4) {
      const w = app(M, [v[i] - h[0], v[i + 1] - h[1], v[i + 2] - h[2]]);
      const c = palette[v[i + 3] - 1] || NEUTRAL;
      // MagicaVoxel: Z oben -> unser Y oben
      out.push([w[0] + T[0], w[2] + T[2], -(w[1] + T[1]), c[0], c[1], c[2]]);
    }
  };
  const walk = (nid, M, T, depth = 0) => {
    const n = nodes.get(nid);
    if (!n || depth > 64) return;
    if (n.type === 'T') {
      if (n.hidden) return;
      const R = rotM(n.r);
      walk(n.child, mul(M, R), [T[0] + app(M, n.t)[0], T[1] + app(M, n.t)[1], T[2] + app(M, n.t)[2]], depth + 1);
    } else if (n.type === 'G') n.ch.forEach((c) => walk(c, M, T, depth + 1));
    else if (n.type === 'S') n.ms.forEach((mi) => models[mi] && emit(mi, M, T));
  };
  const I = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  if (nodes.has(0)) walk(0, I, [0, 0, 0]);
  else models.forEach((_, i) => emit(i, I, [0, 0, 0]));
  return { voxels: out, info: `MagicaVoxel · ${models.length} Objekt(e)` };
}

function defaultVoxPalette() {
  // Standard-Palette von MagicaVoxel (vereinfacht nachgebaut: 6×6×6-Würfel + Rampen)
  const p = [];
  const lv = [255, 204, 153, 102, 51, 0];
  for (const r of lv) for (const g of lv) for (const b of lv) p.push([r, g, b]);
  p.pop();
  const ramp = [238, 221, 187, 170, 136, 119, 85, 68, 34, 17];
  for (const ch of [0, 1, 2]) for (const v of ramp) { const c = [0, 0, 0]; c[ch] = v; p.push(c); }
  for (const v of ramp) p.push([v, v, v]);
  return p;
}

// ================= Qubicle Binary (.qb) =================
function readQB(bytes) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let p = 4;
  const colorFormat = dv.getUint32(p, true), zOrient = dv.getUint32(p + 4, true), compressed = dv.getUint32(p + 8, true);
  const n = dv.getUint32(p + 16, true);
  p += 20;
  const out = [];
  const col = (v) => (colorFormat === 0 ? [v & 255, (v >>> 8) & 255, (v >>> 16) & 255, v >>> 24] : [(v >>> 16) & 255, (v >>> 8) & 255, v & 255, v >>> 24]);
  for (let mi = 0; mi < n; mi++) {
    const nl = bytes[p]; p += 1 + nl;
    const sx = dv.getUint32(p, true), sy = dv.getUint32(p + 4, true), sz = dv.getUint32(p + 8, true);
    const px = dv.getInt32(p + 12, true), py = dv.getInt32(p + 16, true), pz = dv.getInt32(p + 20, true);
    p += 24;
    const put = (x, y, z, v) => {
      const c = col(v);
      if (!c[3]) return;
      const zz = zOrient === 0 ? -(pz + z) : pz + z; // linkshändig -> spiegeln
      out.push([px + x, py + y, zz, c[0], c[1], c[2]]);
    };
    if (!compressed) {
      for (let z = 0; z < sz; z++) for (let y = 0; y < sy; y++) for (let x = 0; x < sx; x++) { put(x, y, z, dv.getUint32(p, true)); p += 4; }
    } else {
      for (let z = 0; z < sz; z++) {
        let idx = 0;
        for (;;) {
          const d = dv.getUint32(p, true); p += 4;
          if (d === 6) break; // NEXTSLICEFLAG
          if (d === 2) { // CODEFLAG: Lauflänge
            const cnt = dv.getUint32(p, true), v = dv.getUint32(p + 4, true); p += 8;
            for (let j = 0; j < cnt; j++, idx++) put(idx % sx, Math.floor(idx / sx), z, v);
          } else { put(idx % sx, Math.floor(idx / sx), z, d); idx++; }
        }
      }
    }
  }
  return { voxels: out, info: `Qubicle · ${n} Matrix/Matrizen` };
}

// ================= Qubicle Binary Tree (.qbt) =================
async function readQBT(bytes) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (tag4(bytes, 0) !== 'QB 2') throw new Error('Keine QBT-Datei');
  let p = 4 + 2 + 12; // magic, version, global scale
  let palette = null;
  if (txt(bytes.subarray(p, p + 8)) === 'COLORMAP') {
    p += 8;
    const n = dv.getUint32(p, true); p += 4;
    if (n) { palette = []; for (let i = 0; i < n; i++) palette.push([bytes[p + i * 4], bytes[p + i * 4 + 1], bytes[p + i * 4 + 2]]); }
    p += n * 4;
  }
  if (txt(bytes.subarray(p, p + 8)) === 'DATATREE') p += 8;
  const out = [];
  let count = 0;
  const matrix = async () => {
    const nl = dv.getUint32(p, true); p += 4 + nl;
    const pos = [dv.getInt32(p, true), dv.getInt32(p + 4, true), dv.getInt32(p + 8, true)]; p += 12;
    p += 12 + 12; // local scale, pivot
    const s = [dv.getUint32(p, true), dv.getUint32(p + 4, true), dv.getUint32(p + 8, true)]; p += 12;
    const cs = dv.getUint32(p, true); p += 4;
    const data = await decompress(bytes.subarray(p, p + cs), 'deflate'); p += cs;
    let i = 0;
    for (let x = 0; x < s[0]; x++) for (let z = 0; z < s[2]; z++) for (let y = 0; y < s[1]; y++, i += 4) {
      if (!data[i + 3]) continue;
      const c = palette ? palette[data[i]] || NEUTRAL : [data[i], data[i + 1], data[i + 2]];
      out.push([pos[0] + x, pos[1] + y, pos[2] + z, c[0], c[1], c[2]]);
    }
    count++;
  };
  const node = async () => {
    const type = dv.getUint32(p, true), size = dv.getUint32(p + 4, true); p += 8;
    const end = p + size;
    if (type === 0) await matrix();
    else if (type === 1) { const n = dv.getUint32(p, true); p += 4; for (let i = 0; i < n; i++) await node(); return; }
    else if (type === 2) {
      await matrix();
      const n = dv.getUint32(p, true); p += 4;
      for (let i = 0; i < n; i++) await node();
      return;
    }
    p = end;
  };
  while (p < bytes.length - 8) await node();
  return { voxels: out, info: `Qubicle 3 · ${count} Matrix/Matrizen` };
}

// ================= Goxel (.gox) =================
async function readGOX(bytes) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (tag4(bytes, 0) !== 'GOX ') throw new Error('Keine Goxel-Datei');
  let p = 8;
  const blocks = [], out = [];
  let layers = 0;
  while (p < bytes.length - 8) {
    const t = tag4(bytes, p), n = dv.getInt32(p + 4, true), c = p + 8;
    if (t === 'BL16') blocks.push(await decodePNG(bytes.slice(c, c + n)));
    else if (t === 'LAYR') {
      let q = c;
      const nb = dv.getInt32(q, true); q += 4;
      const refs = [];
      for (let i = 0; i < nb; i++) { refs.push([dv.getInt32(q, true), dv.getInt32(q + 4, true), dv.getInt32(q + 8, true), dv.getInt32(q + 12, true)]); q += 20; }
      // Eigenschaften (u. a. "visible")
      let visible = true;
      while (q < c + n) {
        const kl = dv.getInt32(q, true); q += 4;
        if (!kl) break;
        const k = txt(bytes.subarray(q, q + kl)); q += kl;
        const vl = dv.getInt32(q, true); q += 4;
        if (k === 'visible') visible = bytes[q] !== 0;
        q += vl;
      }
      layers++;
      if (visible) for (const [bi, bx, by, bz] of refs) {
        const img = blocks[bi];
        if (!img) continue;
        const d = img.data;
        for (let i = 0; i < 4096; i++) {
          if (!d[i * 4 + 3]) continue;
          const x = i & 15, y = (i >> 4) & 15, z = i >> 8;
          // Goxel: Z oben
          out.push([bx + x, bz + z, -(by + y), d[i * 4], d[i * 4 + 1], d[i * 4 + 2]]);
        }
      }
    }
    p = c + n + 4; // + CRC
  }
  return { voxels: out, info: `Goxel · ${layers} Ebene(n)` };
}

// ================= Voxlap KV6 =================
function readKV6(bytes) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (tag4(bytes, 0) !== 'Kvxl') throw new Error('Keine KV6-Datei');
  const xs = dv.getUint32(4, true), ys = dv.getUint32(8, true), zs = dv.getUint32(12, true);
  const n = dv.getUint32(28, true);
  const vox = [];
  let p = 32;
  for (let i = 0; i < n; i++, p += 8) vox.push([bytes[p + 2], bytes[p + 1], bytes[p], dv.getUint16(p + 4, true)]);
  const xlenOff = p, ylenOff = xlenOff + xs * 4;
  const out = [];
  let k = 0;
  for (let x = 0; x < xs; x++) for (let y = 0; y < ys; y++) {
    const cnt = dv.getUint16(ylenOff + (x * ys + y) * 2, true);
    for (let j = 0; j < cnt; j++, k++) {
      const [r, g, b, z] = vox[k];
      out.push([x, zs - 1 - z, y, r, g, b]); // Voxlap: Z zeigt nach unten
    }
  }
  return { voxels: out, info: `KV6 · nur Oberflächen-Voxel (${xs}×${ys}×${zs})`, hollow: true };
}

// ================= Build Engine KVX =================
function readKVX(bytes) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const xs = dv.getInt32(4, true), ys = dv.getInt32(8, true), zs = dv.getInt32(12, true);
  const xoffBase = 28, xyBase = xoffBase + (xs + 1) * 4;
  const pal = [];
  const po = bytes.length - 768;
  for (let i = 0; i < 256; i++) pal.push([bytes[po + i * 3] * 4.05, bytes[po + i * 3 + 1] * 4.05, bytes[po + i * 3 + 2] * 4.05].map((v) => Math.min(255, Math.round(v))));
  const out = [];
  for (let x = 0; x < xs; x++) {
    const xo = dv.getInt32(xoffBase + x * 4, true);
    for (let y = 0; y < ys; y++) {
      const a = dv.getUint16(xyBase + (x * (ys + 1) + y) * 2, true), b = dv.getUint16(xyBase + (x * (ys + 1) + y + 1) * 2, true);
      let p = xoffBase + xo + a;
      const end = xoffBase + xo + b;
      while (p < end) {
        const ztop = bytes[p], zl = bytes[p + 1]; p += 3;
        for (let j = 0; j < zl; j++) { const c = pal[bytes[p + j]]; out.push([x, zs - 1 - (ztop + j), y, c[0], c[1], c[2]]); }
        p += zl;
      }
    }
  }
  return { voxels: out, info: `KVX · nur Oberflächen-Voxel (${xs}×${ys}×${zs})`, hollow: true };
}

// ================= binvox =================
function readBinvox(bytes) {
  let p = 0, line;
  const rl = () => { const s = p; while (bytes[p] !== 10) p++; return txt(bytes.subarray(s, p++)).trim(); };
  if (!rl().startsWith('#binvox')) throw new Error('Keine binvox-Datei');
  let dim = null;
  while ((line = rl()) !== 'data') if (line.startsWith('dim')) dim = line.split(/\s+/).slice(1).map(Number);
  const [d, h, w] = dim; // x, z, y (y läuft am schnellsten)
  const out = [];
  let i = 0;
  while (p < bytes.length) {
    const v = bytes[p], c = bytes[p + 1]; p += 2;
    if (v) for (let j = 0; j < c; j++) {
      const idx = i + j, x = Math.floor(idx / (w * h)), z = Math.floor(idx / w) % h, y = idx % w;
      out.push([x, y, z, ...NEUTRAL]);
    }
    i += c;
  }
  return { voxels: out, info: `binvox · ${d}×${w}×${h} (keine Farben)`, noColor: true };
}

// ================= Minecraft (NBT) =================
class NBTReader {
  constructor(b) { this.b = b; this.dv = new DataView(b.buffer, b.byteOffset, b.byteLength); this.p = 0; }
  u8() { return this.b[this.p++]; }
  i8() { return this.dv.getInt8(this.p++); }
  i16() { const v = this.dv.getInt16(this.p); this.p += 2; return v; }
  i32() { const v = this.dv.getInt32(this.p); this.p += 4; return v; }
  str() { const n = this.dv.getUint16(this.p); this.p += 2; const s = txt(this.b.subarray(this.p, this.p + n)); this.p += n; return s; }
  root() { const t = this.u8(); this.str(); return this.val(t); }
  val(t) {
    switch (t) {
      case 1: return this.i8();
      case 2: return this.i16();
      case 3: return this.i32();
      case 4: { const hi = this.i32(), lo = this.i32(); return hi * 4294967296 + (lo >>> 0); }
      case 5: { const v = this.dv.getFloat32(this.p); this.p += 4; return v; }
      case 6: { const v = this.dv.getFloat64(this.p); this.p += 8; return v; }
      case 7: { const n = this.i32(); const v = this.b.slice(this.p, this.p + n); this.p += n; return v; }
      case 8: return this.str();
      case 9: { const et = this.u8(), n = this.i32(); const a = []; for (let i = 0; i < n; i++) a.push(this.val(et)); return a; }
      case 10: { const o = {}; for (;;) { const tt = this.u8(); if (!tt) break; const k = this.str(); o[k] = this.val(tt); } return o; }
      case 11: { const n = this.i32(); const a = new Int32Array(n); for (let i = 0; i < n; i++) a[i] = this.i32(); return a; }
      case 12: { // Long-Array: als Uint32 (lo, hi) pro Long
        const n = this.i32(); const a = new Uint32Array(n * 2);
        for (let i = 0; i < n; i++) { a[i * 2 + 1] = this.dv.getUint32(this.p); a[i * 2] = this.dv.getUint32(this.p + 4); this.p += 8; }
        return { longs: a, n };
      }
      default: throw new Error('Ungültige NBT-Daten');
    }
  }
}

// Ungefähre Farben gängiger Blöcke (Rest per Stichwort)
const DYES = { white: [234, 236, 237], orange: [241, 118, 20], magenta: [190, 69, 180], light_blue: [58, 175, 217], yellow: [249, 198, 40], lime: [112, 185, 26], pink: [238, 141, 172], gray: [63, 68, 72], light_gray: [142, 142, 135], cyan: [21, 138, 145], purple: [122, 42, 173], blue: [53, 57, 157], brown: [114, 72, 41], green: [85, 110, 28], red: [161, 39, 35], black: [21, 21, 26] };
const BLOCKS = {
  stone: [125, 125, 125], cobblestone: [122, 122, 122], granite: [149, 103, 86], diorite: [188, 188, 188], andesite: [136, 136, 137], deepslate: [80, 80, 82],
  grass_block: [95, 159, 53], dirt: [134, 96, 67], coarse_dirt: [119, 85, 59], podzol: [92, 63, 24], mycelium: [111, 99, 105], sand: [219, 207, 163], red_sand: [190, 102, 33], gravel: [131, 127, 126], clay: [160, 166, 179],
  sandstone: [216, 203, 155], red_sandstone: [181, 98, 31], bricks: [150, 97, 83], stone_bricks: [122, 121, 122], mossy_cobblestone: [110, 118, 94], obsidian: [15, 10, 24], bedrock: [85, 85, 85],
  water: [63, 118, 228], lava: [207, 92, 20], ice: [145, 183, 253], packed_ice: [141, 180, 250], snow_block: [249, 254, 254], snow: [249, 254, 254],
  glass: [200, 220, 230], netherrack: [97, 38, 38], soul_sand: [81, 62, 50], glowstone: [171, 131, 84], end_stone: [219, 222, 158], quartz_block: [235, 229, 222], prismarine: [99, 156, 151],
  iron_block: [220, 220, 220], gold_block: [246, 208, 61], diamond_block: [98, 237, 228], emerald_block: [42, 203, 87], redstone_block: [175, 24, 5], lapis_block: [30, 67, 140], coal_block: [16, 15, 15], copper_block: [192, 107, 79],
  hay_block: [166, 136, 38], pumpkin: [198, 118, 24], melon: [111, 145, 30], bookshelf: [117, 94, 59], tnt: [182, 61, 48], sponge: [195, 192, 74], terracotta: [152, 94, 67], mud: [60, 57, 60], moss_block: [89, 109, 45],
};
const WOOD = { oak: [162, 130, 78], spruce: [114, 84, 48], birch: [192, 175, 121], jungle: [160, 115, 80], acacia: [168, 90, 50], dark_oak: [66, 43, 20], mangrove: [117, 54, 48], cherry: [226, 178, 172], bamboo: [193, 173, 80], crimson: [101, 48, 70], warped: [43, 104, 99] };
const LEAVES = [60, 120, 40];

export function blockColor(name) {
  let n = String(name).replace(/^minecraft:/, '').replace(/\[.*$/, '');
  if (/^(air|cave_air|void_air|structure_void|barrier|light)$/.test(n)) return null;
  if (BLOCKS[n]) return BLOCKS[n];
  for (const [d, c] of Object.entries(DYES).sort((a, b) => b[0].length - a[0].length)) {
    if (n.startsWith(d + '_')) {
      const rest = n.slice(d.length + 1);
      if (rest === 'terracotta') return c.map((v, i) => Math.round(v * 0.62 + [152, 94, 67][i] * 0.2));
      if (/concrete|wool|carpet|stained_glass|shulker|bed|candle|banner/.test(rest)) return c;
    }
  }
  if (n.includes('leaves')) return LEAVES;
  for (const [w, c] of Object.entries(WOOD)) if (n.startsWith(w + '_')) return /log|wood|stem|hyphae/.test(n) && !n.includes('stripped') ? c.map((v) => Math.round(v * 0.6)) : c;
  const base = n.replace(/_(slab|stairs|wall|fence|fence_gate|pressure_plate|button|door|trapdoor)$/, '').replace(/^(polished|smooth|chiseled|cut|cracked|mossy)_/, '').replace(/s$/, '');
  if (BLOCKS[base]) return BLOCKS[base];
  if (BLOCKS[base + 's']) return BLOCKS[base + 's'];
  if (n.includes('ore')) return [130, 130, 130];
  if (n.includes('glass')) return BLOCKS.glass;
  return NEUTRAL;
}

// Alte numerische IDs (MCEdit .schematic)
const LEGACY = { 1: 'stone', 2: 'grass_block', 3: 'dirt', 4: 'cobblestone', 5: 'oak_planks', 7: 'bedrock', 8: 'water', 9: 'water', 10: 'lava', 11: 'lava', 12: 'sand', 13: 'gravel', 14: 'gold_ore', 15: 'iron_ore', 16: 'coal_ore', 17: 'oak_log', 18: 'oak_leaves', 19: 'sponge', 20: 'glass', 21: 'lapis_ore', 22: 'lapis_block', 24: 'sandstone', 41: 'gold_block', 42: 'iron_block', 43: 'stone', 44: 'stone', 45: 'bricks', 46: 'tnt', 47: 'bookshelf', 48: 'mossy_cobblestone', 49: 'obsidian', 53: 'oak_planks', 56: 'diamond_ore', 57: 'diamond_block', 67: 'cobblestone', 78: 'snow', 79: 'ice', 80: 'snow_block', 82: 'clay', 86: 'pumpkin', 87: 'netherrack', 88: 'soul_sand', 89: 'glowstone', 98: 'stone_bricks', 103: 'melon', 108: 'bricks', 109: 'stone_bricks', 112: 'nether_bricks', 121: 'end_stone', 133: 'emerald_block', 152: 'redstone_block', 155: 'quartz_block', 161: 'acacia_leaves', 162: 'acacia_log', 168: 'prismarine', 170: 'hay_block', 172: 'terracotta', 173: 'coal_block', 174: 'packed_ice', 179: 'red_sandstone' };
const DYE_ORDER = ['white', 'orange', 'magenta', 'light_blue', 'yellow', 'lime', 'pink', 'gray', 'light_gray', 'cyan', 'purple', 'blue', 'brown', 'green', 'red', 'black'];
function legacyColor(id, data) {
  if (!id) return null;
  if (id === 35) return blockColor(DYE_ORDER[data & 15] + '_wool');
  if (id === 159) return blockColor(DYE_ORDER[data & 15] + '_terracotta');
  if (id === 251) return blockColor(DYE_ORDER[data & 15] + '_concrete');
  if (id === 95 || id === 160) return blockColor(DYE_ORDER[data & 15] + '_stained_glass');
  if (id === 171) return blockColor(DYE_ORDER[data & 15] + '_carpet');
  if (id === 6 || id === 31 || id === 32 || id === 37 || id === 38 || id === 39 || id === 40 || id === 50 || id === 51 || id === 55 || id === 59 || id === 63 || id === 68 || id === 69 || id === 75 || id === 76 || id === 77 || id === 83 || id === 106 || id === 175) return null; // Pflanzen, Fackeln, Schilder …
  return LEGACY[id] ? blockColor(LEGACY[id]) : NEUTRAL;
}

const DECOR = /(torch|sign|flower|poppy|dandelion|tulip|orchid|allium|bluet|daisy|cornflower|lily_of|sapling|grass$|^short_grass|fern|dead_bush|vine|rail|redstone_wire|lever|button|pressure_plate|tripwire|seagrass|kelp|carpet$)/;

async function readMinecraft(raw, ext) {
  const bytes = await maybeGunzip(raw);
  const root = new NBTReader(bytes).root();
  const out = [];
  const add = (x, y, z, name) => {
    const n = String(name).replace(/^minecraft:/, '').replace(/\[.*$/, '');
    if (DECOR.test(n) && !n.endsWith('_block')) return;
    const c = blockColor(name);
    if (c) out.push([x, y, z, c[0], c[1], c[2]]);
  };
  // Litematica
  if (root.Regions) {
    let n = 0;
    for (const reg of Object.values(root.Regions)) {
      const pos = reg.Position, sz = reg.Size;
      const sx = Math.abs(sz.x), sy = Math.abs(sz.y), sz2 = Math.abs(sz.z);
      const ox = pos.x + (sz.x < 0 ? sz.x + 1 : 0), oy = pos.y + (sz.y < 0 ? sz.y + 1 : 0), oz = pos.z + (sz.z < 0 ? sz.z + 1 : 0);
      const pal = reg.BlockStatePalette.map((e) => e.Name);
      const bits = Math.max(2, Math.ceil(Math.log2(pal.length)));
      const a = reg.BlockStates.longs, total = sx * sy * sz2;
      for (let i = 0; i < total; i++) {
        let v = 0;
        const s = i * bits;
        for (let b = 0; b < bits; b++) { const q = s + b; v |= ((a[q >>> 5] >>> (q & 31)) & 1) << b; }
        if (!v && /air$/.test(pal[0])) continue;
        const x = i % sx, z = Math.floor(i / sx) % sz2, y = Math.floor(i / (sx * sz2));
        add(ox + x, oy + y, oz + z, pal[v]);
      }
      n++;
    }
    return { voxels: out, info: `Litematica · ${n} Region(en)` };
  }
  // Vanilla-Struktur (.nbt)
  if (root.blocks && root.palette) {
    const pal = root.palette.map((e) => e.Name);
    for (const b of root.blocks) add(b.pos[0], b.pos[1], b.pos[2], pal[b.state]);
    return { voxels: out, info: 'Minecraft-Struktur' };
  }
  const s = root.Schematic || root;
  // Sponge v3
  const blocks = s.Blocks && s.Blocks.Palette ? s.Blocks : s.Palette ? { Palette: s.Palette, Data: s.BlockData } : null;
  if (blocks) {
    const W = s.Width & 0xffff, H = s.Height & 0xffff, L = s.Length & 0xffff;
    const inv = [];
    for (const [name, id] of Object.entries(blocks.Palette)) inv[id] = name;
    const d = blocks.Data;
    let p = 0, i = 0;
    while (p < d.length && i < W * H * L) {
      let v = 0, sh = 0, b;
      do { b = d[p++]; v |= (b & 127) << sh; sh += 7; } while (b & 128);
      const x = i % W, z = Math.floor(i / W) % L, y = Math.floor(i / (W * L));
      add(x, y, z, inv[v] || 'air');
      i++;
    }
    return { voxels: out, info: `Sponge Schematic · ${W}×${H}×${L}` };
  }
  // MCEdit (alt)
  if (s.Blocks instanceof Uint8Array) {
    const W = s.Width & 0xffff, H = s.Height & 0xffff, L = s.Length & 0xffff;
    const B = s.Blocks, D = s.Data || new Uint8Array(B.length), A = s.AddBlocks;
    for (let i = 0; i < B.length; i++) {
      let id = B[i];
      if (A) id |= ((i & 1 ? A[i >> 1] & 15 : A[i >> 1] >> 4) & 15) << 8;
      const c = legacyColor(id, D[i]);
      if (!c) continue;
      const x = i % W, z = Math.floor(i / W) % L, y = Math.floor(i / (W * L));
      out.push([x, y, z, c[0], c[1], c[2]]);
    }
    return { voxels: out, info: `MCEdit Schematic · ${W}×${H}×${L}` };
  }
  throw new Error(`Unbekannter Aufbau der .${ext}-Datei`);
}

// ================= JSON / CSV =================
const hex2rgb = (h) => { const n = parseInt(String(h).replace('#', ''), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; };

function readJSONList(bytes) {
  const d = JSON.parse(txt(bytes));
  if (d.format === 'voxelforge') return { project: d };
  const mats = d.materials || [];
  const list = Array.isArray(d) ? d : d.voxels;
  if (!Array.isArray(list)) throw new Error('Keine Voxel-Liste gefunden');
  const out = list.map((v) => {
    if (Array.isArray(v)) {
      const [x, y, z, m] = v;
      const c = typeof m === 'string' ? hex2rgb(m) : mats[m]?.color ? hex2rgb(mats[m].color) : NEUTRAL;
      return [x, y, z, ...c];
    }
    const c = v.color ? hex2rgb(v.color) : v.r !== undefined ? [v.r, v.g, v.b] : mats[v.material ?? v.m]?.color ? hex2rgb(mats[v.material ?? v.m].color) : NEUTRAL;
    return [v.x, v.y, v.z, ...c];
  });
  return { voxels: out, info: 'JSON-Voxelliste' };
}

function readCSV(bytes) {
  const lines = txt(bytes).split(/\r?\n/).filter((l) => l.trim());
  const sep = lines[0].includes(';') ? ';' : ',';
  const head = lines[0].toLowerCase().split(sep).map((s) => s.trim());
  const hasHead = head.includes('x');
  const ix = hasHead ? head.indexOf('x') : 0, iy = hasHead ? head.indexOf('y') : 1, iz = hasHead ? head.indexOf('z') : 2, ic = hasHead ? head.indexOf('color') : 3;
  const out = [];
  for (const l of lines.slice(hasHead ? 1 : 0)) {
    const c = l.split(sep);
    const x = +c[ix], y = +c[iy], z = +c[iz];
    if ([x, y, z].some(Number.isNaN)) continue;
    const col = ic >= 0 && /^#?[0-9a-f]{6}$/i.test((c[ic] || '').trim()) ? hex2rgb(c[ic].trim()) : NEUTRAL;
    out.push([x, y, z, ...col]);
  }
  return { voxels: out, info: 'CSV-Voxelliste' };
}

// ================= 3D-Modelle laden =================
async function loadMesh(ext, bytes) {
  const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  switch (ext) {
    case 'glb': case 'gltf': {
      const { GLTFLoader } = await import('three/addons/loaders/GLTFLoader.js');
      const g = await new Promise((res, rej) => new GLTFLoader().parse(ext === 'glb' ? buf : txt(bytes), '', res, (e) => rej(new Error(e?.message || 'glTF konnte nicht gelesen werden (externe Dateien oder Draco werden nicht unterstützt)'))));
      return g.scene;
    }
    case 'obj': { const { OBJLoader } = await import('three/addons/loaders/OBJLoader.js'); return new OBJLoader().parse(txt(bytes)); }
    case 'fbx': { const { FBXLoader } = await import('three/addons/loaders/FBXLoader.js'); return new FBXLoader().parse(buf, ''); }
    case 'stl': { const { STLLoader } = await import('three/addons/loaders/STLLoader.js'); const geo = new STLLoader().parse(buf); return new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: 0xa0a0a0, vertexColors: !!geo.attributes.color })); }
    case 'ply': { const { PLYLoader } = await import('three/addons/loaders/PLYLoader.js'); const geo = new PLYLoader().parse(buf); return new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: 0xffffff, vertexColors: !!geo.attributes.color })); }
    case '3mf': { const { ThreeMFLoader } = await import('three/addons/loaders/3MFLoader.js'); return new ThreeMFLoader().parse(buf); }
    case 'dae': { const { ColladaLoader } = await import('three/addons/loaders/ColladaLoader.js'); return new ColladaLoader().parse(txt(bytes), '').scene; }
  }
  throw new Error('Unbekanntes 3D-Format');
}

// ================= Blockbench (.bbmodel) =================
// Würfel werden zu Dreiecken mit Textur-UVs (Bildzeilen, ohne Spiegelung) und dann voxelisiert.
async function readBBModel(bytes) {
  const d = JSON.parse(txt(bytes));
  const resW = d.resolution?.width || 16, resH = d.resolution?.height || 16;
  const textures = [];
  for (const t of d.textures || []) {
    let img = null;
    if (t.source?.startsWith('data:')) {
      img = await new Promise((r) => { const i = new Image(); i.onload = () => r(i); i.onerror = () => r(null); i.src = t.source; });
    }
    const tex = img ? new THREE.Texture(img) : null;
    if (tex) { tex.flipY = false; tex.needsUpdate = true; tex.userData.uvSize = [t.uv_width || resW, t.uv_height || resH]; }
    textures.push(tex);
  }
  const mats = textures.map((t) => new THREE.MeshBasicMaterial({ map: t, color: t ? 0xffffff : 0xa0a0a0 }));
  const fallback = new THREE.MeshBasicMaterial({ color: 0xa0a0a0 });
  const elems = new Map((d.elements || []).map((e) => [e.uuid, e]));

  // Gruppen-Transformationen (Outliner)
  const euler = (r) => new THREE.Euler(THREE.MathUtils.degToRad(r?.[0] || 0), THREE.MathUtils.degToRad(r?.[1] || 0), THREE.MathUtils.degToRad(r?.[2] || 0), 'ZYX');
  const pivotM = (origin, rot) => {
    const o = new THREE.Vector3(...(origin || [0, 0, 0]));
    return new THREE.Matrix4().makeTranslation(o.x, o.y, o.z).multiply(new THREE.Matrix4().makeRotationFromEuler(euler(rot))).multiply(new THREE.Matrix4().makeTranslation(-o.x, -o.y, -o.z));
  };
  const elemMatrix = new Map();
  const walk = (list, M) => {
    for (const it of list || []) {
      if (typeof it === 'string') elemMatrix.set(it, M);
      else if (it && it.children) { if (it.visibility === false) continue; walk(it.children, M.clone().multiply(pivotM(it.origin, it.rotation))); }
    }
  };
  walk(d.outliner, new THREE.Matrix4());

  const root = new THREE.Group();
  const FACE_CORNERS = {
    north: (f, t) => [[t[0], t[1], f[2]], [f[0], t[1], f[2]], [f[0], f[1], f[2]], [t[0], f[1], f[2]]],
    south: (f, t) => [[f[0], t[1], t[2]], [t[0], t[1], t[2]], [t[0], f[1], t[2]], [f[0], f[1], t[2]]],
    east: (f, t) => [[t[0], t[1], t[2]], [t[0], t[1], f[2]], [t[0], f[1], f[2]], [t[0], f[1], t[2]]],
    west: (f, t) => [[f[0], t[1], f[2]], [f[0], t[1], t[2]], [f[0], f[1], t[2]], [f[0], f[1], f[2]]],
    up: (f, t) => [[f[0], t[1], f[2]], [t[0], t[1], f[2]], [t[0], t[1], t[2]], [f[0], t[1], t[2]]],
    down: (f, t) => [[f[0], f[1], t[2]], [t[0], f[1], t[2]], [t[0], f[1], f[2]], [f[0], f[1], f[2]]],
  };
  for (const e of d.elements || []) {
    if (e.visibility === false || (e.type && e.type !== 'cube')) continue;
    const inf = e.inflate || 0;
    const f = e.from.map((v) => v - inf), t = e.to.map((v) => v + inf);
    const byTex = new Map();
    for (const [dir, face] of Object.entries(e.faces || {})) {
      if (!FACE_CORNERS[dir] || face.texture === null || face.texture === undefined && !textures.length) continue;
      const ti = typeof face.texture === 'number' ? face.texture : -1;
      const tex = textures[ti];
      const [uw, uh] = tex?.userData.uvSize || [resW, resH];
      const uv = face.uv || [0, 0, 0, 0];
      let cuv = [[uv[0], uv[1]], [uv[2], uv[1]], [uv[2], uv[3]], [uv[0], uv[3]]].map(([u, v]) => [u / uw, v / uh]);
      const rot = ((face.rotation || 0) / 90) & 3;
      for (let r = 0; r < rot; r++) cuv = [cuv[3], cuv[0], cuv[1], cuv[2]];
      const pos = FACE_CORNERS[dir](f, t);
      if (!byTex.has(ti)) byTex.set(ti, { p: [], uv: [] });
      const b = byTex.get(ti);
      for (const k of [0, 1, 2, 0, 2, 3]) { b.p.push(...pos[k]); b.uv.push(...cuv[k]); }
    }
    const M = (elemMatrix.get(e.uuid) || new THREE.Matrix4()).clone().multiply(pivotM(e.origin, e.rotation));
    for (const [ti, b] of byTex) {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(b.p, 3));
      g.setAttribute('uv', new THREE.Float32BufferAttribute(b.uv, 2));
      const m = new THREE.Mesh(g, mats[ti] || fallback);
      m.matrixAutoUpdate = false;
      m.matrix.copy(M);
      root.add(m);
    }
  }
  if (!elems.size) throw new Error('Keine Würfel im Blockbench-Modell');
  return root;
}

// ================= Voxelisierung von 3D-Modellen =================
const lin2srgb = (c) => (c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055);

function textureSampler(tex) {
  const img = tex?.image;
  if (!img || !(img.width || img.videoWidth)) return null;
  const c = document.createElement('canvas');
  c.width = img.width; c.height = img.height;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  try { ctx.drawImage(img, 0, 0); } catch { return null; }
  const d = ctx.getImageData(0, 0, c.width, c.height).data, W = c.width, H = c.height;
  const flip = tex.flipY;
  return (u, v) => {
    u -= Math.floor(u); v -= Math.floor(v);
    const x = Math.min(W - 1, Math.floor(u * W));
    const y = Math.min(H - 1, Math.floor((flip ? 1 - v : v) * H));
    const i = (y * W + x) * 4;
    return [d[i], d[i + 1], d[i + 2], d[i + 3]];
  };
}

/**
 * @param root THREE.Object3D
 * @param o { resolution: Voxel auf der längsten Seite, unit: feste Größe (Einheiten pro Voxel), fill: Innenraum füllen }
 */
export function voxelizeMesh(root, o = {}) {
  root.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(root);
  if (box.isEmpty()) throw new Error('Das Modell enthält keine Geometrie');
  const ext = box.getSize(new THREE.Vector3());
  const maxE = Math.max(ext.x, ext.y, ext.z) || 1;
  const scale = o.unit ? 1 / o.unit : (o.resolution || 32) / maxE;
  const dims = [ext.x, ext.y, ext.z].map((e) => Math.max(1, Math.ceil(e * scale - 1e-6)));
  if (dims.some((d) => d > 512)) throw new Error('Modell wäre größer als 512 Voxel – Auflösung verringern');
  const [DX, DY, DZ] = dims;
  const N = DX * DY * DZ;
  const acc = new Float32Array(N * 4); // r, g, b, Abstand zur Voxelmitte
  for (let i = 3; i < acc.length; i += 4) acc[i] = Infinity;
  const nrm = new THREE.Vector3(), e1 = new THREE.Vector3(), e2 = new THREE.Vector3();
  const solid = new Uint8Array(N);
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), p = new THREE.Vector3();
  const tmpC = new THREE.Color();
  let tris = 0;

  root.traverse((obj) => {
    if (!obj.isMesh || !obj.geometry?.attributes?.position) return;
    if (obj.visible === false) return;
    const geo = obj.geometry, pos = geo.attributes.position, uv = geo.attributes.uv, col = geo.attributes.color;
    const index = geo.index;
    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    const groups = geo.groups.length ? geo.groups : [{ start: 0, count: index ? index.count : pos.count, materialIndex: 0 }];
    for (const g of groups) {
      const mat = mats[g.materialIndex] || mats[0];
      if (!mat || mat.visible === false) continue;
      const samp = mat.map ? (mat.map.userData.__s ??= textureSampler(mat.map)) : null;
      tmpC.copy(mat.color || new THREE.Color(1, 1, 1));
      const mc = [lin2srgb(tmpC.r), lin2srgb(tmpC.g), lin2srgb(tmpC.b)];
      const useVC = col && (mat.vertexColors || !samp);
      const end = Math.min(g.start + g.count, index ? index.count : pos.count);
      for (let t = g.start; t + 2 < end; t += 3) {
        const i0 = index ? index.getX(t) : t, i1 = index ? index.getX(t + 1) : t + 1, i2 = index ? index.getX(t + 2) : t + 2;
        a.fromBufferAttribute(pos, i0).applyMatrix4(obj.matrixWorld).sub(box.min).multiplyScalar(scale);
        b.fromBufferAttribute(pos, i1).applyMatrix4(obj.matrixWorld).sub(box.min).multiplyScalar(scale);
        c.fromBufferAttribute(pos, i2).applyMatrix4(obj.matrixWorld).sub(box.min).multiplyScalar(scale);
        const steps = Math.max(1, Math.ceil(Math.max(a.distanceTo(b), b.distanceTo(c), c.distanceTo(a)) / 0.4));
        // Flächen genau auf Voxelgrenzen leicht nach innen schieben (Normale zeigt nach außen)
        nrm.crossVectors(e1.subVectors(b, a), e2.subVectors(c, a));
        if (nrm.lengthSq() < 1e-12) continue;
        nrm.normalize().multiplyScalar(-1e-3);
        tris++;
        for (let i = 0; i <= steps; i++) for (let j = 0; j <= steps - i; j++) {
          // leicht zur Dreiecksmitte ziehen, damit Punkte auf Kanten nicht in Nachbarvoxel fallen
          const u = (i / steps) * 0.998 + 0.000667, v = (j / steps) * 0.998 + 0.000667, w = 1 - u - v;
          p.set(a.x * w + b.x * u + c.x * v + nrm.x, a.y * w + b.y * u + c.y * v + nrm.y, a.z * w + b.z * u + c.z * v + nrm.z);
          const x = Math.min(DX - 1, Math.max(0, Math.floor(p.x))), y = Math.min(DY - 1, Math.max(0, Math.floor(p.y))), z = Math.min(DZ - 1, Math.max(0, Math.floor(p.z)));
          let r = mc[0], gg = mc[1], bb = mc[2];
          if (samp && uv) {
            const tu = uv.getX(i0) * w + uv.getX(i1) * u + uv.getX(i2) * v, tv = uv.getY(i0) * w + uv.getY(i1) * u + uv.getY(i2) * v;
            const s = samp(tu, tv);
            if (s[3] < 128) continue; // transparente Pixel auslassen
            r *= s[0] / 255; gg *= s[1] / 255; bb *= s[2] / 255;
          }
          if (useVC) {
            r *= lin2srgb(col.getX(i0) * w + col.getX(i1) * u + col.getX(i2) * v);
            gg *= lin2srgb(col.getY(i0) * w + col.getY(i1) * u + col.getY(i2) * v);
            bb *= lin2srgb(col.getZ(i0) * w + col.getZ(i1) * u + col.getZ(i2) * v);
          }
          const k = (x * DY + y) * DZ + z;
          solid[k] = 1;
          // Farbe des Abtastpunkts, der der Voxelmitte am nächsten liegt (bleibt pixelscharf)
          const dd = (p.x - x - 0.5) ** 2 + (p.y - y - 0.5) ** 2 + (p.z - z - 0.5) ** 2;
          if (dd < acc[k * 4 + 3]) { acc[k * 4] = r; acc[k * 4 + 1] = gg; acc[k * 4 + 2] = bb; acc[k * 4 + 3] = dd; }
        }
      }
    }
  });
  if (!tris) throw new Error('Keine Dreiecke gefunden');

  // Innenraum füllen: alles, was von außen nicht erreichbar ist
  let inside = null;
  if (o.fill) {
    const out = new Uint8Array(N), q = new Int32Array(N);
    let h = 0, t = 0;
    const push = (x, y, z) => { const k = (x * DY + y) * DZ + z; if (!solid[k] && !out[k]) { out[k] = 1; q[t++] = k; } };
    for (let x = 0; x < DX; x++) for (let y = 0; y < DY; y++) { push(x, y, 0); push(x, y, DZ - 1); }
    for (let x = 0; x < DX; x++) for (let z = 0; z < DZ; z++) { push(x, 0, z); push(x, DY - 1, z); }
    for (let y = 0; y < DY; y++) for (let z = 0; z < DZ; z++) { push(0, y, z); push(DX - 1, y, z); }
    while (h < t) {
      const k = q[h++], z = k % DZ, y = Math.floor(k / DZ) % DY, x = Math.floor(k / (DY * DZ));
      if (x > 0) push(x - 1, y, z); if (x < DX - 1) push(x + 1, y, z);
      if (y > 0) push(x, y - 1, z); if (y < DY - 1) push(x, y + 1, z);
      if (z > 0) push(x, y, z - 1); if (z < DZ - 1) push(x, y, z + 1);
    }
    inside = out;
  }
  const voxels = [];
  for (let x = 0; x < DX; x++) for (let z = 0; z < DZ; z++) {
    let last = NEUTRAL;
    for (let y = DY - 1; y >= 0; y--) {
      const k = (x * DY + y) * DZ + z;
      if (solid[k]) {
        last = [acc[k * 4], acc[k * 4 + 1], acc[k * 4 + 2]].map((v) => Math.round(Math.min(1, Math.max(0, v)) * 255));
        voxels.push([x, y, z, ...last]);
      } else if (inside && !inside[k]) voxels.push([x, y, z, ...last]);
    }
  }
  return { voxels, dims, tris };
}

// ================= Farben -> Materialien =================
/** Median-Cut: reduziert Farben auf höchstens max Gruppen. Liefert { centers, mapOf(rgbKey) } */
export function quantize(voxels, max) {
  const counts = new Map();
  for (const v of voxels) { const k = (v[3] << 16) | (v[4] << 8) | v[5]; counts.set(k, (counts.get(k) || 0) + 1); }
  let boxes = [[...counts.entries()].map(([k, n]) => [(k >> 16) & 255, (k >> 8) & 255, k & 255, n, k])];
  const range = (b, ch) => { let lo = 255, hi = 0; for (const c of b) { lo = Math.min(lo, c[ch]); hi = Math.max(hi, c[ch]); } return hi - lo; };
  while (boxes.length < max) {
    let bi = -1, best = 0, bch = 0;
    boxes.forEach((b, i) => { if (b.length < 2) return; for (const ch of [0, 1, 2]) { const r = range(b, ch); if (r > best) { best = r; bi = i; bch = ch; } } });
    if (bi < 0 || best < 4) break;
    const b = boxes[bi].sort((x, y) => x[bch] - y[bch]);
    const total = b.reduce((s, c) => s + c[3], 0);
    let acc = 0, cut = 1;
    for (let i = 0; i < b.length; i++) { acc += b[i][3]; if (acc >= total / 2) { cut = Math.max(1, Math.min(b.length - 1, i + 1)); break; } }
    boxes.splice(bi, 1, b.slice(0, cut), b.slice(cut));
  }
  const centers = [], map = new Map();
  boxes.forEach((b, i) => {
    let r = 0, g = 0, bl = 0, n = 0;
    for (const c of b) { r += c[0] * c[3]; g += c[1] * c[3]; bl += c[2] * c[3]; n += c[3]; map.set(c[4], i); }
    centers.push([r / n, g / n, bl / n].map(Math.round));
  });
  return { centers, indexOf: (v) => map.get((v[3] << 16) | (v[4] << 8) | v[5]) };
}
