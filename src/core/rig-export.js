// GLB mit Skelett: ein Netz aus der Ruhepose, echte Knochen, Gewichte und die Posen als Animation.
// Knochen heißen wie im Humanoid-Standard (Godot/Unity), damit fertige Animationen übertragen werden können.
import * as THREE from 'three';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { buildGeometry } from './mesher.js';
import { key } from './model.js';

const FINGER = { Daumen: 'Thumb', Zeigefinger: 'Index', Mittelfinger: 'Middle', Ringfinger: 'Ring', 'Kleiner Finger': 'Little' };
const PART = { Körper: 'Hips', Hüfte: 'Hips', Bauch: 'Spine', Brust: 'Chest', Hals: 'Neck', Kopf: 'Head' };
const LIMB = { Arm: 'UpperArm', Oberarm: 'UpperArm', Unterarm: 'LowerArm', Hand: 'Hand', Bein: 'UpperLeg', Oberschenkel: 'UpperLeg', Unterschenkel: 'LowerLeg', Fuß: 'Foot', Zehen: 'Toes' };

/** Knochenname für Game-Engines: „Oberarm links“ -> LeftUpperArm, Unbekanntes behält seinen Namen */
export function exportName(name, animal = false) {
  const m = /^(.*?)\s+(links|rechts)$/i.exec(name.trim()), base = m ? m[1] : name.trim(), side = m ? (/links/i.test(m[2]) ? 'Left' : 'Right') : '';
  if (!animal) {
    if (!side && PART[base]) return PART[base];
    if (side && LIMB[base]) return side + LIMB[base];
    const f = side && /^(.*?)(\s+vorn)?$/.exec(base);
    if (f && FINGER[f[1]]) return side + FINGER[f[1]] + (f[1] === 'Daumen' ? (f[2] ? 'Proximal' : 'Metacarpal') : f[2] ? 'Intermediate' : 'Proximal');
  }
  return name.trim().replace(/[\s.:/@%"[\]]+/g, '_');
}

/** Szene mit SkinnedMesh + Animation; getrennt vom Schreiben der Datei, damit man sie prüfen kann */
export function buildSkinned(ctx, opts) {
  const { rig, anim, materials: lib } = ctx, paint = ctx.paint?.count ? ctx.paint : null;
  if (!rig?.active) throw new Error('Es gibt noch kein Skelett. Erstelle es zuerst mit dem Werkzeug „Rig & Pose“ (Taste K).');
  const S = opts.scale || 1;
  let min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  const unk = (k) => { const z = (k % 1024) - 512, r = Math.floor(k / 1024); return [Math.floor(r / 1024) - 512, (r % 1024) - 512, z]; };
  for (const k of rig.rest.keys()) { const p = unk(k); for (let a = 0; a < 3; a++) { min[a] = Math.min(min[a], p[a]); max[a] = Math.max(max[a], p[a] + 1); } }
  const c = opts.center === false ? [0, 0, 0] : [(min[0] + max[0]) / 2, min[1], (min[2] + max[2]) / 2];

  // Teile, die nicht direkt verbunden sind (Finger nebeneinander, Arm am Rumpf), bekommen eigene Flächen und reißen beim Drehen sauber auf
  const parent = new Map(rig.bones.map((b) => [b.id, b.parent])), related = (a, b) => a === b || parent.get(a) === b || parent.get(b) === a;
  const transparent = new Set(); lib.list.forEach((m, i) => { if (m.opacity < 1) transparent.add(i); });
  const geo = buildGeometry(rig.rest, {
    ao: opts.bakeAO, aoStrength: 0.8, center: c, transparent, paint, paintBase: lib.list.length * 3,
    separate: (a, b) => !related(rig.assign.get(a), rig.assign.get(b)),
  });

  // Gewichte: jede Ecke hängt an den Knochen der Voxel, die sie berühren
  const order = rig.ordered(), index = new Map(order.map((b, i) => [b.id, i]));
  const pos = geo.getAttribute('position'), nrm = geo.getAttribute('normal');
  const si = new Uint16Array(pos.count * 4), sw = new Float32Array(pos.count * 4);
  for (let f = 0; f < pos.count; f += 4) {
    const m = [0, 0, 0], n = [nrm.getX(f), nrm.getY(f), nrm.getZ(f)];
    for (let i = 0; i < 4; i++) { m[0] += pos.getX(f + i) / 4; m[1] += pos.getY(f + i) / 4; m[2] += pos.getZ(f + i) / 4; }
    const own = rig.assign.get(key(...m.map((v, a) => Math.floor(v + c[a] - n[a] * 0.5))));
    for (let i = 0; i < 4; i++) {
      const v = f + i, x = Math.round(pos.getX(v) + c[0]), y = Math.round(pos.getY(v) + c[1]), z = Math.round(pos.getZ(v) + c[2]), cnt = new Map();
      for (let d = 0; d < 8; d++) { const b = rig.assign.get(key(x - (d & 1), y - ((d >> 1) & 1), z - (d >> 2))); if (b !== undefined) cnt.set(b, (cnt.get(b) || 0) + 1); }
      // nur Knochen, die über Eltern/Kind mit dem eigenen zusammenhängen
      const fam = new Set([own]), st = [own];
      while (st.length) { const a = st.pop(); for (const b of cnt.keys()) if (!fam.has(b) && related(a, b)) { fam.add(b); st.push(b); } }
      const top = [...cnt].filter(([b]) => fam.has(b)).sort((a, b) => b[1] - a[1]).slice(0, 4), sum = top.reduce((s, e) => s + e[1], 0);
      if (!sum) { si[v * 4] = index.get(own) ?? 0; sw[v * 4] = 1; } else top.forEach(([b, w], j) => { si[v * 4 + j] = index.get(b); sw[v * 4 + j] = w / sum; });
    }
  }
  geo.setAttribute('skinIndex', new THREE.BufferAttribute(si, 4));
  geo.setAttribute('skinWeight', new THREE.BufferAttribute(sw, 4));
  geo.scale(S, S, S);

  // Knochen
  const animal = rig.bones.some((b) => /^(rumpf|vorderbein|hinterbein)/i.test(b.name)), names = new Set();
  const bones = order.map((b) => {
    const o = new THREE.Bone(), n = exportName(b.name, animal), p = rig.bone(b.parent)?.pivot || c;
    let nm = n; for (let i = 2; names.has(nm); i++) nm = `${n}_${i}`;
    names.add(nm); o.name = nm;
    o.position.set((b.pivot[0] - p[0]) * S, (b.pivot[1] - p[1]) * S, (b.pivot[2] - p[2]) * S);
    return o;
  });
  const top = new THREE.Group(); top.name = 'Skelett';
  order.forEach((b, i) => { const p = index.get(b.parent); (p === undefined ? top : bones[p]).add(bones[i]); });

  const cache = new Map();
  const mats = lib.threeArray().concat(paint ? paint.materials(lib) : []).map((m) => { if (!cache.has(m)) { const x = m.clone(); x.vertexColors = !!opts.bakeAO; cache.set(m, x); } return cache.get(m); });
  lib.list.forEach((m, i) => [0, 1, 2].forEach((f) => { if (mats[i * 3 + f]) mats[i * 3 + f].name = m.uniform ? m.name : `${m.name}_${['oben', 'seite', 'unten'][f]}`; }));
  const mesh = new THREE.SkinnedMesh(geo, mats);
  mesh.name = ctx.projectName || 'VoxelModell';
  top.add(mesh);
  const scene = new THREE.Scene(); scene.add(top);
  scene.updateMatrixWorld(true);
  mesh.bind(new THREE.Skeleton(bones), new THREE.Matrix4());

  // Posen der Zeitleiste als Animation
  const clips = [], keys = [];
  let t = 0;
  for (const f of anim?.frames || []) { if (f.pose) keys.push({ t: t / (anim.fps || 8), pose: f.pose }); t += Math.max(1, f.hold | 0); }
  if (keys.length > 1) {
    const loop = anim.loop && !anim.pingpong;
    if (loop) keys.push({ t: t / (anim.fps || 8), pose: keys[0].pose });
    const t0 = keys[0].t, times = keys.map((k) => k.t - t0), e = new THREE.Euler(), tracks = [];
    order.forEach((b, i) => {
      const rot = keys.map((k) => k.pose[b.id] || [0, 0, 0]);
      if (!rot.some((r) => r.some((v) => Math.abs(v) > 0.01))) return;
      const q = []; let prev = null;
      for (const r of rot) {
        const x = new THREE.Quaternion().setFromEuler(e.set(...[0, 1, 2].map((a) => THREE.MathUtils.degToRad(r[a] || 0)), 'YXZ'));
        if (prev && prev.dot(x) < 0) x.set(-x.x, -x.y, -x.z, -x.w);
        q.push(x.x, x.y, x.z, x.w); prev = x;
      }
      tracks.push(new THREE.QuaternionKeyframeTrack(`${bones[i].name}.quaternion`, times, q));
      if (rot.some((r) => r[3] || r[4] || r[5])) tracks.push(new THREE.VectorKeyframeTrack(`${bones[i].name}.position`, times, rot.flatMap((r) => { const p = bones[i].position; return [p.x + (r[3] || 0) * S, p.y + (r[4] || 0) * S, p.z + (r[5] || 0) * S]; })));
    });
    // Godot erkennt an „-loop“, dass die Animation in Schleife laufen soll
    if (tracks.length) clips.push(new THREE.AnimationClip(loop ? 'Animation-loop' : 'Animation', times[times.length - 1], tracks));
  }
  return { scene, mesh, bones, clips };
}

export async function exportRigGLB(ctx, opts) {
  const { scene, clips } = buildSkinned(ctx, opts);
  const res = await new GLTFExporter().parseAsync(scene, { binary: true, onlyVisible: true, maxTextureSize: 4096, animations: clips });
  return new Uint8Array(res);
}
