// Bild → Voxel: Ansichten-Schnitt (Silhouetten), Extrudieren und Tiefenkarte.
// Ergebnis immer [[x,y,z,r,g,b]] mit y = oben, z+ = vorne (wie applyImport erwartet).

/** Bild in ImageData (optional skaliert) */
export function toImageData(src, w = src.width, h = src.height, smooth = true) {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w)); c.height = Math.max(1, Math.round(h));
  const g = c.getContext('2d', { willReadFrequently: true });
  g.imageSmoothingEnabled = smooth;
  g.imageSmoothingQuality = 'high';
  g.drawImage(src, 0, 0, c.width, c.height);
  return g.getImageData(0, 0, c.width, c.height);
}

/**
 * Hintergrund-Maske (Uint8 0/255) aus ImageData.
 * mode: 'auto' (Transparenz, sonst Eckfarbe) | 'alpha' | 'corner' | 'none'
 */
export function makeMask(id, mode = 'auto', tol = 40) {
  const { width: w, height: h, data: d } = id, n = w * h, m = new Uint8Array(n);
  let transparent = 0;
  for (let i = 0; i < n; i++) if (d[i * 4 + 3] < 128) transparent++;
  if (mode === 'auto') mode = transparent > n * 0.01 ? 'alpha' : 'corner';
  if (mode === 'none') { m.fill(255); return { mask: m, mode }; }
  if (mode === 'alpha') { for (let i = 0; i < n; i++) m[i] = d[i * 4 + 3] >= 128 ? 255 : 0; return { mask: m, mode }; }
  // Eckfarbe: Median der vier Ecken; Hintergrund per Flutfüllung vom Rand (Innenflächen gleicher Farbe bleiben)
  const corners = [0, w - 1, (h - 1) * w, n - 1].map((i) => [d[i * 4], d[i * 4 + 1], d[i * 4 + 2]]);
  const bg = [0, 1, 2].map((c) => corners.map((x) => x[c]).sort((a, b) => a - b)[1]);
  const t2 = tol * tol * 3;
  const isBg = (i) => { const r = d[i * 4] - bg[0], g = d[i * 4 + 1] - bg[1], b = d[i * 4 + 2] - bg[2]; return r * r + g * g + b * b <= t2 || d[i * 4 + 3] < 128; };
  m.fill(255);
  const st = [];
  for (let x = 0; x < w; x++) st.push(x, (h - 1) * w + x);
  for (let y = 0; y < h; y++) st.push(y * w, y * w + w - 1);
  while (st.length) {
    const i = st.pop();
    if (!m[i] || !isBg(i)) continue;
    m[i] = 0;
    const x = i % w, y = (i / w) | 0;
    if (x > 0) st.push(i - 1);
    if (x < w - 1) st.push(i + 1);
    if (y > 0) st.push(i - w);
    if (y < h - 1) st.push(i + w);
  }
  return { mask: m, mode, bg };
}

/** Bild + Maske → zugeschnittenes Canvas mit Alpha = Maske */
export function cutout(id, mask) {
  const { width: w, height: h } = id;
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (mask[y * w + x]) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  if (x1 < 0) return null;
  const cw = x1 - x0 + 1, ch = y1 - y0 + 1;
  const c = document.createElement('canvas');
  c.width = cw; c.height = ch;
  const g = c.getContext('2d');
  const out = g.createImageData(cw, ch);
  for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) {
    const si = (y + y0) * w + x + x0, di = y * cw + x;
    out.data[di * 4] = id.data[si * 4]; out.data[di * 4 + 1] = id.data[si * 4 + 1]; out.data[di * 4 + 2] = id.data[si * 4 + 2];
    out.data[di * 4 + 3] = mask[si];
  }
  g.putImageData(out, 0, 0);
  return { canvas: c, x0, y0, w: cw, h: ch };
}

/** Ausschnitt auf Rastergröße bringen: { w, h, rgb(Uint8 w*h*3), on(Uint8 w*h) } */
function grid(cut, gw, gh, smooth) {
  const id = toImageData(cut.canvas, gw, gh, smooth);
  const n = gw * gh, rgb = new Uint8Array(n * 3), on = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    on[i] = id.data[i * 4 + 3] >= 128 ? 1 : 0;
    rgb[i * 3] = id.data[i * 4]; rgb[i * 3 + 1] = id.data[i * 4 + 1]; rgb[i * 3 + 2] = id.data[i * 4 + 2];
  }
  return { w: gw, h: gh, rgb, on };
}

/**
 * Silhouetten-Schnitt aus bis zu drei Ansichten.
 * views: { front, side, top } – jeweils { cut } (aus cutout). Vorne = Kamera bei +z, Seite = Kamera rechts (+x), Oben = Kamera über dem Modell.
 * opts: { height (Voxel), depth (nur ohne Seite/Oben), smooth }
 */
