// VoxelForge – Hauptanwendung
import { VoxelModel, key } from './core/model.js';
import { MaterialLibrary, DEFAULT_MATERIALS, PRESETS, paintPreset, rgbToHex, hexToRgb } from './core/materials.js';
import { GENERATORS, generate, transforms } from './core/ops.js';
import { humanCells, humanWorkspace, HUMAN_SKIN } from './core/gen-human.js';
import { EXPORTERS, runExport, imageToVoxels } from './core/exporters.js';
import { native, isDesktop, saveFile, saveFiles, openFile, bytesToText, bytesToImage } from './core/platform.js';
import { Viewport } from './ui/viewport.js';
import { TextureEditor } from './ui/texture-editor.js';
import { Preview } from './ui/preview.js';
import { FacePaint } from './core/facepaint.js';
import { IMPORT_FORMATS, IMPORT_EXTS, isMeshFormat, readVoxelFile, voxelizeMesh, quantize } from './core/importers.js';
import { References } from './ui/references.js';
import { Assistant } from './ui/assistant.js';
import { bridgeDialog } from './ui/bridge-dialog.js';
import { imageToVoxelDialog } from './ui/image-voxel.js';
import { PALETTE } from './ui/texture-editor.js';
import { icon } from './ui/icons.js';
import { Animation } from './core/animation.js';
import { Timeline } from './ui/timeline.js';
import { Rig } from './core/rig.js';
import { RigPanel } from './ui/rig-panel.js';

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const readJson = (k) => { try { return JSON.parse(localStorage.getItem(k)) || {}; } catch { return {}; } };

const TOOLS = [
  { id: 'place', name: 'Zeichnen', key: 'B', icon: 'place', hint: 'Klicken/Ziehen setzt Voxel · Shift = löschen' },
  { id: 'erase', name: 'Radieren', key: 'E', icon: 'erase', hint: 'Klicken/Ziehen entfernt Voxel' },
  { id: 'paint', name: 'Umfärben', key: 'P', icon: 'fill', hint: 'Gibt vorhandenen Voxeln das gewählte Material' },
  { id: 'fill', name: 'Füllen', key: 'G', icon: 'bucket', hint: 'Gibt allen verbundenen Voxeln gleicher Farbe das Material' },
  { id: 'pick', name: 'Pipette', key: 'I', icon: 'pick', hint: 'Material aufnehmen (auch Strg+Klick)' },
  { sep: true },
  { id: 'box', name: 'Box', key: 'X', icon: 'box', hint: 'Rechteck aufziehen · Tiefe rechts einstellbar' },
  { id: 'line', name: 'Linie', key: 'L', icon: 'line', hint: 'Linie ziehen' },
  { id: 'sphere', name: 'Kugel', key: 'O', icon: 'sphere', hint: 'Kugel/Ellipsoid aufziehen' },
  { id: 'extrude', name: 'Extrudieren', key: 'T', icon: 'extrude', hint: 'Fläche klicken & nach oben/unten ziehen · Shift = eindrücken' },
  { sep: true },
  { id: 'brush', name: 'Malen', key: 'M', icon: 'paint', hint: 'Direkt aufs Modell malen · Shift = radieren · Alt/Strg = Farbe aufnehmen' },
  { id: 'rig', name: 'Rig & Pose', key: 'K', icon: 'bone', hint: 'Körperteil ziehen oder an den Ringen drehen; Gelenke einfügen und verschieben' },
];

class App {
  constructor() {
    this.model = new VoxelModel();
    this.materials = new MaterialLibrary();
    this.projectName = 'Unbenannt';
    this.paint = new FacePaint(16);
    this.anim = new Animation(this.model);
    this.rig = new Rig();
    this.state = {
      paintColor: '#ffffff', paintAlpha: 255, brushSize: 1, brushMode: 'brush', brushUnit: 'voxel',
      tool: 'place', mode: 'add', material: 0,
      symmetry: { x: false, y: false, z: false },
      symCenter: {}, // eigene Spiegelmitte je Achse (Summe min+max), leer = Mitte des Arbeitsbereichs
      showSymPlanes: true,
      symAI: false,
      mouse: { camera: 1, zoom: 1, guard: 'normal', ...readJson('voxelforge-mouse') }, // Empfindlichkeit, Schutz vor Versehen
      shapeDepth: 1, hollowShapes: false,
      extrudeSameMat: false, extrudeKeepMat: true,
      ao: true, showGrid: true, showBounds: true, showCenter: true, wireframe: false, ortho: false,
    };
    this.exportOpts = { scale: 1, center: true, zUp: false, bakeAO: true };
    this.activeTab = 'model';
  }

  async init() {
    $('#st-platform').textContent = isDesktop ? 'Desktop-App' : 'Browser-Modus';
    const restored = await this.restoreAutosave();
    if (!restored) {
      DEFAULT_MATERIALS.forEach((m) => this.materials.add(m));
      this.makeStarterModel();
    }

    this.buildToolbar();
    this.viewport = new Viewport($('#viewport'), this);
    this.refs = new References(this, this.viewport);
    this.timeline = new Timeline(this, $('#timeline'));
    if (this._pendingRefs) { this.refs.deserialize(this._pendingRefs); this._pendingRefs = null; }
    this.buildModelPanel();
    this.rigUI = new RigPanel(this, $('#rig-panel'));
    this.refs.render();
    this.bindRefDrop();
    this.assistant = new Assistant(this, $('#viewport'));
    this.textureEditor = new TextureEditor($('#texture-page'), this);
    this.preview = new Preview($('#preview-page'), this);
    this.buildExportPage();
    this.bindMenus();
    this.bindKeys();
    this.bindTabs();
    this.setTool('place');
    this.viewport.frame();

    this.model.addEventListener('change', () => { this.updateCount(); this.scheduleAutosave(); });
    this.materials.addEventListener('any', () => this.scheduleAutosave());
    this.materials.addEventListener('list', () => this.renderMaterials());
    this.materials.addEventListener('texture', () => this.refreshMatThumbs());
    $('#project-name').value = this.projectName;
    $('#project-name').addEventListener('change', (e) => { this.projectName = e.target.value || 'Unbenannt'; this.scheduleAutosave(); });
    this.updateCount();
    window.addEventListener('beforeunload', () => this.autosave());
    if (native?.updateCheck) setTimeout(() => this.checkUpdates(true), 4000);
  }

  // ---------- Symmetrie ----------
  toggleSym(axis) {
    this.state.symmetry[axis] = !this.state.symmetry[axis];
    this.symChanged();
    this.status(`Symmetrie ${axis.toUpperCase()} ${this.state.symmetry[axis] ? 'an' : 'aus'}`);
  }
  /** Spiegelebenen zurück in die Mitte des Arbeitsbereichs (neues oder anderes Projekt) */
  resetSymCenter() { this.state.symCenter = {}; this.symChanged(); }
  symChanged(save = true) {
    const st = this.state;
    // eigene Spiegelmitte, die nicht mehr im Arbeitsbereich liegt, verwerfen
    for (const a of ['x', 'y', 'z']) if (st.symCenter?.[a] < 0 || st.symCenter?.[a] > 2 * (this.model.size[a] - 1)) delete st.symCenter[a];
    $$('#sym button, #sym-pill button').forEach((b) => b.classList.toggle('active', !!st.symmetry[b.dataset.v]));
    const c = st.symCenter || {}, axes = ['x', 'y', 'z'].filter((a) => c[a] !== undefined);
    if ($('#sym-c')) $('#sym-c').textContent = axes.length ? `Modell (${axes.map((a) => `${a.toUpperCase()} ${String(c[a] / 2)}`).join(', ')})` : 'Arbeitsbereich';
    if ($('#sym-show')) $('#sym-show').checked = st.showSymPlanes !== false;
    if ($('#sym-ai')) $('#sym-ai').checked = !!st.symAI;
    this.viewport?.updateSymPlanes();
    if (save) localStorage.setItem('voxelforge-sym', JSON.stringify({ symmetry: st.symmetry, center: st.symCenter, show: st.showSymPlanes, ai: st.symAI }));
  }

  // ---------- Updates ----------
  async checkUpdates(silent = false) {
    if (!native?.updateCheck) return this.toast('Update-Prüfung gibt es nur in der Desktop-App', 'info');
    const info = await native.updateCheck().catch((e) => ({ ok: false, error: e.message }));
    if (!info.ok) { if (!silent) this.toast('Update-Prüfung fehlgeschlagen: ' + info.error, 'error', 5000); return; }
    if (!info.newer) { if (!silent) this.toast(`VoxelForge ${info.current} ist aktuell`, 'ok'); return; }
    if (silent && localStorage.getItem('voxelforge-update-skip') === info.latest) return;
    const notes = info.notes ? `<pre class="upd-notes">${esc(info.notes)}</pre>` : '';
    const size = info.asset?.size ? ` (${(info.asset.size / 1048576).toFixed(0)} MB)` : '';
    const how = info.canInstall
      ? `<p class="mini muted">Die neue Version wird heruntergeladen${size}, VoxelForge schließt sich, tauscht die exe aus und startet neu. Dein Projekt ist durch das Autospeichern gesichert.</p>`
      : '<p class="mini muted">Automatisches Austauschen geht nur mit der portablen exe – hier öffnet sich die Download-Seite.</p>';
    const r = await this.modal(`<h2>Update verfügbar</h2>
      <p>Neue Version <b>${esc(info.latest)}</b> – du hast <b>${esc(info.current)}</b>.</p>${notes}${how}
      <div class="upd-bar" hidden><div></div></div>`,
      ['Später', 'Diese Version überspringen', info.canInstall ? 'Jetzt aktualisieren' : 'Download-Seite öffnen']);
    if (r === 1) { localStorage.setItem('voxelforge-update-skip', info.latest); return; }
    if (r !== 2) return;
    if (!info.canInstall) return native.openExternal(info.page);
    this.autosave();
    const t = document.createElement('div');
    t.className = 'toast info upd-toast';
    t.innerHTML = 'Lade Update … <span>0 %</span><div class="upd-bar"><div></div></div>';
    $('#toasts').append(t);
    native.onUpdateProgress((p) => { t.querySelector('span').textContent = Math.round(p * 100) + ' %'; t.querySelector('.upd-bar div').style.width = (p * 100) + '%'; });
    const res = await native.updateInstall();
    if (!res.ok) { t.remove(); this.toast('Update fehlgeschlagen: ' + res.error, 'error', 7000); return; }
    t.firstChild.textContent = 'Update geladen – VoxelForge startet neu … ';
  }

