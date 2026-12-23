// Anatomische Grundfigur in T-Pose – Vorlage für neue Projekte.
// Der Körper ist ein Distanzfeld aus Knochen- und Muskelformen (Maße als Anteil der Körperhöhe, nach
// üblichen Körpermaß-Tabellen: Knie 0.285, Schritt 0.47, Schulter 0.82, Kinn 0.87, Spannweite ≈ Höhe).
// Berechnet wird nur eine Körperhälfte und dann gespiegelt – die Figur ist exakt symmetrisch.
// Blick nach +z, Füße auf y = 0, Handflächen nach unten.

const lerp = (a, b, t) => a + (b - a) * t;
const smin = (a, b, k) => { const h = Math.max(k - Math.abs(a - b), 0) / k; return Math.min(a, b) - h * h * k * 0.25; };

// Ellipsoid (Näherung, am Rand genau genug)
const ell = (c, r) => (x, y, z) => {
  const px = x - c[0], py = y - c[1], pz = z - c[2];
  const k0 = Math.hypot(px / r[0], py / r[1], pz / r[2]);
  if (k0 < 1e-6) return -Math.min(r[0], r[1], r[2]);
  const k1 = Math.hypot(px / (r[0] * r[0]), py / (r[1] * r[1]), pz / (r[2] * r[2]));
  return (k0 * (k0 - 1)) / k1;
};
// Knochen/Muskelstrang: Kapsel mit zwei Radien; s = Streckung des Querschnitts je Achse (z. B. flach)
const cone = (a, b, ra, rb, s = [1, 1, 1]) => {
  const d = [(b[0] - a[0]) / s[0], (b[1] - a[1]) / s[1], (b[2] - a[2]) / s[2]], l2 = d[0] ** 2 + d[1] ** 2 + d[2] ** 2, m = Math.min(...s);
  return (x, y, z) => {
    const px = (x - a[0]) / s[0], py = (y - a[1]) / s[1], pz = (z - a[2]) / s[2];
    const t = Math.max(0, Math.min(1, (px * d[0] + py * d[1] + pz * d[2]) / l2));
    return (Math.hypot(px - d[0] * t, py - d[1] * t, pz - d[2] * t) - lerp(ra, rb, t)) * m;
  };
};
const blend = (parts, k) => (x, y, z) => { let d = parts[0](x, y, z); for (let i = 1; i < parts.length; i++) d = smin(d, parts[i](x, y, z), k); return d; };

