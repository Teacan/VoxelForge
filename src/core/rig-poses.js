// Fertige Posen und Bewegungen für das Auto-Rig (ohne KI). Alles wird aus der Ruhepose berechnet,
// passt also für T-Pose, hängende Arme und jede Figurengröße.
import * as THREE from 'three';

const V = (a) => new THREE.Vector3(...a);
const DOWN = V([0, -1, 0]), FWD = V([0, 0, 1]);
const D2R = Math.PI / 180;

/** Drehung -> [x,y,z] in Grad (Reihenfolge YXZ wie im Rig), von zwei möglichen Schreibweisen die nächstliegende */
export function toDegrees(q, near = [0, 0, 0]) {
  const e = new THREE.Euler().setFromQuaternion(q, 'YXZ');
  const wrap = (v) => ((((v + 180) % 360) + 360) % 360) - 180;
  const a = [e.x / D2R, e.y / D2R, e.z / D2R].map(wrap), b = [180 - a[0], a[1] + 180, a[2] + 180].map(wrap);
  const d = (p) => p.reduce((s, v, i) => s + Math.abs(wrap(v - (near[i] || 0))), 0);
  return (d(a) <= d(b) + 0.01 ? a : b).map((v) => Math.round(v * 10) / 10 + 0);
}

/** Körperteile über ihre Namen finden */
export function roles(rig) {
  const by = new Map(rig.bones.map((b) => [b.name.toLowerCase(), b]));
  const get = (...n) => { for (const x of n) if (by.has(x)) return by.get(x); return null; };
  const side = (s) => ({
    upperArm: get(`oberarm ${s}`, `arm ${s}`), foreArm: get(`unterarm ${s}`), hand: get(`hand ${s}`),
    thigh: get(`oberschenkel ${s}`, `bein ${s}`), shin: get(`unterschenkel ${s}`), foot: get(`fuß ${s}`), toes: get(`zehen ${s}`),
    fingers: rig.bones.filter((b) => /finger|daumen/i.test(b.name) && b.name.toLowerCase().endsWith(s)),
  });
  return { root: rig.root(), belly: get('bauch'), chest: get('brust'), neck: get('hals'), head: get('kopf'), l: side('links'), r: side('rechts') };
}

/** Richtung eines Knochens in der Ruhepose (vom Gelenk zum nächsten Gelenk bzw. zur Spitze) */
export function boneDir(rig, b) {
  const kids = rig.children(b.id).filter((c) => !/daumen/i.test(c.name));
  const end = kids.length ? [0, 1, 2].map((a) => kids.reduce((s, c) => s + c.pivot[a], 0) / kids.length) : b.tail;
  const d = V(end || [b.pivot[0], b.pivot[1] - 1, b.pivot[2]]).sub(V(b.pivot));
  return d.lengthSq() < 0.01 ? DOWN.clone() : d.normalize();
}

/** Drehung, die einen Finger/eine Hand zur Handfläche hin beugt (Grad, 0 = gestreckt) */
export function curl(rig, b, deg) {
  const d = boneDir(rig, b), left = /links|left/i.test(b.name), ax = Math.abs(d.z) > 0.75 ? V([1, 0, 0]) : V([0, 0, left ? -1 : 1]);
  return toDegrees(new THREE.Quaternion().setFromAxisAngle(ax, deg * D2R));
}

/** Faust: alle Finger einer Hand beugen, amount 0..1 */
export function fist(rig, pose, side, amount) {
  for (const b of roles(rig)[side].fingers) {
    const thumb = /daumen/i.test(b.name), tip = /vorn/i.test(b.name) || rig.children(b.id).length;
    const deg = amount * (thumb ? 55 : tip ? 80 : 100);
    if (deg) pose[b.id] = curl(rig, b, deg); else delete pose[b.id];
  }
}

