// Parametrische Gegenstände: Waffen, Schilde und Möbel/Requisiten.
// Die KI wählt nur Typ und Werte, die Form rechnet dieser Code exakt (wie bei gen-figure).
// Waffen stehen aufrecht in der xy-Ebene (Spitze oben), Mitte bei [cx, cz], unten auf y = base.

export const ITEM_COLORS = {
  metal: '#b9bec6', edge: '#e6e9ee', dark: '#7d838c', iron: '#55595f',
  handle: '#6b4a2b', wrap: '#3a2a1e', gold: '#c9a23a', gem: '#c0303a',
  wood: '#9a6a3c', wood_dark: '#6a4524', cloth: '#7a2a2a', pad: '#e8e2d4',
  string: '#e8e0c8', fire: '#ffb030', flame: '#ff6a1a',
  book1: '#7a2a2a', book2: '#2a4a7a', book3: '#2f6a3a',
};
export const ITEM_ROLE_NAMES = {
  metal: 'Metall', edge: 'Schneide', dark: 'Metall dunkel', iron: 'Eisen', handle: 'Griff', wrap: 'Wicklung',
  gold: 'Gold', gem: 'Edelstein', wood: 'Holz', wood_dark: 'Holz dunkel', cloth: 'Stoff', pad: 'Polster',
  string: 'Sehne', fire: 'Feuer', flame: 'Flamme', book1: 'Buch rot', book2: 'Buch blau', book3: 'Buch grün',
};

const TYPES = {
  sword: ['schwert', 'langschwert', 'claymore', 'katana', 'säbel', 'saebel', 'klinge', 'blade', 'longsword'],
  dagger: ['dolch', 'messer', 'knife', 'kurzschwert'],
  axe: ['axt', 'beil', 'streitaxt', 'hatchet', 'battleaxe'],
  hammer: ['hammer', 'kriegshammer', 'warhammer'],
  mace: ['streitkolben', 'keule', 'morgenstern', 'club'],
  spear: ['speer', 'lanze', 'pike', 'hellebarde', 'halberd', 'trident', 'dreizack'],
  staff: ['stab', 'zauberstab', 'magierstab', 'wand', 'stock'],
  bow: ['bogen', 'langbogen'],
  shield: ['schild', 'kite_shield', 'buckler'],
  chest: ['truhe', 'schatztruhe', 'kiste_truhe', 'treasure'],
  barrel: ['fass', 'tonne'],
  crate: ['kiste', 'box', 'holzkiste'],
  table: ['tisch'],
  chair: ['stuhl', 'hocker', 'stool'],
  bed: ['bett'],
  torch: ['fackel'],
  shelf: ['regal', 'bücherregal', 'bookshelf', 'bookcase'],
};
export const ITEM_TYPES = Object.keys(TYPES);

export function normalizeItemType(t) {
  const s = String(t || '').toLowerCase().trim();
  if (TYPES[s]) return s;
  for (const [k, list] of Object.entries(TYPES)) if (list.includes(s)) return k;
  for (const [k, list] of Object.entries(TYPES)) if (list.some((w) => s.includes(w)) || s.includes(k)) return k;
  return null;
}

const DEFAULT_LEN = { sword: 32, dagger: 16, axe: 30, hammer: 28, mace: 26, spear: 44, staff: 40, bow: 32, shield: 22, chest: 12, barrel: 12, crate: 10, table: 16, chair: 12, bed: 20, torch: 10, shelf: 16 };

/**
 * @returns {{cells: Array<[number,number,number,string]>, info: string, type: string}}
 */