/** Distanzfeld des Körpers; f = 0 männlich … 1 weiblich. Nur für x >= 0 gedacht. */
export function humanField(f = 0.5) {
  const m = 1 - f; // Muskelbetonung
  const sx = lerp(0.116, 0.097, f); // Schultergelenk
  const ay = 0.814, az = -0.012; // Höhe/Tiefe der Arme
  const lr = lerp(1.1, 0.92, f); // Gliedmaßen-Stärke
  const hipX = lerp(0.051, 0.054, f);

  // ---- Rumpf ----
  const torso = blend([
    ell([0, 0.735, -0.006], [lerp(0.095, 0.081, f), 0.102, lerp(0.065, 0.056, f)]), // Brustkorb
    cone([0, 0.8, -0.012], [sx - 0.008, 0.81, -0.014], lerp(0.036, 0.031, f), lerp(0.032, 0.027, f)), // Schultergürtel
    cone([0, 0.665, 0], [0, 0.575, 0.002], lerp(0.055, 0.049, f), lerp(0.054, 0.052, f), [lerp(1.4, 1.26, f), 1, 1]), // Bauch/Taille
    ell([0, 0.532, -0.003], [lerp(0.086, 0.099, f), 0.056, 0.058]), // Becken
    cone([lerp(0.058, 0.05, f), 0.655, 0.006], [lerp(0.064, 0.066, f), 0.555, 0.008], lerp(0.023, 0.017, f), 0.02), // schräge Bauchmuskeln
  ], 0.035);
  const torsoMuscles = blend([
    cone([0, 0.868, -0.018], [0.078, 0.822, -0.02], lerp(0.027, 0.02, f), 0.015), // Trapez
    cone([lerp(0.083, 0.066, f), 0.768, -0.026], [0.05, 0.655, -0.03], lerp(0.034, 0.026, f), 0.02), // breiter Rückenmuskel
    ell([0.036, 0.79, -0.046], [0.04, 0.045, 0.022]), // Schulterblatt
    cone([0.02, 0.7, -0.05], [0.019, 0.57, -0.04], 0.016, 0.018), // Rückenstrecker (Wirbelsäule bleibt als Rinne)
    ell([0.046, 0.5, -0.036], [lerp(0.044, 0.05, f), lerp(0.048, 0.052, f), lerp(0.044, 0.049, f)]), // Gesäß
  ], 0.012);
  const front = [
    ell([0.041, 0.764, 0.041], [0.04, 0.034, lerp(0.025, 0.014, f)]), // Brustmuskel
    cone([0.05, 0.768, 0.036], [sx + 0.004, 0.806, 0.004], lerp(0.023, 0.015, f), 0.017), // … zum Oberarm hin
    ...[[0.69, 0.016], [0.66, 0.016], [0.629, 0.017], [0.583, 0.032]].map(([y, h]) => ell([0.0205, y, 0.0475 - 0.009 * f], [0.0185, h, lerp(0.0165, 0.0095, f)])), // gerader Bauchmuskel in Segmenten
  ];
  if (f > 0.3) { const b = (f - 0.3) / 0.7; front.push(ell([0.042, 0.738, 0.042], [0.029 + 0.005 * b, 0.028 + 0.006 * b, 0.018 + 0.014 * b])); }
  const frontField = blend(front, 0.006);

  // ---- Arm (waagerecht, entlang x) ----
  const ex = sx + lerp(0.168, 0.17, f), wx = ex + 0.135; // Ellbogen, Handgelenk
  const arm = blend([
    cone([sx, ay, az], [ex, ay - 0.002, az], 0.03 * lr, 0.0205 * lr), // Oberarm
    ell([sx + 0.02, ay + 0.002, az], [0.046, lerp(0.037, 0.031, f), lerp(0.038, 0.031, f)]), // Deltamuskel
    ell([sx + 0.098, ay + 0.005, az + 0.011], [0.05, 0.022 * lr, lerp(0.023, 0.018, f)]), // Bizeps
    ell([sx + 0.092, ay - 0.004, az - 0.013], [0.056, 0.022 * lr, lerp(0.022, 0.017, f)]), // Trizeps
    cone([ex - 0.004, ay - 0.002, az], [ex + 0.04, ay - 0.001, az + 0.002], 0.021 * lr, 0.0255 * lr), // Ellbogen → Unterarm-Bauch
    cone([ex + 0.04, ay - 0.001, az + 0.002], [wx, ay, az + 0.004], 0.0255 * lr, 0.0145 * lr, [1, 0.92, 1.12]), // Unterarm, zum Handgelenk flacher
  ], 0.014);
  const hz = az + 0.004;
  const palm = cone([wx + 0.012, ay, hz], [wx + 0.046, ay, hz], 0.0125, 0.0135, [1, 0.8, 1.75]);

  // ---- Bein ----
  const kx = hipX + 0.001, fx = hipX + 0.004; // Knie, Knöchel
  const leg = blend([
    cone([hipX, 0.488, -0.002], [kx, 0.3, 0.002], 0.052, 0.034), // Oberschenkel
    ell([hipX - 0.018, 0.43, -0.004], [0.032, 0.07, 0.036]), // Adduktoren (Innenseite)
    ell([hipX + 0.006, 0.4, 0.014], [0.039 * lr, 0.09, 0.036]), // Quadrizeps
    ell([hipX + 0.026, 0.49, -0.002], [lerp(0.023, 0.029, f), 0.088, 0.036]), // seitliche Hüfte
    ell([kx - 0.013, 0.322, 0.015], [0.016, 0.026, 0.017]), // innerer Schenkelmuskel über dem Knie
    ell([kx + 0.013, 0.332, 0.014], [0.015, 0.03, 0.016]), // äußerer
    ell([hipX, 0.395, -0.019], [0.033, 0.08, 0.03]), // Beinbeuger
    ell([kx, 0.286, 0.013], [0.021, 0.023, 0.021]), // Kniescheibe
    cone([kx, 0.27, 0], [fx, 0.045, -0.01], 0.0285 * lr, 0.017), // Schienbein
    ell([kx - 0.011, 0.208, -0.019], [0.0215, 0.054, 0.026]), // Wade innen (tiefer)
    ell([kx + 0.011, 0.218, -0.017], [0.0205, 0.048, 0.024]), // Wade außen (höher)
    cone([fx, 0.12, -0.026], [fx, 0.03, -0.027], 0.008, 0.009), // Achillessehne
    ell([fx - 0.015, 0.044, -0.008], [0.007, 0.009, 0.009]), // Innenknöchel
    ell([fx + 0.016, 0.039, -0.012], [0.007, 0.009, 0.009]), // Außenknöchel
  ], 0.014);
  const foot = blend([
    ell([fx, 0.017, -0.027], [0.0185, 0.021, 0.021]), // Ferse
    cone([fx, 0.034, -0.004], [fx + 0.004, 0.014, 0.062], 0.02, 0.013, [1.05, 1, 1]), // Rist
    ell([fx + 0.007, 0.01, 0.06], [0.0295, 0.0125, 0.027]), // Ballen
    ell([fx - 0.006, 0.008, 0.088], [0.012, 0.0095, 0.016]), // großer Zeh
    ell([fx + 0.016, 0.006, 0.079], [0.0165, 0.008, 0.015]), // kleine Zehen
  ], 0.012);

  // ---- Hals und Kopf ----
  const nk = lerp(0.0315, 0.026, f);
  const neck = blend([
    cone([0, 0.89, -0.014], [0, 0.82, -0.016], nk, nk * 1.1),
    cone([0.028, 0.902, -0.012], [0.008, 0.826, 0.012], 0.0085, 0.0075), // Kopfnicker-Muskel
  ], 0.012);
  const hw = lerp(1, 0.95, f);
  const skull = blend([
    ell([0, 0.949, -0.008], [0.0435 * hw, 0.0505, 0.054]), // Schädel
    ell([0, 0.914, 0.014], [0.0355 * hw, 0.04, 0.0335]), // Gesicht
    cone([0.024 * hw, 0.9, 0.002], [0.007, 0.881, 0.036], lerp(0.0135, 0.011, f), 0.0105), // Unterkiefer
    cone([0.01, 0.9435, 0.0455], [0.027 * hw, 0.942, 0.035], lerp(0.0075, 0.006, f), 0.0065), // Brauenbogen
    ell([0.0255 * hw, 0.92, 0.031], [0.011, 0.009, 0.011]), // Jochbein
  ], 0.014);
  const faceParts = blend([
    cone([0, 0.936, 0.049], [0, 0.9135, 0.061], 0.0045, 0.0075), // Nasenrücken
    ell([0.0075, 0.911, 0.051], [0.0055, 0.0045, 0.0065]), // Nasenflügel
    ell([0, 0.8975, 0.0465], [0.0145, 0.0065, 0.0085]), // Lippen
    ell([0, 0.879, 0.0425], [0.0115, 0.0085, 0.0085]), // Kinn
  ], 0.005);
  const ear = ell([0.046 * hw, 0.923, -0.008], [0.0075, 0.016, 0.0095]);
  const socket = ell([0.0185, 0.9315, 0.054], [0.0115, 0.0085, 0.0185]);
  const eye = ell([0.0185, 0.9315, 0.0315], [0.0095, 0.0085, 0.0095]);

  const body = (x, y, z) => {
    let d = smin(torso(x, y, z), torsoMuscles(x, y, z), 0.012);
    d = smin(d, frontField(x, y, z), lerp(0.006, 0.014, f));
    d = smin(d, leg(x, y, z), 0.014);
    d = smin(d, foot(x, y, z), 0.014);
    d = smin(d, arm(x, y, z), 0.02);
    d = smin(d, palm(x, y, z), 0.012);
    d = smin(d, neck(x, y, z), 0.018);
    let h = Math.max(skull(x, y, z), -socket(x, y, z));
    h = smin(h, faceParts(x, y, z), 0.006);
    h = Math.min(h, eye(x, y, z));
    h = smin(h, ear(x, y, z), 0.003);
    return smin(d, h, 0.01);
  };
  body.hand = { x: wx, y: ay, z: hz };
  return body;
}