  makeStarterModel() {
    // Kleines neutrales Startmodell (Insel mit Baum) – zum Bemalen
    const s = this.model.size;
    const cx = s.x / 2, cz = s.z / 2;
    for (let x = -5; x < 5; x++) for (let z = -5; z < 5; z++) {
      if (Math.hypot(x + 0.5, z + 0.5) > 5.2) continue;
      for (let y = 0; y < 3; y++) this.model.voxels.set(key(cx + x, y, cz + z), y === 2 ? 2 : 4);
    }
    for (let y = 3; y < 7; y++) this.model.voxels.set(key(cx, y, cz), 5);
    for (let x = -2; x <= 2; x++) for (let y = 6; y <= 9; y++) for (let z = -2; z <= 2; z++) {
      if (Math.hypot(x, (y - 7.5) * 1.2, z) <= 2.6) this.model.voxels.set(key(cx + x, y, cz + z), 1);
    }
    this.model.voxels.set(key(cx + 3, 3, cz + 1), 0);
  }

  // ---------- Werkzeugleiste ----------
  buildToolbar() {
    const el = $('#tools');
    el.innerHTML = TOOLS.map((t) => (t.sep ? '<div class="tsep"></div>' : `<button class="tbtn" data-tool="${t.id}" title="${t.name} (${t.key})\n${t.hint}">${icon(t.icon)}<span class="tkey">${t.key}</span></button>`)).join('')
      + `<div class="tsep"></div>
      <button class="tbtn" data-cmd="undo" title="Rückgängig (Strg+Z)">${icon('undo')}</button>
      <button class="tbtn" data-cmd="redo" title="Wiederholen (Strg+Y)">${icon('redo')}</button>
      <div class="grow"></div>
      <button class="tbtn" data-cmd="frame" title="Einpassen (F)">${icon('frame')}</button>
      <button class="tbtn" data-cmd="help" title="Hilfe (?)">${icon('help')}</button>`;
    $$('[data-tool]', el).forEach((b) => b.addEventListener('click', () => this.setTool(b.dataset.tool)));
    $$('[data-cmd]', el).forEach((b) => b.addEventListener('click', () => this.cmd(b.dataset.cmd)));
  }

  setTool(id) {
    this.state.tool = id;
    $$('#tools [data-tool]').forEach((b) => b.classList.toggle('active', b.dataset.tool === id));
    const t = TOOLS.find((x) => x.id === id);
    $('#mode-pill').innerHTML = `${icon(t.icon)} <b>${t.name}</b> <span>${t.hint}</span>`;
    $$('.shape-opts').forEach((e) => (e.style.display = ['box', 'line', 'sphere'].includes(id) ? '' : 'none'));
    $$('.extrude-opts').forEach((e) => (e.style.display = id === 'extrude' ? '' : 'none'));
    $$('.brush-opts').forEach((e) => (e.style.display = id === 'brush' ? '' : 'none'));
    $$('.material-section').forEach((e) => (e.style.display = id === 'brush' || id === 'rig' ? 'none' : ''));
    $$('.rig-opts').forEach((e) => (e.style.display = id === 'rig' ? '' : 'none'));
    this.rigUI?.onTool(id);
  }

