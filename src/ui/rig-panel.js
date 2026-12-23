// Rig-Werkzeug: Skelett erstellen und bearbeiten, Posen direkt in der Ansicht drehen, Zwischenframes.
// Alles hier geht ohne KI; die KI-Animation ist nur eine zusätzliche Möglichkeit.
import * as THREE from 'three';
import { Rig, ease } from '../core/rig.js';
import { presetsFor, roles, fist, groundPose, toDegrees } from '../core/rig-poses.js';
import { buildGeometry } from '../core/mesher.js';
import { key, unkey } from '../core/model.js';
import { icon } from './icons.js';
import { requestPoses } from '../core/ai-pose.js';
import { loadAIConfig } from '../core/ai.js';

const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const AXES = [['X', '#ff6b6b', 'nicken (vor/zurück)'], ['Y', '#6fdc7a', 'drehen (links/rechts)'], ['Z', '#62a4ff', 'kippen (seitlich)']];
const KINDS = [['auto', 'Automatisch erkennen'], ['human', 'Mensch / Zweibeiner'], ['animal', 'Tier / Vierbeiner'], ['single', 'Leer – Gelenke selbst setzen']];
const DETAILS = [['fingers', 'Voll mit Fingern'], ['full', 'Voll (Ellbogen, Hände, Knie, Füße)'], ['simple', 'Einfach (ein Knochen je Arm/Bein)']];
const options = (list, cur) => list.map(([v, n]) => `<option value="${v}" ${v === cur ? 'selected' : ''}>${n}</option>`).join('');
const wrapDeg = (v) => ((((v + 180) % 360) + 360) % 360) - 180;
const mirRot = (r) => [r[0], -r[1] || 0, -r[2] || 0, ...(r.length > 3 ? [-(r[3] || 0) || 0, r[4] || 0, r[5] || 0] : [])];
const RING_PX = 74;

export class RigPanel {
  constructor(app, el) {
    this.app = app;
    this.rig = app.rig;
    this.anim = app.anim;
    this.el = el;
    this.mode = 'pose'; // pose | joint | assign
    this.kind = 'auto'; this.detail = 'fingers';
    this.placing = false; // nächster Klick setzt ein Gelenk
    this.mirrorEdit = true; // Gelenke/Zuweisen links und rechts zugleich
    this.mirrorLive = false; // Posen links und rechts zugleich
    this.connected = false; this.through = false; this.brushR = 2;
    this.selected = null;
    this.tweenN = 3;
    this.tweenLoop = false;
    this.clip = null;
    this.drag = null;
    this.hist = []; this.redoList = []; this._known = [...this.anim.frames];
    this._buildScene();
    this.render();
    this.rig.addEventListener('change', (e) => {
      this.owner = null;
      if (e.detail === 'load') { this.hist = []; this.redoList = []; this.placing = false; this.mode = 'pose'; this._known = [...this.anim.frames]; }
      this.render(); this.refreshOverlay();
    });
    this.anim.addEventListener('change', () => {
      // Frames in der Zeitleiste angelegt/gelöscht: Rückgängig darf diese Liste dann nicht mehr zurückdrehen
      const fr = this.anim.frames;
      if (fr.length !== this._known.length || fr.some((f, i) => f !== this._known[i])) { if (!this._own) for (const h of [...this.hist, ...this.redoList]) h.frames = null; this._known = [...fr]; }
      this.owner = null; this.renderPose(); this.refreshOverlay();
    });
    app.model.addEventListener('change', () => {
      if (!this._regen) this.owner = null;
      if (this.visible && !this.live) { clearTimeout(this._ot); this._ot = setTimeout(() => this.refreshOverlay(), 60); }
    });
    window.addEventListener('keydown', (e) => { if (e.key === 'Escape' && this.visible && this.placing) this.setPlacing(false); });
  }

  get visible() { return this.app.state.tool === 'rig'; }
  get frame() { return this.anim.frames[this.anim.current]; }
  get pose() { return this.frame.pose || {}; }
  get dragging() { return !!this.drag; }
  get live() { return this.drag?.type === 'swing' ? this.drag.moved : !!this.drag && this.drag.type !== 'assign'; }

  onTool(id) {
    this.group.visible = id === 'rig';
    if (id === 'rig') { this.render(); this.refreshOverlay(); } else { this.placing = false; this.canvas.style.cursor = ''; }
  }

  // ---------- Rückgängig ----------
  _state() {
    const a = this.anim;
    return { rig: this.rig.snapshot(), frames: [...a.frames], cur: this.frame, poses: a.frames.map((f, i) => [f, f.pose ? JSON.stringify(f.pose) : null, !!f.tween, f.pose ? null : a.frameVoxels(i)]) };
  }

  /** Vor jeder Änderung rufen. assign = die Voxel-Zuordnung wird gleich verändert */
  mark(label, assign = false) {
    this.hist.push({ label, ...this._state() });
    if (this.hist.length > 40) this.hist.shift();
    this.redoList = [];
    if (assign) this.rig.ownAssign();
    this._syncUndo();
  }

  // solange es ein Skelett gibt, gehört Strg+Z im Rig-Werkzeug dem Rig
  get handlesUndo() { return this.rig.active || this.hist.length > 0; }
  get handlesRedo() { return this.rig.active || this.redoList.length > 0; }
  undo() { return this._step(this.hist, this.redoList, 'Rückgängig', 'Nichts rückgängig zu machen'); }
  redo() { return this._step(this.redoList, this.hist, 'Wiederholt', 'Nichts zu wiederholen'); }

  _step(from, to, word, none) {
    if (this.drag) return;
    const h = from.pop();
    if (!h) { this.app.status(none); return; }
    to.push({ label: h.label, ...this._state() });
    const a = this.anim;
    this._own = true;
    if (h.frames && (h.frames.length !== a.frames.length || h.frames.some((f, i) => f !== a.frames[i]))) a.replaceFrames([...h.frames], h.cur);
    else if (a.frames.includes(h.cur)) a.go(a.frames.indexOf(h.cur));
    this.rig.restore(h.rig);
    for (const [f, pose, tween, vox] of h.poses) {
      const i = a.frames.indexOf(f);
      if (i < 0) continue;
      if (pose) { f.pose = JSON.parse(pose); f.tween = tween; this.regen(i); } else {
        const had = !!f.pose;
        delete f.pose; delete f.tween;
        if (had) this._setVoxels(i, vox);
      }
    }
    a.version++;
    this._own = false;
    this.owner = null;
    this.app.timeline?.refresh(true);
    this.render();
    this.refreshOverlay();
    this.app.scheduleAutosave();
    this.app.status(`${word}: ${h.label}`);
  }

  _syncUndo() {
    const u = $('#rg-undo', this.el), r = $('#rg-redo', this.el);
    if (u) u.disabled = !this.hist.length;
    if (r) r.disabled = !this.redoList.length;
  }

