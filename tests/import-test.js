// Selbsttest für alle Import-Formate: erzeugt Testdateien nach Spezifikation und liest sie wieder ein.
// Aufruf im Browser (Konsole): (await import('../tests/import-test.js')).run()
import { readVoxelFile, voxelizeMesh } from '../src/core/importers.js';
import { runExport } from '../src/core/exporters.js';

// Testform: 4 × 3 × 2 Quader, Farbe hängt von der Position ab
const SX = 4, SY = 3, SZ = 2;
const colOf = (x, y, z) => [40 + x * 60, 40 + y * 80, 40 + z * 150];
const cells = [];
for (let x = 0; x < SX; x++) for (let y = 0; y < SY; y++) for (let z = 0; z < SZ; z++) cells.push([x, y, z]);

class W {
  constructor(le = true) { this.a = []; this.le = le; }
  u8(v) { this.a.push(v & 255); return this; }
  u16(v) { return this.le ? this.u8(v).u8(v >> 8) : this.u8(v >> 8).u8(v); }
  u32(v) { return this.le ? this.u8(v).u8(v >> 8).u8(v >> 16).u8(v >>> 24) : this.u8(v >>> 24).u8(v >> 16).u8(v >> 8).u8(v); }
  f32(v) { const b = new Uint8Array(new Float32Array([v]).buffer); b.forEach((x) => this.u8(x)); return this; }
  str(s) { [...new TextEncoder().encode(s)].forEach((x) => this.u8(x)); return this; }
  bytes(b) { b.forEach((x) => this.u8(x)); return this; }
  out() { return new Uint8Array(this.a); }
}
const pipe = async (b, s) => new Uint8Array(await new Response(new Blob([b]).stream().pipeThrough(s)).arrayBuffer());

function qb(compressed) {
  const w = new W().u32(0x01010000).u32(0).u32(1).u32(compressed ? 1 : 0).u32(0).u32(1);
  w.u8(4).str('test').u32(SX).u32(SY).u32(SZ).u32(0).u32(0).u32(0);
  const rgba = (x, y, z) => { const c = colOf(x, y, z); return (c[0] | (c[1] << 8) | (c[2] << 16) | (255 << 24)) >>> 0; };
  for (let z = 0; z < SZ; z++) {
    if (!compressed) { for (let y = 0; y < SY; y++) for (let x = 0; x < SX; x++) w.u32(rgba(x, y, z)); continue; }
    // eine Lauflänge (erste Zeile, nur wenn gleich -> hier nicht) + Einzelwerte
    for (let y = 0; y < SY; y++) for (let x = 0; x < SX; x++) { if (x === 0 && y === 0) w.u32(2).u32(1).u32(rgba(x, y, z)); else w.u32(rgba(x, y, z)); }
    w.u32(6);
  }
  return w.out();
}

async function qbt() {
  const raw = new W();
  for (let x = 0; x < SX; x++) for (let z = 0; z < SZ; z++) for (let y = 0; y < SY; y++) { const c = colOf(x, y, z); raw.u8(c[0]).u8(c[1]).u8(c[2]).u8(1); }
  const comp = await pipe(raw.out(), new CompressionStream('deflate'));
  const m = new W().u32(4).str('test').u32(0).u32(0).u32(0).u32(1).u32(1).u32(1).f32(0).f32(0).f32(0).u32(SX).u32(SY).u32(SZ).u32(comp.length).bytes(comp);
  const mb = m.out();
  const w = new W().str('QB 2').u8(1).u8(0).f32(1).f32(1).f32(1).str('COLORMAP').u32(0).str('DATATREE');
  w.u32(1).u32(4 + 8 + mb.length).u32(1); // Model mit 1 Kind
  w.u32(0).u32(mb.length).bytes(mb);
  return w.out();
}