export function itemCells(p = {}, { center = [16, 16], base = 0 } = {}) {
  const type = normalizeItemType(p.type ?? p.kind ?? p.item);
  if (!type) throw new Error(`Unbekannter Gegenstand „${p.type}“ – möglich: ${ITEM_TYPES.join(', ')}`);
  const L = Math.max(6, Math.min(160, Math.round(+(p.length ?? p.size ?? p.height) || DEFAULT_LEN[type])));
  const fancy = /fantasy|verziert|ornate|magisch|magic|elf|epic|episch|legend/i.test(String(p.style || ''));
  const double = p.double === true || /double|doppel|zwei/i.test(String(p.blade || p.head || p.double || ''));
  const [cx, cz] = center;
  const map = new Map();
  const set = (x, y, z, r) => { if (y >= base) map.set(`${x},${y},${z}`, [x, y, z, r]); };
  // Fläche in der xy-Ebene mit Dicke (z von cz-dh bis cz+dh)
  const px = (x, y, r, dh = 0) => { for (let z = -dh; z <= dh; z++) set(cx + x, base + y, cz + z, r); };
  const box = (x0, y0, z0, x1, y1, z1, r) => { for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) for (let z = z0; z <= z1; z++) set(cx + x, base + y, cz + z, r); };
  const ball = (x0, y0, z0, rad, r) => { const R = Math.ceil(rad); for (let x = -R; x <= R; x++) for (let y = -R; y <= R; y++) for (let z = -R; z <= R; z++) if (x * x + y * y + z * z <= rad * rad + 0.3) set(cx + x0 + x, base + y0 + y, cz + z0 + z, r); };
  // runder Schaft entlang y (Breite 1 oder 2)
  const shaft = (y0, y1, w, roleAt) => { for (let y = y0; y <= y1; y++) for (let x = 0; x < w; x++) for (let z = 0; z < w; z++) set(cx + x - (w > 1 ? 1 : 0), base + y, cz + z - (w > 1 ? 1 : 0), roleAt(y)); };
  let info = '';

  switch (type) {
    case 'sword': case 'dagger': {
      const grip = Math.max(2, Math.round(L * (type === 'dagger' ? 0.25 : 0.18)));
      const bw = Math.max(3, Math.round(+p.width || L / (type === 'dagger' ? 5 : 8)) | 1); // ungerade Breite
      const half = (bw - 1) / 2;
      const gw = Math.max(bw + 2, Math.round(+p.guard || L * 0.26) | 1);
      const yPom = 0, yGrip0 = 2, yGuard = yGrip0 + grip, yBlade = yGuard + (fancy ? 2 : 1);
      // Knauf
      box(-1, yPom, -1, 1, yPom + 1, 1, 'gold');
      if (fancy) set(cx, base + yPom, cz + 2, 'gem');
      // Griff mit Wicklung
      const gwid = L >= 30 ? 2 : 1;
      shaft(yGrip0, yGuard - 1, gwid, (y) => ((y - yGrip0) % 2 ? 'wrap' : 'handle'));
      // Parierstange
      const gh = (gw - 1) / 2;
      for (let x = -gh; x <= gh; x++) { px(x, yGuard, 'gold', 1); if (fancy && Math.abs(x) >= gh - 1) px(x, yGuard + 1, 'gold', 0); }
      if (fancy) { px(0, yGuard + 1, 'gold', 1); set(cx, base + yGuard, cz + 2, 'gem'); set(cx, base + yGuard, cz - 2, 'gem'); }
      // Klinge mit Schneide, Hohlkehle und Spitze
      const top = L - 1;
      for (let y = yBlade; y <= top; y++) {
        const toTip = top - y;
        const w = toTip < half + 1 ? toTip : half; // Spitze verjüngt sich
        for (let x = -w; x <= w; x++) {
          const edge = Math.abs(x) === w && w > 0;
          const fuller = x === 0 && bw >= 5 && y < yBlade + (top - yBlade) * 0.7;
          px(x, y, edge ? 'edge' : fuller ? 'dark' : 'metal', !edge && Math.abs(x) <= (bw >= 5 ? 1 : 0) && y < top - 1 ? (x === 0 ? 1 : 0) : 0);
        }
      }
      info = `${type === 'dagger' ? 'Dolch' : 'Schwert'} ${L} lang, Klinge ${bw} breit${fancy ? ', verziert' : ''}`;
      break;
    }
    case 'axe': {
      const hw = L >= 28 ? 2 : 1;
      shaft(0, L - 1, hw, (y) => (y < L * 0.22 ? ((y % 2) ? 'wrap' : 'handle') : 'wood'));
      const headH = Math.max(5, Math.round(+p.width || L * 0.42));
      const BL = Math.max(4, Math.round(+p.blade_length || L * 0.3)); // Ausladung der Klinge
      const cy = L - 1 - Math.ceil(headH / 2) - (fancy ? 2 : 1);
      const neck = Math.max(1, Math.round(headH * 0.18)), hmax = headH / 2;
      // Tülle um den Stiel
      box(-1 - (hw > 1 ? 1 : 0), cy - neck - 1, -1 - (hw > 1 ? 1 : 0), 1, cy + neck + 1, 1, 'iron');
      const sides = double ? [1, -1] : [1];
      for (const sgn of sides) {
        for (let dx = 1; dx <= BL; dx++) {
          const H = Math.round(neck + (hmax - neck) * Math.pow(dx / BL, 1.4));
          for (let dy = -H; dy <= H; dy++) {
            const cut = Math.round(2.5 * Math.pow(Math.abs(dy) / hmax, 2)); // runde Schneide
            if (dx > BL - cut) continue;
            const edge = dx >= BL - cut - 1;
            px(sgn * (dx + 1), cy + dy, edge ? 'edge' : dx <= 2 ? 'dark' : 'metal', dx <= 1 ? 1 : 0);
          }
        }
      }
      if (!double) for (let dx = 1; dx <= Math.max(2, Math.round(BL * 0.35)); dx++) px(-(dx + 1), cy + (dx > 2 ? 0 : 0), 'iron', 0); // Rückseite (Nacken)
      if (fancy) { for (let y = L - 1; y <= L + 2; y++) px(0, y, 'metal'); px(0, L + 3, 'edge'); set(cx, base + cy, cz + 2, 'gem'); }
      info = `${double ? 'Doppelaxt' : 'Axt'} ${L} lang, Blatt ${headH} hoch${fancy ? ', verziert' : ''}`;
      break;
    }
    case 'hammer': {
      shaft(0, L - 1, 2, (y) => (y < L * 0.22 ? ((y % 2) ? 'wrap' : 'handle') : 'wood'));
      const hw = Math.max(5, Math.round(+p.width || L * 0.36)), hh = Math.max(3, Math.round(L * 0.18));
      const y0 = L - hh, x0 = -Math.floor(hw / 2);
      box(x0, y0, -Math.floor(hh / 2), x0 + hw - 1, L - 1, Math.floor(hh / 2), 'iron');
      box(x0, y0, -Math.floor(hh / 2), x0, L - 1, Math.floor(hh / 2), 'metal');
      box(x0 + hw - 1, y0, -Math.floor(hh / 2), x0 + hw - 1, L - 1, Math.floor(hh / 2), 'metal');
      if (fancy) set(cx, base + y0 + Math.floor(hh / 2), cz + Math.floor(hh / 2) + 1, 'gem');
      info = `Hammer ${L} lang`;
      break;
    }
    case 'mace': {
      shaft(0, L - 1, 1, (y) => (y < L * 0.25 ? ((y % 2) ? 'wrap' : 'handle') : 'wood'));
      const r = Math.max(2, Math.round(L * 0.13)), cy = L - 1 + r - 1;
      ball(0, cy, 0, r, 'iron');
      for (const [a, b, c] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, 0, 1], [0, 0, -1], [1, 1, 0], [-1, 1, 0], [0, 1, 1], [0, 1, -1]]) {
        const k = r + 1, n = Math.hypot(a, b, c);
        set(cx + Math.round(a * k / n), base + cy + Math.round(b * k / n), cz + Math.round(c * k / n), 'metal');
      }
      info = `Streitkolben ${L} lang`;
      break;
    }
    case 'spear': {
      const tip = Math.max(4, Math.round(L * 0.16));
      shaft(0, L - tip - 1, 1, (y) => (y > L * 0.45 && y < L * 0.55 ? 'wrap' : 'wood'));
      const y0 = L - tip;
      px(0, y0 - 1, 'iron', 1);
      for (let i = 0; i < tip; i++) {
        const w = Math.round(Math.sin(Math.PI * (i + 1) / (tip + 1)) * (tip >= 7 ? 2 : 1));
        for (let x = -w; x <= w; x++) px(x, y0 + i, Math.abs(x) === w && w > 0 ? 'edge' : 'metal');
      }
      px(0, L, 'edge');
      info = `Speer ${L} lang`;
      break;
    }
    case 'staff': {
      shaft(0, L - 1, 1, (y) => ((Math.floor(y / 2) % 2) ? 'wood_dark' : 'wood'));
      const r = Math.max(1.5, L * 0.06);
      const cy = L + Math.ceil(r) + 1;
      for (const [a, c] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) for (let i = 0; i <= Math.ceil(r) + 1; i++) set(cx + a * (i >= 2 ? Math.ceil(r) : i), base + L - 1 + i, cz + c * (i >= 2 ? Math.ceil(r) : i), 'wood_dark');
      ball(0, cy, 0, r, 'gem');
      info = `Stab ${L} lang mit Kristall`;
      break;
    }
    case 'bow': {
      const R = Math.floor(L / 2), sag = Math.max(3, Math.round(L * 0.18));
      for (let y = -R; y <= R; y++) {
        const x = -Math.round(sag * (1 - (y / R) ** 2));
        const grip = Math.abs(y) <= 2;
        px(x, R + y, grip ? 'wrap' : 'wood', 0);
        px(x - 1, R + y, grip ? 'wrap' : (Math.abs(y) < R * 0.7 ? 'wood_dark' : 'wood'), 0);
      }
      for (let y = -R + 1; y <= R - 1; y++) px(1, R + y, 'string');
      info = `Bogen ${L} hoch`;
      break;
    }
    case 'shield': {
      const round = /round|rund|buckler|kreis/i.test(String(p.shape || p.style || ''));
      const H = L, W = Math.max(6, Math.round(+p.width || (round ? L : L * 0.75)));
      const hx = W / 2;
      const inside = round
        ? (x, y) => (x * x) / (hx * hx) + ((y - H / 2) ** 2) / ((H / 2) ** 2) <= 1
        : (x, y) => { const t = y / H; const w = t > 0.45 ? hx : hx * Math.sqrt(Math.max(0, t / 0.45)); return Math.abs(x) <= w; };
      const yOff = 1; // knapp über dem Boden stehend
      for (let y = 0; y < H; y++) for (let x = -Math.ceil(hx); x <= Math.ceil(hx); x++) {
        if (!inside(x, y + 0.5)) continue;
        const rim = !inside(x - 1, y + 0.5) || !inside(x + 1, y + 0.5) || !inside(x, y - 0.5) || !inside(x, y + 1.5);
        const emblem = !round && ((Math.abs(x) <= 0 && y > H * 0.15 && y < H * 0.9) || (Math.abs(y - H * 0.62) < 1 && Math.abs(x) < hx * 0.6));
        const role = rim ? (fancy ? 'gold' : 'iron') : emblem ? 'gold' : round ? ((Math.floor(x + hx) % 3 === 0) ? 'wood_dark' : 'wood') : 'cloth';
        px(x, y + yOff, role, 0);
        if (rim) set(cx + x, base + y + yOff, cz + 1, role);
      }
      if (round) ball(0, Math.round(H / 2) + yOff, 1, Math.max(1.5, H * 0.1), 'metal');
      info = `${round ? 'Rundschild' : 'Wappenschild'} ${H} hoch`;
      break;
    }
    case 'chest': {
      const w = L, d = Math.max(5, Math.round(L * 0.65)), h = Math.max(5, Math.round(L * 0.55));
      const x0 = -Math.floor(w / 2), z0 = -Math.floor(d / 2), x1 = x0 + w - 1, z1 = z0 + d - 1;
      const lid = Math.max(2, Math.round(h * 0.4));
      box(x0, 0, z0, x1, h - lid - 1, z1, 'wood');
      for (let i = 0; i < lid; i++) { const inset = i >= lid - 1 ? 1 : 0; box(x0, h - lid + i, z0 + inset, x1, h - lid + i, z1 - inset, i === 0 ? 'wood_dark' : 'wood'); }
      for (const bx of [x0, x0 + Math.floor(w / 2), x1]) for (let y = 0; y < h; y++) { set(cx + bx, base + y, cz + z1 + (y === h - 1 ? -1 : 0), 'iron'); set(cx + bx, base + y, cz + z0 + (y === h - 1 ? 1 : 0), 'iron'); }
      box(-1, h - lid - 1, z1 + 1, 0, h - lid, z1 + 1, 'gold');
      info = `Truhe ${w}×${d}×${h}`;
      break;
    }
    case 'barrel': {
      const h = L, r0 = Math.max(2.5, L * 0.32), bulge = r0 * 0.18;
      for (let y = 0; y < h; y++) {
        const r = r0 + bulge * Math.sin(Math.PI * (y + 0.5) / h);
        const hoop = y === 0 || y === h - 1 || y === Math.round(h * 0.25) || y === Math.round(h * 0.75);
        const R = Math.ceil(r);
        for (let x = -R; x <= R; x++) for (let z = -R; z <= R; z++) {
          const d = Math.hypot(x, z);
          if (d > r) continue;
          const shell = d > r - 1.2;
          if (!shell && y > 0 && y < h - 1) continue;
          const stave = Math.floor(((Math.atan2(z, x) + Math.PI) / (2 * Math.PI)) * 14) % 2;
          set(cx + x, base + y, cz + z, hoop && shell ? 'iron' : y === h - 1 && !shell ? 'wood_dark' : stave ? 'wood_dark' : 'wood');
        }
      }
      info = `Fass ${h} hoch`;
      break;
    }
    case 'crate': {
      const s = L, x0 = -Math.floor(s / 2), x1 = x0 + s - 1;
      for (let x = x0; x <= x1; x++) for (let y = 0; y < s; y++) for (let z = x0; z <= x1; z++) {
        const onX = x === x0 || x === x1, onY = y === 0 || y === s - 1, onZ = z === x0 || z === x1;
        if (!(onX || onY || onZ)) continue;
        const edges = (onX && onY) || (onY && onZ) || (onX && onZ);
        const diag = (onZ && Math.abs((x - x0) - y) <= 0) || (onX && Math.abs((z - x0) - y) <= 0);
        set(cx + x, base + y, cz + z, edges || diag ? 'wood_dark' : 'wood');
      }
      info = `Kiste ${s}³`;
      break;
    }
    case 'table': {
      const w = L, d = Math.max(5, Math.round(L * 0.6)), h = Math.max(4, Math.round(L * 0.45));
      const x0 = -Math.floor(w / 2), z0 = -Math.floor(d / 2), x1 = x0 + w - 1, z1 = z0 + d - 1;
      box(x0, h - 1, z0, x1, h - 1, z1, 'wood');
      for (const [x, z] of [[x0 + 1, z0 + 1], [x1 - 1, z0 + 1], [x0 + 1, z1 - 1], [x1 - 1, z1 - 1]]) box(x, 0, z, x, h - 2, z, 'wood_dark');
      box(x0 + 1, h - 2, z0 + 1, x1 - 1, h - 2, z0 + 1, 'wood_dark'); box(x0 + 1, h - 2, z1 - 1, x1 - 1, h - 2, z1 - 1, 'wood_dark');
      info = `Tisch ${w}×${d}×${h}`;
      break;
    }
    case 'chair': {
      const s = Math.max(5, Math.round(L * 0.5)), seat = Math.max(3, Math.round(L * 0.45));
      const x0 = -Math.floor(s / 2), x1 = x0 + s - 1;
      box(x0, seat - 1, x0, x1, seat - 1, x1, 'wood');
      for (const [x, z] of [[x0, x0], [x1, x0], [x0, x1], [x1, x1]]) box(x, 0, z, x, seat - 2, z, 'wood_dark');
      if (!/hocker|stool/i.test(String(p.type))) {
        for (let y = seat; y < L; y++) for (let x = x0; x <= x1; x++) if (x === x0 || x === x1 || y === L - 1 || (y - seat) % 3 === 2) set(cx + x, base + y, cz + x0, 'wood_dark');
      }
      info = `Stuhl ${L} hoch`;
      break;
    }
    case 'bed': {
      const len = L, w = Math.max(6, Math.round(L * 0.55)), h = Math.max(3, Math.round(L * 0.18));
      const x0 = -Math.floor(w / 2), x1 = x0 + w - 1, z0 = -Math.floor(len / 2), z1 = z0 + len - 1;
      box(x0, 0, z0, x1, h - 2, z1, 'wood_dark');
      box(x0, h - 1, z0 + 1, x1, h - 1, z1 - 1, 'pad');
      box(x0, h, z0 + Math.round(len * 0.35), x1, h, z1 - 1, 'cloth');
      box(x0 + 1, h, z0 + 1, x1 - 1, h, z0 + 3, 'pad');
      box(x0, 0, z0, x1, h + Math.round(len * 0.25), z0, 'wood');
      box(x0, 0, z1, x1, h + 1, z1, 'wood');
      info = `Bett ${w}×${len}`;
      break;
    }
    case 'torch': {
      shaft(0, L - 4, 1, (y) => (y > L - 6 ? 'wrap' : 'wood'));
      box(-1, L - 3, -1, 1, L - 3, 1, 'iron');
      box(-1, L - 2, -1, 1, L - 1, 1, 'fire');
      set(cx, base + L, cz, 'flame'); set(cx, base + L + 1, cz, 'flame');
      info = `Fackel ${L} hoch`;
      break;
    }
    case 'shelf': {
      const w = Math.max(6, Math.round(L * 0.75)), h = L, d = 3;
      const x0 = -Math.floor(w / 2), x1 = x0 + w - 1;
      box(x0, 0, -1, x0, h - 1, 1, 'wood_dark'); box(x1, 0, -1, x1, h - 1, 1, 'wood_dark');
      box(x0, 0, -1, x1, h - 1, -1, 'wood');
      const gap = 4;
      for (let y = 0; y < h; y += gap) {
        box(x0, y, -1, x1, y, 1, 'wood_dark');
        if (y + gap >= h) break;
        let seed = (y * 7 + w) % 5;
        for (let x = x0 + 1; x < x1; x++) {
          seed = (seed * 13 + 7) % 17;
          if (seed % 6 === 0) continue;
          const bh = gap - 1 - (seed % 2);
          box(x, y + 1, 0, x, y + bh, 1, ['book1', 'book2', 'book3'][seed % 3]);
        }
      }
      box(x0, h - 1, -1, x1, h - 1, 1, 'wood_dark');
      info = `Regal ${w}×${h}`;
      void d;
      break;
    }
    default: break;
  }

  let cells = [...map.values()];
  // flach auf den Boden legen (Waffen): y → z
  if (/flat|liegend|lying|boden/i.test(String(p.orient || p.lying || ''))) {
    const minY = Math.min(...cells.map((c) => c[1])), maxZ = Math.max(...cells.map((c) => c[2])), minZ = Math.min(...cells.map((c) => c[2]));
    const len = Math.max(...cells.map((c) => c[1])) - minY;
    cells = cells.map(([x, y, z, r]) => [x, base + (z - minZ), cz - Math.round(len / 2) + (y - minY), r]);
    void maxZ;
  }
  return { cells, info, type };
}