export function carveViews(views, opts = {}) {
  const { front, side, top } = views;
  if (!front && !side) throw new Error('Mindestens Vorder- oder Seitenansicht nötig');
  const smooth = opts.smooth !== false;
  const H = Math.max(1, Math.round(opts.height || 32));
  // Abmessungen aus den Seitenverhältnissen
  let X, Z;
  const base = front || side;
  if (front) X = Math.max(1, Math.round((H * front.cut.w) / front.cut.h));
  if (side) Z = Math.max(1, Math.round((H * side.cut.w) / side.cut.h));
  if (top) {
    if (!X) X = Math.max(1, Math.round((Z * top.cut.w) / top.cut.h));
    if (!Z) Z = Math.max(1, Math.round((X * top.cut.h) / top.cut.w));
  }
  if (!X) X = Math.max(1, Math.round(opts.depth || Z));
  if (!Z) Z = Math.max(1, Math.round(opts.depth || Math.max(1, Math.round(X / 3))));
  void base;
  if (X * H * Z > 256 ** 3) throw new Error('Zu groß – Höhe verringern');
  const F = front && grid(front.cut, X, H, smooth);
  const S = side && grid(side.cut, Z, H, smooth);
  const T = top && grid(top.cut, X, Z, smooth);
  // Pixel-Index je Ansicht (Bild-y läuft nach unten)
  const fi = (x, y) => (H - 1 - y) * X + x;
  const si = (y, z) => (H - 1 - y) * Z + (Z - 1 - z); // links im Seitenbild = vorne (z groß)
  const ti = (x, z) => z * X + x; // unten im Draufsicht-Bild = vorne
  const solid = new Uint8Array(X * H * Z);
  const idx = (x, y, z) => (y * Z + z) * X + x;
  for (let y = 0; y < H; y++) for (let z = 0; z < Z; z++) for (let x = 0; x < X; x++) {
    if (F && !F.on[fi(x, y)]) continue;
    if (S && !S.on[si(y, z)]) continue;
    if (T && !T.on[ti(x, z)]) continue;
    solid[idx(x, y, z)] = 1;
  }
  const at = (x, y, z) => x >= 0 && y >= 0 && z >= 0 && x < X && y < H && z < Z && solid[idx(x, y, z)];
  const col = (G, i) => [G.rgb[i * 3], G.rgb[i * 3 + 1], G.rgb[i * 3 + 2]];
  const out = [];
  for (let y = 0; y < H; y++) for (let z = 0; z < Z; z++) for (let x = 0; x < X; x++) {
    if (!solid[idx(x, y, z)]) continue;
    // Farbe aus der Ansicht, die diesen Voxel sieht (vorne > oben > Seite > vorne als Ersatz)
    let c;
    const seenFront = !at(x, y, z + 1), seenTop = !at(x, y + 1, z), seenSide = !at(x + 1, y, z) || !at(x - 1, y, z);
    if (F && seenFront) c = col(F, fi(x, y));
    else if (T && seenTop) c = col(T, ti(x, z));
    else if (S && seenSide) c = col(S, si(y, z));
    else if (F) c = col(F, fi(x, y));
    else if (S) c = col(S, si(y, z));
    else c = col(T, ti(x, z));
    out.push([x, y, z, ...c]);
  }
  return { voxels: out, dims: [X, H, Z] };
}

/**
 * Tiefenkarte → Voxel.
 * depth: { width, height, data } (0..255, hell = nah) passend zum Originalbild; mask: Uint8 (0/255) in Originalgröße.
 * opts: { height (Voxel), depth (Voxel), mode: 'relief' | 'sym', smooth }
 */
export function depthToVoxels(id, depthImg, mask, opts = {}) {
  const cut = cutout(id, mask);
  if (!cut) throw new Error('Kein Objekt gefunden (Maske leer)');
  const H = Math.max(1, Math.round(opts.height || 48));
  const X = Math.max(1, Math.round((H * cut.w) / cut.h));
  const D = Math.max(1, Math.round(opts.depth || Math.round(Math.min(X, H) * 0.6)));
  const G = grid(cut, X, H, opts.smooth !== false);
  // Tiefe auf das Raster mitteln (nur Objektpixel)
  const dw = depthImg.width, dh = depthImg.height, dd = depthImg.data, ch = dd.length / (dw * dh);
  const sx = id.width / dw, sy = id.height / dh;
  const sum = new Float32Array(X * H), cnt = new Uint32Array(X * H);
  for (let y = cut.y0; y < cut.y0 + cut.h; y++) for (let x = cut.x0; x < cut.x0 + cut.w; x++) {
    if (!mask[y * id.width + x]) continue;
    const gx = Math.min(X - 1, Math.floor(((x - cut.x0) / cut.w) * X)), gy = Math.min(H - 1, Math.floor(((y - cut.y0) / cut.h) * H));
    const dx = Math.min(dw - 1, Math.floor(x / sx)), dy = Math.min(dh - 1, Math.floor(y / sy));
    sum[gy * X + gx] += dd[(dy * dw + dx) * ch];
    cnt[gy * X + gx]++;
  }
  const vals = [];
  for (let i = 0; i < X * H; i++) if (G.on[i] && cnt[i]) vals.push(sum[i] / cnt[i]);
  if (!vals.length) throw new Error('Keine Tiefenwerte');
  const sorted = [...vals].sort((a, b) => a - b);
  const lo = sorted[Math.floor(sorted.length * 0.02)], hi = sorted[Math.floor(sorted.length * 0.98)];
  const span = Math.max(1e-6, hi - lo);
  const out = [];
  const sym = opts.mode === 'sym';
  for (let gy = 0; gy < H; gy++) for (let gx = 0; gx < X; gx++) {
    const i = gy * X + gx;
    if (!G.on[i]) continue;
    const t = cnt[i] ? Math.min(1, Math.max(0, (sum[i] / cnt[i] - lo) / span)) : 0;
    const y = H - 1 - gy, rgb = [G.rgb[i * 3], G.rgb[i * 3 + 1], G.rgb[i * 3 + 2]];
    if (sym) {
      const T = Math.max(1, Math.round((0.12 + 0.88 * t) * D)), z0 = Math.floor((D - T) / 2);
      for (let z = z0; z < z0 + T; z++) out.push([gx, y, z, ...rgb]);
    } else {
      const h = 1 + Math.round(t * (D - 1));
      for (let z = 0; z < h; z++) out.push([gx, y, z, ...rgb]);
    }
  }
  return { voxels: out, dims: [X, H, D] };
}