function kv6() {
  // Voxlap: x, y (=unser z), z nach unten (=unser y gespiegelt)
  const w = new W().str('Kvxl').u32(SX).u32(SZ).u32(SY).f32(0).f32(0).f32(0).u32(cells.length);
  const cols = [];
  for (let x = 0; x < SX; x++) for (let y = 0; y < SZ; y++) {
    let n = 0;
    for (let z = 0; z < SY; z++) { const c = colOf(x, SY - 1 - z, y); w.u8(c[2]).u8(c[1]).u8(c[0]).u8(128).u16(z).u8(63).u8(0); n++; }
    cols.push(n);
  }
  for (let x = 0; x < SX; x++) w.u32(SZ * SY);
  cols.forEach((n) => w.u16(n));
  return w.out();
}

function kvx() {
  const pal = [];
  const idxOf = (c) => { const k = c.join(); let i = pal.findIndex((p) => p.join() === k); if (i < 0) { pal.push(c); i = pal.length - 1; } return i; };
  const colData = [];
  for (let x = 0; x < SX; x++) for (let y = 0; y < SZ; y++) {
    const col = [0, SY, 0];
    for (let z = 0; z < SY; z++) col.push(idxOf(colOf(x, SY - 1 - z, y).map((v) => Math.round(v / 4.05) * 4.05).map(Math.round)));
    colData.push(col);
  }
  const xoffStart = (SX + 1) * 4 + SX * (SZ + 1) * 2;
  const xoff = [], xyoff = [];
  let pos = xoffStart;
  for (let x = 0; x < SX; x++) {
    xoff.push(pos);
    let rel = 0; const row = [0];
    for (let y = 0; y < SZ; y++) { rel += colData[x * SZ + y].length; row.push(rel); }
    xyoff.push(row); pos += rel;
  }
  xoff.push(pos);
  const w = new W().u32(0).u32(SX).u32(SZ).u32(SY).u32(0).u32(0).u32(0);
  xoff.forEach((v) => w.u32(v)); xyoff.forEach((r) => r.forEach((v) => w.u16(v - 0)));
  colData.forEach((c) => c.forEach((v) => w.u8(v)));
  for (let i = 0; i < 256; i++) { const c = pal[i] || [0, 0, 0]; c.forEach((v) => w.u8(Math.round(v / 4.05))); }
  return w.out();
}

function binvox() {
  const head = `#binvox 1\ndim ${SX} ${SZ} ${SY}\ntranslate 0 0 0\nscale 1\ndata\n`;
  const w = new W().str(head);
  const N = SX * SY * SZ;
  w.u8(1).u8(N);
  return w.out();
}

async function gox() {
  const c = document.createElement('canvas'); c.width = c.height = 64;
  const ctx = c.getContext('2d'); const img = ctx.createImageData(64, 64);
  for (const [x, y, z] of cells) {
    // Goxel: Z oben; unser (x,y,z) -> goxel (x, -z, y)… im Block: gx=x, gy=SZ-1-z, gz=y
    const gx = x, gy = SZ - 1 - z, gz = y, i = gz * 256 + gy * 16 + gx;
    const col = colOf(x, y, z); img.data.set([...col, 255], i * 4);
  }
  ctx.putImageData(img, 0, 0);
  const png = new Uint8Array(await (await new Promise((r) => c.toBlob(r, 'image/png'))).arrayBuffer());
  const w = new W().str('GOX ').u32(2);
  w.str('BL16').u32(png.length).bytes(png).u32(0);
  const l = new W().u32(1).u32(0).u32(0).u32(0).u32(0).u32(0);
  l.u32(4).str('name').u32(5).str('Layer').u32(7).str('visible').u32(1).u8(1).u32(0);
  const lb = l.out();
  w.str('LAYR').u32(lb.length).bytes(lb).u32(0);
  return w.out();
}

// NBT-Schreiber (Big Endian)
class NB extends W {
  constructor() { super(false); }
  s(t) { const b = new TextEncoder().encode(t); this.u16(b.length); this.bytes(b); return this; }
  tag(t, n) { return this.u8(t).s(n); }
}
async function gz(b) { return pipe(b, new CompressionStream('gzip')); }
const names = (x, y, z) => ['minecraft:white_concrete', 'minecraft:red_wool', 'minecraft:stone', 'minecraft:oak_planks'][(x + y + z) % 4];