// Gemeinsame Bausteine: Arm in eine Richtung zeigen lassen, Ellbogen/Knie beugen
function builder(rig) {
  const R = roles(rig), pose = {};
  const set = (b, q) => { if (b) pose[b.id] = toDegrees(q, pose[b.id]); };
  const rotX = (b, deg) => { if (b) pose[b.id] = [deg, 0, 0]; };
  return {
    R, pose, rotX,
    rot: (b, x, y, z) => { if (b) pose[b.id] = [x, y, z]; },
    /** Arm: swing = vor(+)/zurück(−), out = seitlich weg vom Körper; elbow = Beugung */
    arm(s, { swing = 0, out = 8, elbow = 0, wrist = 0, grip = 0.25 } = {}) {
      const a = R[s]; if (!a.upperArm) return;
      const sx = s === 'l' ? 1 : -1, dir = boneDir(rig, a.upperArm);
      const target = V([Math.sin(out * D2R) * sx, -Math.cos(out * D2R), 0]).applyAxisAngle(V([1, 0, 0]), -swing * D2R);
      const q = new THREE.Quaternion().setFromUnitVectors(dir, target);
      set(a.upperArm, q);
      if (a.foreArm && elbow) {
        // Ellbogen beugt nach vorne: Achse im Raum des Oberarms
        const inv = q.clone().invert(), fwd = FWD.clone().applyAxisAngle(V([1, 0, 0]), -swing * D2R).applyQuaternion(inv), ax = new THREE.Vector3().crossVectors(boneDir(rig, a.foreArm), fwd).normalize();
        if (ax.lengthSq() > 0.5) set(a.foreArm, new THREE.Quaternion().setFromAxisAngle(ax, elbow * D2R));
      }
      if (a.hand && wrist) pose[a.hand.id] = curl(rig, a.hand, wrist);
      if (grip) fist(rig, pose, s, grip);
    },
    /** Bein: hip = Oberschenkel vor(+)/zurück(−), knee = Beugung nach hinten, foot = Fußspitze hoch(+)/runter(−) */
    leg(s, { hip = 0, knee = 0, foot = 0, toes = 0 } = {}) {
      const a = R[s];
      rotX(a.thigh, -hip); rotX(a.shin, knee); rotX(a.foot, -foot); rotX(a.toes, -toes);
    },
    /** Figur so verschieben, dass der tiefste Punkt auf der alten Standhöhe bleibt */
    ground() { if (R.root) groundPose(rig, pose); return pose; },
  };
}

/** Wurzel hoch/runter schieben, bis die Figur wieder auf dem Boden steht */
export function groundPose(rig, pose) {
  const root = rig.root(); if (!root || !rig.rest) return;
  const low = (keys) => { let m = Infinity; for (const k of keys) m = Math.min(m, (Math.floor(k / 1024) % 1024) - 512); return m; };
  const r = [...(pose[root.id] || [0, 0, 0])]; while (r.length < 6) r.push(0);
  r[4] = 0; pose[root.id] = r;
  const d = low(rig.rest.keys()) - low(rig.apply(pose).voxels.keys());
  if (Number.isFinite(d)) r[4] = d;
  if (!r[3] && !r[4] && !r[5]) { r.length = 3; if (r.every((v) => !v)) delete pose[root.id]; }
}

const walkKey = (rig, p) => { // p: 0 Aufsetzen, 1 Durchschwingen; mirror = andere Seite
  const b = builder(rig), { R } = b, f = p % 4 < 2 ? 'l' : 'r', o = f === 'l' ? 'r' : 'l', sx = f === 'l' ? 1 : -1;
  if (p % 2 === 0) {
    b.leg(f, { hip: 28, knee: 4, foot: 8 }); b.leg(o, { hip: -22, knee: 18, foot: -16, toes: 24 });
    b.arm(o, { swing: 28, elbow: 32 }); b.arm(f, { swing: -24, elbow: 10 });
    b.rot(R.chest, 2, -7 * sx, 0); b.rot(R.head, 0, 4 * sx, 0);
  } else {
    b.leg(f, { hip: 2, knee: 6 }); b.leg(o, { hip: 18, knee: 58, foot: -8 });
    b.arm(o, { swing: 4, elbow: 18 }); b.arm(f, { swing: 2, elbow: 18 });
    b.rot(R.chest, 2, 0, 0);
  }
  return b.ground();
};

