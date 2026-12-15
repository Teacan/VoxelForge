// Textur-Tab: Pixel-Editor mit 3D-Vorschau, Vorlagen und Aseprite-Live-Sync
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { buildGeometry, FACES } from '../core/mesher.js';
import { key } from '../core/model.js';
import { FACE, FACE_NAMES, PRESETS, paintPreset, hexToRgb, rgbToHex } from '../core/materials.js';
import { native, canvasToBytes, openFile, bytesToImage, saveFile } from '../core/platform.js';
import { icon } from './icons.js';
import { ModelMap, MAP_MODES, DIR_NAMES } from '../core/uvmap.js';
import { generateTexture, applyTiles, guideOverlay, TEXGEN_DEFAULTS } from '../core/texgen.js';
import { FacePaint } from '../core/facepaint.js';

const unionRect = (a, b) => (!a ? b : !b ? a : [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])]);

export const PALETTE = [
  '#000000', '#1d1d24', '#3b3b4a', '#5d5f70', '#8b8e9e', '#b8bccb', '#e3e6ee', '#ffffff',
  '#4a1f1f', '#8c2f2f', '#d14b4b', '#f08a7a', '#5c3317', '#9b5a2b', '#d9893d', '#f2c18a',
  '#5c4a12', '#a8861e', '#f0cd3a', '#f7eba0', '#1f4a24', '#2f7f3a', '#57b85a', '#a8e08a',
  '#163a4a', '#246b8a', '#3fa6d1', '#9fdcf2', '#22285c', '#3a47a8', '#6b7ff0', '#b5c0ff',
  '#3d1f5c', '#6e3aa8', '#a66be0', '#dcb5f7', '#5c1f45', '#a8336f', '#e05fa0', '#f7b5d6',
];

const TOOLS = [
  ['pencil', 'Stift (B)', 'pencil'],
  ['eraser', 'Radierer (E)', 'eraser'],
  ['fill', 'Füllen (G)', 'bucket'],
  ['picker', 'Pipette (I)', 'picker'],
  ['line', 'Linie (L)', 'line'],
  ['rect', 'Rechteck (R)', 'rect'],
  ['shade', 'Aufhellen / Shift: Abdunkeln (D)', 'sun'],
  ['dither', 'Dither-Pinsel (T)', 'dither'],
];

export class TextureEditor {
  constructor(root, app) {
    this.root = root;
    this.app = app;
    this.lib = app.materials;
    this.face = FACE.SIDE;
    this.tool = 'pencil';
    this.color = '#ffffff';
    this.alpha = 255;
    this.brush = 1;
    this.mirrorX = false;
    this.mirrorY = false;
    this.zoom = 24;
    this.ox = 0; this.oy = 0;
    this.showGrid = true;
    this.tile = false;
    this.undo = [];
    this.redo = [];
    this.recent = [];
    this.asepriteLinks = new Map(); // uid_face -> true
    this.webLinks = new Map(); // web: Datei-Handle-Polling
    this.mapMode = false;
    this.map = app.modelMap = new ModelMap(app);
    app.model.addEventListener('change', () => (this.map.stale = true));
    app.paint.addEventListener('layout', () => { if (this.mapMode && !this._writing) { clearTimeout(this._pl); this._pl = setTimeout(() => this.updatePreview(), 120); } });

    this.render();
    this.setupPreview();
    this.bindCanvas();

    this.lib.addEventListener('list', () => this.refreshList());
    this.lib.addEventListener('texture', (e) => { if (e.detail === this.mi) this.draw(); this.refreshThumbs(); });
    if (native) {
      native.onAsepriteUpdated((d) => this.onAsepriteUpdate(d.key, new Uint8Array(d.png)));
      native.onAsepriteError((d) => this.app.toast('Aseprite-Fehler: ' + d.error, 'error'));
    }
  }

  get mi() { return this.app.state.material; }
  get mat() { return this.lib.list[this.mi]; }
  get canvas() { return this.mapMode ? this.map.canvas : this.lib.canvasFor(this.mi, this.face); }
  get W() { return this.mapMode ? this.map.canvas.width : this.mat.size; }
  get H() { return this.mapMode ? this.map.canvas.height : this.mat.size; }

  /** Änderungen am aktuellen Bild übernehmen (Material-Textur oder Modell-Map) */
  touchTarget(rect) {
    if (!this.mapMode) { this.lib.touch(this.mi); return; }
    this._writing = true;
    try { this.map.writeBack(rect); } finally { this._writing = false; }
    this.app.scheduleAutosave();
  }

  // ---------- Modell-Map ----------
  setMapMode(on, mode) {
    if (on) {
      try { this.map.build(mode || this.map.mode); }
      catch (e) { this.app.toast(e.message, 'error', 6000); return false; }
      if (!this.map.faceCount) this.app.toast('Das Modell ist leer – baue zuerst etwas.', 'info');
    }
    const changed = this.mapMode !== on;
    this.mapMode = on;
    this.undo = this.undo.filter((u) => !u.map); this.redo = this.redo.filter((u) => !u.map);
    this.root.classList.toggle('map-mode', on);
    if (on && this.tile) { this.tile = false; this.$('tx-tile').classList.remove('on'); }
    this.refreshList();
    this.fit(); this.draw();
    this.updatePreview();
    this.updateAseInfo();
    if (changed && on) this.pctrl.autoRotate = false;
    return true;
  }

  // ---------- Textur aus dem Modell generieren ----------
  async generateDialog() {
    const app = this.app, saved = { ...TEXGEN_DEFAULTS, ...JSON.parse(localStorage.getItem('voxelforge-texgen') || '{}') };
    const PRESETS = {
      weich: { ao: 0.45, edges: 0.35, outline: false, noise: 0.08, blockVar: 0.05, light: 0, gradient: 0 },
      pixel: { ao: 0.3, edges: 0, outline: true, noise: 0.04, blockVar: 0.03, light: 0.5, gradient: 0 },
      verwittert: { ao: 0.6, edges: 0.2, outline: false, noise: 0.2, blockVar: 0.12, light: 0, gradient: 0.4 },
      eingebacken: { ao: 0.55, edges: 0.3, outline: false, noise: 0.06, blockVar: 0.04, light: 0.8, gradient: 0.2 },
    };
    const sl = (id, label, v, tip) => `<label class="tg-row" title="${tip}"><span>${label}</span><input type="range" id="tg-${id}" min="0" max="100" value="${Math.round(v * 100)}"><b id="tg-${id}-v">${Math.round(v * 100)}</b></label>`;
    const r = await app.modal(`
      <h2>Textur aus dem Modell generieren</h2>
      <p class="muted">Berechnet für jede sichtbare Fläche eine Grundtextur aus Materialfarbe, Schatten in Ecken und Kehlen, Kanten und Rauschen. Das Ergebnis ist normale Bemalung: Du kannst danach in der Map oder direkt am Modell weitermalen, und es landet in jedem Export (GLB/OBJ mit Textur).</p>
      <div class="presets">${Object.keys(PRESETS).map((k) => `<button class="btn small" data-tg="${k}">${k[0].toUpperCase() + k.slice(1)}</button>`).join('')}</div>
      ${sl('ao', 'Schatten in Ecken', saved.ao, 'Ambient Occlusion: dunkelt Kehlen und Innenecken ab')}
      ${sl('edges', 'Kanten aufhellen', saved.edges, 'Außenkanten heller – betont die Form')}
      ${sl('noise', 'Rauschen', saved.noise, 'Unregelmäßige Pixel für einen lebendigen Look')}
      ${sl('blockVar', 'Block-Unterschiede', saved.blockVar, 'Jeder Block leicht anders hell')}
      ${sl('light', 'Licht einbacken', saved.light, 'Oben hell, unten dunkel – für Spiele ohne eigene Beleuchtung')}
      ${sl('gradient', 'Nach unten dunkler', saved.gradient, 'Verlauf über die Modellhöhe')}
      <label class="chk"><input type="checkbox" id="tg-outline" ${saved.outline ? 'checked' : ''}> Dunkle Umrisslinie an Außenkanten (Pixel-Look)</label>
      <label class="chk"><input type="checkbox" id="tg-keep" ${saved.keep ? 'checked' : ''}> Vorhandene Bemalung als Grundlage behalten</label>
      <p class="muted mini">Auflösung: ${app.paint.res} Pixel pro Block (in der Map unter „Pixel pro Block“ änderbar). Rückgängig mit Strg+Z.</p>`,
    ['Abbrechen', 'Generieren'], (m) => {
      const upd = (id) => { m.querySelector(`#tg-${id}-v`).textContent = m.querySelector(`#tg-${id}`).value; };
      m.querySelectorAll('input[type=range]').forEach((i) => i.addEventListener('input', () => upd(i.id.slice(3))));
      m.querySelectorAll('[data-tg]').forEach((b) => b.addEventListener('click', () => {
        const pr = PRESETS[b.dataset.tg];
        for (const [k, v] of Object.entries(pr)) {
          if (k === 'outline') m.querySelector('#tg-outline').checked = v;
          else { m.querySelector(`#tg-${k}`).value = Math.round(v * 100); upd(k); }
        }
      }));
    });
    if (r !== 1) return;
    const q = (id) => +document.getElementById(`tg-${id}`).value / 100;
    const o = { ao: q('ao'), edges: q('edges'), noise: q('noise'), blockVar: q('blockVar'), light: q('light'), gradient: q('gradient'),
      outline: document.getElementById('tg-outline').checked, keep: document.getElementById('tg-keep').checked };
    localStorage.setItem('voxelforge-texgen', JSON.stringify(o));
    this.generate(o);
  }

