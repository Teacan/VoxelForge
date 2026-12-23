// Wandelt Voxel in ein Dreiecksnetz um: verdeckte Flächen werden entfernt,
// Ecken erhalten Ambient Occlusion (weiche Schatten in Kanten).
import * as THREE from 'three';
import { key } from './model.js';
import { FACE } from './materials.js';

// Für jede Richtung: Normale, Ursprung (relativ zum Voxel), u- und v-Achse (u × v = n)
export const FACES = [
  { n: [1, 0, 0], o: [1, 0, 1], u: [0, 0, -1], v: [0, 1, 0], kind: FACE.SIDE },
  { n: [-1, 0, 0], o: [0, 0, 0], u: [0, 0, 1], v: [0, 1, 0], kind: FACE.SIDE },
  { n: [0, 1, 0], o: [0, 1, 1], u: [1, 0, 0], v: [0, 0, -1], kind: FACE.TOP },
  { n: [0, -1, 0], o: [0, 0, 0], u: [1, 0, 0], v: [0, 0, 1], kind: FACE.BOTTOM },
  { n: [0, 0, 1], o: [0, 0, 1], u: [1, 0, 0], v: [0, 1, 0], kind: FACE.SIDE },
  { n: [0, 0, -1], o: [1, 0, 0], u: [-1, 0, 0], v: [0, 1, 0], kind: FACE.SIDE },
];
const CORNERS = [[0, 0], [1, 0], [1, 1], [0, 1]];
const AO_CURVE = [0.42, 0.62, 0.8, 1];

/**
 * @param voxels Map key->material
 * @param opts { ao, aoStrength, transparent:Set<matIndex>, faceColor:(m,kind)=>[r,g,b]|null, center:[x,y,z], separate:(k1,k2)=>bool }
 * @returns BufferGeometry mit Gruppen (materialIndex = m*3 + kind, bemalte Flächen: paintBase + m)
 */
export function buildGeometry(voxels, opts = {}) {
  const ao = opts.ao !== false;
  const aoStrength = opts.aoStrength ?? 1;
  const transparent = opts.transparent || new Set();
  const faceColor = opts.faceColor || null;
  const c = opts.center || [0, 0, 0];
  const paint = opts.paint || null; // FacePaint: bemalte Flächen
  const paintBase = opts.paintBase ?? 0;

  const solidAt = (x, y, z) => {
    const m = voxels.get(key(x, y, z));
    return m !== undefined && !transparent.has(m);
  };

  const buckets = new Map(); // gruppe -> arrays
  const bucket = (g) => {
    let b = buckets.get(g);
    if (!b) { b = { pos: [], nrm: [], uv: [], col: [], idx: [], vcount: 0 }; buckets.set(g, b); }
    return b;
  };

  for (const k of opts.keys || voxels.keys()) {
    const m = voxels.get(k);
    if (m === undefined) continue;
    const z = (k % 1024) - 512;
    const r = Math.floor(k / 1024);
    const y = (r % 1024) - 512;
    const x = Math.floor(r / 1024) - 512;
    const selfTransparent = transparent.has(m);

    for (let fi = 0; fi < 6; fi++) {
      const f = FACES[fi];
      const nx = x + f.n[0], ny = y + f.n[1], nz = z + f.n[2];
      const nm = voxels.get(key(nx, ny, nz));
      if (nm !== undefined) {
        const apart = opts.separate && opts.separate(k, key(nx, ny, nz)); // Teile, die sich später trennen
        if (!transparent.has(nm) && !apart) continue; // Nachbar fest => verdeckt
        if (selfTransparent && nm === m && !apart) continue; // gleiches Glas => innen weglassen
      }
      const slot = paint ? paint.slotOf(k * 6 + fi) : undefined;
      const uvr = slot !== undefined ? paint.uvRect(slot) : null;
      const b = bucket(uvr ? paintBase + m : m * 3 + f.kind);
      const fc = faceColor ? faceColor(m, f.kind) : null;
      const aos = [];
      for (let i = 0; i < 4; i++) {
        const [cu, cv] = CORNERS[i];
        const px = x + f.o[0] + f.u[0] * cu + f.v[0] * cv;
        const py = y + f.o[1] + f.u[1] * cu + f.v[1] * cv;
        const pz = z + f.o[2] + f.u[2] * cu + f.v[2] * cv;
        b.pos.push(px - c[0], py - c[1], pz - c[2]);
        b.nrm.push(f.n[0], f.n[1], f.n[2]);
        if (uvr) b.uv.push(uvr[0] + cu * (uvr[2] - uvr[0]), uvr[1] + cv * (uvr[3] - uvr[1]));
        else b.uv.push(cu, cv);
        let lvl = 3;
        if (ao) {
          const su = cu ? 1 : -1, sv = cv ? 1 : -1;
          const s1 = solidAt(nx + f.u[0] * su, ny + f.u[1] * su, nz + f.u[2] * su) ? 1 : 0;
          const s2 = solidAt(nx + f.v[0] * sv, ny + f.v[1] * sv, nz + f.v[2] * sv) ? 1 : 0;
          const cc = solidAt(nx + f.u[0] * su + f.v[0] * sv, ny + f.u[1] * su + f.v[1] * sv, nz + f.u[2] * su + f.v[2] * sv) ? 1 : 0;
          lvl = s1 && s2 ? 0 : 3 - (s1 + s2 + cc);
        }
        aos.push(lvl);
        const shadeF = 1 - (1 - AO_CURVE[lvl]) * aoStrength;
        if (fc) b.col.push((fc[0] / 255) * shadeF, (fc[1] / 255) * shadeF, (fc[2] / 255) * shadeF);
        else b.col.push(shadeF, shadeF, shadeF);
      }
      const v = b.vcount;
      // Diagonale so wählen, dass AO nicht verzerrt
      if (aos[0] + aos[2] < aos[1] + aos[3]) b.idx.push(v + 1, v + 2, v + 3, v + 1, v + 3, v);
      else b.idx.push(v, v + 1, v + 2, v, v + 2, v + 3);
      b.vcount += 4;
    }
  }

  // Zusammenführen
  const groups = [...buckets.keys()].sort((a, b) => a - b);
  let vTotal = 0, iTotal = 0;
  for (const g of groups) { vTotal += buckets.get(g).vcount; iTotal += buckets.get(g).idx.length; }
  const pos = new Float32Array(vTotal * 3), nrm = new Float32Array(vTotal * 3), uv = new Float32Array(vTotal * 2), col = new Float32Array(vTotal * 3);
  const idx = vTotal > 65535 ? new Uint32Array(iTotal) : new Uint16Array(iTotal);
  const geo = new THREE.BufferGeometry();
  const vRanges = [];
  let vo = 0, io = 0;
  for (const g of groups) {
    const b = buckets.get(g);
    pos.set(b.pos, vo * 3); nrm.set(b.nrm, vo * 3); uv.set(b.uv, vo * 2); col.set(b.col, vo * 3);
    for (let i = 0; i < b.idx.length; i++) idx[io + i] = b.idx[i] + vo;
    geo.addGroup(io, b.idx.length, g);
    vRanges.push({ group: g, start: vo, count: b.vcount });
    vo += b.vcount; io += b.idx.length;
  }
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  geo.setIndex(new THREE.BufferAttribute(idx, 1));
  geo.userData.vRanges = vRanges;
  geo.computeBoundingSphere();
  geo.computeBoundingBox();
  return geo;
}
