// Parametrische Figur: die KI (oder der Nutzer) gibt Körperbau-Werte an, die Geometrie rechnet das Tool.
// Blick nach +z, linke Körperseite = +x (passt zum Auto-Rig). Füße auf y = base.

const clamp01 = (v, d) => { const n = Number(v); return Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : d; };
const lerp = (a, b, t) => a + (b - a) * t;

export const FIGURE_DEFAULTS = {
  height: 32, body: 0.5, weight: 0.4, muscle: 0.3, chest: 0, belly: 0.1, butt: 0.3, head: 1,
  hair: 'short', clothing: 'casual', age: 'adult', arms: 'down',
};

export const FIGURE_COLORS = {
  skin: '#e0ac8a', hair: '#3b2a1e', top: '#3a6ea5', bottom: '#2b2f3a', shoes: '#1f1f22', eyes: '#1b1e26', under: '#b8324f', armor: '#8a8f98',
};

/**
 * @returns {{cells: Array<[number,number,number,string]>, info: string, clothing: string}}
 * Rollen: skin, hair, eyes, top, bottom, shoes, under, armor
 */
export function figureCells(p = {}, { adultAllowed = false, center = [16, 16], base = 0 } = {}) {
  const age = /child|kind|kid|baby|teen|jugend|minder|junge?s? m[aä]dchen|schul/i.test(String(p.age || '')) ? 'young' : 'adult';
  const H = Math.max(12, Math.min(120, Math.round(Number(p.height) || FIGURE_DEFAULTS.height)));
  const fem = clamp01(typeof p.body === 'string' ? ({ female: 1, weiblich: 1, frau: 1, woman: 1, male: 0, mann: 0, maennlich: 0, männlich: 0, man: 0 }[p.body.toLowerCase()] ?? 0.5) : p.body, 0.5);
  const weight = clamp01(p.weight, 0.4), muscle = clamp01(p.muscle, 0.3);
  // Erwachsenen-Merkmale nur bei Erwachsenen
  const chest = age === 'adult' ? clamp01(p.chest, fem > 0.6 ? 0.5 : 0) : 0;
  const butt = age === 'adult' ? clamp01(p.butt, 0.3) : 0;
  const belly = clamp01(p.belly, 0.1);
  const headS = Math.max(0.6, Math.min(1.8, Number(p.head) || (age === 'young' ? 1.35 : 1)));
  let clothing = String(p.clothing || 'casual').toLowerCase();
  if (/nack|nude|naked|none|keine/.test(clothing)) clothing = 'nude';
  else if (/unter|under|bikini|lingerie|badeanzug|swim/.test(clothing)) clothing = 'underwear';
  else if (/kleid|dress|rock|skirt/.test(clothing)) clothing = 'dress';
  else if (/r[uü]st|armor|armour|ritter|knight/.test(clothing)) clothing = 'armor';
  else clothing = 'casual';
  let note = '';
  if (clothing === 'nude' && (age !== 'adult' || !adultAllowed)) {
    note = age !== 'adult' ? ' (junge Figur: immer bekleidet)' : ' (nackt nur mit 18+-Einstellung)';
    clothing = age !== 'adult' ? 'casual' : 'underwear';
  }
  const hair = String(p.hair || 'short').toLowerCase();

  const u = H / 32; // Maßstab: Werte unten sind für 32 Voxel Höhe gedacht
  const cells = new Map();
  const [cx, cz] = center;
  const set = (x, y, z, part) => { const k = `${x},${y},${z}`; if (!cells.has(k) || part === 'hair' || part === 'eyes' || part === 'beard') cells.set(k, [x, y, z, part]); };
  const ell = (c, r, part, filter) => {
    for (let x = Math.floor(c[0] - r[0]); x <= Math.ceil(c[0] + r[0]); x++)
      for (let y = Math.floor(c[1] - r[1]); y <= Math.ceil(c[1] + r[1]); y++)
        for (let z = Math.floor(c[2] - r[2]); z <= Math.ceil(c[2] + r[2]); z++) {
          const d = ((x + 0.5 - c[0]) / r[0]) ** 2 + ((y + 0.5 - c[1]) / r[1]) ** 2 + ((z + 0.5 - c[2]) / r[2]) ** 2;
          if (d <= 1 && (!filter || filter(x, y, z))) set(x, y, z, part);
        }
  };

  // Höhenmarken (Anteile der Gesamthöhe; junge Figuren: größerer Kopf, kürzere Beine)
  const headH = (age === 'young' ? 0.2 : 0.135) * headS;
  const yTop = base + H;
  const yHeadBot = yTop - H * headH;
  const yNeck = yHeadBot - H * 0.035;
  const yShoulder = yNeck - H * 0.015;
  const legs = clamp01(p.legs, 0.5);
  const yCrotch = base + H * (age === 'young' ? 0.42 : lerp(0.36, 0.53, legs));
  const yWaist = lerp(yCrotch, yShoulder, 0.42);
  const yBust = lerp(yCrotch, yShoulder, 0.72);
  const yHip = lerp(yCrotch, yShoulder, 0.12);
  const wk = 0.85 + 0.4 * weight + 0.15 * muscle;
  const halfW = (yy) => {
    const shoulder = lerp(4.4, 3.6, fem) * (0.9 + 0.25 * muscle), chestW = lerp(3.9, 3.4, fem), waist = lerp(3.2, 2.6, fem), hip = lerp(3.3, 4.0, fem);
    let w;
    if (yy <= yHip) w = hip;
    else if (yy <= yWaist) w = lerp(hip, waist, (yy - yHip) / (yWaist - yHip));
    else if (yy <= yBust) w = lerp(waist, chestW, (yy - yWaist) / (yBust - yWaist));
    else w = lerp(chestW, shoulder, Math.min(1, (yy - yBust) / Math.max(1, yShoulder - yBust)));
    return w * u * (age === 'young' ? 0.85 : 1) * wk;
  };
  const halfD = (yy) => {
    let d = 1.9 * u * wk;
    const bt = Math.exp(-(((yy - yWaist) / (3 * u)) ** 2));
    d += belly * 1.8 * u * bt;
    return d;
  };
  // Rumpf: elliptische Scheiben je Höhe
  for (let y = Math.floor(yCrotch); y < Math.ceil(yShoulder); y++) {
    const yy = y + 0.5, w = halfW(yy), d = halfD(yy);
    for (let x = Math.floor(cx - w); x <= Math.ceil(cx + w); x++)
      for (let z = Math.floor(cz - d); z <= Math.ceil(cz + d); z++)
        if (((x + 0.5 - cx) / w) ** 2 + ((z + 0.5 - cz) / d) ** 2 <= 1) set(x, y, z, 'torso');
  }
  // Brust und Gesäß (nur Erwachsene)
  if (chest > 0.05) {
    const r = (1.1 + 1.9 * chest) * u;
    for (const s of [-1, 1]) ell([cx + s * 1.55 * u * wk, yBust - 0.4 * u, cz + halfD(yBust) - r * 0.35], [r, r * 0.9, r * 0.85], 'chest');
  }
  if (butt > 0.05) {
    const r = (1.4 + 2 * butt) * u;
    for (const s of [-1, 1]) ell([cx + s * 1.6 * u * wk, yHip + 0.6 * u, cz - halfD(yHip) + r * 0.45], [r, r, r * 0.8], 'butt');
  }
  // Beine
  const legX = Math.max(1.6 * u, halfW(yHip) * 0.52);
  const thigh = (1.75 + 0.7 * weight + 0.4 * muscle + 0.3 * fem) * u, calf = (1.2 + 0.3 * weight) * u, ankle = 0.95 * u;
  const yKnee = lerp(base, yCrotch, 0.48), yAnkle = base + 1.6 * u;
  for (const s of [-1, 1]) {
    const lx = cx + s * legX;
    for (let y = Math.floor(yAnkle); y < Math.ceil(yCrotch + 1); y++) {
      const yy = y + 0.5;
      const r = yy > yKnee ? lerp(calf, thigh, (yy - yKnee) / (yCrotch - yKnee)) : lerp(ankle, calf, (yy - yAnkle) / (yKnee - yAnkle));
      // innen nicht über die Mitte hinaus (Beine bleiben getrennt)
      for (let x = Math.floor(lx - r); x <= Math.ceil(lx + r); x++)
        for (let z = Math.floor(cz - r); z <= Math.ceil(cz + r); z++)
          if (((x + 0.5 - lx) / r) ** 2 + ((z + 0.5 - cz) / r) ** 2 <= 1 && (s > 0 ? x >= cx : x < cx)) set(x, y, z, 'leg');
    }
    // Fuß
    for (let y = base; y < Math.ceil(yAnkle); y++)
      for (let x = Math.round(lx - ankle - 0.2); x <= Math.round(lx + ankle - 0.3); x++)
        for (let z = Math.floor(cz - ankle); z <= Math.ceil(cz + ankle + 1.8 * u); z++) if (s > 0 ? x >= cx : x < cx) set(x, y, z, 'foot');
  }
  // Arme (mit Abstand zum Rumpf – wichtig für das Auto-Rig)
  let maxW = 0;
  for (let y = Math.floor(yCrotch); y < yShoulder; y++) maxW = Math.max(maxW, halfW(y + 0.5));
  if (chest > 0.05) maxW = Math.max(maxW, 1.55 * u * wk + (1.1 + 1.9 * chest) * u);
  const armR = (1.05 + 0.35 * weight + 0.45 * muscle) * u;
  const yHand = lerp(yCrotch, base, 0.12);
  for (const s of [-1, 1]) {
    if (p.arms === 'tpose' || p.arms === 't') {
      const ay = yShoulder - armR;
      const x0 = cx + s * (halfW(yShoulder - 0.5)), len = H * 0.36;
      for (let t = 0; t <= len; t++) ell([x0 + s * t, ay, cz], [0.8, armR * (t > len - 2 * u ? 1.15 : 1), armR], t > len - 2 * u ? 'hand' : 'arm');
    } else {
      const ax = cx + s * (Math.ceil(maxW) + Math.ceil(armR) + 0.5);
      ell([cx + s * (halfW(yShoulder - 1) + 0.3 * u), yShoulder - armR * 0.7, cz], [armR * 1.6, armR * 1.1, armR * 1.05], 'arm');
      for (let y = Math.floor(yHand); y < Math.ceil(yShoulder - armR * 0.5); y++) {
        const yy = y + 0.5, hand = yy < yHand + 2.2 * u;
        const r = hand ? armR * 1.1 : lerp(armR * 0.8, armR, (yy - yHand) / (yShoulder - yHand));
        for (let x = Math.floor(ax - r); x <= Math.ceil(ax + r); x++)
          for (let z = Math.floor(cz - r); z <= Math.ceil(cz + r); z++)
            if (((x + 0.5 - ax) / r) ** 2 + ((z + 0.5 - cz) / r) ** 2 <= 1) set(x, y, z, hand ? 'hand' : 'arm');
      }
    }
  }
  // Hals und Kopf
  const neckR = (0.95 + 0.3 * muscle) * u;
  for (let y = Math.floor(yNeck - 0.5); y < Math.ceil(yHeadBot + 1); y++)
    for (let x = Math.floor(cx - neckR); x <= Math.ceil(cx + neckR); x++)
      for (let z = Math.floor(cz - neckR); z <= Math.ceil(cz + neckR); z++)
        if (((x + 0.5 - cx) / neckR) ** 2 + ((z + 0.5 - cz) / neckR) ** 2 <= 1) set(x, y, z, 'neck');
  const hc = [cx, (yHeadBot + yTop) / 2, cz + 0.3 * u], hr = [2.35 * u * headS, (yTop - yHeadBot) / 2, 2.5 * u * headS];
  ell(hc, hr, 'head');
  // Augen: vorderste Kopfvoxel auf Augenhöhe
  const eyeY = Math.floor(hc[1] + hr[1] * 0.05);
  for (const s of [-1, 1]) {
    const ex = Math.floor(cx + s * Math.max(1.5, hr[0] * 0.5));
    let ez = null;
    for (const [x, y, z, part] of cells.values()) if (part === 'head' && x === ex && y === eyeY && (ez === null || z > ez)) ez = z;
    if (ez !== null) { set(ex, eyeY, ez, 'eyes'); if (u >= 1.5) set(ex, eyeY + 1, ez, 'eyes'); }
  }
  // Haare: Schale über Kopf oben/hinten
  if (!/none|bald|glatze|keine/.test(hair)) {
    const long = /long|lang/.test(hair), tail = /pony|zopf|tail/.test(hair);
    const sh = [hr[0] + 0.6 * u, hr[1] + 0.7 * u, hr[2] + 0.6 * u];
    for (let x = Math.floor(hc[0] - sh[0]); x <= Math.ceil(hc[0] + sh[0]); x++)
      for (let y = Math.floor(hc[1] - sh[1]); y <= Math.ceil(hc[1] + sh[1]); y++)
        for (let z = Math.floor(hc[2] - sh[2]); z <= Math.ceil(hc[2] + sh[2]); z++) {
          const d = ((x + 0.5 - hc[0]) / sh[0]) ** 2 + ((y + 0.5 - hc[1]) / sh[1]) ** 2 + ((z + 0.5 - hc[2]) / sh[2]) ** 2;
          if (d > 1) continue;
          const back = z + 0.5 < hc[2] - hr[2] * 0.15, top = y + 0.5 > hc[1] + hr[1] * 0.4;
          const front = z + 0.5 > hc[2] + hr[2] * 0.3;
          if (top || (back && y + 0.5 > hc[1] - hr[1] * (long ? 1 : 0.45)) || (front && y + 0.5 > hc[1] + hr[1] * 0.55)) set(x, y, z, 'hair');
        }
    if (long) {
      const yb = yShoulder - 4 * u;
      for (let y = Math.floor(yb); y < hc[1]; y++)
        for (let x = Math.floor(cx - hr[0]); x <= Math.ceil(cx + hr[0] - 1); x++)
          for (let z = Math.floor(hc[2] - hr[2] - 0.5); z <= Math.floor(hc[2] - hr[2] + 0.9 * u); z++) set(x, y, z, 'hair');
    }
    if (tail) {
      const z0 = Math.floor(hc[2] - hr[2] - 1);
      for (let y = Math.floor(hc[1] - 4 * u); y <= Math.floor(hc[1] + hr[1] * 0.4); y++) { set(Math.floor(cx), y, z0, 'hair'); set(Math.floor(cx) - 1, y, z0, 'hair'); }
    }
  }

  // Bart: Schale um die untere Gesichtshälfte
  const beard = String(p.beard || 'none').toLowerCase();
  if (!/none|keine|no|false/.test(beard) && beard) {
    const long = /long|lang|voll|full/.test(beard);
    const sh = [hr[0] + 0.7 * u, hr[1] + 0.6 * u, hr[2] + 0.8 * u];
    for (let x = Math.floor(hc[0] - sh[0]); x <= Math.ceil(hc[0] + sh[0]); x++)
      for (let y = Math.floor(hc[1] - sh[1]); y <= Math.floor(hc[1] - hr[1] * 0.15); y++)
        for (let z = Math.floor(hc[2]); z <= Math.ceil(hc[2] + sh[2]); z++) {
          const d = ((x + 0.5 - hc[0]) / sh[0]) ** 2 + ((y + 0.5 - hc[1]) / sh[1]) ** 2 + ((z + 0.5 - hc[2]) / sh[2]) ** 2;
          if (d <= 1 && z + 0.5 > hc[2] + hr[2] * 0.1) set(x, y, z, 'beard');
        }
    if (long) {
      const zf = Math.floor(hc[2] + hr[2] * 0.6);
      const len = Math.round(H * 0.12);
      for (let i = 0; i < len; i++) {
        const y = Math.floor(hc[1] - hr[1]) - i, w = Math.max(1, Math.round(hr[0] * 0.8 * (1 - i / (len + 2))));
        for (let x = Math.floor(cx - w); x < Math.ceil(cx + w); x++) for (let z = zf; z <= zf + Math.max(1, Math.round(u)); z++) set(x, y, z, 'beard');
      }
    }
  }

  // Rollen (Farben) nach Kleidung zuordnen
  const yUnderTop = yHip + 2.2 * u, yUnderBot = yCrotch - 1.4 * u;
  const out = [];
  for (const [x, y, z, part] of cells.values()) {
    let role = 'skin';
    if (part === 'hair') role = 'hair';
    else if (part === 'beard') role = 'beard';
    else if (part === 'eyes') role = 'eyes';
    else if (clothing === 'nude') role = 'skin';
    else if (part === 'foot') role = clothing === 'underwear' ? 'skin' : 'shoes';
    else if (clothing === 'underwear') {
      if ((part === 'torso' || part === 'butt' || part === 'leg') && y >= yUnderBot && y < yUnderTop) role = 'under';
      else if (part === 'chest' || (part === 'torso' && fem > 0.5 && y >= yBust - 2 * u && y < yBust + 1.4 * u)) role = 'under';
    } else if (clothing === 'armor') {
      if (['torso', 'chest', 'butt', 'arm', 'neck'].includes(part)) role = 'armor';
      else if (part === 'leg') role = 'bottom';
    } else if (clothing === 'dress') {
      if (['torso', 'chest', 'butt'].includes(part) || (part === 'arm' && y > yBust)) role = 'top';
      else if (part === 'leg' && y > yKnee) role = 'top';
    } else {
      if (['torso', 'chest'].includes(part) && y >= yHip + 1.2 * u) role = 'top';
      else if (part === 'arm' && y > lerp(yHand, yShoulder, 0.55)) role = 'top';
      else if (['torso', 'butt', 'leg'].includes(part)) role = 'bottom';
    }
    out.push([x, y, z, role]);
  }
  // Rock: Kegel um die Beine
  if (clothing === 'dress') {
    for (let y = Math.floor(yKnee); y < Math.ceil(yHip + u); y++) {
      const t = (y - yKnee) / Math.max(1, yHip + u - yKnee), r = lerp(halfW(yHip) + 2 * u, halfW(yHip) + 0.3 * u, t), rd = lerp(halfD(yHip) + 2 * u, halfD(yHip) + 0.6 * u, t);
      for (let x = Math.floor(cx - r); x <= Math.ceil(cx + r); x++)
        for (let z = Math.floor(cz - rd); z <= Math.ceil(cz + rd); z++) {
          const d = ((x + 0.5 - cx) / r) ** 2 + ((z + 0.5 - cz) / rd) ** 2;
          if (d <= 1 && d > 0.55) out.push([x, y, z, 'top']);
        }
    }
  }
  const info = `Figur ${H} hoch, ${fem > 0.6 ? 'weiblich' : fem < 0.4 ? 'männlich' : 'neutral'}, Kleidung: ${{ nude: 'nackt', underwear: 'Unterwäsche', dress: 'Kleid', armor: 'Rüstung', casual: 'Alltag' }[clothing]}${note}`;
  return { cells: out, info, clothing };
}