  // ---------- Panel ----------
  render() {
    const r = this.rig, list = $('.rg-bones', this.el), scroll = list?.scrollTop || 0;
    if (!r.active) {
      this.el.innerHTML = `
        <div class="panel-head">Rig <span class="muted">Skelett für Posen und Animation</span></div>
        <p class="mini muted">Baue zuerst die Figur (Blick nach vorne = +Z). Das Skelett wird aus der Form berechnet, dafür ist keine KI nötig. Danach kannst du Gelenke verschieben, neue einfügen und Körperteile direkt in der Ansicht drehen.</p>
        <label class="mini row">Figur <select id="rg-kind">${options(KINDS, this.kind)}</select></label>
        <label class="mini row">Gelenke <select id="rg-detail">${options(DETAILS, this.detail)}</select></label>
        <button class="btn accent wide" id="rg-auto">${icon('bone')} Skelett erstellen</button>`;
      this._bindCreate();
      $('#rg-auto', this.el).addEventListener('click', () => this.autoRig(this.kind));
      return;
    }
    if (!r.bone(this.selected)) this.selected = r.root()?.id ?? null;
    const b = r.bone(this.selected);
    const depth = (x) => { let d = 0, p = x; while (p.parent != null && d < 20) { p = r.bone(p.parent); if (!p) break; d++; } return d; };
    const counts = new Map();
    for (const id of r.assign.values()) counts.set(id, (counts.get(id) || 0) + 1);
    const tw = b && r.twin(b.id), M = this.mode, presets = M === 'pose' ? presetsFor(r) : [];
    const modeBox = {
      pose: `
        <div class="mini muted">Körperteil anfassen und ziehen, oder an den farbigen Ringen drehen. Umschalt = 15°-Schritte.</div>
        <label class="chk"><input type="checkbox" id="rg-live" ${this.mirrorLive ? 'checked' : ''}> Linke und rechte Seite gleich bewegen</label>
        ${presets.length ? `<label class="mini row">Vorlage <select id="rg-preset"><option value="">Pose oder Bewegung wählen …</option>${presets.map((p) => `<option value="${p.id}">${p.name}</option>`).join('')}</select></label>` : ''}`,
      joint: `
        <button class="btn wide ${this.placing ? 'accent' : ''}" id="rg-place" title="Danach in der Ansicht auf die Stelle klicken, an der sich das Teil knicken soll">${icon('plus')} ${this.placing ? 'Klicke auf die Figur … (Esc = fertig)' : 'Gelenk einfügen'}</button>
        <div class="mini muted">${this.placing ? 'Klicke auf Ellbogen, Knie, Fingeransatz, Schwanz … Alles dahinter wird ein eigener Knochen.' : 'Gelenkpunkt ziehen = verschieben. Die Grenze der Körperteile wandert mit.'}</div>
        <label class="chk"><input type="checkbox" id="rg-mir" ${this.mirrorEdit ? 'checked' : ''}> Links und rechts zugleich bearbeiten</label>`,
      assign: `
        <div class="mini muted">Über Voxel ziehen: sie gehören dann zu „${esc(b?.name || '')}“. Alt + Klick nimmt den Knochen unter der Maus.</div>
        <label class="mini row">Pinsel <input type="range" id="rg-br" min="1" max="10" value="${this.brushR}" ${this.connected ? 'disabled' : ''}><span class="mini muted" id="rg-brn">${this.brushR}</span></label>
        <label class="chk"><input type="checkbox" id="rg-through" ${this.through ? 'checked' : ''} ${this.connected ? 'disabled' : ''}> Durch die Figur hindurch (auch innen und hinten)</label>
        <label class="chk"><input type="checkbox" id="rg-conn" ${this.connected ? 'checked' : ''}> Ganze verbundene Gruppe auf einmal</label>
        <label class="chk"><input type="checkbox" id="rg-mir" ${this.mirrorEdit ? 'checked' : ''}> Links und rechts zugleich bearbeiten</label>`,
    }[M];
    this.el.innerHTML = `
      <div class="panel-head">Rig <span class="muted">${r.bones.length} Knochen</span><span class="grow"></span>
        <button class="btn small" id="rg-undo" title="Rückgängig (Strg+Z)">${icon('undo')}</button><button class="btn small" id="rg-redo" title="Wiederholen (Strg+Y)">${icon('redo')}</button></div>
      <div class="seg" id="rg-mode">
        <button data-v="pose" class="${M === 'pose' ? 'active' : ''}" title="Körperteile drehen">Posieren</button>
        <button data-v="joint" class="${M === 'joint' ? 'active' : ''}" title="Gelenke verschieben, einfügen, löschen">Gelenke</button>
        <button data-v="assign" class="${M === 'assign' ? 'active' : ''}" title="Voxel dem gewählten Knochen zuordnen">Zuweisen</button>
      </div>
      <div id="rg-modebox">${modeBox}</div>
      <div class="rg-bones">${r.ordered().length ? this._tree().map((x) => `
        <div class="rg-bone ${x.id === this.selected ? 'active' : ''}" data-id="${x.id}" style="padding-left:${6 + depth(x) * 9}px">
          <span class="dot" style="background:${x.color}"></span><span class="nm">${esc(x.name)}</span><span class="mini muted">${counts.get(x.id) || 0}</span>
        </div>`).join('') : ''}</div>
      ${M !== 'pose' && b ? `<div class="rg-sel">
        <label class="mini row">Name <input type="text" id="rg-name" value="${esc(b.name)}"></label>
        <label class="mini row">Hängt an <select id="rg-parent"><option value="">– (Wurzel)</option>${r.bones.filter((x) => x.id !== b.id && !this.isDescendant(x.id, b.id)).map((x) => `<option value="${x.id}" ${x.id === b.parent ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select></label>
      </div>
      <div class="btn-grid">
        <button class="btn small" id="rg-del" title="Gewählten Knochen löschen, seine Voxel gehen an den Eltern-Knochen">${icon('trash')} Löschen${tw && this.mirrorEdit ? ' (beide)' : ''}</button>
        <button class="btn small" id="rg-add" title="Leeren Knochen als Kind des gewählten anlegen und Voxel selbst zuweisen">${icon('plus')} Leerer Knochen</button>
        <button class="btn small" id="rg-auto2" title="Jeder Voxel kommt zum nächstgelegenen Knochen. Überschreibt die bisherige Zuordnung">Voxel neu verteilen</button>
      </div>` : ''}
      ${M === 'pose' ? '<div class="panel-head">Pose <span class="muted" id="rg-frame"></span></div><div id="rg-pose"></div>' : ''}
      <div class="panel-head">Zwischenframes</div>
      <div class="rg-tween">
        <label class="mini">Je Abstand <input type="number" id="rg-n" min="0" max="30" value="${this.tweenN}"></label>
        <select id="rg-ease">${options([['smooth', 'Weich'], ['linear', 'Linear'], ['in', 'Beschleunigen'], ['out', 'Abbremsen']], r.easing)}</select>
      </div>
      <label class="chk"><input type="checkbox" id="rg-loop" ${this.tweenLoop ? 'checked' : ''}> Vom letzten zurück zum ersten Keyframe</label>
      <button class="btn accent wide" id="rg-tween" title="Berechnet die Frames zwischen den Keyframes neu">Zwischenframes berechnen</button>
      <div class="mini muted">Ablauf: Pose drehen → neuen Frame (+) → nächste Pose drehen → Zwischenframes berechnen.</div>
      <div class="panel-head">Skelett</div>
      <label class="chk" title="Geknickte Ellbogen, Knie usw. bekommen eine runde Außenseite statt eines offenen Spalts"><input type="checkbox" id="rg-fill" ${r.fill ? 'checked' : ''}> Gelenke beim Beugen auffüllen</label>
      <label class="mini row">Figur <select id="rg-kind">${options(KINDS, this.kind)}</select></label>
      <label class="mini row">Gelenke <select id="rg-detail">${options(DETAILS, this.detail)}</select></label>
      <div class="btn-grid">
        <button class="btn small" id="rg-redo-auto" title="Skelett aus der Ruhepose neu berechnen. Vorhandene Posen werden übernommen">Neu erstellen</button>
        <button class="btn small" id="rg-rest" title="Formänderungen am Modell ins Rig übernehmen (aktueller Frame muss in Ruhepose sein)">Ruhepose übernehmen</button>
        <button class="btn small" id="rg-glb" title="GLB mit Knochen und Animation für Godot, Unity, Unreal, Blender">${icon('export')} GLB mit Skelett</button>
        <button class="btn small" id="rg-clear">Rig entfernen</button>
      </div>
      <details class="rg-more" ${this.aiOpen || this.aiBusy ? 'open' : ''}><summary class="mini">KI-Animation (optional)</summary>
        <div class="rg-ai">
          <input type="text" id="rg-ai-text" placeholder="z. B. lass ihn winken, laufen, mit dem Schwanz wedeln" value="${esc(this.aiText || '')}">
          <button class="btn small accent" id="rg-ai-go">${this.aiBusy ? 'Stopp' : 'Los'}</button>
        </div>
        <div class="mini muted" id="rg-ai-stat">${esc(this.aiStat || 'Eine lokale KI setzt Keyframes aus einem Satz.')}</div>
      </details>`;
    this._bind(b, tw);
    const nl = $('.rg-bones', this.el);
    nl.scrollTop = scroll;
    const act = nl.querySelector('.active');
    if (act && (act.offsetTop - nl.offsetTop < nl.scrollTop || act.offsetTop - nl.offsetTop + act.offsetHeight > nl.scrollTop + nl.clientHeight)) nl.scrollTop = act.offsetTop - nl.offsetTop - nl.clientHeight / 2;
    this._syncUndo();
    this.renderPose();
  }

  /** Knochen als Baum: jedes Kind direkt unter seinem Eltern-Knochen */
  _tree() {
    const r = this.rig, out = [], visit = (b) => { if (out.includes(b)) return; out.push(b); r.children(b.id).forEach(visit); };
    r.bones.filter((b) => b.parent == null || !r.bone(b.parent)).forEach(visit);
    r.bones.forEach(visit);
    return out;
  }

  _bindCreate() {
    $('#rg-kind', this.el).addEventListener('change', (e) => (this.kind = e.target.value));
    $('#rg-detail', this.el).addEventListener('change', (e) => (this.detail = e.target.value));
  }

  _bind(b, tw) {
    const r = this.rig, on = (id, ev, fn) => $(id, this.el)?.addEventListener(ev, fn);
    this._bindCreate();
    on('#rg-undo', 'click', () => this.undo());
    on('#rg-redo', 'click', () => this.redo());
    this.el.querySelectorAll('#rg-mode button').forEach((x) => x.addEventListener('click', () => this.setMode(x.dataset.v)));
    this.el.querySelectorAll('.rg-bone').forEach((x) => x.addEventListener('click', () => this.select(+x.dataset.id)));
    on('#rg-live', 'change', (e) => (this.mirrorLive = e.target.checked));
    on('#rg-preset', 'change', (e) => { const id = e.target.value; e.target.value = ''; if (id) this.preset(id); });
    on('#rg-place', 'click', () => this.setPlacing(!this.placing));
    on('#rg-mir', 'change', (e) => { this.mirrorEdit = e.target.checked; this.render(); });
    on('#rg-br', 'input', (e) => { this.brushR = +e.target.value; $('#rg-brn', this.el).textContent = this.brushR; });
    on('#rg-br', 'change', (e) => e.target.blur());
    on('#rg-through', 'change', (e) => (this.through = e.target.checked));
    on('#rg-conn', 'change', (e) => { this.connected = e.target.checked; this.render(); });
    on('#rg-add', 'click', () => this.addBone());
    on('#rg-del', 'click', () => this.deleteBone(b.id));
    on('#rg-auto2', 'click', () => { this.mark('Voxel neu verteilen', true); r.autoAssign(); this.regenAll(); this.app.toast('Alle Voxel dem nächsten Knochen zugeordnet', 'ok'); });
    on('#rg-name', 'change', (e) => { const n = e.target.value.trim(); if (n && n !== b.name) { this.mark('Umbenennen'); r.bone(b.id).name = n; } this.render(); this.app.scheduleAutosave(); });
    on('#rg-parent', 'change', (e) => {
      this.mark('Umhängen');
      const x = r.bone(b.id);
      x.parent = e.target.value ? +e.target.value : null;
      if (!r.bones.some((q) => q.parent == null)) x.parent = null;
      r.refreshTails(); r.touch();
      this.regenAll(); r.changed('bones');
    });
    on('#rg-n', 'change', (e) => (this.tweenN = Math.max(0, Math.min(30, +e.target.value | 0))));
    on('#rg-ease', 'change', (e) => { r.easing = e.target.value; this.app.scheduleAutosave(); });
    on('#rg-loop', 'change', (e) => (this.tweenLoop = e.target.checked));
    on('#rg-tween', 'click', () => this.tween());
    on('#rg-fill', 'change', (e) => { this.mark('Gelenke auffüllen'); r.fill = e.target.checked; this.regenAll(); });
    on('#rg-redo-auto', 'click', () => this.rerig());
    on('#rg-rest', 'click', () => this.takeRest());
    on('#rg-glb', 'click', () => this.app.doExport('rigglb'));
    on('#rg-clear', 'click', () => this.clearRig());
    on('.rg-more', 'toggle', (e) => (this.aiOpen = e.target.open));
    const aiIn = $('#rg-ai-text', this.el);
    aiIn.addEventListener('input', () => (this.aiText = aiIn.value));
    aiIn.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); this.aiAnimate(aiIn.value); } });
    on('#rg-ai-go', 'click', () => (this.aiBusy ? this.aiBusy.abort() : this.aiAnimate(aiIn.value)));
    this.el.querySelectorAll('input').forEach((i) => i.addEventListener('keydown', (e) => e.stopPropagation()));
  }

  setMode(m) {
    this.mode = m; this.placing = false;
    this.canvas.style.cursor = '';
    this.render(); this.refreshOverlay();
  }

  setPlacing(on) {
    this.placing = on;
    this.canvas.style.cursor = on ? 'crosshair' : '';
    this.render();
  }

  isDescendant(id, of) {
    let b = this.rig.bone(id), n = 0;
    while (b && b.parent != null && n++ < 50) { if (b.parent === of) return true; b = this.rig.bone(b.parent); }
    return false;
  }

  handSide(b) { return b && /hand|finger|daumen/i.test(b.name) ? (/links/i.test(b.name) ? 'l' : /rechts/i.test(b.name) ? 'r' : null) : null; }

  renderPose() {
    const box = $('#rg-pose', this.el);
    if (!box || !this.rig.active) return;
    const a = this.anim, f = this.frame, isKey = a.isKey(a.current);
    $('#rg-frame', this.el).textContent = `Frame ${a.current + 1}${isKey ? ' · ◆ Keyframe' : f.tween ? ' · Zwischenframe' : ''}`;
    const b = this.rig.bone(this.selected);
    if (!b) { box.innerHTML = ''; return; }
    const r = this.pose[b.id] || [0, 0, 0], isRoot = b.id === this.rig.root()?.id;
    const hs = this.handSide(b), fingers = hs ? roles(this.rig)[hs].fingers : [];
    const bent = fingers.length ? Math.round(Math.min(100, Math.max(...fingers.map((x) => Math.hypot(...(this.pose[x.id] || [0, 0, 0]).slice(0, 3)))))) : 0;
    const row = (ax, color, hint, min, max, v, attr) => `<label class="mini row rg-ax" title="${hint}"><b style="color:${color}">${ax}</b> <input type="range" min="${min}" max="${max}" step="1" value="${Math.round(v)}" data-ax="${attr}"><input type="number" min="${min}" max="${max}" value="${Math.round(v)}" data-axn="${attr}"></label>`;
    box.innerHTML = `
      <div class="mini muted"><span class="dot" style="background:${b.color}"></span> ${esc(b.name)}</div>
      ${AXES.map(([ax, c, hint], i) => row(ax, c, hint, -180, 180, r[i], i)).join('')}
      ${fingers.length ? `<label class="mini row rg-ax" title="Alle Finger dieser Hand beugen">Faust <input type="range" min="0" max="100" value="${bent}" id="rg-fist"></label>` : ''}
      ${isRoot ? `<div class="mini muted">Ganze Figur verschieben</div>${[['Seite', 3], ['Höhe', 4], ['Vor', 5]].map(([n, i]) => row(n, 'inherit', 'in Voxeln', -100, 100, r[i] || 0, i)).join('')}
      <button class="btn small wide" id="rg-ground" title="Höhe so setzen, dass der tiefste Punkt der Figur auf dem Boden steht">Auf den Boden stellen</button>` : ''}
      <div class="btn-grid three">
        <button class="btn small" id="rg-reset" title="Diesen Knochen gerade stellen">Gerade</button>
        <button class="btn small" id="rg-copy" title="Ganze Pose kopieren">Kopieren</button>
        <button class="btn small" id="rg-paste" ${this.clip ? '' : 'disabled'} title="Pose einfügen">Einfügen</button>
        <button class="btn small" id="rg-mirror" title="Pose links/rechts vertauschen (Knochen mit „links“/„rechts“ im Namen)">Spiegeln</button>
        <button class="btn small" id="rg-reset-all" title="Alle Knochen gerade stellen">Ruhepose</button>
        <button class="btn small" id="rg-unkey" ${f.pose ? '' : 'disabled'} title="Pose von diesem Frame entfernen (Voxel bleiben)">Kein Key</button>
      </div>`;
    const slide = (s, fn) => {
      s.addEventListener('input', () => { if (!this._slide) { this._slide = true; this.mark('Pose'); } fn(+s.value); });
      s.addEventListener('change', () => { this._slide = false; s.blur(); this.afterPoseEdit(); });
    };
    box.querySelectorAll('[data-ax]').forEach((s) => slide(s, (v) => this.setRot(b.id, +s.dataset.ax, v)));
    box.querySelectorAll('[data-axn]').forEach((s) => s.addEventListener('change', () => { this.mark('Pose'); this.setRot(b.id, +s.dataset.axn, +s.value || 0); this.afterPoseEdit(); }));
    const fs = $('#rg-fist', box);
    if (fs) slide(fs, (v) => { const p = this._posing(); fist(this.rig, p, hs, v / 100); if (this.mirrorLive) fist(this.rig, p, hs === 'l' ? 'r' : 'l', v / 100); this._later(); });
    box.querySelectorAll('input').forEach((i) => i.addEventListener('keydown', (e) => e.stopPropagation()));
    const act = (id, label, fn) => $(id, box)?.addEventListener('click', () => { this.mark(label); this.editPose(fn); this.afterPoseEdit(); });
    const clear = (p) => Object.keys(p).forEach((k) => delete p[k]);
    act('#rg-reset', 'Gerade stellen', (p) => { delete p[b.id]; const t = this.mirrorLive && this.rig.twin(b.id); if (t) delete p[t.id]; });
    act('#rg-reset-all', 'Ruhepose', clear);
    act('#rg-mirror', 'Pose spiegeln', (p) => { const src = { ...p }; clear(p); for (const [id, rot] of Object.entries(src)) p[this.rig.twin(+id)?.id ?? id] = mirRot(rot); });
    act('#rg-ground', 'Auf den Boden stellen', (p) => groundPose(this.rig, p));
    $('#rg-copy', box).addEventListener('click', () => { this.clip = JSON.parse(JSON.stringify(this.pose)); this.renderPose(); this.app.toast('Pose kopiert', 'ok', 1000); });
    if (this.clip) act('#rg-paste', 'Pose einfügen', (p) => { clear(p); Object.assign(p, JSON.parse(JSON.stringify(this.clip))); });
    $('#rg-unkey', box).addEventListener('click', () => { this.mark('Keyframe entfernen'); delete f.pose; delete f.tween; this.anim.changed(); this.app.scheduleAutosave(); });
  }

  select(id) {
    this.selected = id;
    this.render();
    this.refreshOverlay();
  }

  // ---------- Posen ----------
  _posing() {
    const f = this.frame;
    if (!f.pose) { f.pose = {}; this.app.timeline?.refresh(); }
    f.tween = false; // bearbeitete Frames werden zu Keyframes
    return f.pose;
  }

  editPose(fn) {
    fn(this._posing());
    this.regen(this.anim.current);
    this.renderPose();
    this.refreshOverlay();
  }

  /** Drehung (oder ab Index 3: Verschiebung) eines Knochens auf einer Achse setzen */
  setRot(id, ax, v) {
    const r = [...(this.pose[id] || [0, 0, 0])];
    while (r.length <= ax) r.push(0);
    r[ax] = Math.max(-180, Math.min(180, v));
    this.setBone(id, r);
  }

  setBone(id, r) {
    const p = this._posing(), t = this.mirrorLive && this.rig.twin(id);
    p[id] = r.map((v) => Math.round(v * 10) / 10 + 0);
    if (t) p[t.id] = mirRot(p[id]);
    if (id === this.selected) {
      const box = $('#rg-pose', this.el);
      p[id].forEach((v, i) => { for (const a of ['ax', 'axn']) { const s = box?.querySelector(`[data-${a}="${i}"]`); if (s && document.activeElement !== s) s.value = Math.round(v); } });
    }
    const fl = $('#rg-frame', this.el); if (fl) fl.textContent = `Frame ${this.anim.current + 1} · ◆ Keyframe`;
    this._later();
  }

  // gebündelt pro Bild neu berechnen
  _later() {
    if (this._raf) return;
    this._raf = requestAnimationFrame(() => { this._raf = 0; this.regen(this.anim.current); this.refreshOverlay(); });
  }

  afterPoseEdit() {
    if (this._raf) { cancelAnimationFrame(this._raf); this._raf = 0; this.regen(this.anim.current); }
    this.refreshOverlay();
    this.app.timeline?.refresh();
    this.app.scheduleAutosave();
    // vorhandene Zwischenframes automatisch nachziehen
    if (this.anim.frames.some((f) => f.tween)) { clearTimeout(this._tw); this._tw = setTimeout(() => this.tween(true), 150); }
  }

  async preset(id) {
    const p = presetsFor(this.rig).find((x) => x.id === id);
    if (!p) return;
    const poses = p.keys(this.rig);
    if (poses.length === 1) { this.mark(p.name); this.editPose((q) => { Object.keys(q).forEach((k) => delete q[k]); Object.assign(q, poses[0]); }); this.afterPoseEdit(); return; }
    if (await this.applyKeys(poses.map((pose) => ({ pose })), { steps: p.steps ?? 3, loop: true, title: p.name, count: poses.length })) this.app.toast(`${p.name.replace(/ \(.*/, '')}: ${this.anim.count} Frames. ▶ in der Zeitleiste spielt ab.`, 'ok', 4000);
  }

  _setVoxels(i, voxels, owner = null) {
    if (i === this.anim.current) {
      const m = this.app.model;
      this._regen = true;
      m.voxels = voxels; m.undoStack = []; m.redoStack = []; m.batch = null; m._all = true;
      m.emit();
      this._regen = false;
      this.owner = owner;
    } else this.anim.frames[i].voxels = voxels;
  }

  /** Voxel eines Frames aus seiner Pose neu berechnen */
  regen(i) {
    const f = this.anim.frames[i];
    if (!f || !f.pose || !this.rig.active) return;
    const { voxels, owner } = this.rig.apply(f.pose);
    this._setVoxels(i, voxels, owner);
  }

  regenAll() {
    this.owner = null;
    this.anim.frames.forEach((f, i) => { if (f.pose) this.regen(i); });
    this.anim.version++;
    this.app.timeline?.refresh(true);
    this.refreshOverlay();
    this.app.scheduleAutosave();
  }

  /** Zwischenframes zwischen Keyframes (neu) erzeugen */
  tween(silent = false) {
    const a = this.anim, n = this.tweenN, fn = ease[this.rig.easing] || ease.smooth;
    const base = a.frames.filter((f) => !f.tween);
    const keys = base.filter((f) => f.pose);
    if (keys.length < 2) { if (!silent) this.app.toast('Du brauchst mindestens zwei Keyframes mit Pose. Leg mit + einen neuen Frame an und dreh dort die Pose.', 'info', 5000); return; }
    const active = this.frame.tween ? null : this.frame;
    const mk = (pa, pb, t) => {
      const pose = Rig.lerpPose(pa, pb, fn(t));
      return { voxels: this.rig.apply(pose).voxels, hold: 1, undo: [], redo: [], pose, tween: true };
    };
    const out = [];
    base.forEach((f) => {
      out.push(f);
      if (!f.pose) return;
      const ki = keys.indexOf(f);
      const next = keys[ki + 1] || (this.tweenLoop ? keys[0] : null);
      if (!next) return;
      for (let j = 1; j <= n; j++) out.push(mk(f.pose, next.pose, j / (n + 1)));
    });
    if (!silent) this.mark('Zwischenframes');
    const was = this._own; this._own = true;
    // aktiver Frame muss in der Liste bleiben
    a.replaceFrames(out, active || keys[0]);
    this._own = was;
    // Ziel-Frames ohne Live-Daten mit aktueller Pose rechnen (Keyframes)
    out.forEach((f, i) => { if (f.pose && !f.tween) this.regen(i); });
    this.app.timeline?.refresh(true);
    this.app.scheduleAutosave();
    if (!silent) this.app.toast(`${out.filter((f) => f.tween).length} Zwischenframes berechnet – ▶ in der Zeitleiste spielt ab`, 'ok');
  }

  // ---------- KI ----------
  setAIStat(t) { this.aiStat = t; const el = $('#rg-ai-stat', this.el); if (el) el.textContent = t; }

  /** Satz → Keyframes über den lokalen KI-Server. Gibt das Ergebnis zurück (auch für den Chat). */
  async aiAnimate(text, { signal, onToken, quiet = false } = {}) {
    text = String(text || '').trim();
    if (!text) return null;
    if (!this.rig.active) {
      if (!this.app.model.voxels.size) { this.app.toast('Erst eine Figur bauen.', 'error'); return null; }
      this.autoRig('auto', 'full');
      if (!this.rig.active) return null;
    }
    const cfg = this.app.assistant?.cfg || loadAIConfig();
    if (!cfg.model) { this.app.assistant?.settings(); return null; }
    const own = !signal;
    const ac = own ? new AbortController() : null;
    if (own) { this.aiBusy = ac; this.render(); }
    this.setAIStat('KI denkt nach …');
    try {
      const r = await requestPoses(cfg, this.rig, text, { signal: signal || ac.signal, onToken: (t) => { this.setAIStat(`KI schreibt … ${t.length} Zeichen`); onToken?.(t); } });
      if (!r.keys.length) { this.setAIStat(r.error ? `Keine Posen erkannt (${r.error}). Ein größeres Modell hilft oft.` : 'Keine Posen erkannt.'); return r; }
      const ok = await this.applyKeys(r.keys, { steps: r.steps, loop: r.loop, label: text, quiet });
      if (!ok) { this.setAIStat('Abgebrochen.'); return { ...r, cancelled: true }; }
      this.setAIStat(`${r.say ? r.say + ' · ' : ''}${r.keys.length} Keyframes${r.unknown.length ? ` · unbekannte Knochen ignoriert: ${r.unknown.join(', ')}` : ''}`);
      return r;
    } catch (e) {
      this.setAIStat(e.name === 'AbortError' || /Abgebrochen/.test(e.message) ? 'Abgebrochen.' : `Fehler: ${e.message} – läuft Ollama?`);
      if (!own) throw e;
      return null;
    } finally {
      if (own) { this.aiBusy = null; this.render(); }
    }
  }

  /** Keyframes (Posen nach Knochen-id) als Frames übernehmen und Zwischenframes rechnen */
  async applyKeys(keys, { steps = 3, loop = true, quiet = false, title = 'KI-Animation' } = {}) {
    const a = this.anim;
    let append = false;
    const used = a.count > 1 || a.frames.some((f) => f.pose && Object.keys(f.pose).length);
    if (used && !quiet) {
      const r = await this.app.modal(`<h2>${esc(title)}</h2><p>Es gibt schon ${a.count} Frame(s). Sollen die ${keys.length} neuen Keyframes sie ersetzen oder hinten angehängt werden?</p>`, ['Abbrechen', 'Anhängen', 'Ersetzen']);
      if (r !== 1 && r !== 2) return false;
      append = r === 1;
    }
    this.mark(title);
    this._own = true;
    const mk = (pose) => ({ voxels: this.rig.apply(pose).voxels, hold: 1, undo: [], redo: [], pose });
    const fresh = keys.map((k) => mk(k.pose));
    let list;
    if (append) {
      a._park?.();
      // alte Zwischenframes bleiben nicht stehen – sie werden gleich neu berechnet
      list = [...a.frames.filter((f) => !f.tween), ...fresh];
    } else list = fresh;
    a.replaceFrames(list, fresh[0]);
    this.tweenN = Math.max(0, Math.min(30, steps | 0));
    this.tweenLoop = !!loop;
    this.tween(true);
    if (!append) a.go(0);
    this._own = false;
    this.app.timeline?.refresh(true);
    this.render();
    this.refreshOverlay();
    this.app.scheduleAutosave();
    return true;
  }

  // ---------- Rig anlegen ----------
  autoRig(kind = 'auto', detail = this.detail) {
    const m = this.app.model;
    if (!m.voxels.size) return this.app.toast('Das Modell ist leer – baue zuerst eine Figur.', 'error');
    this.mark('Skelett erstellen');
    const res = this.rig.autoRig(m.voxels, kind, detail);
    if (!res.ok) { this.hist.pop(); return this.app.toast(res.msg, 'error'); }
    this._created(res);
  }

  _created(res) {
    this.selected = res.root;
    this.mode = res.kind === 'single' ? 'joint' : 'pose';
    this.placing = res.kind === 'single';
    if (this.placing) this.canvas.style.cursor = 'crosshair';
    if (res.kind === 'single') this.app.toast('Klicke nacheinander auf die Gelenke: zuerst Hals, Schultern und Hüfte, dann Ellbogen, Knie, Hände …', 'info', 6000);
    else {
      const extra = res.fingers ? `, ${res.fingers} Finger je Hand` : res.mitten ? ', Finger als ein Teil (Hand hat keine einzelnen Finger)' : '';
      this.app.toast(`${res.kind === 'animal' ? 'Tier' : 'Figur'} erkannt: ${res.bones} Knochen${extra}.`, 'ok', 4500);
    }
    this.render();
    this.refreshOverlay();
    this.app.scheduleAutosave();
  }

  /** Skelett neu berechnen, vorhandene Posen über die Namen mitnehmen */
  async rerig() {
    const posed = this.anim.frames.some((f) => f.pose && Object.keys(f.pose).length);
    if (!(await this.app.confirm(`Skelett neu erstellen? Eigene Gelenke und Zuordnungen werden ersetzt${posed ? ', vorhandene Posen werden auf das neue Skelett übertragen' : ''}. Strg+Z macht es rückgängig.`, 'Neu erstellen'))) return;
    this.mark('Skelett neu erstellen');
    const old = new Map(this.rig.bones.map((b) => [b.id, b.name])), oldRoot = this.rig.root()?.id, rest = this.rig.rest;
    const res = this.rig.autoRig(rest, this.kind, this.detail);
    const by = new Map(this.rig.bones.map((b) => [b.name.toLowerCase(), b.id]));
    const ALIAS = [[/^arm /i, 'oberarm '], [/^oberarm /i, 'arm '], [/^bein /i, 'oberschenkel '], [/^oberschenkel /i, 'bein ']];
    const find = (id) => {
      if (id === oldRoot) return this.rig.root().id;
      const n = (old.get(id) || '').toLowerCase();
      if (by.has(n)) return by.get(n);
      for (const [re, to] of ALIAS) if (re.test(n) && by.has(n.replace(re, to))) return by.get(n.replace(re, to));
      return null;
    };
    for (const f of this.anim.frames) {
      if (!f.pose) continue;
      const p = {};
      for (const [id, rot] of Object.entries(f.pose)) { const n = find(+id); if (n != null) p[n] = rot; }
      f.pose = p;
    }
    this.regenAll();
    this._created(res);
  }

  addBone() {
    const r = this.rig, parent = r.bone(this.selected);
    this.mark('Leerer Knochen', true);
    const p = parent ? parent.pivot : [0, 0, 0];
    const id = r.addBone(r.uniqueName('Knochen'), [p[0], p[1] + 1, p[2]], parent ? parent.id : null);
    r.refreshTails();
    this.selected = id;
    this.mode = 'assign'; this.placing = false;
    this.render();
    this.refreshOverlay();
    this.app.toast('Neuer Knochen: jetzt über die passenden Voxel ziehen. Das Gelenk verschiebst du danach unter „Gelenke“.', 'info', 4500);
  }

  deleteBone(id) {
    const r = this.rig, b = r.bone(id), t = this.mirrorEdit ? r.twin(id) : null;
    if (!b) return;
    if (r.bones.length - (t ? 2 : 1) < 1) return this.app.toast('Mindestens ein Knochen wird gebraucht', 'error');
    this.mark('Knochen löschen', true);
    const heir = b.parent;
    r.removeBone(id);
    if (t) r.removeBone(t.id);
    this.selected = r.bone(heir) ? heir : null;
    this.render();
    this.regenAll();
  }

  async takeRest() {
    const f = this.frame, posed = f.pose && Object.values(f.pose).some((r) => r.some((v) => Math.abs(v) > 0.01));
    if (posed && !(await this.app.confirm('Der aktuelle Frame ist gedreht. Seine Form wird zur neuen Ruhepose – alle Posen beziehen sich danach darauf. Fortfahren?', 'Übernehmen'))) return;
    this.mark('Ruhepose übernehmen');
    this.rig.setRest(this.app.model.voxels);
    if (f.pose) f.pose = {};
    this.regenAll();
    this.app.toast('Ruhepose übernommen', 'ok');
  }

  async clearRig() {
    if (!(await this.app.confirm('Rig entfernen? Die Frames bleiben als Voxel erhalten, Posen und Knochen gehen verloren.', 'Entfernen'))) return;
    this.mark('Rig entfernen');
    this.anim.frames.forEach((f) => { delete f.pose; delete f.tween; });
    this.rig.clear();
    this.rig.changed('clear');
    this.anim.changed();
    this.app.scheduleAutosave();
  }

  // ---------- Zuordnung Ansicht <-> Ruhepose ----------
  ownerMap() {
    if (this.owner) return this.owner;
    const f = this.frame;
    if (f.pose && this.rig.active) this.owner = this.rig.apply(f.pose).owner;
    else { this.owner = new Map(); for (const k of this.app.model.voxels.keys()) if (this.rig.assign.has(k)) this.owner.set(k, k); }
    return this.owner;
  }

  boneAt(voxel) {
    const src = this.ownerMap().get(key(...voxel));
    return src === undefined ? null : { src, bone: this.rig.assign.get(src) };
  }

  // ---------- Maus ----------
  get canvas() { return this.app.viewport.renderer.domElement; }

  /** Weltpunkt -> Mausposition; null, wenn er hinter der Kamera liegt */
  _px(v) {
    const q = v.clone().project(this.app.viewport.camera), r = this.canvas.getBoundingClientRect();
    return q.z > 1 ? null : { x: r.left + ((q.x + 1) / 2) * r.width, y: r.top + ((1 - q.y) / 2) * r.height, z: q.z };
  }

  _ray(e) {
    const r = this.canvas.getBoundingClientRect(), rc = new THREE.Raycaster();
    rc.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), this.app.viewport.camera);
    return rc.ray;
  }

  /** Richtung vom Punkt zur Kamera */
  _toCam(p) {
    const c = this.app.viewport.camera;
    return c.isOrthographicCamera ? c.getWorldDirection(new THREE.Vector3()).negate() : c.position.clone().sub(p).normalize();
  }

  pickJoint(e, max) {
    let best = null, bd = max;
    for (const j of this._joints || []) {
      const q = this._px(j.p); if (!q) continue;
      const d = Math.hypot(q.x - e.clientX, q.y - e.clientY) - (j.id === this.selected ? 1 : 0);
      if (d < bd) { bd = d; best = j; }
    }
    return best;
  }

  pickRing(e) {
    if (!this.gizmo.visible) return null;
    let best = null, bd = 7;
    this.rings.forEach((ring, ax) => {
      ring.updateWorldMatrix(true, false);
      let prev = null;
      for (let i = 0; i <= 60; i++) {
        const a = (i / 60) * Math.PI * 2, q = this._px(new THREE.Vector3(Math.cos(a), Math.sin(a), 0).applyMatrix4(ring.matrixWorld));
        if (q && prev) {
          const dx = q.x - prev.x, dy = q.y - prev.y, l = dx * dx + dy * dy || 1, t = Math.max(0, Math.min(1, ((e.clientX - prev.x) * dx + (e.clientY - prev.y) * dy) / l));
          const d = Math.hypot(prev.x + dx * t - e.clientX, prev.y + dy * t - e.clientY) + (prev.z - this._gz) * 40; // vordere Hälfte bevorzugen
          if (d < bd && Math.hypot(prev.x + dx * t - e.clientX, prev.y + dy * t - e.clientY) < 7) { bd = d; best = ax; this._ringBack = prev.z > this._gz; }
        }
        prev = q;
      }
    });
    return best;
  }

  /** Posieren: Drehring oder Gelenk unter der Maus. Genau auf einem anderen Gelenk gewinnt das Gelenk */
  _pickPose(e) {
    const near = this.pickJoint(e, 6);
    if (near && near.id !== this.selected) return { ax: null, j: near };
    const ax = this.pickRing(e);
    return { ax, j: ax === null ? this.pickJoint(e, 9) : null };
  }

  onDown(hit, e) {
    if (!this.rig.active) return;
    const at = hit?.voxel ? this.boneAt(hit.voxel) : null;
    if (this.mode === 'pose') {
      const { ax, j } = this._pickPose(e);
      if (ax !== null) return this._startRing(ax, e);
      const id = j ? j.id : at?.bone;
      if (id === undefined) return;
      if (id !== this.selected) this.select(id);
      this.drag = { type: 'swing', id, sx: e.clientX, sy: e.clientY, moved: false };
      return;
    }
    if (this.mode === 'joint') {
      if (this.placing) { if (at) this.insertJoint(hit, at); return; }
      const j = this.pickJoint(e, 13);
      if (j) {
        if (j.id !== this.selected) this.select(j.id);
        this.drag = { type: 'joint', id: j.id, sx: e.clientX, sy: e.clientY, p: j.p.clone(), moved: false };
      } else if (at) this.select(at.bone);
      return;
    }
    if (!at) return;
    if (e.altKey) return this.select(at.bone);
    if (!this.rig.bone(this.selected)) return;
    this.mark('Zuweisen', true);
    this.drag = { type: 'assign', n: 0 };
    this.assignAt(hit, at, e);
  }

  onMove(e) {
    const vp = this.app.viewport, d = this.drag;
    if (d && d.type !== 'assign') {
      vp.updateCursor(null, 'paint');
      if (d.type !== 'ring' && !d.moved && Math.hypot(e.clientX - d.sx, e.clientY - d.sy) < 5) return;
      if (d.type === 'ring') this._moveRing(e); else if (d.type === 'swing') this._moveSwing(e); else this._moveJoint(e);
      return;
    }
    const hit = vp.pick(e), at = hit?.voxel ? this.boneAt(hit.voxel) : null;
    if (this.rig.active && !d) {
      const { ax: ring, j } = this.mode === 'pose' ? this._pickPose(e) : { ax: null, j: this.placing || this.mode === 'assign' ? null : this.pickJoint(e, 13) };
      this.rings.forEach((r, i) => r.material.color.set(i === ring ? '#ffffff' : AXES[i][1]));
      this.canvas.style.cursor = this.placing ? 'crosshair' : ring !== null ? 'grab' : j ? (this.mode === 'joint' ? 'move' : 'pointer') : '';
      if (j) this.app.status(this.rig.bone(j.id)?.name || '');
    }
    const brush = this.mode === 'assign' && !this.connected && at;
    this.ball.visible = !!brush && this.brushR > 1;
    if (brush) { this.ball.position.set(hit.voxel[0] + 0.5, hit.voxel[1] + 0.5, hit.voxel[2] + 0.5); this.ball.scale.setScalar(this.brushR - 0.4); }
    vp.updateCursor(at && this.mode !== 'pose' ? hit : null, 'paint');
    if (!hit?.voxel) return;
    const b = at && this.rig.bone(at.bone);
    this.app.setCoords(hit.voxel, this.app.model.get(...hit.voxel), b ? `Knochen: ${b.name}` : '');
    if (d && at) this.assignAt(hit, at, e);
  }

  onUp() {
    const d = this.drag;
    if (!d) return;
    this.drag = null;
    if (d.type === 'assign') {
      if (!d.n) { this.hist.pop(); this._syncUndo(); return; }
      this.rig.refreshTails();
      this.rig.touch();
      this.regenAll();
      this.rig.changed('assign');
      return;
    }
    if (d.type === 'joint') {
      const b = this.rig.bone(d.id);
      if (d.moved && d.to) {
        b.pivot = d.from; if (d.twin) d.twin.pivot = d.twinFrom;
        if (d.to.some((v, i) => v !== d.from[i])) {
          this.mark('Gelenk verschieben', true);
          const to = d.to, t = d.twin, tTo = t && d.twinTo;
          this.rig.movePivot(d.id, to);
          if (t) this.rig.movePivot(t.id, tTo);
          this.regenAll();
          this.app.status(`Gelenk „${b.name}“ verschoben`);
          return;
        }
      }
      this.refreshOverlay();
      return;
    }
    if (d.type === 'swing' && !d.moved) return;
    if (d.type === 'ring' && !d.moved) { this.hist.pop(); this._syncUndo(); this.refreshOverlay(); return; }
    this.afterPoseEdit();
    this.renderPose();
    this.app.status('');
  }

  /** Ganze Maus-Umdrehungen mitzählen und in Schritte rasten */
  _turn(d, a, e) {
    if (d.prev !== undefined) { let x = a - d.prev; x = Math.atan2(Math.sin(x), Math.cos(x)); d.sum += x; } else d.sum = 0;
    d.prev = a;
    const deg = (d.sum * 180) / Math.PI;
    return e.shiftKey ? Math.round(deg / 15) * 15 : Math.round(deg);
  }

  _startRing(ax, e) {
    this.mark('Drehen');
    const id = this.selected, A = new THREE.Vector3(0, 0, 1).transformDirection(this.rings[ax].matrixWorld), P = this.gizmo.position.clone();
    const d = { type: 'ring', id, ax, A, P, start: [...(this.pose[id] || [0, 0, 0])], flat: Math.abs(A.dot(this._toCam(P))) < 0.18 };
    if (d.flat) { // Ring von der Seite: entlang des sichtbaren Strichs ziehen
      const side = new THREE.Vector3().crossVectors(A, this._toCam(P)).normalize().multiplyScalar(this._ringBack ? -1 : 1), px = this._unit(P), a = this._px(P), b = this._px(P.clone().addScaledVector(side, px * 40));
      d.dir = [(b.x - a.x) / 40, (b.y - a.y) / 40]; d.from = [e.clientX, e.clientY];
    } else {
      const u = new THREE.Vector3(1, 0, 0).transformDirection(this.rings[ax].matrixWorld), v = new THREE.Vector3().crossVectors(A, u);
      d.angle = (ev) => { const q = this._ray(ev).intersectPlane(new THREE.Plane().setFromNormalAndCoplanarPoint(A, P), new THREE.Vector3()); if (!q) return null; q.sub(P); return Math.atan2(q.dot(v), q.dot(u)); };
      this._turn(d, d.angle(e) ?? 0, e);
    }
    this.drag = d;
    this.canvas.style.cursor = 'grabbing';
  }

  _moveRing(e) {
    const d = this.drag;
    let deg;
    if (d.flat) { deg = (((e.clientX - d.from[0]) * d.dir[0] + (e.clientY - d.from[1]) * d.dir[1]) / RING_PX) * (180 / Math.PI); deg = e.shiftKey ? Math.round(deg / 15) * 15 : Math.round(deg); } else {
      const a = d.angle(e); if (a === null) return;
      deg = this._turn(d, a, e);
    }
    if (!deg && !d.moved) return;
    d.moved = true;
    const r = [...d.start]; r[d.ax] = wrapDeg(e.shiftKey ? Math.round((d.start[d.ax] + deg) / 15) * 15 : d.start[d.ax] + deg);
    this.setBone(d.id, r);
    this.app.status(`${this.rig.bone(d.id).name} · ${AXES[d.ax][0]} ${Math.round(r[d.ax])}°`);
  }

  /** Körperteil anfassen: es dreht sich um sein Gelenk und folgt der Maus (in der Bildebene) */
  _moveSwing(e) {
    const d = this.drag;
    if (!d.moved) {
      d.moved = true;
      this.mark('Drehen');
      const mats = this.rig.matrices(this.pose), rot = (m) => (m ? new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().extractRotation(m)) : new THREE.Quaternion());
      const P = this.rig.posedPivot(d.id, mats);
      d.c = this._px(P) || { x: d.sx, y: d.sy + 40 };
      d.axis = this._toCam(P);
      d.W = rot(mats.get(d.id)); d.parInv = rot(mats.get(this.rig.bone(d.id).parent)).invert();
      // direkt am Gelenk angefasst: etwas Abstand annehmen, sonst springt der Winkel
      if (Math.hypot(d.sx - d.c.x, d.sy - d.c.y) < 10) d.c = { x: d.sx - (e.clientX - d.sx), y: d.sy - (e.clientY - d.sy) - 30 };
      d.ang = (x, y) => Math.atan2(d.c.y - y, x - d.c.x);
      this._turn(d, d.ang(d.sx, d.sy), e);
      this.canvas.style.cursor = 'grabbing';
    }
    const deg = this._turn(d, d.ang(e.clientX, e.clientY), e);
    const q = d.parInv.clone().multiply(new THREE.Quaternion().setFromAxisAngle(d.axis, (deg * Math.PI) / 180)).multiply(d.W);
    const cur = this.pose[d.id] || [0, 0, 0];
    this.setBone(d.id, [...toDegrees(q, cur), ...cur.slice(3)]);
    this.app.status(`${this.rig.bone(d.id).name} · ${deg}°`);
  }

  _moveJoint(e) {
    const d = this.drag, b = this.rig.bone(d.id);
    if (!d.moved) {
      d.moved = true;
      d.from = [...b.pivot];
      // Ebene: die der drei Hauptebenen, auf die man am ehesten draufschaut – so wandert das Gelenk nicht unbemerkt in die Tiefe
      const c = this._toCam(d.p), m = Math.max(Math.abs(c.x), Math.abs(c.y), Math.abs(c.z)), n = new THREE.Vector3();
      if (Math.abs(c.z) === m) n.z = 1; else if (Math.abs(c.x) === m) n.x = 1; else n.y = 1;
      d.plane = new THREE.Plane().setFromNormalAndCoplanarPoint(n, d.p);
      d.off = d.p.clone().sub(this._ray({ clientX: d.sx, clientY: d.sy }).intersectPlane(d.plane, new THREE.Vector3()) || d.p);
      const par = b.parent != null ? this.rig.matrices(this.pose).get(b.parent) : null;
      d.inv = par ? par.clone().invert() : new THREE.Matrix4();
      d.cx = this.rig.centerX();
      d.twin = this.mirrorEdit ? this.rig.twin(d.id) : null;
      if (d.twin) d.twinFrom = [...d.twin.pivot];
    }
    const q = this._ray(e).intersectPlane(d.plane, new THREE.Vector3());
    if (!q) return;
    const t = this.pose[d.id] || [];
    q.add(d.off).applyMatrix4(d.inv).sub(new THREE.Vector3(t[3] || 0, t[4] || 0, t[5] || 0));
    // nur die Richtungen ändern, in die wirklich gezogen wurde (Tiefe bleibt), auf halbe Voxel gerundet
    d.to = q.toArray().map((v, i) => (Math.abs(v - d.from[i]) < 0.25 ? d.from[i] : Math.round(v * 2) / 2));
    b.pivot = d.to;
    if (d.twin) { d.twinTo = [2 * d.cx - d.to[0], d.to[1], d.to[2]]; d.twin.pivot = d.twinTo; }
    this.refreshOverlay();
    this.app.status(`Gelenk „${b.name}“ · ${d.to.join(' / ')}`);
  }

  insertJoint(hit, at) {
    const r = this.rig, b = r.bone(at.bone), cx = r.centerX(), p = unkey(at.src);
    const M = r.matrices(this.pose).get(at.bone), n = new THREE.Vector3(...hit.normal).transformDirection(M.clone().invert()).toArray();
    const twin = this.mirrorEdit ? r.twin(b.id) : null, off = Math.abs(p[0] + 0.5 - cx) > 2;
    const both = this.mirrorEdit && !twin && off && !/links|rechts/i.test(b.name);
    this.mark('Gelenk einfügen', true);
    r._quiet = true;
    let a, c = null;
    try {
      a = r.splitAt(b.id, at.src, { normal: n, half: both ? cx : null });
      if (a.ok && (twin || both)) c = r.splitAt(twin ? twin.id : b.id, key(2 * cx - 1 - p[0], p[1], p[2]), { normal: [-n[0], n[1], n[2]], half: both ? cx : null });
    } finally { r._quiet = false; }
    if (!a.ok) { this.hist.pop(); this._syncUndo(); this.app.toast(a.msg, 'error', 3500); return; }
    this.selected = a.id;
    r.changed('bones');
    this.regenAll();
    this.app.status(`Neues Gelenk: ${r.bone(a.id).name}${c?.ok ? ` und ${r.bone(c.id).name}` : ''}`);
  }

  // ---------- Zuweisen ----------
  assignAt(hit, at, e) {
    const r = this.rig, target = this.selected, own = this.ownerMap(), src = [];
    if (this.connected) {
      // alle verbundenen Voxel (Ruhepose), die bisher zum selben Knochen gehörten
      if (at.bone === target) return;
      const from = at.bone, st = [at.src], seen = new Set(st);
      while (st.length) {
        const k = st.pop(); src.push(k);
        const [x, y, z] = unkey(k);
        for (const [dx, dy, dz] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]) { const n = key(x + dx, y + dy, z + dz); if (!seen.has(n) && r.assign.get(n) === from) { seen.add(n); st.push(n); } }
      }
    } else if (this.through) {
      const ray = this._ray(e), c = new THREE.Vector3(hit.voxel[0] + 0.5, hit.voxel[1] + 0.5, hit.voxel[2] + 0.5), dir = ray.direction, q = new THREE.Vector3(), R = Math.max(0.6, this.brushR - 0.4);
      for (const [k, s] of own) { const [x, y, z] = unkey(k); q.set(x + 0.5, y + 0.5, z + 0.5).sub(c); if (q.lengthSq() - q.dot(dir) ** 2 <= R * R) src.push(s); }
    } else {
      const R = this.brushR - 1, [x, y, z] = hit.voxel, q = (R + 0.4) ** 2;
      for (let dx = -R; dx <= R; dx++) for (let dy = -R; dy <= R; dy++) for (let dz = -R; dz <= R; dz++) { if (dx * dx + dy * dy + dz * dz > q) continue; const s = own.get(key(x + dx, y + dy, z + dz)); if (s !== undefined) src.push(s); }
    }
    let n = 0;
    const set = (k, id) => { if (r.assign.has(k) && r.assign.get(k) !== id) { r.assign.set(k, id); n++; } };
    const tb = r.bone(target), twin = r.twin(target), other = !this.mirrorEdit ? null : twin ? twin.id : /links|rechts/i.test(tb.name) ? null : target, cx = r.centerX();
    for (const k of src) {
      set(k, target);
      if (other !== null) { const [x, y, z] = unkey(k), mx = 2 * cx - 1 - x; if (mx !== x || other === target) set(key(mx, y, z), other); }
    }
    if (!n) return;
    this.drag.n += n;
    r.touch();
    if (!this.frame.pose) this.owner = null;
    this.app.status(`${this.drag.n} Voxel → ${tb.name}`);
    if (!this._tint) this._tint = setTimeout(() => { this._tint = 0; this.refreshOverlay(); }, 40);
  }

  // ---------- 3D-Ansicht ----------
  _buildScene() {
    this.group = new THREE.Group(); this.group.visible = false;
    this.tint = new THREE.Group(); this.skel = new THREE.Group(); this.gizmo = new THREE.Group();
    this.gizmo.visible = false;
    this.rings = AXES.map(([, color]) => {
      const m = new THREE.Mesh(new THREE.TorusGeometry(1, 0.022, 8, 72), new THREE.MeshBasicMaterial({ color, depthTest: false, transparent: true, opacity: 0.95 }));
      m.renderOrder = 30; m.raycast = () => {};
      this.gizmo.add(m);
      return m;
    });
    this.ball = new THREE.Mesh(new THREE.SphereGeometry(1, 20, 14), new THREE.MeshBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.18, depthWrite: false }));
    this.ball.visible = false; this.ball.raycast = () => {};
    const c = document.createElement('canvas'); c.width = c.height = 64;
    const g = c.getContext('2d');
    g.fillStyle = '#101218'; g.beginPath(); g.arc(32, 32, 31, 0, 7); g.fill();
    g.fillStyle = '#ffffff'; g.beginPath(); g.arc(32, 32, 23, 0, 7); g.fill();
    this.dotTex = new THREE.CanvasTexture(c);
    this.group.add(this.tint, this.skel, this.gizmo, this.ball);
    this.app.viewport.scene.add(this.group);
  }

  /** Welt-Einheiten pro Bildschirmpunkt an dieser Stelle */
  _unit(p) {
    const c = this.app.viewport.camera, h = this.canvas.clientHeight || 1;
    return c.isOrthographicCamera ? (c.top - c.bottom) / c.zoom / h : (2 * c.position.distanceTo(p) * Math.tan((c.fov * Math.PI) / 360)) / h;
  }

  /** vor jedem Bild: Drehringe bleiben auf dem Schirm gleich groß */
  onFrame() {
    if (!this.group.visible || !this.gizmo.visible) return;
    this.gizmo.scale.setScalar(this._unit(this.gizmo.position) * RING_PX);
  }

  refreshOverlay() {
    const wipe = (g) => { for (const c of [...g.children]) { c.geometry?.dispose(); c.material?.dispose(); } g.clear(); };
    wipe(this.skel);
    this.gizmo.visible = false;
    if (!this.visible || !this.rig.active) { wipe(this.tint); this._joints = []; return; }
    const r = this.rig, live = this.live;
    // Farben der Körperteile: beim Posieren nur das gewählte Teil, sonst alle
    this.tint.visible = !live;
    if (!live) {
      wipe(this.tint);
      const owner = this.ownerMap(), sel = new Map(), all = new Map(), idx = new Map(r.bones.map((b, i) => [b.id, i]));
      const rgb = r.bones.map((b) => { const c = new THREE.Color(b.color); return [c.r * 255, c.g * 255, c.b * 255]; });
      for (const [cell, src] of owner) { const b = r.assign.get(src); if (b === this.selected) sel.set(cell, 0); if (this.mode !== 'pose' && idx.has(b)) all.set(cell, idx.get(b)); }
      const add = (geo, opts, order) => { const m = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -2, ...opts })); m.raycast = () => {}; m.renderOrder = order; this.tint.add(m); };
      if (all.size) { const geo = buildGeometry(all, { ao: false, faceColor: (m) => rgb[m] }); geo.clearGroups(); add(geo, { vertexColors: true, opacity: 0.55 }, 6); }
      if (sel.size) { const geo = buildGeometry(sel, { ao: false }); geo.clearGroups(); add(geo, { color: this.mode === 'pose' ? r.bone(this.selected).color : '#ffffff', opacity: this.mode === 'pose' ? 0.38 : 0.3 }, 7); }
    }
    this._drawSkeleton();
  }

  _drawSkeleton() {
    const r = this.rig, mats = r.matrices(this.pose), joints = [], pos = [], col = [], lines = [];
    for (const b of r.bones) joints.push({ id: b.id, p: r.posedPivot(b.id, mats), color: b.color, small: /finger|daumen|zehen/i.test(b.name) });
    this._joints = joints;
    const at = new Map(joints.map((j) => [j.id, j]));
    // Knochen als schlanke Doppelspitzen vom Gelenk zum nächsten
    const v = new THREE.Vector3(), side = new THREE.Vector3(), up = new THREE.Vector3(), c = new THREE.Color(), shade = [1, 0.78, 0.6, 0.85];
    const bone = (a, e, color) => {
      const d = e.clone().sub(a), L = d.length();
      if (L < 0.2) return;
      d.normalize(); side.crossVectors(d, Math.abs(d.y) < 0.9 ? v.set(0, 1, 0) : v.set(1, 0, 0)).normalize(); up.crossVectors(d, side);
      const w = Math.max(0.12, Math.min(1.3, L * 0.07)), m = a.clone().addScaledVector(d, Math.min(L * 0.18, 2)), ring = [0, 1, 2, 3].map((i) => m.clone().addScaledVector(side, w * Math.cos((i * Math.PI) / 2)).addScaledVector(up, w * Math.sin((i * Math.PI) / 2)));
      for (let i = 0; i < 4; i++) for (const tip of [a, e]) {
        c.set(color).multiplyScalar(shade[i]);
        for (const q of [tip, ring[i], ring[(i + 1) % 4]]) { pos.push(q.x, q.y, q.z); col.push(c.r, c.g, c.b); }
      }
    };
    for (const b of r.bones) {
      const a = at.get(b.id).p, sel = b.id === this.selected, kids = r.children(b.id);
      if (!kids.length) { if (b.tail) bone(a, new THREE.Vector3(...b.tail).applyMatrix4(mats.get(b.id)), sel ? '#ffffff' : b.color); continue; }
      // Rumpf: nur eine Hauptrichtung als Knochen, zu Armen und Beinen eine dünne Linie
      const main = kids.filter((k) => !/daumen/i.test(k.name)).length === 1 ? kids : kids.filter((k) => !/links|rechts/i.test(k.name));
      for (const k of kids) { const e = at.get(k.id).p; if (main.includes(k)) bone(a, e, sel ? '#ffffff' : b.color); else lines.push(a, e); }
    }
    const show = (o, order) => { o.renderOrder = order; o.raycast = () => {}; o.frustumCulled = false; this.skel.add(o); };
    if (lines.length) show(new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(lines), new THREE.LineBasicMaterial({ color: '#ffffff', depthTest: false, transparent: true, opacity: 0.55 })), 18);
    if (pos.length) {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
      show(new THREE.Mesh(g, new THREE.MeshBasicMaterial({ vertexColors: true, depthTest: false, transparent: true, opacity: this.mode === 'pose' ? 0.6 : 0.85, side: THREE.DoubleSide })), 19);
    }
    const dots = (list, size) => {
      if (!list.length) return;
      const g = new THREE.BufferGeometry().setFromPoints(list.map((j) => j.p));
      g.setAttribute('color', new THREE.Float32BufferAttribute(list.flatMap((j) => (j.id === this.selected ? [1, 1, 1] : new THREE.Color(j.color).toArray())), 3));
      show(new THREE.Points(g, new THREE.PointsMaterial({ map: this.dotTex, vertexColors: true, size, sizeAttenuation: false, depthTest: false, transparent: true, alphaTest: 0.3 })), 20);
    };
    const big = this.mode === 'joint' ? 3 : 0;
    dots(joints.filter((j) => j.small && j.id !== this.selected), 7 + big);
    dots(joints.filter((j) => !j.small && j.id !== this.selected), 10 + big);
    dots(joints.filter((j) => j.id === this.selected), 15 + big);
    // Drehringe: jeder Ring dreht genau einen Regler (Reihenfolge Y, X, Z)
    const b = r.bone(this.selected);
    if (this.mode === 'pose' && b && this.drag?.type !== 'swing') {
      const rot = this.pose[b.id] || [0, 0, 0], par = mats.get(b.parent), D = Math.PI / 180;
      const Q = par ? new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().extractRotation(par)) : new THREE.Quaternion();
      const qy = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), rot[1] * D), qx = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), rot[0] * D);
      const axes = [new THREE.Vector3(1, 0, 0).applyQuaternion(qy), new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 0, 1).applyQuaternion(qx).applyQuaternion(qy)];
      this.rings.forEach((ring, i) => { ring.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), axes[i].applyQuaternion(Q)); ring.visible = this.drag?.type !== 'ring' || this.drag.ax === i; });
      this.gizmo.position.copy(at.get(b.id).p);
      this.gizmo.visible = true;
      this._gz = this._px(this.gizmo.position)?.z ?? 0;
      this.onFrame();
    }
  }
}