async function sponge3() {
  const pal = ['minecraft:air'];
  const data = [];
  for (let y = 0; y < SY; y++) for (let z = 0; z < SZ; z++) for (let x = 0; x < SX; x++) {
    const n = names(x, y, z); if (!pal.includes(n)) pal.push(n); data.push(pal.indexOf(n));
  }
  const w = new NB().tag(10, '').tag(10, 'Schematic').tag(3, 'Version').u32(3).tag(2, 'Width').u16(SX).tag(2, 'Height').u16(SY).tag(2, 'Length').u16(SZ);
  w.tag(10, 'Blocks').tag(10, 'Palette'); pal.forEach((n, i) => w.tag(3, n).u32(i)); w.u8(0);
  w.tag(7, 'Data').u32(data.length); data.forEach((d) => w.u8(d)); w.u8(0);
  w.u8(0).u8(0);
  return gz(w.out());
}

async function mcedit() {
  const N = SX * SY * SZ, B = [], D = [];
  for (let y = 0; y < SY; y++) for (let z = 0; z < SZ; z++) for (let x = 0; x < SX; x++) { B.push(35); D.push((x + y) & 15); }
  const w = new NB().tag(10, 'Schematic').tag(2, 'Width').u16(SX).tag(2, 'Height').u16(SY).tag(2, 'Length').u16(SZ).tag(8, 'Materials').s('Alpha');
  w.tag(7, 'Blocks').u32(N); B.forEach((v) => w.u8(v)); w.tag(7, 'Data').u32(N); D.forEach((v) => w.u8(v)); w.u8(0);
  return gz(w.out());
}

async function litematic() {
  const pal = ['minecraft:air', 'minecraft:white_concrete', 'minecraft:red_wool', 'minecraft:stone', 'minecraft:oak_planks'];
  const bits = Math.max(2, Math.ceil(Math.log2(pal.length)));
  const N = SX * SY * SZ, nl = Math.ceil((N * bits) / 64);
  const words = new Uint32Array(nl * 2);
  for (let y = 0; y < SY; y++) for (let z = 0; z < SZ; z++) for (let x = 0; x < SX; x++) {
    const i = (y * SZ + z) * SX + x, v = pal.indexOf(names(x, y, z));
    for (let b = 0; b < bits; b++) if ((v >> b) & 1) { const q = i * bits + b; words[q >>> 5] |= 1 << (q & 31); }
  }
  const w = new NB().tag(10, '').tag(10, 'Regions').tag(10, 'Main');
  w.tag(10, 'Position').tag(3, 'x').u32(0).tag(3, 'y').u32(0).tag(3, 'z').u32(0).u8(0);
  w.tag(10, 'Size').tag(3, 'x').u32(SX).tag(3, 'y').u32(SY).tag(3, 'z').u32(SZ).u8(0);
  w.tag(9, 'BlockStatePalette').u8(10).u32(pal.length); pal.forEach((n) => { w.tag(8, 'Name').s(n); w.u8(0); });
  w.tag(12, 'BlockStates').u32(nl); for (let i = 0; i < nl; i++) w.u32(words[i * 2 + 1]).u32(words[i * 2]);
  w.u8(0).u8(0).u8(0);
  return gz(w.out());
}

async function structure() {
  const pal = ['minecraft:white_concrete', 'minecraft:red_wool', 'minecraft:stone', 'minecraft:oak_planks'];
  const w = new NB().tag(10, '');
  w.tag(9, 'size').u8(3).u32(3).u32(SX).u32(SY).u32(SZ);
  w.tag(9, 'palette').u8(10).u32(pal.length); pal.forEach((n) => { w.tag(8, 'Name').s(n); w.u8(0); });
  w.tag(9, 'blocks').u8(10).u32(cells.length);
  cells.forEach(([x, y, z]) => { w.tag(9, 'pos').u8(3).u32(3).u32(x).u32(y).u32(z); w.tag(3, 'state').u32(pal.indexOf(names(x, y, z))); w.u8(0); });
  w.u8(0);
  return gz(w.out());
}