const SIDES = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];

export const HUMAN_SKIN = '#d9a382';

/** Arbeitsbereich für eine Figur dieser Höhe (X gerade, damit die Symmetrie-Mitte genau passt) */
export function humanWorkspace(height) {
  const even = (v) => Math.min(256, Math.ceil(v / 8) * 8);
  return { x: even(height * 1.12 + 4), y: even(height * 1.06 + 2), z: even(Math.max(16, height * 0.42)) };
}

/**
 * @param {{height?: number, body?: 'male'|'neutral'|'female'}} p
 * @returns {{cells: Array<[number,number,number]>, size: {x,y,z}}}
 */
export function humanCells({ height = 96, body = 'neutral' } = {}) {
  const H = Math.max(24, Math.min(224, Math.round(height)));
  const size = humanWorkspace(H), cx = size.x / 2, cz = Math.round(size.z / 2 - H * 0.02);
  const F = humanField({ male: 0, neutral: 0.45, female: 1 }[body] ?? 0.45);
  const half = new Map(), id = (x, y, z) => (x * 1024 + y) * 1024 + z;
  const X = Math.min(cx, Math.ceil(H * 0.56)), z0 = -Math.ceil(H * 0.12), z1 = Math.ceil(H * 0.13);
  // feine Teile sollen bei kleinen Figuren nicht zwischen die Zellen fallen
  const grow = 0.12 / H;
  for (let y = 0; y < H; y++) for (let x = 0; x < X; x++) {
    const px = (x + 0.5) / H, py = (y + 0.5) / H;
    if (px > 0.2 && (py < 0.74 || py > 0.89)) continue; // dort liegt nur der Arm
    for (let z = z0; z <= z1; z++) if (F(px, py, (z + 0.5) / H) < grow) half.set(id(x, y, z + 512), [x, y, z]);
  }
  // einzelne Löcher zwischen Muskeln schließen (leere Zelle, von mindestens fünf Seiten umgeben)
  const filled = (x, y, z) => half.has(id(x < 0 ? -1 - x : x, y, z + 512));
  for (let pass = 0; pass < 2; pass++) {
    const add = [];
    for (const [x, y, z] of half.values()) for (const [dx, dy, dz] of SIDES) {
      const a = x + dx, b = y + dy, c = z + dz;
      if (a >= 0 && b >= 0 && !filled(a, b, c) && SIDES.reduce((n, d) => n + filled(a + d[0], b + d[1], c + d[2]), 0) >= 5) add.push([a, b, c]);
    }
    for (const c of add) half.set(id(c[0], c[1], c[2] + 512), c);
  }
  // ganz kleine Figuren: sichtbarer Spalt zwischen den Beinen, sonst verschmelzen sie zu einem Block
  if (H < 48) for (const [k, [x, y]] of [...half]) if (x === 0 && y < Math.round(0.46 * H)) half.delete(k);
  // Finger: auf ganze Zellen gelegt, damit sie in jeder Größe getrennt bleiben
  const set = (x, y, z) => half.set(id(x, y, z + 512), [x, y, z]);
  const h = F.hand, hy = Math.round(h.y * H - 0.5), zc = h.z * H, thick = Math.max(1, Math.round(0.0115 * H));
  const bar = (xa, za, xb, zb, w) => {
    const n = Math.max(1, Math.ceil(Math.hypot(xb - xa, zb - za) * 2));
    const dot = (x, z) => { for (let a = 0; a < w; a++) for (let b = 0; b < thick; b++) set(x, hy - (thick >> 1) + b, z + a); };
    let lx = null, lz = null;
    for (let i = 0; i <= n; i++) {
      const x = Math.floor(lerp(xa, xb, i / n)), z = Math.round(lerp(za, zb, i / n));
      if (lx !== null && x !== lx && z !== lz) dot(x, lz); // schräge Schritte über eine Fläche verbinden
      dot(x, z); lx = x; lz = z;
    }
  };
  const xk = (h.x + 0.052) * H, w = Math.max(1, Math.round(0.0105 * H));
  if (H >= 80) {
    // Zeigefinger vorne (+z) … kleiner Finger hinten, leicht gespreizt, mindestens eine Zelle Abstand
    const step = w + 1, zA = Math.round(zc + 1.5 * step - w / 2);
    [0.041, 0.047, 0.043, 0.033].forEach((len, i) => {
      const z = zA - i * step, zr = lerp(zc - w / 2, z, 0.72);
      if (i) bar(xk - 0.012 * H, zr, xk + 0.004 * H, z, w); else bar(xk - 0.03 * H, z, xk, z, w); // Zeigefinger: Handkante ohne Loch zum Daumen
      bar(xk + 0.004 * H, z, xk + len * H, z, w);
    });
    // Daumen: schräg nach vorne, dann mit einer Zelle Abstand neben dem Zeigefinger her (bleibt so einzeln beweglich)
    const zt = zA + w + 1, xm = (h.x + 0.032) * H;
    bar((h.x + 0.012) * H, zc + 0.014 * H, xm, zt, w);
    bar(xm, zt, (h.x + 0.062) * H, zt + 0.009 * H, w);
  } else {
    const hw = Math.max(1, Math.round(0.021 * H));
    for (let z = Math.round(zc) - hw; z < Math.round(zc) + hw; z++) bar(xk - 2, z, xk + (Math.abs(z + 0.5 - zc) < hw * 0.6 ? 0.045 : 0.034) * H, z, 1);
    bar((h.x + 0.016) * H, zc + 0.016 * H, (h.x + 0.05) * H, zc + 0.045 * H, w); // Daumen
  }

  // nur zusammenhängende Zellen behalten (keine losen Krümel an Händen und Ohren), dann spiegeln
  const start = [0, Math.round(0.6 * H), 0], seen = new Set([id(0, start[1], 512)]), stack = [start], cells = [];
  while (stack.length) {
    const [x, y, z] = stack.pop();
    cells.push([cx + x, y, cz + z], [cx - 1 - x, y, cz + z]);
    for (const [dx, dy, dz] of SIDES) {
      const n = id(x + dx, y + dy, z + dz + 512);
      if (x + dx >= 0 && half.has(n) && !seen.has(n)) { seen.add(n); stack.push([x + dx, y + dy, z + dz]); }
    }
  }
  return { cells, size };
}