  generate(o) {
    const app = this.app;
    if (!app.model.voxels.size) { app.toast('Das Modell ist leer – baue zuerst etwas.', 'info'); return null; }
    const t0 = performance.now();
    this._writing = true;
    let res;
    try { res = generateTexture(app, o); } finally { this._writing = false; }
    app.model.pushCustom('Textur generieren', () => applyTiles(app.paint, res.undo), () => applyTiles(app.paint, res.redo));
    if (this.mapMode) { try { this.map.build(); } catch {} this.refreshFaces(); this.draw(); this.updatePreview(); }
    else this.map.stale = true;
    app.scheduleAutosave();
    const ms = Math.round(performance.now() - t0);
    app.toast(res.skipped ? `${res.changed} Flächen texturiert, ${res.skipped} passten nicht mehr in den Speicher (weniger Pixel pro Block wählen).` : `Textur generiert: ${res.changed} Flächen in ${ms} ms.`, res.skipped ? 'error' : 'info', 5000);
    return res;
  }

  async exportGuide() {
    try { if (this.map.stale || !this.map.canvas) this.map.build(); } catch (e) { this.app.toast(e.message, 'error', 6000); return; }
    await saveFile(`${this.app.fileStem()}_vorlage.png`, await canvasToBytes(guideOverlay(this.map)), 'png');
  }

  rebuildMap(mode) {
    try { this.map.build(mode); } catch (e) { this.app.toast(e.message, 'error', 6000); return; }
    this.undo = this.undo.filter((u) => !u.map); this.redo = this.redo.filter((u) => !u.map);
    this.refreshFaces(); this.fit(); this.draw(); this.updatePreview();
  }

  // leere Zellen (zwischen den Teilen) wieder durchsichtig machen
  maskMap() {
    const m = this.map, T = m.T, ctx = m.ctx;
    for (let cy = 0; cy < m.ch; cy++) for (let cx = 0; cx < m.cw; cx++) if (!m.cellFaces[cy * m.cw + cx]) ctx.clearRect(cx * T, cy * T, T, T);
  }