// Vierbeiner: die diagonalen Beinpaare schwingen gemeinsam (Trab)
const trotKey = (rig, p) => {
  const pose = {}, by = new Map(rig.bones.map((b) => [b.name.toLowerCase(), b.id])), set = (n, x, y = 0) => { if (by.has(n)) pose[by.get(n)] = [x, y, 0]; };
  const A = [['vorder', 'links'], ['hinter', 'rechts']], B = [['vorder', 'rechts'], ['hinter', 'links']], [f, o] = p < 2 ? [A, B] : [B, A];
  const leg = ([end, s], up, low, paw) => { set(`${end}bein ${s}`, up); set(`${end}bein unten ${s}`, low); set(`${end}pfote ${s}`, paw); };
  if (p % 2 === 0) { f.forEach((l) => leg(l, -24, 4, 6)); o.forEach((l) => leg(l, 20, 10, 14)); } else { f.forEach((l) => leg(l, -2, 4, 0)); o.forEach((l) => leg(l, -14, 52, 10)); }
  set('kopf', p % 2 ? 3 : -2); set('schwanz', 0, p < 2 ? 10 : -10);
  groundPose(rig, pose);
  return pose;
};
const wagKey = (rig, s) => Object.fromEntries(rig.bones.filter((b) => /^schwanz/i.test(b.name)).map((b, i) => [b.id, [0, s * Math.max(14, 28 - i * 6), 0]]));

/** Vorlagen, die zu diesem Skelett passen */
export function presetsFor(rig) {
  const R = roles(rig), has = (re) => rig.bones.some((b) => re.test(b.name));
  return PRESETS.filter((p) => (p.animal === 'legs' ? has(/^vorderbein/i) && has(/^hinterbein/i) : p.animal === 'tail' ? has(/^schwanz/i) : R.l.upperArm && R.l.thigh));
}

/** id, Name, keys(rig) -> Liste von Posen; eine Pose = Standbild, mehrere = Bewegung in Schleife */
export const PRESETS = [
  { id: 'stand', name: 'Stehen (Arme unten)', keys: (rig) => { const b = builder(rig); b.arm('l', { elbow: 8 }); b.arm('r', { elbow: 8 }); return [b.pose]; } },
  { id: 'sit', name: 'Sitzen', keys: (rig) => { const b = builder(rig); for (const s of ['l', 'r']) { b.leg(s, { hip: 88, knee: 88 }); b.arm(s, { swing: 26, elbow: 48 }); } return [b.ground()]; } },
  { id: 'crouch', name: 'Hocke', keys: (rig) => { const b = builder(rig); for (const s of ['l', 'r']) { b.leg(s, { hip: 100, knee: 125, foot: 25 }); b.arm(s, { swing: 50, elbow: 45 }); } b.rot(b.R.belly || b.R.root, 14, 0, 0); b.rot(b.R.chest, 12, 0, 0); b.rot(b.R.neck || b.R.head, -18, 0, 0); return [b.ground()]; } },
  { id: 'fight', name: 'Deckung (Fäuste hoch)', keys: (rig) => { const b = builder(rig); b.arm('l', { swing: 55, out: 14, elbow: 100, grip: 1 }); b.arm('r', { swing: 32, out: 14, elbow: 118, grip: 1 }); b.leg('l', { hip: 24, knee: 22, foot: 2 }); b.leg('r', { hip: -14, knee: 22, foot: -8, toes: 14 }); b.rot(b.R.chest, 6, -14, 0); b.rot(b.R.head, 0, 12, 0); return [b.ground()]; } },
  { id: 'walk', name: 'Laufen (Animation)', steps: 2, keys: (rig) => [0, 1, 2, 3].map((p) => walkKey(rig, p)) },
  { id: 'wave', name: 'Winken (Animation)', steps: 3, keys: (rig) => [35, -10].map((z) => {
    const b = builder(rig); b.arm('l', { elbow: 8 });
    b.arm('r', { swing: 0, out: 100, elbow: 0, grip: 0 });
    const f = b.R.r.foreArm;
    if (f) { const d = boneDir(rig, f), sideways = Math.abs(d.x) > 0.7; b.pose[f.id] = sideways ? [0, 0, -75 + z] : [0, 0, -75 + z]; }
    else if (b.R.r.upperArm) b.pose[b.R.r.upperArm.id][2] += z;
    b.rot(b.R.head, 0, 0, 5);
    return b.pose;
  }) },
  { id: 'trot', animal: 'legs', name: 'Laufen (Animation)', steps: 2, keys: (rig) => [0, 1, 2, 3].map((p) => trotKey(rig, p)) },
  { id: 'wag', animal: 'tail', name: 'Schwanz wedeln (Animation)', steps: 2, keys: (rig) => [wagKey(rig, 1), wagKey(rig, -1)] },
];
