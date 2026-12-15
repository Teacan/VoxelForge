// Dialog „Bild → Voxel“: Ansichten (Umriss-Schnitt) oder ein Bild + KI-Tiefe
import { openFile, bytesToImage } from '../core/platform.js';
import { toImageData, makeMask, cutout, carveViews, depthToVoxels } from '../core/image3d.js';
import { DEPTH_MODEL, estimateDepth, depthMask, hasWebGPU, depthModelCached } from '../core/vision.js';

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const IMG_EXTS = ['png', 'jpg', 'jpeg', 'gif', 'bmp', 'webp'];
const MAX_PX = 1024;

const SLOTS = {
  views: [
    { id: 'front', label: 'Vorne', hint: 'Pflicht (oder Seite)' },
    { id: 'side', label: 'Seite (rechts)', hint: 'optional' },
    { id: 'top', label: 'Oben', hint: 'optional' },
  ],
  depth: [{ id: 'photo', label: 'Bild', hint: 'Foto, Render, Zeichnung' }],
};

export async function imageToVoxelDialog(app, preset) {
  const slots = {}; // id -> { name, id: ImageData, depth, canvas }
  let mode = 'views';
  const st = { bg: 'auto', tol: 40, bias: 0, height: 32, depth: 0, form: 'sym', pixel: true };

  const html = `
    <h2>Bild → Voxel</h2>
    <div class="seg" id="iv-mode">
      <button data-v="views" class="active">Ansichten (Umriss)</button>
      <button data-v="depth">Ein Bild + Tiefe (KI)</button>
    </div>
    <p class="mini muted" id="iv-desc"></p>
    <div class="iv-slots" id="iv-slots"></div>
    <div class="iv-grid">
      <label class="mini row">Hintergrund
        <select id="iv-bg">
          <option value="auto">Automatisch</option>
          <option value="alpha">Transparenz</option>
          <option value="corner">Farbe der Ecken</option>
          <option value="depth">KI (Tiefe)</option>
          <option value="none">Keiner (ganzes Bild)</option>
        </select></label>
      <label class="mini row" id="iv-tol-row">Toleranz <input type="range" id="iv-tol" min="0" max="120" value="40"></label>
      <label class="mini row" id="iv-bias-row">Schwelle <input type="range" id="iv-bias" min="-1" max="1" step="0.05" value="0"></label>
      <label class="mini row">Höhe (Voxel) <input type="number" id="iv-h" value="32" min="2" max="256"></label>
      <label class="mini row" id="iv-d-row">Tiefe (Voxel) <input type="number" id="iv-d" value="0" min="0" max="256" title="0 = automatisch"></label>
      <div class="seg" id="iv-form"><button data-v="sym" class="active">Rundum (symmetrisch)</button><button data-v="relief">Relief (flache Rückseite)</button></div>
      <label class="chk"><input type="checkbox" id="iv-px" checked> Pixel-Art (scharfe Kanten, keine Mischfarben)</label>
    </div>
    <div class="panel-head">Ergebnis</div>
    <div class="seg" id="iv-place"><button data-v="replace" class="active">Modell ersetzen</button><button data-v="merge">Hinzufügen</button></div>
    <div class="seg" id="iv-col"><button data-v="new" class="active">Farben als Materialien</button><button data-v="nearest">Vorhandene Materialien</button><button data-v="neutral">Neutral</button></div>
    <label class="mini row" id="iv-max-row">Max. Farben <input type="number" id="iv-max" value="24" min="1" max="200"></label>
    <p class="mini" id="iv-info"></p>
    <p class="mini muted" id="iv-model"></p>
    <div class="modal-btns"><span class="mini muted" id="iv-status" style="margin-right:auto"></span><button class="btn" data-x="0">Abbrechen</button><button class="btn accent" data-x="1" id="iv-go">Erzeugen</button></div>`;

  let m;
  const done = app.modal(html, [], (el) => { m = el; });
  m.classList.add('iv-modal');
  $$('[data-x]', m).forEach((b) => b.addEventListener('click', () => (+b.dataset.x ? generate() : app._closeModal(0))));
  const status = (t) => { $('#iv-status', m).textContent = t || ''; };

  // ---------- Bilder ----------
  async function loadInto(slot, file) {
    file = file || (await openFile(IMG_EXTS));
    if (!file) return;
    const img = file.img || (await bytesToImage(file.bytes, 'image/*'));
    const k = Math.min(1, MAX_PX / Math.max(img.width, img.height));
    const id = toImageData(img, img.width * k, img.height * k, true);
    slots[slot] = { name: file.name, id, depth: null };
    if (Math.max(img.width, img.height) > 160) { st.pixel = false; $('#iv-px', m).checked = false; }
    // Pixel-Art: 1 Pixel = 1 Voxel als Startwert
    if (st.pixel && mode === 'views' && (slot === 'front' || (slot === 'side' && !slots.front))) {
      const c = cutout(id, makeMask(id, st.bg === 'depth' ? 'auto' : st.bg, st.tol).mask);
      if (c) $('#iv-h', m).value = Math.min(256, c.h);
    }
    render();
  }

  function maskFor(s) {
    const id = s.id;
    if (st.bg === 'depth') return s.depth ? depthMask(s.depth, id.width, id.height, st.bias) : null;
    return makeMask(id, st.bg, st.tol).mask;
  }

  async function ensureDepth(s) {
    if (s.depth) return s.depth;
    const c = document.createElement('canvas');
    c.width = s.id.width; c.height = s.id.height;
    c.getContext('2d').putImageData(s.id, 0, 0);
    s.depth = await estimateDepth(c, (p) => status(p.text));
    status(`Tiefe berechnet (${s.depth.device === 'webgpu' ? 'Grafikkarte' : 'Prozessor'})`);
    return s.depth;
  }

  // ---------- Darstellung ----------
  function thumb(canvas, src, mask, depth) {
    const g = canvas.getContext('2d'), W = canvas.width, H = canvas.height;
    g.clearRect(0, 0, W, H);
    for (let y = 0; y < H; y += 8) for (let x = 0; x < W; x += 8) { g.fillStyle = ((x + y) / 8) % 2 ? '#2a2e38' : '#22262f'; g.fillRect(x, y, 8, 8); }
    if (!src) return;
    let show;
    if (depth) {
      show = new ImageData(depth.width, depth.height);
      for (let i = 0; i < depth.width * depth.height; i++) { const v = depth.data[i * depth.channels]; show.data[i * 4] = v; show.data[i * 4 + 1] = v; show.data[i * 4 + 2] = v; show.data[i * 4 + 3] = 255; }
    } else {
      show = new ImageData(new Uint8ClampedArray(src.data), src.width, src.height);
      if (mask) for (let i = 0; i < mask.length; i++) if (!mask[i]) show.data[i * 4 + 3] = 0;
    }
    const tmp = document.createElement('canvas');
    tmp.width = show.width; tmp.height = show.height;
    tmp.getContext('2d').putImageData(show, 0, 0);
    const k = Math.min(W / show.width, H / show.height);
    g.imageSmoothingEnabled = !st.pixel;
    g.drawImage(tmp, (W - show.width * k) / 2, (H - show.height * k) / 2, show.width * k, show.height * k);
  }

  function render() {
    $$('#iv-mode button', m).forEach((b) => b.classList.toggle('active', b.dataset.v === mode));
    $('#iv-desc', m).innerHTML = mode === 'views'
      ? 'Lade Vorder-, Seiten- und/oder Draufsicht (z. B. Pixel-Art-Sprites). Aus den Umrissen wird der Körper herausgeschnitten, die Farben kommen aus den Bildern. Mit nur einem Bild wird es gerade herausgezogen.'
      : 'Ein Foto oder Bild – die KI schätzt, wie weit jeder Punkt entfernt ist, und baut daraus die Form. „Rundum“ macht ein volles Objekt (Rückseite gespiegelt), „Relief“ eine Vorderseite mit flacher Rückwand.';
    const host = $('#iv-slots', m);
    host.innerHTML = SLOTS[mode].map((s) => `
      <div class="iv-slot ${slots[s.id] ? 'has' : ''}" data-slot="${s.id}">
        <div class="iv-slot-head"><b>${s.label}</b><span class="mini muted">${s.hint}</span></div>
        <canvas width="150" height="150"></canvas>
        ${mode === 'depth' ? '<canvas class="iv-depth" width="150" height="150" title="Tiefenkarte (hell = nah)"></canvas>' : ''}
        <div class="iv-slot-foot"><span class="mini muted iv-name">${slots[s.id] ? esc(slots[s.id].name) : 'Klicken oder Bild hierher ziehen'}</span>${slots[s.id] ? '<button class="icon-btn iv-del" title="Entfernen">✕</button>' : ''}</div>
      </div>`).join('');
    $$('.iv-slot', host).forEach((el) => {
      const id = el.dataset.slot, s = slots[id];
      el.addEventListener('click', (e) => {
        if (e.target.closest('.iv-del')) { delete slots[id]; render(); return; }
        loadInto(id);
      });
      el.addEventListener('dragover', (e) => { e.preventDefault(); el.classList.add('drop'); });
      el.addEventListener('dragleave', () => el.classList.remove('drop'));
      el.addEventListener('drop', async (e) => {
        e.preventDefault(); e.stopPropagation(); el.classList.remove('drop');
        const f = e.dataTransfer.files[0];
        if (f) loadInto(id, { name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) });
      });
      const [cv, dv] = $$('canvas', el);
      if (!s) { thumb(cv); if (dv) thumb(dv); return; }
      const mask = maskFor(s);
      thumb(cv, s.id, mask);
      if (dv) thumb(dv, s.id, null, s.depth);
    });
    // Optionen ein-/ausblenden
    $('#iv-tol-row', m).style.display = st.bg === 'corner' || st.bg === 'auto' ? '' : 'none';
    $('#iv-bias-row', m).style.display = st.bg === 'depth' ? '' : 'none';
    $('#iv-form', m).style.display = mode === 'depth' ? '' : 'none';
    $('#iv-d-row', m).style.display = mode === 'depth' || (!slots.side && !slots.top) ? '' : 'none';
    $('#iv-max-row', m).style.display = $('#iv-col .active', m).dataset.v === 'new' ? '' : 'none';
    $('#iv-model', m).innerHTML = mode === 'depth' || st.bg === 'depth'
      ? `KI-Tiefe: ${DEPTH_MODEL.name} (${DEPTH_MODEL.license}). Wird beim ersten Mal einmalig von huggingface.co geladen (~${DEPTH_MODEL.mb} MB) und läuft danach offline auf der Grafikkarte. <span id="iv-cache"></span>`
      : '';
    if ($('#iv-cache', m)) depthModelCached().then(async (c) => { const el = $('#iv-cache', m); if (el) el.textContent = c ? '✓ Bereits geladen.' : (await hasWebGPU()) ? '' : 'WebGPU nicht verfügbar – läuft auf dem Prozessor (langsamer).'; });
    info();
    // Tiefe nachladen, wo sie gebraucht wird
    const need = Object.entries(slots).filter(([k, s]) => (mode === 'depth' ? k === 'photo' : SLOTS.views.some((v) => v.id === k)) && (mode === 'depth' || st.bg === 'depth') && !s.depth);
    if (need.length && !render.busy) {
      render.busy = true;
      (async () => {
        try { for (const [, s] of need) await ensureDepth(s); } catch (e) { console.error(e); status(`Fehler: ${e.message}`); }
        render.busy = false;
        render();
      })();
    }
  }

  function info() {
    const H = Math.max(2, Math.min(256, +$('#iv-h', m).value || 32));
    let txt = '';
    if (mode === 'views') {
      const f = slots.front, s = slots.side, t = slots.top;
      if (!f && !s) txt = 'Noch keine Vorder- oder Seitenansicht.';
      else {
        const dim = (sl) => { const mk = maskFor(sl); const c = mk && cutout(sl.id, mk); return c ? [c.w, c.h] : null; };
        const fd = f && dim(f), sd = s && dim(s), td = t && dim(t);
        let X = fd ? Math.round((H * fd[0]) / fd[1]) : 0, Z = sd ? Math.round((H * sd[0]) / sd[1]) : 0;
        if (td) { if (!X) X = Math.round((Z * td[0]) / td[1]); if (!Z) Z = Math.round((X * td[1]) / td[0]); }
        const dd = +$('#iv-d', m).value;
        if (!X) X = dd || Z; if (!Z) Z = dd || Math.max(1, Math.round(X / 3));
        txt = (f && !fd) || (s && !sd) ? '⚠ In einem Bild wurde kein Objekt gefunden – Hintergrund-Einstellung prüfen.' : `→ etwa ${X} × ${H} × ${Z} Voxel (B × H × T)`;
      }
    } else {
      const p = slots.photo;
      txt = !p ? 'Noch kein Bild.' : !p.depth ? 'Tiefe wird berechnet …' : '→ Form aus Tiefenkarte, Farben aus dem Bild';
    }
    $('#iv-info', m).textContent = txt;
  }

  // ---------- Bedienelemente ----------
  $$('#iv-mode button', m).forEach((b) => b.addEventListener('click', () => {
    mode = b.dataset.v;
    if (mode === 'depth') {
      if (!slots.photo && slots.front) slots.photo = slots.front;
      st.pixel = false; $('#iv-px', m).checked = false;
      if (+$('#iv-h', m).value < 48) $('#iv-h', m).value = 48;
      if (st.bg === 'auto' && !(slots.photo && makeMask(slots.photo.id, 'auto').mode === 'alpha')) { st.bg = 'depth'; $('#iv-bg', m).value = 'depth'; }
    }
    render();
  }));
  for (const id of ['#iv-form', '#iv-place', '#iv-col']) $$(`${id} button`, m).forEach((b) => b.addEventListener('click', () => { $$(`${id} button`, m).forEach((x) => x.classList.toggle('active', x === b)); if (id === '#iv-form') st.form = b.dataset.v; render(); }));
  $('#iv-bg', m).addEventListener('change', (e) => { st.bg = e.target.value; render(); });
  $('#iv-tol', m).addEventListener('input', (e) => { st.tol = +e.target.value; render(); });
  $('#iv-bias', m).addEventListener('input', (e) => { st.bias = +e.target.value; render(); });
  $('#iv-px', m).addEventListener('change', (e) => { st.pixel = e.target.checked; render(); });
  $('#iv-h', m).addEventListener('input', info);
  $('#iv-d', m).addEventListener('input', info);

  if (preset) await loadInto(preset.slot || 'front', preset);
  if (preset?.mode === 'depth') $('#iv-mode [data-v="depth"]', m).click();
  else render();

  // ---------- Erzeugen ----------
  async function generate() {
    const H = Math.max(2, Math.min(256, +$('#iv-h', m).value || 32));
    const D = +$('#iv-d', m).value || 0;
    const opt = {
      mode: $('#iv-place .active', m).dataset.v, colors: $('#iv-col .active', m).dataset.v, center: true,
      max: Math.max(1, Math.min(255, +$('#iv-max', m).value || 24)), clear: false,
    };
    const go = $('#iv-go', m);
    go.disabled = true;
    try {
      let res, name;
      if (mode === 'views') {
        const v = {};
        for (const k of ['front', 'side', 'top']) {
          const s = slots[k];
          if (!s) continue;
          if (st.bg === 'depth') await ensureDepth(s);
          const c = cutout(s.id, maskFor(s));
          if (!c) throw new Error(`Kein Objekt in „${SLOTS.views.find((x) => x.id === k).label}“ gefunden – Hintergrund-Einstellung prüfen`);
          v[k] = { cut: c };
        }
        if (!v.front && !v.side) throw new Error('Bitte mindestens die Vorder- oder Seitenansicht laden');
        res = carveViews(v, { height: H, depth: D, smooth: !st.pixel });
        name = (slots.front || slots.side).name;
      } else {
        const s = slots.photo;
        if (!s) throw new Error('Bitte ein Bild laden');
        const depth = await ensureDepth(s);
        const mask = st.bg === 'depth' ? depthMask(depth, s.id.width, s.id.height, st.bias) : maskFor(s);
        res = depthToVoxels(s.id, depth, mask, { height: H, depth: D, mode: st.form, smooth: !st.pixel });
        name = s.name;
      }
      if (!res.voxels.length) throw new Error('Keine Voxel erzeugt');
      app._closeModal(1);
      app.applyImport(res.voxels, opt, name);
    } catch (e) {
      console.error(e);
      status(`⚠ ${e.message}`);
    } finally { go.disabled = false; }
  }
  return done;
}