  // ---------- Rechtes Panel ----------
  buildModelPanel() {
    const p = $('#model-panel');
    p.innerHTML = `
      <div class="rig-opts" id="rig-panel" style="display:none"></div>
      <div class="panel-head brush-opts">Malen <span class="muted">direkt aufs Modell</span></div>
      <div class="brush-opts">
        <div class="seg" id="br-unit" title="Voxel: färbt ganze Blöcke · Pixel: malt Details auf die Flächen"><button data-v="voxel" class="active">Ganze Voxel</button><button data-v="pixel">Pixel</button></div>
        <div class="seg" id="br-mode"><button data-v="brush" class="active">Pinsel</button><button data-v="erase">Radierer</button><button data-v="fill" title="Füllt die ganze zusammenhängende Wand/Fläche gleichen Materials">Wand füllen</button><button data-v="pick">Pipette</button></div>
        <div class="color-row">
          <input type="color" id="br-color" value="#ffffff">
          <input type="text" id="br-hex" value="#ffffff" spellcheck="false">
        </div>
        <label class="mini row br-pix">Deckkraft <input type="range" id="br-alpha" min="0" max="255" value="255"><span id="br-alpha-v">100%</span></label>
        <label class="mini row">Pinselgröße <input type="range" id="br-size" min="1" max="16" value="1"><span id="br-size-v">1</span></label>
        <div class="palette" id="br-palette"></div>
        <div class="mini muted">Zuletzt</div>
        <div class="palette small" id="br-recent"></div>
        <label class="mini row br-pix">Pixel pro Fläche <select id="br-res"><option>4</option><option>8</option><option>16</option><option>32</option><option>64</option></select></label>
        <div class="mini muted" id="br-info"></div>
        <button class="btn small" id="br-clear">${icon('trash')} Gesamte Bemalung entfernen</button>
        <button class="btn small" id="br-map">${icon('map')} Als ganze Textur-Map bearbeiten</button>
        <button class="btn small" id="br-texgen">✨ Textur aus Modell generieren…</button>
        <div class="mini muted" style="margin-top:6px" id="br-note"></div>
      </div>

      <div class="panel-head material-section">Materialien <span class="muted" id="mat-count"></span></div>
      <div class="mat-grid material-section" id="mat-grid"></div>
      <div class="btn-row material-section">
        <button class="btn small" id="mat-add" title="Neues Material">${icon('plus')} Neu</button>
        <button class="btn small" id="mat-dup" title="Duplizieren">${icon('copy')}</button>
        <button class="btn small" id="mat-del" title="Löschen">${icon('trash')}</button>
        <button class="btn small" id="mat-tex" title="Textur bemalen">${icon('paint')} Textur</button>
      </div>
      <div class="mat-props material-section" id="mat-props"></div>

      <div class="panel-head shape-opts">Form-Optionen</div>
      <div class="shape-opts">
        <div class="seg" id="shape-mode"><button data-v="add" class="active">Hinzufügen</button><button data-v="erase">Entfernen</button><button data-v="paint">Bemalen</button></div>
        <label class="mini row">Tiefe <input type="range" id="shape-depth" min="1" max="32" value="1"><span id="shape-depth-v">1</span></label>
        <label class="chk"><input type="checkbox" id="shape-hollow"> Kugel hohl</label>
      </div>
      <div class="panel-head extrude-opts">Extrudieren</div>
      <div class="extrude-opts">
        <label class="chk"><input type="checkbox" id="ex-same"> Nur gleiches Material auswählen</label>
        <label class="chk"><input type="checkbox" id="ex-keep" checked> Material der Fläche übernehmen</label>
      </div>

      <div class="panel-head">Spiegeln (Symmetrie)</div>
      <div class="seg multi" id="sym" title="Spiegeln beim Bauen, Malen und Radieren (Alt+X / Alt+Y / Alt+Z)"><button data-v="x">X</button><button data-v="y">Y</button><button data-v="z">Z</button></div>
      <div class="row sym-row"><span class="mini muted">Mitte:</span> <span class="mini" id="sym-c">Arbeitsbereich</span>
        <button class="btn small" id="sym-model" title="Spiegelebenen durch die Mitte des Modells legen">Auf Modell</button>
        <button class="btn small" id="sym-reset" title="Spiegelebenen in die Mitte des Arbeitsbereichs">Mitte</button></div>
      <label class="chk"><input type="checkbox" id="sym-show" checked> Spiegelebenen anzeigen</label>
      <label class="chk"><input type="checkbox" id="sym-ai"> Auch die KI baut gespiegelt</label>

      <div class="panel-head">Ansicht</div>
      <label class="chk"><input type="checkbox" id="v-grid" checked> Raster</label>
      <label class="chk"><input type="checkbox" id="v-bounds" checked> Arbeitsbereich</label>
      <label class="chk"><input type="checkbox" id="v-center" checked> Mittelpunkt markieren</label>
      <label class="chk"><input type="checkbox" id="v-ao" checked> Ambient Occlusion</label>
      <label class="chk"><input type="checkbox" id="v-wire"> Drahtgitter</label>
      <label class="chk"><input type="checkbox" id="v-ortho"> Orthografisch</label>

      <div class="panel-head">Referenzbilder <span class="muted" id="ref-count"></span></div>
      <button class="btn small" id="ref-add">${icon('image')} Bild laden (PNG/JPG)</button>
      <div id="ref-list" class="ref-list"></div>

      <div class="panel-head">Generatoren</div>
      <div class="gen-row">
        <select id="gen-type">${Object.entries(GENERATORS).map(([k, g]) => `<option value="${k}">${g.name}</option>`).join('')}</select>
        <button class="btn accent small" id="gen-run">${icon('wand')} Erzeugen</button>
      </div>
      <div id="gen-params" class="gen-params"></div>
      <label class="chk"><input type="checkbox" id="gen-replace"> Modell vorher leeren</label>

      <div class="panel-head">Transformieren</div>
      <div class="btn-grid three">
        <button class="btn small" data-tf="mirror-0">Spiegeln X</button>
        <button class="btn small" data-tf="mirror-1">Spiegeln Y</button>
        <button class="btn small" data-tf="mirror-2">Spiegeln Z</button>
        <button class="btn small" data-tf="rotate-0">Drehen X</button>
        <button class="btn small" data-tf="rotate-1">Drehen Y</button>
        <button class="btn small" data-tf="rotate-2">Drehen Z</button>
        <button class="btn small" data-tf="sym-0">Sym. X ⇉</button>
        <button class="btn small" data-tf="sym-2">Sym. Z ⇉</button>
        <button class="btn small" data-tf="center">Zentrieren</button>
        <button class="btn small" data-tf="shift-x-">← X</button>
        <button class="btn small" data-tf="shift-y+">↑ Y</button>
        <button class="btn small" data-tf="shift-x+">X →</button>
        <button class="btn small" data-tf="shift-z-">← Z</button>
        <button class="btn small" data-tf="shift-y-">↓ Y</button>
        <button class="btn small" data-tf="shift-z+">Z →</button>
      </div>

      <div class="panel-head">Arbeitsbereich</div>
      <div class="size-row">
        <label>X <input type="number" id="sz-x" min="1" max="256"></label>
        <label>Y <input type="number" id="sz-y" min="1" max="256"></label>
        <label>Z <input type="number" id="sz-z" min="1" max="256"></label>
        <button class="btn small" id="sz-apply">OK</button>
      </div>`;

    this.renderMaterials();
    this.bindBrushPanel();
    $('#ref-add').addEventListener('click', () => this.refs.addFromFile().catch((e) => this.toast('Bild konnte nicht geladen werden: ' + e.message, 'error')));
    $('#mat-add').addEventListener('click', () => {
      const i = this.materials.add({ color: '#a0a0a0' });
      if (i >= 0) this.selectMaterial(i);
    });
    $('#mat-dup').addEventListener('click', () => this.selectMaterial(this.materials.duplicate(this.state.material)));
    $('#mat-del').addEventListener('click', () => this.deleteMaterial(this.state.material));
    $('#mat-tex').addEventListener('click', () => this.showTab('texture'));

    this.segBind('#shape-mode', (v) => (this.state.mode = v));
    $('#shape-depth').addEventListener('input', (e) => { this.state.shapeDepth = +e.target.value; $('#shape-depth-v').textContent = e.target.value; });
    $('#shape-hollow').addEventListener('change', (e) => (this.state.hollowShapes = e.target.checked));
    $('#ex-same').addEventListener('change', (e) => (this.state.extrudeSameMat = e.target.checked));
    $('#ex-keep').addEventListener('change', (e) => (this.state.extrudeKeepMat = e.target.checked));
    $$('#sym button, #sym-pill button').forEach((b) => b.addEventListener('click', () => { this.toggleSym(b.dataset.v); b.blur(); }));
    $('#sym-model').addEventListener('click', () => {
      const b = this.model.bounds();
      if (!b) return this.toast('Das Modell ist leer', 'info');
      this.state.symCenter = { x: b.min[0] + b.max[0], y: b.min[1] + b.max[1], z: b.min[2] + b.max[2] };
      this.symChanged();
      this.toast('Spiegelebenen liegen jetzt in der Modellmitte', 'ok');
    });
    $('#sym-reset').addEventListener('click', () => this.resetSymCenter());
    $('#sym-show').addEventListener('change', (e) => { this.state.showSymPlanes = e.target.checked; this.symChanged(); });
    $('#sym-ai').addEventListener('change', (e) => { this.state.symAI = e.target.checked; this.symChanged(); });
    try {
      const sv = JSON.parse(localStorage.getItem('voxelforge-sym') || 'null');
      if (sv) { Object.assign(this.state.symmetry, sv.symmetry || {}); this.state.symCenter = sv.center || {}; this.state.showSymPlanes = sv.show !== false; this.state.symAI = !!sv.ai; }
    } catch { /* ignorieren */ }
    setTimeout(() => this.symChanged(false), 0);
    const vt = (id, prop, after) => $(id).addEventListener('change', (e) => { this.state[prop] = e.target.checked; after?.(); this.viewport.applyViewOptions(); });
    vt('#v-grid', 'showGrid'); vt('#v-bounds', 'showBounds'); vt('#v-center', 'showCenter'); vt('#v-ao', 'ao'); vt('#v-wire', 'wireframe');
    vt('#v-ortho', 'ortho', () => this.viewport.setOrtho(this.state.ortho));

    const renderGen = () => {
      const g = GENERATORS[$('#gen-type').value];
      $('#gen-params').innerHTML = Object.entries(g.params).map(([k, v]) => `<label class="mini row">${paramName(k)} <input type="number" data-gp="${k}" value="${v}" min="0" max="256"></label>`).join('')
        + (['terrain', 'tree'].includes($('#gen-type').value) ? '<div class="mini muted">Nutzt aktuelles Material + das nächste in der Liste (z. B. Stein → Gras).</div>' : '');
    };
    $('#gen-type').addEventListener('change', renderGen);
    renderGen();
    $('#gen-run').addEventListener('click', () => {
      const type = $('#gen-type').value, params = {};
      $$('[data-gp]').forEach((i) => (params[i.dataset.gp] = +i.value));
      const cells = generate(type, params, this.model.size);
      const m = this.state.material, m2 = Math.min(this.materials.list.length - 1, m + 1);
      const map = $('#gen-replace').checked ? new Map() : new Map(this.model.voxels);
      for (const [x, y, z, slot] of cells) if (this.model.inBounds(x, y, z)) map.set(key(x, y, z), slot ? m2 : m);
      this.model.replaceAll(map, GENERATORS[type].name);
      this.toast(`${GENERATORS[type].name} erzeugt (${cells.length} Voxel)`, 'ok');
    });

    $$('[data-tf]').forEach((b) => b.addEventListener('click', () => this.transform(b.dataset.tf)));
    this.updateSizeInputs();
    $('#sz-apply').addEventListener('click', () => {
      const s = { x: +$('#sz-x').value, y: +$('#sz-y').value, z: +$('#sz-z').value };
      if (Object.values(s).some((v) => !(v >= 1 && v <= 256))) return this.toast('Größe muss zwischen 1 und 256 liegen', 'error');
      this.model.size = s;
      this.symChanged();
      this.viewport.rebuildHelpers();
      this.viewport.frame(true);
      this.updateCount();
      this.scheduleAutosave();
    });
  }

  updateSizeInputs() {
    const s = this.model.size;
    $('#sz-x').value = s.x; $('#sz-y').value = s.y; $('#sz-z').value = s.z;
  }

  segBind(sel, fn) {
    $$(sel + ' button').forEach((b) => b.addEventListener('click', () => {
      $$(sel + ' button').forEach((x) => x.classList.toggle('active', x === b));
      fn(b.dataset.v);
    }));
  }

  transform(id) {
    const m = this.model;
    let map, label = 'Transformieren';
    if (id.startsWith('mirror-')) { map = transforms.mirror(m, +id.slice(-1)); label = 'Spiegeln'; }
    else if (id.startsWith('rotate-')) { map = transforms.rotate(m, +id.slice(-1)); label = 'Drehen'; }
    else if (id.startsWith('sym-')) { map = transforms.symmetrize(m, +id.slice(-1)); label = 'Symmetrisieren'; }
    else if (id === 'center') { map = transforms.center(m); label = 'Zentrieren'; }
    else if (id.startsWith('shift-')) {
      const ax = { x: 0, y: 1, z: 2 }[id[6]], d = [0, 0, 0];
      d[ax] = id[7] === '+' ? 1 : -1;
      map = transforms.shift(m, d); label = 'Verschieben';
    }
    if (map) m.replaceAll(map, label);
  }

  // ---------- Materialien ----------
  renderMaterials() {
    const grid = $('#mat-grid');
    if (!grid) return;
    if (this.state.material >= this.materials.list.length) this.state.material = Math.max(0, this.materials.list.length - 1);
    grid.innerHTML = '';
    this.materials.list.forEach((m, i) => {
      const b = document.createElement('button');
      b.className = 'mat' + (i === this.state.material ? ' active' : '');
      b.title = `${m.name}${i < 9 ? ` (${i + 1})` : ''}`;
      const c = document.createElement('canvas'); c.width = c.height = 36;
      b.append(c);
      if (i < 9) { const k = document.createElement('span'); k.className = 'mkey'; k.textContent = i + 1; b.append(k); }
      b.addEventListener('click', () => this.selectMaterial(i));
      b.addEventListener('dblclick', () => this.showTab('texture'));
      grid.append(b);
    });
    $('#mat-count').textContent = `${this.materials.list.length}/255`;
    this.refreshMatThumbs();
    this.renderMatProps();
  }

  refreshMatThumbs() {
    $$('#mat-grid .mat canvas').forEach((c, i) => {
      const ctx = c.getContext('2d');
      ctx.imageSmoothingEnabled = false;
      ctx.clearRect(0, 0, 36, 36);
      const m = this.materials.list[i];
      if (!m) return;
      // Mini-Würfel: oben + Seite
      ctx.drawImage(this.materials.canvasFor(i, 1), 0, 0, 36, 36);
      if (!m.uniform) { ctx.drawImage(this.materials.canvasFor(i, 0), 0, 0, 36, 12); }
    });
  }