function bbmodel() {
  const c = document.createElement('canvas'); c.width = c.height = 16;
  const x = c.getContext('2d'); x.fillStyle = '#d03030'; x.fillRect(0, 0, 16, 16); x.fillStyle = '#30d030'; x.fillRect(0, 0, 8, 16);
  const faces = Object.fromEntries(['north', 'south', 'east', 'west', 'up', 'down'].map((f) => [f, { uv: [0, 0, 16, 16], texture: 0 }]));
  return new TextEncoder().encode(JSON.stringify({
    meta: { format_version: '4.5' }, resolution: { width: 16, height: 16 },
    elements: [{ uuid: 'a', type: 'cube', from: [0, 0, 0], to: [8, 4, 6], origin: [0, 0, 0], faces }],
    outliner: ['a'], textures: [{ source: c.toDataURL(), uv_width: 16, uv_height: 16 }],
  }));
}

export async function run() {
  const res = {};
  const check = async (name, bytes, expect = cells.length, opts = {}) => {
    try {
      const r = await readVoxelFile(name, bytes);
      let v = r.voxels;
      if (r.mesh) v = voxelizeMesh(r.mesh, { unit: r.unitScale ? 1 : 0, resolution: opts.res || 8, fill: true }).voxels;
      const uniq = new Set(v.map((q) => q.slice(0, 3).join())).size;
      const ok = uniq === expect;
      res[name] = `${ok ? 'OK' : 'FEHLER'} ${uniq}/${expect} Voxel · ${new Set(v.map((q) => q.slice(3).join())).size} Farben · ${r.info || ''}`;
      if (opts.colors && ok) {
        const bad = v.filter((q) => { const [x, y, z] = q; const e = colOf(x - Math.min(...v.map((w) => w[0])), y - Math.min(...v.map((w) => w[1])), z - Math.min(...v.map((w) => w[2]))); return Math.abs(e[0] - q[3]) > 6 || Math.abs(e[1] - q[4]) > 6 || Math.abs(e[2] - q[5]) > 6; }).length;
        res[name] += bad ? ` · ${bad} falsche Farben/Positionen` : ' · Farben & Lage korrekt';
      }
    } catch (e) { res[name] = 'FEHLER ' + e.message; }
  };
  await check('a.qb', qb(false), undefined, { colors: true });
  await check('b.qb', qb(true), undefined, { colors: true });
  await check('c.qbt', await qbt(), undefined, { colors: true });
  await check('d.kv6', kv6(), undefined, { colors: true });
  await check('e.kvx', kvx(), undefined, { colors: true });
  await check('f.binvox', binvox());
  await check('g.gox', await gox(), undefined, { colors: true });
  await check('h.schem', await sponge3());
  await check('i.schematic', await mcedit());
  await check('j.litematic', await litematic());
  await check('k.nbt', await structure());
  await check('l.bbmodel', bbmodel(), 8 * 4 * 6);
  // Round-Trip über eigene Exporte
  const app = window.voxelforge;
  const ctx = { model: app.model, materials: app.materials, projectName: 't' };
  const n = app.model.voxels.size;
  for (const id of ['vox', 'schem', 'json', 'csv']) {
    const f = (await runExport(id, ctx, { ...app.exportOpts }))[0];
    const bytes = typeof f.data === 'string' ? new TextEncoder().encode(f.data) : f.data;
    await check('rt.' + id, bytes, n);
  }
  for (const id of ['glb', 'obj', 'stl', 'ply']) {
    const f = (await runExport(id, ctx, { ...app.exportOpts }))[0];
    const bytes = typeof f.data === 'string' ? new TextEncoder().encode(f.data) : f.data;
    try {
      const r = await readVoxelFile('rt.' + id, bytes);
      const v = voxelizeMesh(r.mesh, { unit: 1, fill: true }); // 1 Einheit = 1 Voxel wie im Export
      res['rt.' + id] = `${v.voxels.length} Voxel aus ${v.tris} Dreiecken · Original ${n} · ${new Set(v.voxels.map((q) => q.slice(3).join())).size} Farben`;
    } catch (e) { res['rt.' + id] = 'FEHLER ' + e.message; }
  }
  return res;
}