  render() {
    this.root.innerHTML = `
      <aside class="panel tex-left">
        <div class="panel-head">Materialien</div>
        <div class="tex-matlist" id="tx-matlist"></div>
      </aside>
      <section class="tex-center">
        <div class="tex-toolbar">
          <div class="tool-group" id="tx-tools">${TOOLS.map(([id, t, ic]) => `<button class="tbtn" data-tool="${id}" title="${t}">${icon(ic)}</button>`).join('')}</div>
          <div class="sep"></div>
          <label class="mini">Pinsel <input type="range" id="tx-brush" min="1" max="6" value="1"><span id="tx-brush-v">1</span></label>
          <button class="tbtn toggle" id="tx-mx" title="Horizontal spiegeln beim Malen">${icon('mirrorx')}</button>
          <button class="tbtn toggle" id="tx-my" title="Vertikal spiegeln beim Malen">${icon('mirrory')}</button>
          <div class="sep"></div>
          <button class="tbtn toggle on" id="tx-grid" title="Pixelraster">${icon('grid')}</button>
          <button class="tbtn toggle" id="tx-tile" title="Kachel-Vorschau (Nahtstellen prüfen)">${icon('tile')}</button>
          <button class="tbtn" id="tx-fit" title="Einpassen">${icon('fit')}</button>
          <div class="sep"></div>
          <button class="tbtn" id="tx-undo" title="Rückgängig (Strg+Z)">${icon('undo')}</button>
          <button class="tbtn" id="tx-redo" title="Wiederholen (Strg+Y)">${icon('redo')}</button>
          <div class="grow"></div>
          <span class="mini" id="tx-pos"></span>
        </div>
        <div class="face-tabs" id="tx-faces"></div>
        <div class="tex-canvas-wrap" id="tx-wrap"><canvas id="tx-view"></canvas></div>
      </section>
      <aside class="panel tex-right">
        <div class="panel-head">Farbe</div>
        <div class="color-row">
          <input type="color" id="tx-color" value="#ffffff">
          <input type="text" id="tx-hex" value="#ffffff" spellcheck="false">
        </div>
        <label class="mini row">Deckkraft <input type="range" id="tx-alpha" min="0" max="255" value="255"><span id="tx-alpha-v">100%</span></label>
        <div class="palette" id="tx-palette"></div>
        <div class="mini muted">Zuletzt</div>
        <div class="palette small" id="tx-recent"></div>
        <button class="btn small" id="tx-pal-from-tex">Palette aus Textur</button>

        <div class="panel-head">3D-Vorschau <span class="muted">– direkt darauf malen</span></div>
        <div class="tex-preview" id="tx-preview"></div>

        <div class="panel-head">Aseprite</div>
        <div class="btn-col">
          <button class="btn accent" id="tx-ase-edit">${icon('aseprite')} In Aseprite bearbeiten (Live)</button>
          <button class="btn" id="tx-ase-import">.aseprite / .ase importieren</button>
          <div class="mini muted" id="tx-ase-info"></div>
        </div>

        <div class="panel-head">Textur</div>
        <div class="btn-grid">
          <select id="tx-preset">${Object.entries(PRESETS).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select>
          <button class="btn" id="tx-apply-preset">Vorlage anwenden</button>
          <select id="tx-size">${[4, 8, 16, 32, 64, 128].map((s) => `<option value="${s}">${s} × ${s}</option>`).join('')}</select>
          <button class="btn" id="tx-resize">Größe ändern</button>
          <button class="btn" id="tx-flip-h">↔ Spiegeln</button>
          <button class="btn" id="tx-flip-v">↕ Spiegeln</button>
          <button class="btn" id="tx-rot">⟳ 90°</button>
          <button class="btn" id="tx-noise">Rauschen +</button>
          <button class="btn" id="tx-lighter">Heller</button>
          <button class="btn" id="tx-darker">Dunkler</button>
          <button class="btn" id="tx-outline">Rahmen</button>
          <button class="btn" id="tx-clear">Füllen mit Farbe</button>
          <button class="btn" id="tx-copy-all">Auf alle Seiten</button>
          <button class="btn" id="tx-erase-all"><span class="no-map">Transparent</span><span class="only-map">Bemalung entfernen</span></button>
          <button class="btn" id="tx-import">PNG importieren</button>
          <button class="btn" id="tx-export">PNG exportieren</button>
        </div>
      </aside>`;

    const $ = (id) => this.root.querySelector('#' + id);
    this.$ = $;
    this.view = $('tx-view');
    this.vctx = this.view.getContext('2d');

    this.root.querySelectorAll('[data-tool]').forEach((b) => b.addEventListener('click', () => this.setTool(b.dataset.tool)));
    this.setTool('pencil');
    $('tx-brush').addEventListener('input', (e) => { this.brush = +e.target.value; $('tx-brush-v').textContent = this.brush; });
    const tog = (id, prop, after) => $(id).addEventListener('click', () => { this[prop] = !this[prop]; $(id).classList.toggle('on', this[prop]); after?.(); });
    tog('tx-mx', 'mirrorX', () => this.draw());
    tog('tx-my', 'mirrorY', () => this.draw());
    tog('tx-grid', 'showGrid', () => this.draw());
    tog('tx-tile', 'tile', () => { this.fit(); this.draw(); });
    $('tx-fit').addEventListener('click', () => { this.fit(); this.draw(); });
    $('tx-undo').addEventListener('click', () => this.doUndo());
    $('tx-redo').addEventListener('click', () => this.doRedo());

    $('tx-color').addEventListener('input', (e) => this.setColor(e.target.value, false));
    $('tx-hex').addEventListener('change', (e) => { if (/^#?[0-9a-f]{6}$/i.test(e.target.value)) this.setColor('#' + e.target.value.replace('#', '')); });
    $('tx-alpha').addEventListener('input', (e) => { this.alpha = +e.target.value; $('tx-alpha-v').textContent = Math.round(this.alpha / 2.55) + '%'; });
    this.renderPalette(PALETTE);
    $('tx-pal-from-tex').addEventListener('click', () => this.paletteFromTexture());

    // Aktionen
    $('tx-apply-preset').addEventListener('click', () => this.edit((c) => {
      const p = $('tx-preset').value;
      paintPreset(c, p, this.color, this.face, (Math.random() * 1e6) | 0);
      if (p === 'grass' && this.mat.uniform) {
        this.mat.uniform = false;
        this.mat.canvases.forEach((cc, f) => paintPreset(cc, 'grass', this.color, f));
        this.lib.emit('list');
      }
    }));
    $('tx-size').value = 16;
    $('tx-resize').addEventListener('click', () => { this.lib.resize(this.mi, +$('tx-size').value); this.undo = []; this.fit(); this.draw(); this.lib.touch(this.mi); });
    $('tx-flip-h').addEventListener('click', () => this.edit((c) => this.transformCanvas(c, (ctx, w) => { ctx.translate(w, 0); ctx.scale(-1, 1); })));
    $('tx-flip-v').addEventListener('click', () => this.edit((c) => this.transformCanvas(c, (ctx, w, h) => { ctx.translate(0, h); ctx.scale(1, -1); })));
    $('tx-rot').addEventListener('click', () => this.edit((c) => this.transformCanvas(c, (ctx, w, h) => { ctx.translate(w, 0); ctx.rotate(Math.PI / 2); })));
    $('tx-noise').addEventListener('click', () => this.edit((c) => this.mapPixels(c, (r, g, b, a) => { const n = (Math.random() - 0.5) * 30; return [r + n, g + n, b + n, a]; })));
    $('tx-lighter').addEventListener('click', () => this.edit((c) => this.mapPixels(c, (r, g, b, a) => [r * 1.1 + 8, g * 1.1 + 8, b * 1.1 + 8, a])));
    $('tx-darker').addEventListener('click', () => this.edit((c) => this.mapPixels(c, (r, g, b, a) => [r * 0.88, g * 0.88, b * 0.88, a])));
    $('tx-outline').addEventListener('click', () => this.edit((c) => {
      const ctx = c.getContext('2d'); ctx.fillStyle = this.rgba();
      ctx.fillRect(0, 0, c.width, 1); ctx.fillRect(0, c.height - 1, c.width, 1); ctx.fillRect(0, 0, 1, c.height); ctx.fillRect(c.width - 1, 0, 1, c.height);
    }));
    $('tx-clear').addEventListener('click', () => this.edit((c) => { const ctx = c.getContext('2d'); ctx.clearRect(0, 0, c.width, c.height); ctx.fillStyle = this.rgba(); ctx.fillRect(0, 0, c.width, c.height); }));
    $('tx-erase-all').addEventListener('click', () => this.edit((c) => { if (this.mapMode) c.getContext('2d').putImageData(this.map.matImg, 0, 0); else c.getContext('2d').clearRect(0, 0, c.width, c.height); }));
    $('tx-copy-all').addEventListener('click', () => {
      const m = this.mat, src = this.canvas;
      m.canvases.forEach((c) => { if (c !== src) { const x = c.getContext('2d'); x.clearRect(0, 0, c.width, c.height); x.drawImage(src, 0, 0); } });
      this.lib.touch(this.mi);
    });
    $('tx-import').addEventListener('click', () => this.importPng());
    $('tx-export').addEventListener('click', async () => {
      await saveFile(this.mapMode ? `${this.app.fileStem()}_map.png` : `${this.mat.name}_${FACE_NAMES[this.face]}.png`, await canvasToBytes(this.canvas), 'png');
    });
    $('tx-ase-edit').addEventListener('click', () => this.openInAseprite());
    $('tx-ase-import').addEventListener('click', () => this.importAseprite());
    this.updateAseInfo();

    this.refreshList();
  }

  // ---------- Materialliste ----------
  refreshList() {
    const el = this.$('tx-matlist');
    el.innerHTML = '';
    const mapRow = document.createElement('div');
    mapRow.className = 'tex-mat map-entry' + (this.mapMode ? ' active' : '');
    mapRow.innerHTML = `<span class="map-ic">${icon('map')}</span><span><b>Ganzes Modell</b><br><small>eine Textur-Map</small></span>`;
    mapRow.title = 'Alle sichtbaren Flächen des Modells als EIN Bild bemalen – Pinselstriche gehen über Blockgrenzen hinweg';
    mapRow.addEventListener('click', () => this.setMapMode(true));
    el.append(mapRow);
    const sep = document.createElement('div'); sep.className = 'mini muted'; sep.style.margin = '8px 2px 4px'; sep.textContent = 'Material-Texturen';
    el.append(sep);
    this.lib.list.forEach((m, i) => {
      const row = document.createElement('div');
      row.className = 'tex-mat' + (i === this.mi && !this.mapMode ? ' active' : '');
      const th = document.createElement('canvas');
      th.width = th.height = 32; th.className = 'thumb';
      row.append(th);
      const nm = document.createElement('span'); nm.textContent = m.name; row.append(nm);
      row.addEventListener('click', () => { if (this.mapMode) { this.mapMode = false; this.root.classList.remove('map-mode'); } this.app.selectMaterial(i); this.refreshList(); this.fit(); this.draw(); this.updateAseInfo(); });
      el.append(row);
    });
    this.refreshThumbs();
    this.refreshFaces();
    this.fitIfNeeded();
    this.draw();
    this.updatePreview();
  }

  refreshThumbs() {
    const rows = this.$('tx-matlist').querySelectorAll('.tex-mat:not(.map-entry)');
    rows.forEach((row, i) => {
      const th = row.querySelector('canvas'), ctx = th.getContext('2d');
      ctx.imageSmoothingEnabled = false;
      ctx.clearRect(0, 0, 32, 32);
      if (this.lib.list[i]) ctx.drawImage(this.lib.canvasFor(i, FACE.SIDE), 0, 0, 32, 32);
    });
  }

  onMaterialSelected() {
    if (this.mapMode) {
      if (this.map.stale || this.map.T * this.map.cw !== this.map.canvas?.width) this.rebuildMap();
      else { this.map.compose(); this.draw(); this.updatePreview(); }
      return;
    }
    this.$('tx-matlist').querySelectorAll('.tex-mat:not(.map-entry)').forEach((r, i) => r.classList.toggle('active', i === this.mi));
    this.refreshFaces();
    this.fitIfNeeded(true);
    this.draw();
    this.updatePreview();
    this.updateAseInfo();
    if (this.mat) this.$('tx-size').value = this.mat.size;
  }

  refreshFaces() {
    const el = this.$('tx-faces');
    if (this.mapMode) {
      const mp = this.map;
      el.innerHTML = `
        <label class="mini">Aufteilung <select id="tx-map-mode">${Object.entries(MAP_MODES).map(([k, v]) => `<option value="${k}" ${k === mp.mode ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
        <label class="mini">Pixel pro Block <select id="tx-map-res">${[4, 8, 16, 32].map((r) => `<option ${r === mp.T ? 'selected' : ''}>${r}</option>`).join('')}</select></label>
        <button class="btn small" id="tx-map-rebuild" title="Map neu aus dem aktuellen Modell aufbauen">Neu aufbauen</button>
        <button class="btn small accent" id="tx-map-gen" title="Fertige Grundtextur aus dem Modell berechnen: Schatten in Ecken, Kanten, Rauschen, Licht">✨ Textur generieren…</button>
        <button class="btn small" id="tx-map-guide" title="Map mit Blockraster und Teile-Umrissen als PNG speichern – Vorlage zum Malen in Aseprite/Photoshop">Malvorlage (PNG)</button>
        <span class="mini muted">${mp.charts?.length || 0} Teile · ${mp.faceCount || 0} Flächen · ${mp.canvas?.width}×${mp.canvas?.height} px</span>`;
      el.querySelector('#tx-map-mode').addEventListener('change', (e) => this.rebuildMap(e.target.value));
      el.querySelector('#tx-map-res').addEventListener('change', (e) => { this.app.paint.setRes(+e.target.value); this.app.syncPaintRes?.(); this.rebuildMap(); });
      el.querySelector('#tx-map-rebuild').addEventListener('click', () => this.rebuildMap());
      el.querySelector('#tx-map-gen').addEventListener('click', () => this.generateDialog());
      el.querySelector('#tx-map-guide').addEventListener('click', () => this.exportGuide());
      return;
    }
    const m = this.mat;
    if (!m) { el.innerHTML = ''; return; }
    el.innerHTML = `
      <label class="chk"><input type="checkbox" id="tx-uniform" ${m.uniform ? 'checked' : ''}> Alle Seiten gleich</label>
      ${m.uniform ? '' : [FACE.TOP, FACE.SIDE, FACE.BOTTOM].map((f) => `<button class="face-tab ${f === this.face ? 'active' : ''}" data-face="${f}">${FACE_NAMES[f]}</button>`).join('')}`;
    if (m.uniform) this.face = FACE.SIDE;
    el.querySelector('#tx-uniform').addEventListener('change', (e) => {
      m.uniform = e.target.checked;
      if (!m.uniform) {
        // Seitentextur als Ausgangspunkt für oben/unten übernehmen
        [FACE.TOP, FACE.BOTTOM].forEach((f) => { const x = m.canvases[f].getContext('2d'); x.clearRect(0, 0, m.size, m.size); x.drawImage(m.canvases[FACE.SIDE], 0, 0); });
      }
      this.lib.touch(this.mi);
      this.lib.emit('list');
    });
    el.querySelectorAll('[data-face]').forEach((b) => b.addEventListener('click', () => { this.face = +b.dataset.face; this.refreshFaces(); this.draw(); this.updateAseInfo(); }));
  }

  // ---------- Farbe ----------
  setColor(hex, updateInput = true, fromApp = false) {
    this.color = hex.toLowerCase();
    if (!fromApp) this.app.setPaintColor?.(this.color, true);
    if (updateInput) this.$('tx-color').value = this.color;
    this.$('tx-hex').value = this.color;
  }
  rgba() { const [r, g, b] = hexToRgb(this.color); return `rgba(${r},${g},${b},${this.alpha / 255})`; }
  pushRecent() {
    this.recent = [this.color, ...this.recent.filter((c) => c !== this.color)].slice(0, 16);
    this.renderPalette(this.recent, 'tx-recent');
  }
  renderPalette(colors, id = 'tx-palette') {
    const el = this.$(id);
    el.innerHTML = '';
    colors.forEach((c) => {
      const s = document.createElement('button');
      s.className = 'swatch'; s.style.background = c; s.title = c;
      s.addEventListener('click', () => this.setColor(c));
      el.append(s);
    });
  }
  paletteFromTexture() {
    const c = this.canvas, d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    const set = new Map();
    for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 0) { const h = rgbToHex(d[i], d[i + 1], d[i + 2]); set.set(h, (set.get(h) || 0) + 1); }
    const cols = [...set.entries()].sort((a, b) => b[1] - a[1]).slice(0, 40).map((e) => e[0]);
    this.renderPalette(cols);
  }

  setTool(t) {
    this.tool = t;
    this.root.querySelectorAll('[data-tool]').forEach((b) => b.classList.toggle('active', b.dataset.tool === t));
  }

  // ---------- Leinwand-Ansicht ----------
  fitIfNeeded(force = false) {
    if (!this.mat) return;
    if (force || !this._fitted || this._fitSize !== this.W + 'x' + this.H) this.fit();
  }
  fit() {
    const wrap = this.$('tx-wrap');
    const W = wrap.clientWidth, H = wrap.clientHeight;
    if (!W || !this.mat) return;
    const k = this.tile ? 3 : 1, tw = this.W * k, th = this.H * k;
    this.zoom = Math.max(1, Math.floor(Math.min((W * 0.92) / tw, (H * 0.92) / th)));
    this.ox = Math.round((W - tw * this.zoom) / 2 + (this.tile ? this.W * this.zoom : 0));
    this.oy = Math.round((H - th * this.zoom) / 2 + (this.tile ? this.H * this.zoom : 0));
    this._fitted = true; this._fitSize = this.W + 'x' + this.H;
  }

  draw() {
    const wrap = this.$('tx-wrap');
    const W = wrap.clientWidth, H = wrap.clientHeight;
    if (!W || !H) return;
    if (this.view.width !== W || this.view.height !== H) { this.view.width = W; this.view.height = H; this.fitIfNeeded(); }
    const ctx = this.vctx;
    ctx.imageSmoothingEnabled = false;
    ctx.fillStyle = '#121419';
    ctx.fillRect(0, 0, W, H);
    if (!this.mat) return;
    const src = this._previewCanvas || this.canvas;
    const nw = this.W, nh = this.H, z = this.zoom, SW = nw * z, SH = nh * z;
    const drawAt = (x, y, alpha = 1) => {
      // Schachbrett für Transparenz
      ctx.globalAlpha = alpha;
      const cs = Math.max(4, z / 2);
      if (this.mapMode) { ctx.fillStyle = '#181a20'; ctx.fillRect(x, y, SW, SH); }
      else for (let yy = 0; yy < SH; yy += cs) for (let xx = 0; xx < SW; xx += cs) {
        ctx.fillStyle = ((xx / cs + yy / cs) & 1) ? '#2b2e36' : '#3a3e48';
        ctx.fillRect(x + xx, y + yy, Math.min(cs, SW - xx), Math.min(cs, SH - yy));
      }
      ctx.drawImage(src, x, y, SW, SH);
      ctx.globalAlpha = 1;
    };
    if (this.tile) for (let ty = -1; ty <= 1; ty++) for (let tx = -1; tx <= 1; tx++) if (tx || ty) drawAt(this.ox + tx * SW, this.oy + ty * SH, 0.55);
    drawAt(this.ox, this.oy);

    // sichtbaren Ausschnitt fürs Raster begrenzen (große Maps)
    const vx0 = Math.max(0, Math.floor(-this.ox / z)), vx1 = Math.min(nw, Math.ceil((W - this.ox) / z));
    const vy0 = Math.max(0, Math.floor(-this.oy / z)), vy1 = Math.min(nh, Math.ceil((H - this.oy) / z));
    if (this.showGrid && z >= 6) {
      ctx.strokeStyle = 'rgba(255,255,255,0.08)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let i = vx0; i <= vx1; i++) { ctx.moveTo(this.ox + i * z + 0.5, this.oy + vy0 * z); ctx.lineTo(this.ox + i * z + 0.5, this.oy + vy1 * z); }
      for (let i = vy0; i <= vy1; i++) { ctx.moveTo(this.ox + vx0 * z, this.oy + i * z + 0.5); ctx.lineTo(this.ox + vx1 * z, this.oy + i * z + 0.5); }
      ctx.stroke();
    }
    if (this.mapMode) this.drawMapOverlay(ctx, z);
    ctx.strokeStyle = 'rgba(255,255,255,0.35)';
    ctx.strokeRect(this.ox - 0.5, this.oy - 0.5, SW + 1, SH + 1);
    // Spiegelachsen
    ctx.strokeStyle = 'rgba(120,180,255,0.6)';
    if (this.mirrorX) { ctx.beginPath(); ctx.moveTo(this.ox + SW / 2, this.oy); ctx.lineTo(this.ox + SW / 2, this.oy + SH); ctx.stroke(); }
    if (this.mirrorY) { ctx.beginPath(); ctx.moveTo(this.ox, this.oy + SH / 2); ctx.lineTo(this.ox + SW, this.oy + SH / 2); ctx.stroke(); }
    // Hover
    if (this.hover && this.tool !== 'fill' && this.tool !== 'picker') {
      ctx.strokeStyle = 'rgba(255,255,255,0.8)';
      const o = Math.floor((this.brush - 1) / 2);
      ctx.strokeRect(this.ox + (this.hover[0] - o) * z + 0.5, this.oy + (this.hover[1] - o) * z + 0.5, this.brush * z - 1, this.brush * z - 1);
    }
  }

  toPixel(e) {
    const r = this.view.getBoundingClientRect();
    const x = Math.floor((e.clientX - r.left - this.ox) / this.zoom);
    const y = Math.floor((e.clientY - r.top - this.oy) / this.zoom);
    const w = this.W, h = this.H;
    if (this.mapMode) return [x, y, x >= 0 && y >= 0 && x < w && y < h && this.map.inside(x, y)];
    return [((x % w) + w) % w, ((y % h) + h) % h, x >= 0 && y >= 0 && x < w && y < h];
  }

  bindCanvas() {
    const v = this.view;
    new ResizeObserver(() => this.draw()).observe(this.$('tx-wrap'));
    v.addEventListener('contextmenu', (e) => e.preventDefault());
    v.addEventListener('wheel', (e) => {
      e.preventDefault();
      const r = v.getBoundingClientRect();
      const mx = e.clientX - r.left, my = e.clientY - r.top;
      const old = this.zoom;
      this.zoom = Math.max(1, Math.min(96, Math.round(old * (e.deltaY < 0 ? 1.2 : 1 / 1.2)) || 1));
      if (this.zoom === old) this.zoom = Math.max(1, old + (e.deltaY < 0 ? 1 : -1));
      this.ox = mx - ((mx - this.ox) * this.zoom) / old;
      this.oy = my - ((my - this.oy) * this.zoom) / old;
      this.ox = Math.round(this.ox); this.oy = Math.round(this.oy);
      this.draw();
    }, { passive: false });

    v.addEventListener('pointerdown', (e) => {
      if (!this.mat) return;
      v.setPointerCapture(e.pointerId);
      if (e.button === 1 || (e.button === 0 && this.spaceDown)) { this.pan = { x: e.clientX, y: e.clientY, ox: this.ox, oy: this.oy }; return; }
      const [x, y, inside] = this.toPixel(e);
      if (!inside && !this.tile) return;
      const tool = e.button === 2 ? 'eraser' : e.altKey ? 'picker' : this.tool;
      this.beginStroke(tool, x, y, e);
    });
    v.addEventListener('pointermove', (e) => {
      if (!this.mat) return;
      if (this.pan) { this.ox = this.pan.ox + e.clientX - this.pan.x; this.oy = this.pan.oy + e.clientY - this.pan.y; this.draw(); return; }
      const [x, y, inside] = this.toPixel(e);
      this.hover = inside || this.tile ? [x, y] : null;
      if (this.mapMode) {
        const inf = inside && this.map.info(x, y), f = inf?.face;
        this.$('tx-pos').textContent = f ? `${DIR_NAMES[f.dir]} · Block ${f.x}, ${f.y}, ${f.z} · ${this.lib.list[f.m]?.name || ''}${inf.faces.length > 1 ? ` · +${inf.faces.length - 1} verdeckt` : ''}` : '';
        this.hoverChart = inf ? inf.chart : -1;
      } else this.$('tx-pos').textContent = inside ? `${x}, ${y}` : '';
      if (this.stroke) this.continueStroke(x, y, e);
      this.draw();
    });
    const up = () => { this.pan = null; if (this.stroke) this.endStroke(); };
    v.addEventListener('pointerup', up);
    v.addEventListener('pointercancel', up);
    v.addEventListener('pointerleave', () => { this.hover = null; this.draw(); });
    window.addEventListener('keydown', (e) => { if (e.code === 'Space') this.spaceDown = true; });
    window.addEventListener('keyup', (e) => { if (e.code === 'Space') this.spaceDown = false; });
  }

  // ---------- Malen ----------
  snapshot(canvas = this.canvas) {
    return canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
  }
  pushUndo(canvas = this.canvas) {
    this.undo.push({ canvas, data: this.snapshot(canvas), mi: this.mi, map: this.mapMode && canvas === this.map.canvas });
    if (this.undo.length > 100) this.undo.shift();
    this.redo = [];
  }
  doUndo() {
    const s = this.undo.pop(); if (!s) return;
    this.redo.push({ canvas: s.canvas, data: this.snapshot(s.canvas), mi: s.mi, map: s.map });
    s.canvas.getContext('2d').putImageData(s.data, 0, 0);
    this.afterRestore(s);
  }
  doRedo() {
    const s = this.redo.pop(); if (!s) return;
    this.undo.push({ canvas: s.canvas, data: this.snapshot(s.canvas), mi: s.mi, map: s.map });
    s.canvas.getContext('2d').putImageData(s.data, 0, 0);
    this.afterRestore(s);
  }

  afterRestore(s) {
    if (s.map) { this._writing = true; try { this.map.writeBack(); } finally { this._writing = false; } this.updatePreview(); this.app.scheduleAutosave(); }
    else this.lib.touch(s.mi);
    this.syncAseprite(); this.draw();
  }

  // Bearbeitung des aktuellen Canvas als ein Undo-Schritt
  edit(fn) {
    if (!this.mat) return;
    this.pushUndo();
    fn(this.canvas);
    if (this.mapMode) this.maskMap();
    this.touchTarget();
    if (this.mapMode) this.updatePreview();
    this.syncAseprite();
    this.draw();
  }

  transformCanvas(c, fn) {
    const tmp = document.createElement('canvas'); tmp.width = c.width; tmp.height = c.height;
    tmp.getContext('2d').drawImage(c, 0, 0);
    const ctx = c.getContext('2d');
    ctx.save(); ctx.clearRect(0, 0, c.width, c.height); fn(ctx, c.width, c.height); ctx.drawImage(tmp, 0, 0); ctx.restore();
  }
  mapPixels(c, fn) {
    const ctx = c.getContext('2d'), img = ctx.getImageData(0, 0, c.width, c.height), d = img.data;
    for (let i = 0; i < d.length; i += 4) {
      if (!d[i + 3]) continue;
      const o = fn(d[i], d[i + 1], d[i + 2], d[i + 3]);
      for (let k = 0; k < 4; k++) d[i + k] = Math.max(0, Math.min(255, o[k]));
    }
    ctx.putImageData(img, 0, 0);
  }

  beginStroke(tool, x, y, e) {
    const c = this.canvas;
    if (tool === 'picker') {
      const d = c.getContext('2d').getImageData(x, y, 1, 1).data;
      if (d[3]) { this.setColor(rgbToHex(d[0], d[1], d[2])); this.alpha = d[3]; this.$('tx-alpha').value = d[3]; this.$('tx-alpha-v').textContent = Math.round(d[3] / 2.55) + '%'; }
      return;
    }
    this.pushUndo();
    const ctx = c.getContext('2d');
    this.stroke = { tool, start: [x, y], last: [x, y], base: this.snapshot(c), img: this.snapshot(c), visited: new Set(), darken: e.shiftKey, ctx, rect: null, chart: this.mapMode ? this.map.chartAt(x, y) : -1 };
    if (tool === 'fill') { this.floodFill(x, y); this.commitStroke(); this.stroke = null; return; }
    this.plotLine(x, y, x, y);
    this.commitStroke();
  }

  continueStroke(x, y, e) {
    const s = this.stroke;
    if (s.tool === 'line' || s.tool === 'rect') {
      s.img = new ImageData(new Uint8ClampedArray(s.base.data), s.base.width, s.base.height);
      if (s.tool === 'line') this.plotLine(s.start[0], s.start[1], x, y);
      else {
        let [x0, y0] = s.start, x1 = x, y1 = y;
        if (e.shiftKey) { const d = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0)); x1 = x0 + Math.sign(x1 - x0 || 1) * d; y1 = y0 + Math.sign(y1 - y0 || 1) * d; }
        this.plotLine(x0, y0, x1, y0); this.plotLine(x1, y0, x1, y1); this.plotLine(x1, y1, x0, y1); this.plotLine(x0, y1, x0, y0);
      }
    } else {
      if (s.last[0] === x && s.last[1] === y) return;
      this.plotLine(s.last[0], s.last[1], x, y);
    }
    s.last = [x, y];
    this.commitStroke();
  }

  endStroke() {
    const mapStroke = this.mapMode && this.stroke;
    this.stroke = null;
    if (mapStroke) this.updatePreview();
    if (this.color) this.pushRecent();
    this.syncAseprite();
  }

  commitStroke() {
    const s = this.stroke;
    if (this.mapMode) {
      const r = s.rect;
      if (s.tool === 'line' || s.tool === 'rect') { s.ctx.putImageData(s.img, 0, 0); this.touchTarget(s.lastRect ? unionRect(s.lastRect, r) : r); s.lastRect = r; s.rect = null; }
      else if (r) { s.ctx.putImageData(s.img, 0, 0, r[0], r[1], r[2] - r[0] + 1, r[3] - r[1] + 1); this.touchTarget(r); s.rect = null; }
    } else {
      s.ctx.putImageData(s.img, 0, 0);
      this.lib.touch(this.mi);
    }
    this.draw();
  }

  plotLine(x0, y0, x1, y1) {
    const dx = Math.abs(x1 - x0), dy = -Math.abs(y1 - y0), sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1;
    let err = dx + dy;
    for (;;) {
      this.dab(x0, y0);
      if (x0 === x1 && y0 === y1) break;
      const e2 = 2 * err;
      if (e2 >= dy) { err += dy; x0 += sx; }
      if (e2 <= dx) { err += dx; y0 += sy; }
    }
  }

  dab(cx, cy) {
    const w = this.W, h = this.H, o = Math.floor((this.brush - 1) / 2);
    for (let by = 0; by < this.brush; by++) for (let bx = 0; bx < this.brush; bx++) {
      const x = cx - o + bx, y = cy - o + by;
      const pts = [[x, y]];
      if (this.mirrorX) pts.push([w - 1 - x, y]);
      if (this.mirrorY) pts.push(...pts.map(([a, b]) => [a, h - 1 - b]));
      for (const [px, py] of pts) {
        if (this.mapMode) { if (px >= 0 && py >= 0 && px < w && py < h && this.map.inside(px, py)) this.setPx(px, py); }
        else this.setPx(((px % w) + w) % w, ((py % h) + h) % h);
      }
    }
  }

  setPx(x, y) {
    const s = this.stroke, d = s.img.data, n = this.W, i = (y * n + x) * 4;
    const [r, g, b] = hexToRgb(this.color);
    if (this.mapMode) { const R = s.rect; if (!R) s.rect = [x, y, x, y]; else { if (x < R[0]) R[0] = x; if (y < R[1]) R[1] = y; if (x > R[2]) R[2] = x; if (y > R[3]) R[3] = y; } }
    switch (s.tool) {
      case 'eraser':
        if (this.mapMode) { const p = this.map.matPixel(x, y); d[i] = p[0]; d[i + 1] = p[1]; d[i + 2] = p[2]; d[i + 3] = p[3]; }
        else d[i + 3] = 0;
        break;
      case 'shade': {
        const k = x + ',' + y;
        if (s.visited.has(k) || !d[i + 3]) return;
        s.visited.add(k);
        const f = s.darken ? 0.85 : 1.12, add = s.darken ? 0 : 6;
        for (let c = 0; c < 3; c++) d[i + c] = Math.min(255, d[i + c] * f + add);
        break;
      }
      case 'dither':
        if ((x + y) % 2) return;
      // fallthrough
      default: {
        const a = this.alpha / 255;
        if (a >= 1 || !d[i + 3]) { d[i] = r; d[i + 1] = g; d[i + 2] = b; d[i + 3] = this.alpha; }
        else {
          d[i] = d[i] * (1 - a) + r * a; d[i + 1] = d[i + 1] * (1 - a) + g * a; d[i + 2] = d[i + 2] * (1 - a) + b * a;
          d[i + 3] = Math.min(255, d[i + 3] + this.alpha);
        }
      }
    }
  }

  floodFill(x, y) {
    if (this.mapMode) return this.mapFill(x, y);
    const s = this.stroke, d = s.img.data, n = this.mat.size;
    const i0 = (y * n + x) * 4;
    const t = [d[i0], d[i0 + 1], d[i0 + 2], d[i0 + 3]];
    const [r, g, b] = hexToRgb(this.color);
    if (t[0] === r && t[1] === g && t[2] === b && t[3] === this.alpha) return;
    const same = (i) => d[i] === t[0] && d[i + 1] === t[1] && d[i + 2] === t[2] && d[i + 3] === t[3];
    const stack = [[x, y]], seen = new Uint8Array(n * n);
    while (stack.length) {
      const [px, py] = stack.pop();
      if (px < 0 || py < 0 || px >= n || py >= n) continue;
      const idx = py * n + px;
      if (seen[idx] || !same(idx * 4)) continue;
      seen[idx] = 1;
      d[idx * 4] = r; d[idx * 4 + 1] = g; d[idx * 4 + 2] = b; d[idx * 4 + 3] = this.alpha;
      stack.push([px + 1, py], [px - 1, py], [px, py + 1], [px, py - 1]);
    }
  }

  // Füllen auf der Map: gleiche Farbe, nur innerhalb des angeklickten Teils
  mapFill(x, y) {
    const s = this.stroke, d = s.img.data, w = this.W, h = this.H, chart = this.map.chartAt(x, y);
    if (chart < 0) return;
    const i0 = (y * w + x) * 4, t = [d[i0], d[i0 + 1], d[i0 + 2], d[i0 + 3]];
    const [r, g, b] = hexToRgb(this.color);
    if (t[0] === r && t[1] === g && t[2] === b && t[3] === this.alpha) return;
    const same = (i) => d[i] === t[0] && d[i + 1] === t[1] && d[i + 2] === t[2] && d[i + 3] === t[3];
    const stack = [x, y], seen = new Uint8Array(w * h);
    while (stack.length) {
      const py = stack.pop(), px = stack.pop();
      if (px < 0 || py < 0 || px >= w || py >= h) continue;
      const idx = py * w + px;
      if (seen[idx]) continue;
      seen[idx] = 1;
      if (!same(idx * 4) || this.map.chartAt(px, py) !== chart) continue;
      this.setPx(px, py);
      stack.push(px + 1, py, px - 1, py, px, py + 1, px, py - 1);
    }
  }

  // Umrisse der Teile + Hervorhebung des Teils unter der Maus
  drawMapOverlay(ctx, z) {
    const m = this.map, T = m.T;
    if (!m.charts) return;
    ctx.save();
    ctx.lineWidth = 1;
    m.charts.forEach((c, i) => {
      const x = this.ox + c.x * T * z, y = this.oy + c.y * T * z;
      // Zellen-genauer Umriss (Teile sind nicht immer rechteckig)
      ctx.strokeStyle = i === this.hoverChart ? 'rgba(255,214,90,0.95)' : 'rgba(120,170,255,0.55)';
      ctx.beginPath();
      for (let cy = 0; cy < c.h; cy++) for (let cx = 0; cx < c.w; cx++) {
        const gi = (c.y + cy) * m.cw + c.x + cx;
        if (m.cellChart[gi] !== i) continue;
        const has = (dx, dy) => { const X = c.x + cx + dx, Y = c.y + cy + dy; return X >= 0 && Y >= 0 && X < m.cw && Y < m.ch && m.cellChart[Y * m.cw + X] === i; };
        const px = x + cx * T * z, py = y + cy * T * z, S = T * z;
        if (!has(0, -1)) { ctx.moveTo(px, py + 0.5); ctx.lineTo(px + S, py + 0.5); }
        if (!has(0, 1)) { ctx.moveTo(px, py + S - 0.5); ctx.lineTo(px + S, py + S - 0.5); }
        if (!has(-1, 0)) { ctx.moveTo(px + 0.5, py); ctx.lineTo(px + 0.5, py + S); }
        if (!has(1, 0)) { ctx.moveTo(px + S - 0.5, py); ctx.lineTo(px + S - 0.5, py + S); }
      }
      ctx.stroke();
      if ((m.mode === 'view' || m.mode === 'material') && T * z * Math.min(c.w, 3) > 60) {
        ctx.fillStyle = 'rgba(255,255,255,0.75)';
        ctx.font = '11px system-ui, sans-serif';
        ctx.fillText(DIR_NAMES[c.dir] + (m.mode === 'material' ? ' · ' + (this.lib.list[c.m]?.name || '') : ''), x + 3, y - 4);
      }
    });
    // Blockgrenzen dezent
    if (T * z >= 24 && this.showGrid) {
      ctx.strokeStyle = 'rgba(0,0,0,0.25)';
      ctx.beginPath();
      for (let cx = 0; cx <= m.cw; cx++) { ctx.moveTo(this.ox + cx * T * z + 0.5, this.oy); ctx.lineTo(this.ox + cx * T * z + 0.5, this.oy + m.ch * T * z); }
      for (let cy = 0; cy <= m.ch; cy++) { ctx.moveTo(this.ox, this.oy + cy * T * z + 0.5); ctx.lineTo(this.ox + m.cw * T * z, this.oy + cy * T * z + 0.5); }
      ctx.stroke();
    }
    ctx.restore();
  }

  // ---------- 3D-Vorschau (zum Draufmalen) ----------
  setupPreview() {
    const el = this.$('tx-preview');
    const r = (this.pr = new THREE.WebGLRenderer({ antialias: true, alpha: true }));
    r.setPixelRatio(Math.min(devicePixelRatio, 2));
    el.appendChild(r.domElement);
    this.pscene = new THREE.Scene();
    this.pcam = new THREE.PerspectiveCamera(35, 1, 0.1, 100);
    this.pcam.position.set(2.2, 1.8, 2.6);
    this.pscene.add(new THREE.HemisphereLight('#ffffff', '#555566', 1.6));
    const dl = new THREE.DirectionalLight('#ffffff', 1.6); dl.position.set(3, 5, 2); this.pscene.add(dl);
    this.pmesh = new THREE.Mesh(new THREE.BufferGeometry(), []);
    this.pscene.add(this.pmesh);
    this.pctrl = new OrbitControls(this.pcam, r.domElement);
    this.pctrl.mouseButtons = { LEFT: null, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.ROTATE };
    this.pctrl.enablePan = false;
    this.pctrl.autoRotate = true;
    this.pctrl.autoRotateSpeed = 1.5;
    this.pctrl.enableDamping = true;
    const ray = new THREE.Raycaster(), v2 = new THREE.Vector2();
    const hitUv = (e) => {
      const rc = r.domElement.getBoundingClientRect();
      v2.set(((e.clientX - rc.left) / rc.width) * 2 - 1, -((e.clientY - rc.top) / rc.height) * 2 + 1);
      ray.setFromCamera(v2, this.pcam);
      const h = ray.intersectObject(this.pmesh)[0];
      if (!h) return null;
      if (this.mapMode) return this.mapHit(h);
      const n = h.face.normal, kind = n.y > 0.5 ? FACE.TOP : n.y < -0.5 ? FACE.BOTTOM : FACE.SIDE;
      const size = this.mat.size;
      return { kind, x: Math.min(size - 1, Math.floor(h.uv.x * size)), y: Math.min(size - 1, Math.floor((1 - h.uv.y) * size)) };
    };
    r.domElement.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || !this.mat) return;
      const h = hitUv(e); if (!h) return;
      this.pctrl.autoRotate = false;
      if (this.mapMode) {
        r.domElement.setPointerCapture(e.pointerId);
        const tool = ['line', 'rect'].includes(this.tool) ? 'pencil' : this.tool;
        this.beginStroke(tool, h.x, h.y, e);
        return;
      }
      if (!this.mat.uniform && h.kind !== this.face) { this.face = h.kind; this.refreshFaces(); }
      r.domElement.setPointerCapture(e.pointerId);
      const tool = ['line', 'rect'].includes(this.tool) ? 'pencil' : this.tool;
      this.beginStroke(tool, h.x, h.y, e);
    });
    r.domElement.addEventListener('pointermove', (e) => {
      if (!this.stroke) return;
      const h = hitUv(e);
      if (h && this.mapMode) {
        // innerhalb desselben Teils durchgehende Linie, sonst einzelner Abdruck
        const l = this.stroke.last;
        if (this.map.chartAt(l[0], l[1]) === this.map.chartAt(h.x, h.y) && Math.abs(l[0] - h.x) + Math.abs(l[1] - h.y) < this.map.T * 3) this.plotLine(l[0], l[1], h.x, h.y);
        else this.dab(h.x, h.y);
        this.stroke.last = [h.x, h.y];
        this.commitStroke();
      } else if (h && !this.mapMode && (this.mat.uniform || h.kind === this.face)) {
        // auf 3D keine Linien über Kanten hinweg ziehen
        this.stroke.last = [h.x, h.y];
        this.dab(h.x, h.y); this.commitStroke();
      }
    });
    r.domElement.addEventListener('pointerup', () => { if (this.stroke) this.endStroke(); });
    r.domElement.addEventListener('dblclick', () => { this.pctrl.autoRotate = !this.pctrl.autoRotate; });

    const loop = () => {
      requestAnimationFrame(loop);
      if (!el.offsetParent) return;
      const w = el.clientWidth, h = el.clientHeight;
      if (r.domElement.width !== Math.floor(w * r.getPixelRatio())) { r.setSize(w, h); this.pcam.aspect = w / h; this.pcam.updateProjectionMatrix(); }
      this.pctrl.update();
      r.render(this.pscene, this.pcam);
    };
    loop();
    this.updatePreview();
  }

  updatePreview() {
    if (!this.pmesh || !this.mat) return;
    this.pmesh.geometry.dispose();
    if (this.mapMode) {
      const m = this.app.model, b = m.bounds(), paint = this.app.paint;
      const c = b ? [(b.min[0] + b.max[0] + 1) / 2, (b.min[1] + b.max[1] + 1) / 2, (b.min[2] + b.max[2] + 1) / 2] : [0, 0, 0];
      this.pcenter = c;
      const transparent = new Set();
      this.lib.list.forEach((x, i) => { if (x.opacity < 1) transparent.add(i); });
      this.pmesh.geometry = buildGeometry(m.voxels, { ao: false, transparent, center: c, paint, paintBase: this.lib.list.length * 3 });
      this.pmesh.material = this.lib.threeArray().concat(paint.materials(this.lib));
      const R = b ? Math.max(1, Math.hypot(b.max[0] - b.min[0] + 1, b.max[1] - b.min[1] + 1, b.max[2] - b.min[2] + 1) / 2) : 1;
      if (this._pR !== R) { this._pR = R; this.pcam.position.set(1, 0.8, 1.2).normalize().multiplyScalar(R * 3.2); this.pcam.far = R * 20; this.pcam.updateProjectionMatrix(); }
    } else {
      const vox = new Map([[key(0, 0, 0), this.mi]]);
      this.pmesh.geometry = buildGeometry(vox, { ao: false, center: [0.5, 0.5, 0.5] });
      this.pmesh.material = this.lib.threeArray();
      if (this._pR !== 0) { this._pR = 0; this.pcam.position.set(2.2, 1.8, 2.6); }
    }
    this.pctrl.target.set(0, 0, 0);
  }

  // Treffer auf dem Modell in der 3D-Vorschau -> Map-Pixel
  mapHit(h) {
    const n = h.face.normal, nn = [Math.round(n.x), Math.round(n.y), Math.round(n.z)], c = this.pcenter || [0, 0, 0];
    const p = [h.point.x + c[0], h.point.y + c[1], h.point.z + c[2]];
    const v = p.map((q, i) => Math.floor(q - nn[i] * 0.5));
    const dir = FACES.findIndex((f) => f.n[0] === nn[0] && f.n[1] === nn[1] && f.n[2] === nn[2]);
    if (dir < 0) return null;
    const f = FACES[dir], T = this.map.T;
    const l = [p[0] - (v[0] + f.o[0]), p[1] - (v[1] + f.o[1]), p[2] - (v[2] + f.o[2])];
    const u = l[0] * f.u[0] + l[1] * f.u[1] + l[2] * f.u[2], w = l[0] * f.v[0] + l[1] * f.v[1] + l[2] * f.v[2];
    const px = Math.min(T - 1, Math.max(0, Math.floor(u * T))), py = Math.min(T - 1, Math.max(0, Math.floor((1 - w) * T)));
    const at = this.map.locate(FacePaint.faceId(v[0], v[1], v[2], dir), px, py);
    return at ? { x: at[0], y: at[1] } : null;
  }

  // ---------- Import/Export ----------
  async importPng() {
    const f = await openFile(['png', 'jpg', 'jpeg', 'gif', 'bmp', 'webp']);
    if (!f) return;
    const img = await bytesToImage(f.bytes, f.name.endsWith('.png') ? 'image/png' : 'image/*');
    if (this.mapMode) return this.loadImageIntoMap(img);
    this.loadImageIntoCurrent(img);
  }

  loadImageIntoMap(img) {
    if (!this.mapMode) { if (!this.setMapMode(true)) return; }
    if (img.width !== this.W || img.height !== this.H) this.app.toast(`Bildgröße ${img.width}×${img.height} passt nicht zur Map (${this.W}×${this.H}) – wird skaliert. Tipp: Map nicht neu aufbauen, solange extern gemalt wird.`, 'info', 5000);
    this.pushUndo();
    this._writing = true;
    try { this.map.loadImage(img); } finally { this._writing = false; }
    this.draw(); this.updatePreview(); this.app.scheduleAutosave();
  }

  loadImageIntoCurrent(img, mi = this.mi, face = this.face) {
    const m = this.lib.list[mi];
    const s = Math.min(img.width, img.height);
    const sizes = [4, 8, 16, 32, 64, 128, 256];
    const target = sizes.find((x) => x >= s) || 256;
    if (target !== m.size) { this.lib.resize(mi, target); this.$('tx-size').value = target; }
    const c = this.lib.canvasFor(mi, face);
    if (mi === this.mi) this.pushUndo(c);
    const ctx = c.getContext('2d');
    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, c.width, c.height);
    ctx.drawImage(img, 0, 0, s, s, 0, 0, target, target);
    this.lib.touch(mi);
    this.fit(); this.draw(); this.updatePreview();
  }

  // ---------- Aseprite ----------
  linkKey(mi = this.mi, face = this.face) {
    if (this.mapMode) return 'map';
    const m = this.lib.list[mi];
    return `${m.uid}_${m.uniform ? 'all' : face}`;
  }

  updateAseInfo() {
    const info = this.$('tx-ase-info');
    if (!info) return;
    const linked = this.mat && (this.asepriteLinks.has(this.linkKey()) || this.webLinks.has(this.linkKey()));
    if (native) {
      native.getSettings().then((s) => {
        info.innerHTML = s.asepriteFound
          ? `${linked ? '<b class="ok">● Live-Verbindung aktiv</b><br>' : ''}Gefunden: <code>${s.asepriteFound.split(/[\\/]/).slice(-2).join('/')}</code> · <a href="#" id="tx-ase-pick">ändern</a>`
          : `Aseprite nicht gefunden. <a href="#" id="tx-ase-pick">Programm auswählen…</a>`;
        info.querySelector('#tx-ase-pick')?.addEventListener('click', async (e) => { e.preventDefault(); await native.pickAseprite(); this.updateAseInfo(); });
      });
    } else {
      info.innerHTML = linked
        ? '<b class="ok">● Live-Verbindung aktiv</b> – speichere in Aseprite (Strg+S), die Textur aktualisiert sich automatisch.'
        : 'Browser-Modus: Die PNG wird gespeichert und beobachtet. Öffne sie in Aseprite – jedes Speichern wird übernommen. In der Desktop-App startet Aseprite automatisch.';
    }
  }

  async openInAseprite() {
    if (!this.mat) return;
    const k = this.linkKey();
    const bytes = await canvasToBytes(this.canvas);
    if (native) {
      const r = await native.asepriteEdit(k, bytes);
      if (!r.ok) { this.app.toast(r.error, 'error'); return; }
      this.asepriteLinks.set(k, { mi: this.mi, face: this.face });
      this.app.toast('Aseprite geöffnet – speichern (Strg+S) aktualisiert die Textur live.', 'ok');
    } else if (window.showSaveFilePicker) {
      try {
        const handle = await window.showSaveFilePicker({ suggestedName: this.mapMode ? `${this.app.fileStem()}_map.png` : `${this.mat.name}_${FACE_NAMES[this.face]}.png`, types: [{ description: 'PNG', accept: { 'image/png': ['.png'] } }] });
        const w = await handle.createWritable(); await w.write(bytes); await w.close();
        const file = await handle.getFile();
        const link = { handle, last: file.lastModified, mi: this.mi, face: this.face };
        this.webLinks.set(k, link);
        clearInterval(this._poll);
        this._poll = setInterval(() => this.pollWebLinks(), 1000);
        this.app.toast('PNG gespeichert – jetzt in Aseprite öffnen. Änderungen werden automatisch übernommen.', 'ok');
      } catch { /* abgebrochen */ }
    } else {
      await saveFile(`${this.mat.name}.png`, bytes, 'png');
      this.app.toast('PNG exportiert. Nach dem Bearbeiten über „PNG importieren" zurückholen.', 'info');
    }
    this.updateAseInfo();
  }

  async pollWebLinks() {
    for (const [k, l] of this.webLinks) {
      try {
        const f = await l.handle.getFile();
        if (f.lastModified !== l.last) {
          l.last = f.lastModified;
          if (l._selfWrite) { l._selfWrite = false; continue; }
          this.onAsepriteUpdate(k, new Uint8Array(await f.arrayBuffer()));
        }
      } catch { /* Datei gesperrt */ }
    }
  }

  async onAsepriteUpdate(k, bytes) {
    if (k === 'map') {
      try {
        const img = await bytesToImage(bytes);
        this._fromAseprite = true;
        this.loadImageIntoMap(img);
        this._fromAseprite = false;
        this.app.toast('Modell-Map aus Aseprite aktualisiert', 'ok', 1500);
      } catch { /* unvollständige Datei */ }
      return;
    }
    const [uid, faceStr] = k.split('_');
    const mi = this.lib.list.findIndex((m) => m.uid === uid);
    if (mi < 0) return;
    const face = faceStr === 'all' ? FACE.SIDE : +faceStr;
    try {
      const img = await bytesToImage(bytes);
      this._fromAseprite = true;
      this.loadImageIntoCurrent(img, mi, face);
      this._fromAseprite = false;
      this.app.toast(`Textur „${this.lib.list[mi].name}" aus Aseprite aktualisiert`, 'ok', 1500);
    } catch { /* unvollständige Datei */ }
  }

  // Änderungen im Tool zurück an die verknüpfte Datei schreiben
  async syncAseprite() {
    if (this._fromAseprite || !this.mat) return;
    const k = this.linkKey();
    const wl = this.webLinks.get(k);
    if (wl) {
      try { const w = await wl.handle.createWritable(); await w.write(await canvasToBytes(this.canvas)); await w.close(); wl._selfWrite = true; } catch { /* egal */ }
    }
  }

  async importAseprite() {
    if (native) {
      const r = await native.asepriteConvert();
      if (!r) return;
      if (!r.ok) { this.app.toast(r.error, 'error'); return; }
      const img = await bytesToImage(new Uint8Array(r.png));
      if (this.mapMode) this.loadImageIntoMap(img); else this.loadImageIntoCurrent(img);
      this.app.toast(`${r.name} importiert`, 'ok');
    } else {
      this.app.toast('.aseprite-Import benötigt die Desktop-App (nutzt die Aseprite-Kommandozeile). Im Browser: in Aseprite als PNG exportieren.', 'info', 5000);
    }
  }

  onKey(e) {
    const k = e.key.toLowerCase();
    if ((e.ctrlKey || e.metaKey) && k === 'z') { e.preventDefault(); e.shiftKey ? this.doRedo() : this.doUndo(); return true; }
    if ((e.ctrlKey || e.metaKey) && k === 'y') { e.preventDefault(); this.doRedo(); return true; }
    const map = { b: 'pencil', e: 'eraser', g: 'fill', i: 'picker', l: 'line', r: 'rect', d: 'shade', t: 'dither' };
    if (!e.ctrlKey && map[k]) { this.setTool(map[k]); return true; }
    return false;
  }
}
