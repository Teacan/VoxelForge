// Dialog „Bild → 3D (Brücke)“: schickt ein Bild an einen Bild-zu-3D-Server (z. B. unter Linux,
// siehe bridge/voxelforge_bridge.py), holt das fertige GLB ab und macht daraus Voxel.
// Übergangsweise geht auch ein GLB von woanders (Online-Dienst, anderer Rechner).
import { openFile, bytesToImage } from '../core/platform.js';
import { readVoxelFile, voxelizeMesh } from '../core/importers.js';

const native = window.native;
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const KEY = 'voxelforge-bridge';
const IMG_EXTS = ['png', 'jpg', 'jpeg', 'webp', 'bmp', 'gif'];

const loadCfg = () => { try { return { url: 'http://127.0.0.1:8642', res: 48, fill: true, rmbg: true, ...JSON.parse(localStorage.getItem(KEY) || '{}') }; } catch { return { url: 'http://127.0.0.1:8642', res: 48, fill: true }; } };
const saveCfg = (c) => localStorage.setItem(KEY, JSON.stringify(c));
const base = (u) => String(u || '').trim().replace(/\/+$/, '');

// HTTP: in der Desktop-App über den Hauptprozess (keine CORS-/CSP-Grenzen, auch Heimnetz-IPs)
async function req(url, { method = 'GET', body, binary = false } = {}) {
  if (native?.aiRequest) {
    const r = await native.aiRequest(`bridge-${Math.random()}`, { url, method, body: body ? JSON.stringify(body) : undefined, binary });
    if (!r.ok) throw new Error((r.error || `HTTP ${r.status}`).replace('KI-Server', 'Brücken-Server'));
    return binary ? Uint8Array.from(atob(r.base64), (c) => c.charCodeAt(0)) : JSON.parse(r.text);
  }
  let res;
  try {
    res = await fetch(url, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  } catch {
    let host = url; try { host = new URL(url).host; } catch { /* egal */ }
    throw new Error(`Keine Verbindung zu ${host} – läuft der Brücken-Server? (Im Browser-Modus nur localhost möglich)`);
  }
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return binary ? new Uint8Array(await res.arrayBuffer()) : res.json();
}

// Bild → PNG-Base64 (max. 1024 px, Transparenz bleibt erhalten – hilft den 3D-Modellen beim Freistellen)
function imageToBase64(img) {
  // Quadratisch auf Weiß mit Rand: Hunyuan3D schneidet sonst nicht-quadratische Bilder ab
  const size = 1024, pad = 0.08;
  const s = (size * (1 - 2 * pad)) / Math.max(img.width, img.height);
  const w = Math.max(1, Math.round(img.width * s)), h = Math.max(1, Math.round(img.height * s));
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, size, size);
  g.drawImage(img, Math.round((size - w) / 2), Math.round((size - h) / 2), w, h);
  return c.toDataURL('image/png').split(',')[1];
}