  renderMatProps() {
    const m = this.materials.list[this.state.material];
    const el = $('#mat-props');
    if (!m || !el) { if (el) el.innerHTML = ''; return; }
    el.innerHTML = `
      <input class="wide" id="mp-name" value="${esc(m.name)}" spellcheck="false">
      <div class="color-row">
        <input type="color" id="mp-color" value="${m.color}" title="Grundfarbe">
        <button class="btn small" id="mp-apply" title="Ersetzt die Textur aller Seiten durch diese Farbe">Textur mit Farbe füllen</button>
      </div>
      <label class="mini row">Rauheit <input type="range" id="mp-rough" min="0" max="1" step="0.05" value="${m.roughness}"></label>
      <label class="mini row">Metall <input type="range" id="mp-metal" min="0" max="1" step="0.05" value="${m.metalness}"></label>
      <label class="mini row">Leuchten <input type="range" id="mp-emis" min="0" max="3" step="0.1" value="${m.emissive}"></label>
      <label class="mini row">Deckkraft <input type="range" id="mp-opac" min="0.1" max="1" step="0.05" value="${m.opacity}"></label>`;
    const i = this.state.material;
    $('#mp-name').addEventListener('change', (e) => { m.name = e.target.value || m.name; this.materials.emit('list'); });
    $('#mp-color').addEventListener('input', (e) => (m.color = e.target.value));
    $('#mp-apply').addEventListener('click', async () => {
      m.color = $('#mp-color').value;
      if (!(await this.confirm(`Textur von „${esc(m.name)}" komplett mit ${m.color} füllen? Bemalte Pixel gehen verloren.`, 'Füllen'))) return;
      m.preset = 'flat';
      m.canvases.forEach((c, f) => paintPreset(c, 'flat', m.color, f));
      this.materials.touch(i);
      this.materials.emit('list');
    });
    const prop = (id, k) => $(id).addEventListener('input', (e) => {
      const wasT = m.opacity < 1;
      m[k] = +e.target.value;
      this.materials.applyProps(m);
      if (k === 'opacity' && wasT !== m.opacity < 1) this.viewport.needsRebuild = true;
      this.materials.emit('props', i);
    });
    prop('#mp-rough', 'roughness'); prop('#mp-metal', 'metalness'); prop('#mp-emis', 'emissive'); prop('#mp-opac', 'opacity');
  }

  selectMaterial(i) {
    if (i === undefined || i < 0 || i >= this.materials.list.length) return;
    this.state.material = i;
    $$('#mat-grid .mat').forEach((b, j) => b.classList.toggle('active', j === i));
    this.renderMatProps();
    this.textureEditor?.onMaterialSelected();
  }

  async deleteMaterial(i) {
    if (this.materials.list.length <= 1) return this.toast('Mindestens ein Material wird benötigt', 'error');
    let used = 0;
    for (const m of this.model.voxels.values()) if (m === i) used++;
    if (used && !(await this.confirm(`„${esc(this.materials.list[i].name)}" wird von ${used} Voxeln verwendet. Diese Voxel werden ebenfalls gelöscht.`, 'Löschen'))) return;
    const map = new Map();
    for (const [k, m] of this.model.voxels) { if (m === i) continue; map.set(k, m > i ? m - 1 : m); }
    this.anim.remapMaterials((m) => (m === i ? null : m > i ? m - 1 : m));
    this.rig.remapMaterials((m) => (m === i ? null : m > i ? m - 1 : m));
    this.rigUI.hist = []; this.rigUI.redoList = []; // alte Stände kennen das Material noch
    this.materials.remove(i);
    this.model.load(map, this.model.size); // Materialindizes ändern sich -> Historie verwerfen
    this.selectMaterial(Math.max(0, i - 1));
  }


  // Bilder in die 3D-Ansicht ziehen -> Referenzbild
  bindRefDrop() {
    const el = $('#viewport');
    el.addEventListener('dragover', (e) => { if ([...(e.dataTransfer?.items || [])].some((i) => i.kind === 'file')) { e.preventDefault(); e.stopPropagation(); } });
    el.addEventListener('drop', async (e) => {
      const all = [...(e.dataTransfer?.files || [])];
      const models = all.filter((f) => /\.(vxf)$/i.test(f.name) || IMPORT_EXTS.includes(f.name.toLowerCase().split('.').pop()));
      if (models.length) {
        e.preventDefault(); e.stopPropagation();
        const f = models[0], bytes = new Uint8Array(await f.arrayBuffer());
        if (/\.vxf$/i.test(f.name)) { await this.loadProject(JSON.parse(new TextDecoder().decode(bytes))); return this.toast(`${f.name} geöffnet`, 'ok'); }
        return this.importModel({ name: f.name, bytes });
      }
      const files = all.filter((f) => f.type.startsWith('image/'));
      if (!files.length) return;
      e.preventDefault(); e.stopPropagation();
      for (const f of files) await this.refs.addFromBytes(f.name, new Uint8Array(await f.arrayBuffer()), f.type);
    });
  }