export async function bridgeDialog(app) {
  const cfg = loadCfg();
  let src = 'server', image = null, imageName = '', glb = null, glbName = '', running = null;

  const html = `
    <h2>Bild → 3D-Modell → Voxel</h2>
    <div class="seg" id="br-src">
      <button data-v="server" class="active">Über Brücken-Server</button>
      <button data-v="file">GLB-Datei (von woanders)</button>
    </div>
    <div id="br-server">
      <p class="mini muted">Ein Bild-zu-3D-Programm (Pixal3D, Hunyuan3D, TRELLIS …) läuft auf einem Linux-Rechner oder im Dual-Boot mit <code>bridge/voxelforge_bridge.py</code>. VoxelForge schickt das Bild hin und holt das Modell ab.</p>
      <div class="row br-url"><input id="br-url" type="text" spellcheck="false" placeholder="http://192.168.0.20:8642"><button class="btn small" id="br-test">Prüfen</button></div>
      <p class="mini" id="br-conn"></p>
      <div class="br-drop" id="br-img" tabindex="0"><span>Bild hier ablegen, einfügen (Strg+V) oder klicken</span></div>
      <label class="chk"><input type="checkbox" id="br-rmbg" ${cfg.rmbg !== false ? 'checked' : ''}> Hintergrund entfernen (ComfyUI)</label>
    </div>
    <div id="br-file" style="display:none">
      <p class="mini muted">Bis dein Linux-System läuft: Lass das Modell woanders erzeugen (z. B. eine Online-Seite für Bild-zu-3D) und lade das GLB hier – der Rest ist derselbe Weg.</p>
      <div class="br-drop" id="br-glb" tabindex="0"><span>GLB-Datei hier ablegen oder klicken</span></div>
    </div>
    <div class="panel-head">Voxel</div>
    <div class="iv-grid">
      <label class="mini row">Auflösung (längste Seite) <input type="number" id="br-res" value="${cfg.res}" min="4" max="256"></label>
      <label class="chk"><input type="checkbox" id="br-fill" ${cfg.fill ? 'checked' : ''}> Innenraum füllen</label>
    </div>
    <div class="seg" id="br-place"><button data-v="replace" class="active">Modell ersetzen</button><button data-v="merge">Hinzufügen</button></div>
    <div class="seg" id="br-col"><button data-v="new" class="active">Farben als Materialien</button><button data-v="nearest">Vorhandene Materialien</button><button data-v="neutral">Neutral</button></div>
    <label class="mini row" id="br-max-row">Max. Farben <input type="number" id="br-max" value="24" min="1" max="200"></label>
    <pre class="br-log mini" id="br-log" style="display:none"></pre>
    <div class="modal-btns"><span class="mini muted" id="br-status" style="margin-right:auto"></span><button class="btn" data-x="0">Schließen</button><button class="btn accent" data-x="1" id="br-go">Erzeugen</button></div>`;

  let m;
  const done = app.modal(html, [], (el) => { m = el; });
  m.classList.add('iv-modal');
  const status = (t) => { $('#br-status', m).textContent = t || ''; };
  const urlIn = $('#br-url', m);
  urlIn.value = cfg.url;

  // ---- Umschalter ----
  const seg = (id, cb) => $$(`${id} button`, m).forEach((b) => b.addEventListener('click', () => {
    $$(`${id} button`, m).forEach((x) => x.classList.toggle('active', x === b)); cb?.(b.dataset.v);
  }));
  seg('#br-src', (v) => { src = v; $('#br-server', m).style.display = v === 'server' ? '' : 'none'; $('#br-file', m).style.display = v === 'file' ? '' : 'none'; status(''); });
  seg('#br-place');
  seg('#br-col', (v) => { $('#br-max-row', m).style.display = v === 'new' ? '' : 'none'; });

  // ---- Verbindung ----
  async function test() {
    const c = $('#br-conn', m);
    c.className = 'mini'; c.textContent = 'Verbinde …';
    try {
      const h = await req(`${base(urlIn.value)}/health`);
      c.className = 'mini ok';
      c.textContent = `✓ Verbunden – ${h.model || h.name}${h.busy ? ' (rechnet gerade)' : ''}`;
      cfg.url = base(urlIn.value); saveCfg(cfg);
      return true;
    } catch (e) { c.className = 'mini warn'; c.textContent = `✗ ${e.message}`; return false; }
  }
  $('#br-test', m).addEventListener('click', test);
  urlIn.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') test(); });

  // ---- Bild / GLB laden ----
  const showImage = () => {
    const box = $('#br-img', m);
    box.innerHTML = image ? `<img src="${image.src}" alt=""><span>${esc(imageName)}</span>` : '<span>Bild hier ablegen, einfügen (Strg+V) oder klicken</span>';
  };
  const setImage = async (bytes, mime, name) => { image = await bytesToImage(bytes, mime); imageName = name; showImage(); };
  const setGlb = (bytes, name) => { glb = bytes; glbName = name; $('#br-glb', m).innerHTML = `<span>✓ ${esc(name)} (${(bytes.length / 1048576).toFixed(1)} MB)</span>`; };
  const drop = (el, accept) => {
    el.addEventListener('dragover', (e) => { e.preventDefault(); e.stopPropagation(); el.classList.add('over'); });
    el.addEventListener('dragleave', () => el.classList.remove('over'));
    el.addEventListener('drop', async (e) => {
      e.preventDefault(); e.stopPropagation(); el.classList.remove('over');
      const f = e.dataTransfer.files[0];
      if (f) accept(new Uint8Array(await f.arrayBuffer()), f.type, f.name);
    });
  };
  $('#br-img', m).addEventListener('click', async () => { const f = await openFile(IMG_EXTS); if (f) setImage(f.bytes, 'image/*', f.name); });
  drop($('#br-img', m), (b, t, n) => setImage(b, t || 'image/*', n));
  $('#br-glb', m).addEventListener('click', async () => { const f = await openFile(['glb']); if (f) setGlb(f.bytes, f.name); });
  drop($('#br-glb', m), (b, _t, n) => (/\.glb$/i.test(n) ? setGlb(b, n) : status('⚠ Bitte eine .glb-Datei')));
  m.addEventListener('paste', async (e) => {
    const it = [...(e.clipboardData?.items || [])].find((x) => x.type.startsWith('image/'));
    if (!it || src !== 'server') return;
    e.preventDefault();
    const f = it.getAsFile();
    setImage(new Uint8Array(await f.arrayBuffer()), f.type, 'Eingefügtes Bild');
  });
  ['keydown'].forEach((t) => m.addEventListener(t, (e) => { if (e.target.tagName === 'INPUT') e.stopPropagation(); }));

  // ---- Server-Auftrag ----
  async function runServer() {
    if (!image) throw new Error('Bitte zuerst ein Bild laden');
    const u = base(urlIn.value);
    cfg.url = u; cfg.rmbg = $('#br-rmbg', m).checked; saveCfg(cfg);
    status('Sende Bild …');
    const { job } = await req(`${u}/generate`, { method: 'POST', body: { image: imageToBase64(image), name: imageName, removeBackground: $('#br-rmbg', m).checked } });
    const log = $('#br-log', m);
    log.style.display = '';
    running = { cancelled: false };
    const me = running;
    for (;;) {
      await new Promise((r) => setTimeout(r, 1500));
      if (me.cancelled) throw new Error('Abgebrochen – der Server rechnet trotzdem zu Ende');
      const j = await req(`${u}/job/${job}`);
      log.textContent = j.log || j.message || '';
      log.scrollTop = log.scrollHeight;
      if (j.state === 'queued') status(`Wartet in der Warteschlange … ${j.queue ? `(${j.queue} vor dir)` : ''}`);
      else if (j.state === 'running') status(`Modell rechnet … ${Math.round(j.seconds)} s`);
      else if (j.state === 'error') throw new Error(`Server: ${j.message}`);
      else if (j.state === 'done') break;
    }
    status('Lade Modell …');
    const bytes = await req(`${u}/job/${job}/result`, { binary: true });
    return { bytes, name: (imageName || 'bild').replace(/\.[^.]+$/, '') + '.glb' };
  }

  async function generate() {
    const go = $('#br-go', m);
    if (running && !running.cancelled) { running.cancelled = true; return; }
    const opt = {
      mode: $('#br-place .active', m).dataset.v, colors: $('#br-col .active', m).dataset.v, center: true,
      max: Math.max(1, Math.min(255, +$('#br-max', m).value || 24)), clear: false,
    };
    const res = Math.max(4, Math.min(256, +$('#br-res', m).value || 48)), fill = $('#br-fill', m).checked;
    cfg.res = res; cfg.fill = fill; saveCfg(cfg);
    try {
      let file;
      if (src === 'server') { go.textContent = 'Abbrechen'; file = await runServer(); }
      else { if (!glb) throw new Error('Bitte eine GLB-Datei laden'); file = { bytes: glb, name: glbName }; }
      status('Voxelisiere …');
      await new Promise((r) => setTimeout(r, 30));
      const parsed = await readVoxelFile(file.name, file.bytes);
      if (!parsed.mesh) throw new Error('Die Datei enthält kein 3D-Modell');
      const v = voxelizeMesh(parsed.mesh, { resolution: res, unit: 0, fill });
      if (!v.voxels.length) throw new Error('Keine Voxel erzeugt');
      app._closeModal(1);
      app.applyImport(v.voxels, opt, file.name);
    } catch (e) {
      console.error(e);
      status(`⚠ ${e.message}`);
    } finally { running = null; go.textContent = 'Erzeugen'; }
  }
  $$('[data-x]', m).forEach((b) => b.addEventListener('click', () => (+b.dataset.x ? generate() : (running && (running.cancelled = true), app._closeModal(0)))));

  showImage();
  if (cfg.url) test();
  return done;
}