  // ---------- Mal-Modus-Panel ----------
  bindBrushPanel() {
    const st = this.state;
    this.segBind('#br-mode', (v) => (st.brushMode = v));
    const unitUI = () => {
      const vox = st.brushUnit !== 'pixel';
      $$('.br-pix').forEach((e) => (e.style.display = vox ? 'none' : ''));
      $('#br-note').textContent = vox
        ? 'Färbt ganze Voxel in der gewählten Farbe (passendes Material wird automatisch angelegt). Pinselgröße = Anzahl Voxel. Radierer entfernt Pixel-Bemalung. Symmetrie gilt auch hier.'
        : 'Malt Pixel-Details auf die Flächen, durchgehend über Blockgrenzen. Pinselgröße = Pixel. Radierer stellt die Materialfarbe wieder her.';
    };
    this.segBind('#br-unit', (v) => { st.brushUnit = v; unitUI(); });
    unitUI();
    $('#br-color').addEventListener('input', (e) => this.setPaintColor(e.target.value));
    $('#br-hex').addEventListener('change', (e) => { const v = e.target.value.trim(); if (/^#?[0-9a-f]{6}$/i.test(v)) this.setPaintColor('#' + v.replace('#', '')); });
    $('#br-alpha').addEventListener('input', (e) => { st.paintAlpha = +e.target.value; $('#br-alpha-v').textContent = Math.round(st.paintAlpha / 2.55) + '%'; });
    $('#br-map').addEventListener('click', () => { this.showTab('texture'); this.textureEditor.setMapMode(true); });
    $('#br-texgen').addEventListener('click', () => { this.showTab('texture'); if (this.textureEditor.setMapMode(true)) this.textureEditor.generateDialog(); });
    $('#br-size').addEventListener('input', (e) => { st.brushSize = +e.target.value; $('#br-size-v').textContent = st.brushSize; });
    this.recentPaint = [];
    this.renderSwatches('#br-palette', PALETTE);
    $('#br-res').value = this.paint.res;
    $('#br-res').addEventListener('change', async (e) => {
      const r = +e.target.value;
      if (this.paint.count && !(await this.confirm(`Auflösung auf ${r}×${r} Pixel pro Fläche ändern? Vorhandene Bemalung wird skaliert.`, 'Ändern'))) { e.target.value = this.paint.res; return; }
      this.paint.setRes(r);
      this.model.undoStack = this.model.undoStack.filter((op) => !op.custom);
      this.model.redoStack = this.model.redoStack.filter((op) => !op.custom);
      this.scheduleAutosave();
    });
    $('#br-clear').addEventListener('click', async () => {
      if (!this.paint.count) return;
      if (!(await this.confirm(`Bemalung von ${this.paint.count} Flächen entfernen? Die Materialfarben bleiben erhalten.`, 'Entfernen'))) return;
      const before = [...this.paint.tiles].map(([id, t]) => [id, new Uint8ClampedArray(t.data)]);
      this.paint.clear();
      this.model.pushCustom('Bemalung entfernen', () => before.forEach(([id, d]) => this.paint.setTile(id, d)), () => this.paint.clear());
      this.scheduleAutosave();
    });
    const info = () => { $('#br-info').textContent = `${this.paint.count} bemalte Flächen · Atlas ${this.paint.canvas.width}×${this.paint.canvas.width} px`; };
    this.paint.addEventListener('layout', () => { info(); this.scheduleAutosave(); if ($('#br-res').value != this.paint.res) $('#br-res').value = this.paint.res; });
    info();
  }

  renderSwatches(sel, colors) {
    const el = $(sel);
    el.innerHTML = '';
    colors.forEach((c) => {
      const b = document.createElement('button');
      b.className = 'swatch'; b.style.background = c; b.title = c;
      b.addEventListener('click', () => this.setPaintColor(c));
      el.append(b);
    });
  }

  /** Material mit genau dieser Farbe finden oder anlegen (für „Voxel färben“) */
  colorMaterial(hex) {
    const lib = this.materials, c = hexToRgb(hex);
    let i = lib.list.findIndex((m, j) => (m.opacity ?? 1) >= 1 && !m.emissive && (() => { const a = lib.average(j); return Math.abs(a[0] - c[0]) + Math.abs(a[1] - c[1]) + Math.abs(a[2] - c[2]) <= 6; })());
    if (i >= 0) return i;
    i = lib.add({ name: hex.toUpperCase(), color: hex });
    if (i < 0) { this.toast('Keine freien Materialplätze (255) – nutze ein vorhandenes Material.', 'error'); return this.state.material ?? 0; }
    return i;
  }

  setPaintColor(hex, fromTex = false) {
    hex = hex.toLowerCase();
    this.state.paintColor = hex;
    if ($('#br-color')) { $('#br-color').value = hex; $('#br-hex').value = hex; }
    if (!fromTex) this.textureEditor?.setColor(hex, true, true);
  }

  addRecentPaintColor() {
    const c = this.state.paintColor;
    this.recentPaint = [c, ...this.recentPaint.filter((x) => x !== c)].slice(0, 16);
    this.renderSwatches('#br-recent', this.recentPaint);
  }

  // ---------- Export-Seite ----------
  buildExportPage() {
    const el = $('#export-page');
    const groups = [...new Set(EXPORTERS.map((e) => e.group))];
    el.innerHTML = `
      <div class="ex-wrap">
        <div class="ex-head">
          <h1>Exportieren</h1>
          <p class="muted">Ein Modell – viele Ziele. Alle Formate behalten Farben bzw. Texturen bei, soweit das Format es unterstützt.</p>
          <div class="ex-opts">
            <label class="mini">Skalierung (Einheiten pro Voxel)
              <select id="ex-scale"><option value="1">1 (1 m)</option><option value="0.1">0.1 (10 cm)</option><option value="0.0625">1/16 (Minecraft-Pixel)</option><option value="0.01">0.01 (1 cm)</option><option value="10">10 (mm für 3D-Druck)</option></select>
            </label>
            <label class="chk"><input type="checkbox" id="ex-center" checked> Zentrieren, auf Boden stellen</label>
            <label class="chk"><input type="checkbox" id="ex-zup"> Z nach oben (3D-Druck, 3ds Max)</label>
            <label class="chk"><input type="checkbox" id="ex-ao" checked> Ambient Occlusion in Vertexfarben backen</label>
          </div>
        </div>
        ${groups.map((g) => `
          <h2>${g}</h2>
          <div class="ex-grid">
            ${EXPORTERS.filter((e) => e.group === g).map((e) => `
              <div class="ex-card">
                <div class="ex-ext">.${e.ext}</div>
                <div class="ex-body"><b>${e.name}</b><p>${e.desc}</p></div>
                <button class="btn accent" data-export="${e.id}">${icon('export')} Export</button>
              </div>`).join('')}
          </div>`).join('')}
        <h2>Vorschau-Medien</h2>
        <div class="ex-grid">
          <div class="ex-card"><div class="ex-ext">.png</div><div class="ex-body"><b>Screenshot / Sprite-Sheet</b><p>Hochauflösende Renderbilder & Sprite-Sheets aus allen Winkeln.</p></div><button class="btn" data-goto="preview">Zur Vorschau</button></div>
          <div class="ex-card"><div class="ex-ext">.gif</div><div class="ex-body"><b>Animiertes GIF</b><p>Drehendes Modell zum Teilen (Discord, Web).</p></div><button class="btn" data-goto="preview">Zur Vorschau</button></div>
          <div class="ex-card"><div class="ex-ext">.webm</div><div class="ex-body"><b>Video</b><p>Flüssige 360°-Drehung in hoher Qualität.</p></div><button class="btn" data-goto="preview">Zur Vorschau</button></div>
        </div>
        <h2>Importieren</h2>
        <div class="ex-grid">
          <div class="ex-card"><div class="ex-ext">.vxf</div><div class="ex-body"><b>VoxelForge-Projekt</b><p>Modell inkl. aller Texturen & Materialien.</p></div><button class="btn" data-cmd="open">${icon('import')} Öffnen</button></div>
          ${IMPORT_FORMATS.map((f) => `<div class="ex-card"><div class="ex-ext">.${f.ext[0]}</div><div class="ex-body"><b>${f.name}</b><p>${f.desc}${f.ext.length > 1 ? ` (${f.ext.map((e) => '.' + e).join(', ')})` : ''}</p></div><button class="btn" data-import="${f.ext.join(',')}">${icon('import')} Import</button></div>`).join('')}
          <div class="ex-card"><div class="ex-ext">.png</div><div class="ex-body"><b>Pixel-Art → Voxel</b><p>Jeder Pixel wird ein Voxel (mit Tiefe).</p></div><button class="btn" data-cmd="import-image">${icon('import')} Import</button></div>
          <div class="ex-card"><div class="ex-ext">.ase</div><div class="ex-body"><b>Aseprite → Voxel</b><p>Sprite direkt aus Aseprite als Voxel-Relief.</p></div><button class="btn" data-cmd="import-aseprite">${icon('import')} Import</button></div>
        </div>
      </div>`;
    $$('[data-export]', el).forEach((b) => b.addEventListener('click', () => this.doExport(b.dataset.export, b)));
    $$('[data-goto]', el).forEach((b) => b.addEventListener('click', () => this.showTab(b.dataset.goto)));
    $$('[data-import]', el).forEach((b) => b.addEventListener('click', () => this.importModel(null, b.dataset.import.split(','))));
    $$('[data-cmd]', el).forEach((b) => b.addEventListener('click', () => this.cmd(b.dataset.cmd)));
    $('#ex-scale').addEventListener('change', (e) => (this.exportOpts.scale = +e.target.value));
    $('#ex-center').addEventListener('change', (e) => (this.exportOpts.center = e.target.checked));
    $('#ex-zup').addEventListener('change', (e) => (this.exportOpts.zUp = e.target.checked));
    $('#ex-ao').addEventListener('change', (e) => (this.exportOpts.bakeAO = e.target.checked));
  }

  fileStem() { return (this.projectName || 'modell').replace(/[^\wäöüÄÖÜß-]+/g, '_'); }

  async doExport(id, btn) {
    if (!this.model.count) return this.toast('Das Modell ist leer', 'error');
    const ex = EXPORTERS.find((e) => e.id === id);
    if (btn) btn.disabled = true;
    try {
      const files = await runExport(id, { model: this.model, materials: this.materials, paint: this.paint, rig: this.rig, anim: this.anim, projectName: this.projectName }, this.exportOpts);
      let res;
      if (files.length === 1) {
        const ext = files[0].name.split('.').pop();
        res = await saveFile(files[0].name.replace('{name}', this.fileStem()), files[0].data, ext);
      } else {
        res = await saveFiles(`${this.fileStem()}.${ex.ext}`, files);
      }
      if (res) this.toast(`${ex.name} exportiert`, 'ok');
    } catch (err) {
      console.error(err);
      this.toast('Export fehlgeschlagen: ' + err.message, 'error', 6000);
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  // ---------- Projekt ----------
  serialize() {
    const vox = [];
    for (const [x, y, z, m] of this.model.entries()) vox.push(x, y, z, m);
    return { format: 'voxelforge', version: 2, name: this.projectName, size: this.model.size, voxels: vox, materials: this.materials.serialize(), paint: this.paint.serialize({ voxels: { has: (k) => this.anim.frames.some((_, i) => this.anim.frameVoxels(i).has(k)) } }), references: this.refs ? this.refs.serialize() : this._pendingRefs || [], anim: this.anim.serialize(), rig: this.rig.serialize() };
  }

  async loadProject(data) {
    if (data.format !== 'voxelforge') throw new Error('Kein VoxelForge-Projekt');
    await this.materials.deserialize(data.materials);
    const map = new Map();
    for (let i = 0; i < data.voxels.length; i += 4) map.set(key(data.voxels[i], data.voxels[i + 1], data.voxels[i + 2]), data.voxels[i + 3]);
    this.model.load(map, data.size);
    this.paint.deserialize(data.paint);
    this.anim.deserialize(data.anim);
    this.rig.deserialize(data.rig);
    if (this.refs) this.refs.deserialize(data.references); else this._pendingRefs = data.references;
    this.projectName = data.name || 'Unbenannt';
    $('#project-name') && ($('#project-name').value = this.projectName);
    if (this.viewport) { this.resetSymCenter(); this.viewport.rebuildHelpers(); this.viewport.frame(); this.updateSizeInputs(); }
    this.state.material = 0;
    this.selectMaterial?.(0);
  }

  async saveProject() {
    const r = await saveFile(`${this.fileStem()}.vxf`, JSON.stringify(this.serialize()), 'vxf');
    if (r) this.toast('Projekt gespeichert', 'ok');
  }

  async openProject() {
    const f = await openFile(['vxf', 'json', ...IMPORT_EXTS.filter((e) => e !== 'json')]);
    if (!f) return;
    try {
      if (!/\.(vxf|json)$/i.test(f.name)) return this.importModel(f);
      await this.loadProject(JSON.parse(bytesToText(f.bytes)));
      this.toast(`${f.name} geöffnet`, 'ok');
    } catch (e) { this.toast('Öffnen fehlgeschlagen: ' + e.message, 'error'); }
  }

  async newProject() {
    const r = await this.modal(`
      <h2>Neues Projekt</h2>
      <div class="panel-head">Vorlage</div>
      <div class="seg" id="np-tpl">
        <button data-v="empty" class="active">Leer</button>
        <button data-v="human">Mensch (T-Pose)</button>
      </div>
      <div id="np-human" style="display:none">
        <p class="muted">Anatomische Grundfigur für eigene Charaktere: exakt symmetrisch, Arme waagerecht – fertig zum Umbauen, Anziehen und Riggen.</p>
        <div class="panel-head">Körperbau</div>
        <div class="seg" id="np-body"><button data-v="male">Männlich</button><button data-v="neutral" class="active">Neutral</button><button data-v="female">Weiblich</button></div>
        <div class="panel-head">Höhe in Voxeln</div>
        <div class="seg" id="np-height">${[[32, 'Klein'], [64, 'Mittel'], [96, 'Groß'], [128, 'Sehr groß']].map(([h, n]) => `<button data-v="${h}" class="${h === 96 ? 'active' : ''}">${n} · ${h}</button>`).join('')}</div>
        <p class="mini muted" id="np-human-info"></p>
      </div>
      <div id="np-empty">
      <p class="muted">Größe des Arbeitsbereichs (max. 256):</p>
      <div class="size-row big">
        <label>X <input type="number" id="np-x" value="32" min="1" max="256"></label>
        <label>Y <input type="number" id="np-y" value="32" min="1" max="256"></label>
        <label>Z <input type="number" id="np-z" value="32" min="1" max="256"></label>
      </div>
      <div class="presets">
        ${[[16, 16, 16], [32, 32, 32], [64, 64, 64], [16, 32, 16], [128, 64, 128]].map((s) => `<button class="btn small" data-np="${s.join(',')}">${s.join('×')}</button>`).join('')}
      </div>
      </div>
      <label class="chk"><input type="checkbox" id="np-keep" checked> Materialien behalten</label>`, ['Abbrechen', 'Erstellen'], (m) => {
      $$('[data-np]', m).forEach((b) => b.addEventListener('click', () => { const [x, y, z] = b.dataset.np.split(','); $('#np-x').value = x; $('#np-y').value = y; $('#np-z').value = z; }));
      const sync = () => {
        const human = $('#np-tpl .active', m).dataset.v === 'human', h = +$('#np-height .active', m).dataset.v, w = humanWorkspace(h);
        $('#np-human', m).style.display = human ? '' : 'none'; $('#np-empty', m).style.display = human ? 'none' : '';
        $('#np-human-info', m).textContent = `Arbeitsbereich ${w.x}×${w.y}×${w.z}. ${h < 64 ? 'Nur die Grundform, für Gesicht und Finger ist es zu klein.' : h < 96 ? 'Mit Gesicht und Muskeln, Finger zusammengefasst.' : 'Mit Gesicht, Muskeln und einzelnen Fingern.'}`;
      };
      for (const id of ['#np-tpl', '#np-body', '#np-height']) $$(`${id} button`, m).forEach((b) => b.addEventListener('click', () => { $$(`${id} button`, m).forEach((x) => x.classList.toggle('active', x === b)); sync(); }));
      sync();
    });
    if (r !== 1) return;
    const human = $('#np-tpl .active').dataset.v === 'human' ? humanCells({ height: +$('#np-height .active').dataset.v, body: $('#np-body .active').dataset.v }) : null;
    const size = human?.size || { x: +$('#np-x').value || 32, y: +$('#np-y').value || 32, z: +$('#np-z').value || 32 };
    if (!$('#np-keep').checked) { this.materials.list = []; DEFAULT_MATERIALS.forEach((m) => this.materials.add(m)); }
    const voxels = new Map();
    if (human) {
      let skin = this.materials.list.findIndex((m) => m.name === 'Haut');
      if (skin < 0) skin = this.materials.add({ name: 'Haut', color: HUMAN_SKIN });
      skin = Math.max(0, skin); // Materialliste voll
      for (const c of human.cells) voxels.set(key(...c), skin);
      this.selectMaterial(skin);
    }
    this.model.load(voxels, size);
    this.anim.deserialize(null);
    this.rig.deserialize(null);
    this.paint.clear();
    this.refs?.clear();
    this.projectName = human ? 'Figur' : 'Unbenannt';
    $('#project-name').value = this.projectName;
    this.resetSymCenter();
    this.viewport.rebuildHelpers();
    this.viewport.frame(true);
    if (human) { // schräg von vorne, ganze Figur im Bild
      const { camera, controls } = this.viewport, t = controls.target;
      camera.position.set(t.x + 0.5, t.y + 0.25, t.z + 1);
      this.viewport.frame();
    }
    this.updateSizeInputs();
  }

  // ---------- Modell-Import (alle Formate) ----------
  async importModel(f, exts) {
    f = f || (await openFile(exts || IMPORT_EXTS));
    if (!f) return;
    const ext = f.name.toLowerCase().split('.').pop();
    let parsed;
    try {
      this.status(`Lese ${f.name} …`);
      parsed = await readVoxelFile(f.name, f.bytes);
    } catch (e) {
      console.error(e);
      this.status('');
      return this.toast(`Import von ${f.name} fehlgeschlagen: ${e.message}`, 'error', 7000);
    }
    this.status('');
    if (parsed.project) { await this.loadProject(parsed.project); return this.toast(`${f.name} geöffnet`, 'ok'); }
    const mesh = !!parsed.mesh;
    const nCols = mesh ? null : new Set(parsed.voxels.map((v) => (v[3] << 16) | (v[4] << 8) | v[5])).size;
    if (!mesh && !parsed.voxels.length) return this.toast('Die Datei enthält keine Voxel', 'error');
    const free = 255 - this.materials.list.length;
    const r = await this.modal(`
      <h2>Importieren: ${esc(f.name)}</h2>
      <p class="muted">${esc(parsed.info || ext.toUpperCase())}${mesh ? '' : ` · ${parsed.voxels.length.toLocaleString('de')} Voxel · ${nCols} Farben`}</p>
      ${mesh ? `
        <div class="panel-head">Voxelisierung</div>
        ${parsed.unitScale ? `<label class="chk"><input type="checkbox" id="im-unit" checked> 1 Blockbench-Pixel = 1 Voxel</label>` : ''}
        <label class="mini row">Auflösung (Voxel, längste Seite) <input type="number" id="im-res" value="48" min="4" max="256"></label>
        <label class="chk"><input type="checkbox" id="im-fill" checked> Innenraum füllen (massiv)</label>` : ''}
      ${parsed.hollow ? '<p class="mini muted">Dieses Format speichert nur sichtbare Oberflächen-Voxel.</p>' : ''}
      <div class="panel-head">Platzierung</div>
      <div class="seg" id="im-mode"><button data-v="replace" class="active">Modell ersetzen</button><button data-v="merge">Zum Modell hinzufügen</button></div>
      <label class="chk"><input type="checkbox" id="im-center" checked> Zentrieren & auf den Boden stellen</label>
      <div class="panel-head">Farben</div>
      <div class="seg" id="im-col">
        <button data-v="new" class="${parsed.noColor ? '' : 'active'}">Als Materialien</button>
        <button data-v="nearest">Vorhandene Materialien</button>
        <button data-v="neutral" class="${parsed.noColor ? 'active' : ''}">Neutral (ein Material)</button>
      </div>
      <label class="mini row im-new">Max. neue Materialien <input type="number" id="im-max" value="${Math.max(1, Math.min(64, free))}" min="1" max="255"></label>
      <label class="chk im-new"><input type="checkbox" id="im-clear"> Bisherige Materialien vorher entfernen</label>
      <p class="mini muted">„Neutral“ übernimmt nur die Form – du bemalst das Modell danach selbst.</p>`, ['Abbrechen', 'Importieren'], (m) => {
      for (const id of ['#im-mode', '#im-col']) $$(`${id} button`, m).forEach((b) => b.addEventListener('click', () => {
        $$(`${id} button`, m).forEach((x) => x.classList.toggle('active', x === b));
        const cm = $('#im-col .active', m).dataset.v, rep = $('#im-mode .active', m).dataset.v === 'replace';
        $$('.im-new', m).forEach((e) => (e.style.display = cm === 'new' ? '' : 'none'));
        $('#im-clear', m).parentElement.style.display = cm === 'new' && rep ? '' : 'none';
      }));
      const u = $('#im-unit', m);
      if (u) { const sync = () => ($('#im-res', m).disabled = u.checked); u.addEventListener('change', sync); sync(); }
      if (parsed.noColor) $$('.im-new', m).forEach((e) => (e.style.display = 'none'));
    });
    if (r !== 1) return;
    const opt = {
      mode: $('#im-mode .active').dataset.v, colors: $('#im-col .active').dataset.v, center: $('#im-center').checked,
      max: Math.max(1, Math.min(255, +$('#im-max').value || 32)), clear: $('#im-clear').checked,
      res: +($('#im-res')?.value || 48), fill: !!$('#im-fill')?.checked, unit: !!$('#im-unit')?.checked,
    };
    try {
      let vox = parsed.voxels;
      if (mesh) {
        this.status('Voxelisiere …');
        await new Promise((r) => setTimeout(r, 30));
        const v = voxelizeMesh(parsed.mesh, { resolution: Math.min(256, Math.max(2, opt.res)), unit: opt.unit ? 1 : 0, fill: opt.fill });
        vox = v.voxels;
      }
      this.applyImport(vox, opt, f.name);
    } catch (e) {
      console.error(e);
      this.toast(`Import fehlgeschlagen: ${e.message}`, 'error', 7000);
    } finally { this.status(''); }
  }

  /** voxels: [[x,y,z,r,g,b]] in beliebigen Koordinaten (Y oben) */
  applyImport(vox, opt, name) {
    if (!vox.length) throw new Error('Keine Voxel erzeugt');
    let min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    for (const v of vox) for (let i = 0; i < 3; i++) { if (v[i] < min[i]) min[i] = v[i]; if (v[i] > max[i]) max[i] = v[i]; }
    let dims = max.map((m, i) => m - min[i] + 1);
    // Größer als 256? -> gleichmäßig verkleinern
    const k = Math.max(1, Math.ceil(Math.max(...dims) / 256));
    if (k > 1) {
      const seen = new Map();
      for (const v of vox) { const p = [0, 1, 2].map((i) => Math.floor((v[i] - min[i]) / k)); const kk = p.join(','); if (!seen.has(kk)) seen.set(kk, [...p, v[3], v[4], v[5]]); }
      vox = [...seen.values()];
      min = [0, 0, 0];
      dims = dims.map((d) => Math.ceil(d / k));
    }
    const lib = this.materials;
    const replace = opt.mode === 'replace';
    // Farben zuordnen
    let matOf;
    if (opt.colors === 'neutral') {
      const m = this.state.material ?? 0;
      matOf = () => m;
    } else if (opt.colors === 'nearest') {
      const avg = lib.list.map((_, i) => lib.average(i));
      const cache = new Map();
      matOf = (v) => {
        const key3 = (v[3] << 16) | (v[4] << 8) | v[5];
        if (!cache.has(key3)) { let bi = 0, bd = Infinity; avg.forEach((c, i) => { const d = (c[0] - v[3]) ** 2 + (c[1] - v[4]) ** 2 + (c[2] - v[5]) ** 2; if (d < bd) { bd = d; bi = i; } }); cache.set(key3, bi); }
        return cache.get(key3);
      };
    } else {
      if (replace && opt.clear) { lib.list = []; lib.emit('list'); }
      const room = 255 - lib.list.length;
      if (room < 1) throw new Error('Keine freien Materialplätze (max. 255) – „Vorhandene Materialien“ wählen');
      const q = quantize(vox, Math.min(opt.max, room));
      const stem = name.replace(/\.[^.]+$/, '');
      const idx = q.centers.map((c, i) => lib.add({ name: `${stem} ${i + 1}`, color: rgbToHex(...c), size: 16 }));
      matOf = (v) => Math.max(0, idx[q.indexOf(v)]);
    }
    // Arbeitsbereich anpassen und platzieren
    const cur = this.model.size;
    const size = { x: Math.min(256, Math.max(cur.x, dims[0])), y: Math.min(256, Math.max(cur.y, dims[1])), z: Math.min(256, Math.max(cur.z, dims[2])) };
    const off = opt.center
      ? [Math.floor((size.x - dims[0]) / 2) - min[0], -min[1], Math.floor((size.z - dims[2]) / 2) - min[2]]
      : [-min[0], -min[1], -min[2]];
    const map = replace ? new Map() : new Map(this.model.voxels);
    for (const v of vox) {
      const x = v[0] + off[0], y = v[1] + off[1], z = v[2] + off[2];
      if (x < 0 || y < 0 || z < 0 || x >= size.x || y >= size.y || z >= size.z) continue;
      map.set(key(x, y, z), matOf(v));
    }
    this.model.size = size;
    if (replace) { this.paint.clear(); this.resetSymCenter(); }
    this.model.replaceAll(map, `Import ${name}`);
    this.viewport.rebuildHelpers(); this.viewport.frame(); this.updateSizeInputs();
    this.renderMaterials();
    this.toast(`${name}: ${vox.length.toLocaleString('de')} Voxel importiert${k > 1 ? ` (auf 1/${k} verkleinert)` : ''}`, 'ok', 5000);
  }

  async importImage(img, name) {
    if (!img) {
      const f = await openFile(['png', 'jpg', 'jpeg', 'gif', 'bmp', 'webp']);
      if (!f) return;
      img = await bytesToImage(f.bytes, 'image/*');
      name = f.name;
    }
    if (img.width > 256 || img.height > 256) return this.toast('Bild zu groß (max. 256 × 256 Pixel)', 'error');
    const r = await this.modal(`
      <h2>Pixel-Art → Voxel</h2>
      <p class="muted">${esc(name)} · ${img.width} × ${img.height} Pixel</p>
      <label class="mini row">Tiefe (Voxel) <input type="number" id="ii-depth" value="1" min="1" max="64"></label>
      <label class="mini row">Max. Farben <input type="number" id="ii-cols" value="32" min="1" max="200"></label>
      <div class="seg" id="ii-orient"><button data-v="stand" class="active">Stehend (XY)</button><button data-v="lie">Liegend (XZ)</button></div>`, ['Abbrechen', 'Importieren'], (m) => {
      $$('#ii-orient button', m).forEach((b) => b.addEventListener('click', () => $$('#ii-orient button', m).forEach((x) => x.classList.toggle('active', x === b))));
    });
    if (r !== 1) return;
    const depth = +$('#ii-depth').value || 1;
    const lie = $('#ii-orient .active').dataset.v === 'lie';
    const res = imageToVoxels(img, { depth, maxColors: +$('#ii-cols').value || 32 });
    const matFor = new Map();
    for (const h of res.palette) { const i = this.materials.add({ name: h, color: h, preset: 'flat', size: 8 }); matFor.set(h, i < 0 ? 0 : i); }
    const s = this.model.size;
    const need = lie ? { x: res.width, y: depth, z: res.height } : { x: res.width, y: res.height, z: depth };
    this.model.size = { x: Math.max(s.x, need.x), y: Math.max(s.y, need.y), z: Math.max(s.z, need.z) };
    const map = new Map();
    const oz = Math.floor((this.model.size.z - depth) / 2);
    for (const [x, y, h] of res.voxels) for (let d = 0; d < depth; d++) {
      const p = lie ? [x, d, res.height - 1 - y] : [x, y, oz + d];
      map.set(key(...p), matFor.get(h));
    }
    this.resetSymCenter();
    this.model.replaceAll(map, 'Bild-Import');
    this.viewport.rebuildHelpers(); this.viewport.frame(); this.updateSizeInputs();
    this.toast(`${res.voxels.length * depth} Voxel aus Bild erzeugt`, 'ok');
  }

  async importAsepriteAsVoxels() {
    if (!native) return this.toast('Benötigt die Desktop-App. Im Browser: in Aseprite als PNG exportieren und „Bild → Voxel" nutzen.', 'info', 5000);
    const r = await native.asepriteConvert();
    if (!r) return;
    if (!r.ok) return this.toast(r.error, 'error');
    imageToVoxelDialog(this, { img: await bytesToImage(new Uint8Array(r.png)), name: r.name });
  }

  // ---------- Autosave ----------
  scheduleAutosave() {
    clearTimeout(this._as);
    this._as = setTimeout(() => this.autosave(), 1500);
  }
  autosave() {
    const data = this.serialize();
    try { localStorage.setItem('voxelforge-autosave-v2', JSON.stringify(data)); }
    catch {
      // Speicher voll (meist große Referenzbilder) -> ohne Bilder sichern
      try { data.references = []; localStorage.setItem('voxelforge-autosave-v2', JSON.stringify(data)); } catch { /* ignorieren */ }
    }
  }
  async restoreAutosave() {
    try {
      const s = localStorage.getItem('voxelforge-autosave-v2');
      if (!s) return false;
      const data = JSON.parse(s);
      if (!data.materials?.length) return false;
      await this.loadProject(data);
      return true;
    } catch { return false; }
  }

  // ---------- Befehle ----------
  cmd(c) {
    const m = this.model;
    switch (c) {
      case 'new': return this.newProject();
      case 'open': return this.openProject();
      case 'save': return this.saveProject();
      case 'import-vox': return this.importModel(null, ['vox']);
      case 'import-model': return this.importModel();
      case 'ai': this.showTab('model'); return this.assistant.toggle(true);
      case 'ai-settings': return this.assistant.settings();
      case 'import-image': return imageToVoxelDialog(this);
      case 'bridge': return bridgeDialog(this);
      case 'import-aseprite': return this.importAsepriteAsVoxels();
      case 'export-quick': return this.doExport('glb');
      case 'tab-export': return this.showTab('export');
      case 'settings': return this.settings();
      case 'undo': { if (this.state.tool === 'rig' && this.rigUI?.handlesUndo) return this.rigUI.undo(); const l = m.undo(); this.status(l ? `Rückgängig: ${l}` : 'Nichts rückgängig zu machen'); return; }
      case 'redo': { if (this.state.tool === 'rig' && this.rigUI?.handlesRedo) return this.rigUI.redo(); const l = m.redo(); this.status(l ? `Wiederholt: ${l}` : 'Nichts zu wiederholen'); return; }
      case 'center': return this.transform('center');
      case 'hollow': return m.replaceAll(transforms.hollow(m), 'Aushöhlen');
      case 'scale2': return m.replaceAll(transforms.scale2(m), 'Verdoppeln');
      case 'halve': return m.replaceAll(transforms.halve(m), 'Halbieren');
      case 'clear': return m.replaceAll(new Map(), 'Alles löschen');
      case 'frame': return this.viewport.frame();
      case 'view-front': return this.viewport.setView('front');
      case 'view-right': return this.viewport.setView('right');
      case 'view-top': return this.viewport.setView('top');
      case 'view-iso': return this.viewport.setView('iso');
      case 'ortho': this.state.ortho = !this.state.ortho; $('#v-ortho').checked = this.state.ortho; return this.viewport.setOrtho(this.state.ortho);
      case 'help': return this.help();
      case 'update': return this.checkUpdates(false);
    }
  }

  bindMenus() {
    $$('.menu').forEach((menu) => {
      menu.querySelector('.menu-btn').addEventListener('click', (e) => {
        e.stopPropagation();
        const open = menu.classList.contains('open');
        $$('.menu').forEach((x) => x.classList.remove('open'));
        if (!open) menu.classList.add('open');
      });
      menu.addEventListener('mouseenter', () => { if ($$('.menu.open').length && !menu.classList.contains('open')) { $$('.menu').forEach((x) => x.classList.remove('open')); menu.classList.add('open'); } });
    });
    document.addEventListener('click', () => $$('.menu').forEach((x) => x.classList.remove('open')));
    $$('.menu-list [data-cmd]').forEach((b) => b.addEventListener('click', () => this.cmd(b.dataset.cmd)));
  }

  bindTabs() {
    $$('#tabs .tab').forEach((t) => t.addEventListener('click', () => this.showTab(t.dataset.tab)));
  }

  showTab(name) {
    this.activeTab = name;
    $$('#tabs .tab').forEach((t) => t.classList.toggle('active', t.dataset.tab === name));
    $$('.tabpage').forEach((p) => p.classList.toggle('active', p.dataset.page === name));
    if (name === 'texture') { this.textureEditor.onMaterialSelected(); requestAnimationFrame(() => { this.textureEditor.fit(); this.textureEditor.draw(); }); }
    if (name === 'preview') { this.preview.dirty = true; requestAnimationFrame(() => this.preview.resize()); }
  }

  bindKeys() {
    window.addEventListener('keydown', (e) => {
      if (e.target.matches('input, select, textarea')) return;
      if ($('#modal-bg').classList.contains('show')) { if (e.key === 'Escape') this._closeModal?.(0); return; }
      const k = e.key.toLowerCase();
      const ctrl = e.ctrlKey || e.metaKey;
      if (ctrl && k === 's') { e.preventDefault(); return this.saveProject(); }
      if (ctrl && k === 'o') { e.preventDefault(); return this.openProject(); }
      if (ctrl && k === 'n') { e.preventDefault(); return this.newProject(); }
      if (ctrl && !e.shiftKey && k === 'b') { e.preventDefault(); return imageToVoxelDialog(this); }
      if (ctrl && k === 'i') { e.preventDefault(); return this.importModel(); }
      if (ctrl && k === 'k') { e.preventDefault(); this.showTab('model'); return this.assistant.toggle(); }
      if (ctrl && k === 'e') { e.preventDefault(); return this.doExport('glb'); }
      if (!ctrl && e.altKey === false) {
        if (k === 'tab') {
          e.preventDefault();
          const order = ['model', 'texture', 'preview', 'export'];
          return this.showTab(order[(order.indexOf(this.activeTab) + (e.shiftKey ? 3 : 1)) % 4]);
        }
      }
      if (this.activeTab === 'texture' && this.textureEditor.onKey(e)) return;
      if (this.activeTab === 'preview' && this.preview.onKey(e)) return;
      if (this.activeTab !== 'model') return;
      if (this.timeline?.onKey(e)) return;
      if (ctrl && k === 'z') { e.preventDefault(); return this.cmd(e.shiftKey ? 'redo' : 'undo'); }
      if (ctrl && k === 'y') { e.preventDefault(); return this.cmd('redo'); }
      if (ctrl) return;
      if (e.altKey && (k === 'x' || k === 'y' || k === 'z')) { e.preventDefault(); return this.toggleSym(k); }
      const t = TOOLS.find((x) => x.key && x.key.toLowerCase() === k);
      if (t) return this.setTool(t.id);
      if (k === 'f') return this.cmd('frame');
      if (e.key === '?' || k === 'h') return this.help();
      if (e.code === 'Numpad1') return this.cmd('view-front');
      if (e.code === 'Numpad3') return this.cmd('view-right');
      if (e.code === 'Numpad7') return this.cmd('view-top');
      if (e.code === 'Numpad5') return this.cmd('ortho');
      if (e.code === 'Numpad0') return this.cmd('view-iso');
      if (/^[1-9]$/.test(e.key)) return this.selectMaterial(+e.key - 1);
      if (k === '[') return this.selectMaterial(Math.max(0, this.state.material - 1));
      if (k === ']') return this.selectMaterial(Math.min(this.materials.list.length - 1, this.state.material + 1));
    });
  }

  // ---------- Dialoge ----------
  modal(html, buttons = ['OK'], onOpen) {
    return new Promise((resolve) => {
      const bg = $('#modal-bg'), m = $('#modal');
      m.innerHTML = html + `<div class="modal-btns">${buttons.map((b, i) => `<button class="btn ${i === buttons.length - 1 ? 'accent' : ''}" data-mb="${i}">${b}</button>`).join('')}</div>`;
      bg.classList.add('show');
      const close = (v) => { bg.classList.remove('show'); this._closeModal = null; resolve(v); };
      this._closeModal = close;
      $$('[data-mb]', m).forEach((b) => b.addEventListener('click', () => close(+b.dataset.mb)));
      bg.onclick = (e) => { if (e.target === bg) close(0); };
      onOpen?.(m);
    });
  }

  async confirm(text, okLabel = 'OK') {
    return (await this.modal(`<p>${text}</p>`, ['Abbrechen', okLabel])) === 1;
  }

  async settings() {
    let ase = '';
    if (native) {
      const s = await native.getSettings();
      ase = `<h3>Aseprite</h3><p class="mini">Aktueller Pfad: <code id="set-ase">${esc(s.asepriteFound || 'nicht gefunden')}</code></p><button class="btn small" id="set-ase-pick">Aseprite-Programm wählen…</button>`;
    } else {
      ase = '<h3>Aseprite</h3><p class="mini muted">Im Browser-Modus wird die Live-Sync über die Dateisystem-API (Chrome/Edge) realisiert. Für das automatische Starten von Aseprite: <code>npm start</code> (Desktop-App).</p>';
    }
    const ms = this.state.mouse;
    await this.modal(`<h2>Einstellungen</h2>
      <h3>Maus</h3>
      <label class="tg-row" title="Drehen und Verschieben der Ansicht"><span>Kamera-Tempo</span><input type="range" id="set-m-cam" min="20" max="250" step="5" value="${Math.round(ms.camera * 100)}"><b id="set-m-cam-v"></b></label>
      <label class="tg-row" title="Zoomen mit dem Mausrad"><span>Zoom-Tempo</span><input type="range" id="set-m-zoom" min="20" max="250" step="5" value="${Math.round(ms.zoom * 100)}"><b id="set-m-zoom-v"></b></label>
      <label class="mini">Schutz vor Versehen <select id="set-m-guard">${[['off', 'Aus'], ['normal', 'Normal'], ['strong', 'Stark']].map(([k, v]) => `<option value="${k}" ${k === ms.guard ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
      <p class="mini muted">Ignoriert zu schnelle Doppelklicks auf dieselbe Stelle und kleines Zittern beim Klicken. Zum sehr schnellen Stapeln „Aus“ wählen.</p>${ase}
      <h3>KI-Assistent</h3><p class="mini muted">Lokale KI über Ollama oder LM Studio.</p><button class="btn small" id="set-ai">KI-Einstellungen…</button>
      <h3>Autospeichern</h3><p class="mini muted">Das Projekt wird automatisch lokal zwischengespeichert und beim nächsten Start wiederhergestellt.</p>
      <button class="btn small" id="set-clear-as">Zwischenspeicher leeren</button>`, ['Schließen'], (m) => {
      const mouse = () => {
        ms.camera = $('#set-m-cam', m).value / 100; ms.zoom = $('#set-m-zoom', m).value / 100; ms.guard = $('#set-m-guard', m).value;
        $('#set-m-cam-v', m).textContent = $('#set-m-cam', m).value; $('#set-m-zoom-v', m).textContent = $('#set-m-zoom', m).value;
        this.viewport.applyMouse();
        localStorage.setItem('voxelforge-mouse', JSON.stringify(ms));
      };
      ['#set-m-cam', '#set-m-zoom', '#set-m-guard'].forEach((id) => $(id, m).addEventListener('input', mouse));
      $('#set-m-cam-v', m).textContent = $('#set-m-cam', m).value; $('#set-m-zoom-v', m).textContent = $('#set-m-zoom', m).value;
      $('#set-ase-pick', m)?.addEventListener('click', async () => { const p = await native.pickAseprite(); if (p) $('#set-ase').textContent = p; this.textureEditor.updateAseInfo(); });
      $('#set-ai', m).addEventListener('click', () => { this._closeModal?.(0); setTimeout(() => this.assistant.settings(), 50); });
      $('#set-clear-as', m).addEventListener('click', () => { localStorage.removeItem('voxelforge-autosave-v2'); this.toast('Zwischenspeicher geleert', 'ok'); });
    });
  }

  help() {
    const row = (k, d) => `<tr><td><kbd>${k}</kbd></td><td>${d}</td></tr>`;
    this.modal(`<h2>Bedienung</h2>
      <div class="help-cols">
        <div><h3>Kamera</h3><table>
          ${row('Rechte Maus', 'Drehen (Orbit)')}${row('Mittlere Maus', 'Verschieben')}${row('Mausrad', 'Zoomen')}
          ${row('F', 'Modell einpassen')}${row('Num 1 / 3 / 7', 'Vorne / Rechts / Oben')}${row('Num 5', 'Ortho/Perspektive')}${row('Würfel unten rechts', 'Klick = Achsenansicht')}
        </table>
        <h3>Allgemein</h3><table>
          ${row('Strg+Z / Strg+Y', 'Rückgängig / Wiederholen')}${row('Strg+K', 'KI-Assistent')}${row('Strg+B', 'Bild → Voxel')}${row('Strg+S / Strg+O', 'Speichern / Öffnen')}${row('Strg+E', 'Schnell-Export GLB')}${row('Tab', 'Nächster Tab')}
        </table></div>
        <div><h3>Modellieren</h3><table>
          ${TOOLS.filter((t) => !t.sep).map((t) => row(t.key, `<b>${t.name}</b> – ${t.hint}`)).join('')}
          ${row('Strg+Klick', 'Pipette')}${row('1–9, [ ]', 'Material wählen')}
          ${row('M + Shift / Alt', 'Malen: radieren / Farbe aufnehmen')}
          ${row('K + Shift', 'Rig: in 15°-Schritten drehen')}
        </table>
        <h3>Texturen</h3><table>
          ${row('B E G I L R D T', 'Stift, Radierer, Füllen, Pipette, Linie, Rechteck, Schattieren, Dither')}
          ${row('Rechte Maus', 'Radieren')}${row('Alt+Klick', 'Farbe aufnehmen')}${row('Leertaste+Ziehen / Mitte', 'Verschieben')}
        </table></div>
      </div>`, ['Los geht\'s']);
  }

  // ---------- Status ----------
  toast(text, type = 'info', ms = 3000) {
    const t = document.createElement('div');
    t.className = `toast ${type}`;
    t.textContent = text;
    $('#toasts').append(t);
    setTimeout(() => t.classList.add('out'), ms);
    setTimeout(() => t.remove(), ms + 400);
  }
  status(text) { $('#st-msg').textContent = text; }
  setCoords(v, m, extra) {
    $('#st-coords').textContent = `X ${v[0]}  Y ${v[1]}  Z ${v[2]}${m !== undefined ? `  ·  ${this.materials.list[m]?.name ?? ''}` : ''}${extra ? `  ·  ${extra}` : ''}`;
  }
  updateCount() {
    $('#st-count').textContent = `${this.model.count.toLocaleString('de-DE')} Voxel`;
    const s = this.model.size;
    $('#st-size').textContent = `Bereich ${s.x}×${s.y}×${s.z}`;
  }
}

function hslHex(h, s, l) {
  s /= 100; l /= 100;
  const f = (n) => { const k = (n + h / 30) % 12; return l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1)); };
  return rgbToHex(f(0) * 255, f(8) * 255, f(4) * 255);
}
function paramName(k) {
  return { size: 'Größe', radius: 'Radius', hollow: 'Hohl (0/1)', height: 'Höhe', thickness: 'Dicke', scale: 'Maßstab', seed: 'Zufallswert', crown: 'Krone' }[k] || k;
}

const app = new App();
window.voxelforge = app;
app.init().catch((e) => { console.error(e); document.body.insertAdjacentHTML('beforeend', `<pre class="fatal">${esc(e.stack || e)}</pre>`); });
