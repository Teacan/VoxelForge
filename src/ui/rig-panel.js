// Rig-Werkzeug: Knochen anlegen/zuweisen, Drehpunkte, Posen je Frame, Zwischenframes
import * as THREE from 'three';
import { Rig, ease } from '../core/rig.js';
import { buildGeometry } from '../core/mesher.js';
import { key } from '../core/model.js';
import { icon } from './icons.js';
import { requestPoses } from '../core/ai-pose.js';
import { loadAIConfig } from '../core/ai.js';

const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const unk = (k) => { const z = (k % 1024) - 512, r = Math.floor(k / 1024); return [Math.floor(r / 1024) - 512, (r % 1024) - 512, z]; };

export class RigPanel {
  constructor(app, el) {
    this.app = app;
    this.rig = app.rig;
    this.anim = app.anim;
    this.el = el;
    this.mode = 'select'; // select | assign | pivot
    this.connected = true;
    this.selected = null;
    this.tweenN = 3;
    this.tweenLoop = false;
    this.clip = null;
    this.group = new THREE.Group();
    this.group.visible = false;
    app.viewport.scene.add(this.group);
    this.render();
    this.rig.addEventListener('change', () => { this.owner = null; this.render(); this.refreshOverlay(); });
    this.anim.addEventListener('change', () => { this.owner = null; this.renderPose(); this.refreshOverlay(); });
    app.model.addEventListener('change', () => {
      if (!this._regen) this.owner = null;
      if (this.visible) { clearTimeout(this._ot); this._ot = setTimeout(() => this.refreshOverlay(), 60); }
    });
  }

  get visible() { return this.app.state.tool === 'rig'; }
  get frame() { return this.anim.frames[this.anim.current]; }
  get pose() { return this.frame.pose || {}; }

  onTool(id) {
    this.group.visible = id === 'rig';
    if (id === 'rig') { this.render(); this.refreshOverlay(); }
  }

  // ---------- Panel ----------
  render() {
    const r = this.rig;
    if (!r.active) {
      this.el.innerHTML = `
        <div class="panel-head">Rig <span class="muted">Knochen für Animation</span></div>
        <p class="mini muted">Baue zuerst die Figur (Blick nach vorne = +Z). Auto-Rig zerlegt sie in Körperteile mit Gelenken – danach kannst du Posen drehen und daraus Frames erzeugen.</p>
        <label class="mini row">Figur <select id="rg-kind"><option value="auto">Automatisch erkennen</option><option value="human">Mensch / Zweibeiner</option><option value="animal">Tier / Vierbeiner</option><option value="single">Ein Knochen (selbst aufteilen)</option></select></label>
        <button class="btn accent wide" id="rg-auto">${icon('bone')} Auto-Rig erstellen</button>`;
      $('#rg-auto', this.el).addEventListener('click', () => this.autoRig($('#rg-kind', this.el).value));
      return;
    }
    if (!r.bone(this.selected)) this.selected = r.root()?.id ?? null;
    const b = r.bone(this.selected);
    const depth = (x) => { let d = 0, p = x; while (p.parent != null && d < 20) { p = r.bone(p.parent); if (!p) break; d++; } return d; };
    const counts = new Map();
    for (const id of r.assign.values()) counts.set(id, (counts.get(id) || 0) + 1);
    this.el.innerHTML = `
      <div class="panel-head">Rig <span class="muted">${r.bones.length} Knochen</span></div>
      <div class="seg" id="rg-mode">
        <button data-v="select" class="${this.mode === 'select' ? 'active' : ''}" title="Klick auf die Figur wählt den Knochen">Auswählen</button>
        <button data-v="assign" class="${this.mode === 'assign' ? 'active' : ''}" title="Voxel dem gewählten Knochen zuordnen">Zuweisen</button>
        <button data-v="pivot" class="${this.mode === 'pivot' ? 'active' : ''}" title="Klick setzt das Gelenk des gewählten Knochens">Gelenk</button>
      </div>
      ${this.mode === 'assign' ? `<label class="chk"><input type="checkbox" id="rg-conn" ${this.connected ? 'checked' : ''}> Ganze verbundene Gruppe auf einmal</label>` : ''}
      <div class="mini muted" id="rg-hint">${{ select: 'Klicke auf einen Körperteil, um ihn zu wählen.', assign: 'Ziehe über Voxel – sie gehören dann zum gewählten Knochen.', pivot: 'Klicke dorthin, wo sich das Teil drehen soll (z. B. Schulter, Hüfte, Hals).' }[this.mode]}</div>
      <div class="rg-bones">${r.ordered().map((x) => `
        <div class="rg-bone ${x.id === this.selected ? 'active' : ''}" data-id="${x.id}" style="padding-left:${6 + depth(x) * 12}px">
          <span class="dot" style="background:${x.color}"></span><span class="nm">${esc(x.name)}</span><span class="mini muted">${counts.get(x.id) || 0}</span>
        </div>`).join('')}</div>
      <div class="btn-row">
        <button class="btn small" id="rg-add" title="Neuen Knochen als Kind des gewählten anlegen">${icon('plus')} Knochen</button>
        <button class="btn small" id="rg-del" title="Gewählten Knochen löschen (Voxel gehen an den Eltern-Knochen)">${icon('trash')}</button>
      </div>
      ${b ? `<div class="rg-sel">
        <label class="mini row">Name <input type="text" id="rg-name" value="${esc(b.name)}"></label>
        <label class="mini row">Hängt an <select id="rg-parent"><option value="">– (Wurzel)</option>${r.bones.filter((x) => x.id !== b.id && !this.isDescendant(x.id, b.id)).map((x) => `<option value="${x.id}" ${x.id === b.parent ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select></label>
      </div>` : ''}
      <div class="panel-head">Pose <span class="muted" id="rg-frame"></span></div>
      <div id="rg-pose"></div>
      <div class="panel-head">KI-Animation <span class="muted">lokal</span></div>
      <div class="rg-ai">
        <input type="text" id="rg-ai-text" placeholder="z. B. lass ihn winken, laufen, mit dem Schwanz wedeln" value="${esc(this.aiText || '')}">
        <button class="btn small accent" id="rg-ai-go">${this.aiBusy ? 'Stopp' : 'Los'}</button>
      </div>
      <div class="mini muted" id="rg-ai-stat">${esc(this.aiStat || 'Die KI setzt Keyframes, die Zwischenframes rechnet das Programm.')}</div>
      <div class="panel-head">Zwischenframes</div>
      <div class="rg-tween">
        <label class="mini">Je Abstand <input type="number" id="rg-n" min="0" max="30" value="${this.tweenN}"></label>
        <select id="rg-ease">${[['smooth', 'Weich'], ['linear', 'Linear'], ['in', 'Beschleunigen'], ['out', 'Abbremsen']].map(([k, v]) => `<option value="${k}" ${k === r.easing ? 'selected' : ''}>${v}</option>`).join('')}</select>
      </div>
      <label class="chk"><input type="checkbox" id="rg-loop" ${this.tweenLoop ? 'checked' : ''}> Vom letzten zurück zum ersten Keyframe</label>
      <button class="btn accent wide" id="rg-tween" title="Berechnet die Frames zwischen den Keyframes neu">Zwischenframes berechnen</button>
      <div class="mini muted">Ablauf: Pose drehen → neuen Frame (+) → nächste Pose drehen → Zwischenframes berechnen.</div>
      <div class="panel-head">Rig</div>
      <div class="btn-grid">
        <button class="btn small" id="rg-rest" title="Formänderungen am Modell ins Rig übernehmen (aktueller Frame muss in Ruhepose sein)">Ruhepose übernehmen</button>
        <button class="btn small" id="rg-clear">Rig entfernen</button>
      </div>`;
    this.el.querySelectorAll('#rg-mode button').forEach((x) => x.addEventListener('click', () => { this.mode = x.dataset.v; this.render(); }));
    $('#rg-conn', this.el)?.addEventListener('change', (e) => (this.connected = e.target.checked));
    this.el.querySelectorAll('.rg-bone').forEach((x) => {
      x.addEventListener('click', () => this.select(+x.dataset.id));
      x.addEventListener('dblclick', () => $('#rg-name', this.el)?.select());
    });
    $('#rg-add', this.el).addEventListener('click', () => this.addBone());
    $('#rg-del', this.el).addEventListener('click', () => { if (r.removeBone(this.selected)) { this.selected = null; this.regenAll(); } else this.app.toast('Mindestens ein Knochen wird gebraucht', 'error'); });
    $('#rg-name', this.el)?.addEventListener('change', (e) => { b.name = e.target.value || b.name; this.render(); this.app.scheduleAutosave(); });
    $('#rg-parent', this.el)?.addEventListener('change', (e) => { b.parent = e.target.value ? +e.target.value : null; if (!r.bones.some((x) => x.parent == null)) b.parent = null; this.regenAll(); r.changed('bones'); });
    $('#rg-n', this.el).addEventListener('change', (e) => (this.tweenN = Math.max(0, Math.min(30, +e.target.value | 0))));
    $('#rg-ease', this.el).addEventListener('change', (e) => { r.easing = e.target.value; this.app.scheduleAutosave(); });
    $('#rg-loop', this.el).addEventListener('change', (e) => (this.tweenLoop = e.target.checked));
    $('#rg-tween', this.el).addEventListener('click', () => this.tween());
    const aiIn = $('#rg-ai-text', this.el);
    aiIn.addEventListener('input', () => (this.aiText = aiIn.value));
    aiIn.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); this.aiAnimate(aiIn.value); } });
    $('#rg-ai-go', this.el).addEventListener('click', () => (this.aiBusy ? this.aiBusy.abort() : this.aiAnimate(aiIn.value)));
    $('#rg-rest', this.el).addEventListener('click', () => this.takeRest());
    $('#rg-clear', this.el).addEventListener('click', () => this.clearRig());
    this.el.querySelectorAll('input').forEach((i) => i.addEventListener('keydown', (e) => e.stopPropagation()));
    this.renderPose();
  }

  isDescendant(id, of) {
    let b = this.rig.bone(id), n = 0;
    while (b && b.parent != null && n++ < 50) { if (b.parent === of) return true; b = this.rig.bone(b.parent); }
    return false;
  }

  renderPose() {
    const box = $('#rg-pose', this.el);
    if (!box || !this.rig.active) return;
    const a = this.anim, f = this.frame, isKey = a.isKey(a.current);
    $('#rg-frame', this.el).textContent = `Frame ${a.current + 1}${isKey ? ' · ◆ Keyframe' : f.tween ? ' · Zwischenframe' : ''}`;
    const b = this.rig.bone(this.selected);
    if (!b) { box.innerHTML = ''; return; }
    const r = this.pose[b.id] || [0, 0, 0];
    const axes = [['X', 'nicken (vor/zurück)'], ['Y', 'drehen (links/rechts)'], ['Z', 'kippen (seitlich)']];
    box.innerHTML = `
      <div class="mini muted"><span class="dot" style="background:${b.color}"></span> ${esc(b.name)}</div>
      ${axes.map(([ax, hint], i) => `<label class="mini row rg-ax" title="${hint}">${ax} <input type="range" min="-180" max="180" step="1" value="${Math.round(r[i])}" data-ax="${i}"><input type="number" min="-180" max="180" value="${Math.round(r[i])}" data-axn="${i}"></label>`).join('')}
      <div class="btn-grid three">
        <button class="btn small" id="rg-reset" title="Diesen Knochen gerade stellen">Gerade</button>
        <button class="btn small" id="rg-copy" title="Ganze Pose kopieren">Kopieren</button>
        <button class="btn small" id="rg-paste" ${this.clip ? '' : 'disabled'} title="Pose einfügen">Einfügen</button>
        <button class="btn small" id="rg-mirror" title="Pose links/rechts spiegeln (Knochen mit „links“/„rechts“ im Namen tauschen)">Spiegeln</button>
        <button class="btn small" id="rg-reset-all" title="Alle Knochen gerade stellen">Ruhepose</button>
        <button class="btn small" id="rg-unkey" ${f.pose ? '' : 'disabled'} title="Pose von diesem Frame entfernen (Voxel bleiben)">Kein Key</button>
      </div>`;
    box.querySelectorAll('[data-ax]').forEach((s) => {
      s.addEventListener('input', () => this.setRot(b.id, +s.dataset.ax, +s.value, false));
      s.addEventListener('change', () => this.afterPoseEdit());
    });
    box.querySelectorAll('[data-axn]').forEach((s) => s.addEventListener('change', () => { this.setRot(b.id, +s.dataset.axn, +s.value || 0, true); this.afterPoseEdit(); }));
    box.querySelectorAll('input').forEach((i) => i.addEventListener('keydown', (e) => e.stopPropagation()));
    $('#rg-reset', box).addEventListener('click', () => { this.editPose((p) => delete p[b.id]); this.afterPoseEdit(); });
    $('#rg-reset-all', box).addEventListener('click', () => { this.editPose((p) => Object.keys(p).forEach((k) => delete p[k])); this.afterPoseEdit(); });
    $('#rg-copy', box).addEventListener('click', () => { this.clip = JSON.parse(JSON.stringify(this.pose)); this.renderPose(); this.app.toast('Pose kopiert', 'ok', 1000); });
    $('#rg-paste', box).addEventListener('click', () => { if (!this.clip) return; this.editPose((p) => { Object.keys(p).forEach((k) => delete p[k]); Object.assign(p, JSON.parse(JSON.stringify(this.clip))); }); this.afterPoseEdit(); });
    $('#rg-mirror', box).addEventListener('click', () => { this.mirrorPose(); this.afterPoseEdit(); });
    $('#rg-unkey', box).addEventListener('click', () => { delete f.pose; delete f.tween; this.anim.changed(); this.app.scheduleAutosave(); });
  }

  select(id) {
    this.selected = id;
    this.el.querySelectorAll('.rg-bone').forEach((x) => x.classList.toggle('active', +x.dataset.id === id));
    const b = this.rig.bone(id);
    if ($('#rg-name', this.el) && b) this.render();
    else this.renderPose();
    this.refreshOverlay();
  }

  // ---------- Posen ----------
  editPose(fn) {
    const f = this.frame;
    if (!f.pose) f.pose = {};
    f.tween = false; // bearbeitete Frames werden zu Keyframes
    fn(f.pose);
    this.regen(this.anim.current);
    this.renderPose();
  }

  setRot(id, ax, v, rerender) {
    v = Math.max(-180, Math.min(180, v));
    const f = this.frame;
    const wasKey = this.anim.isKey(this.anim.current);
    if (!f.pose) f.pose = {};
    f.tween = false;
    const r = f.pose[id] || [0, 0, 0];
    r[ax] = v;
    f.pose[id] = r;
    // gebündelt pro Bild neu berechnen
    if (!this._raf) this._raf = requestAnimationFrame(() => { this._raf = 0; this.regen(this.anim.current); });
    const box = $('#rg-pose', this.el);
    if (box) {
      const s = box.querySelector(`[data-ax="${ax}"]`), n = box.querySelector(`[data-axn="${ax}"]`);
      if (s) s.value = v; if (n) n.value = v;
    }
    if (rerender) this.renderPose();
    else if (!wasKey) { const fl = $('#rg-frame', this.el); if (fl) fl.textContent = `Frame ${this.anim.current + 1} · ◆ Keyframe`; }
    if (!wasKey) this.app.timeline?.refresh();
  }

  afterPoseEdit() {
    this.app.timeline?.refresh();
    this.app.scheduleAutosave();
    // vorhandene Zwischenframes automatisch nachziehen
    if (this.anim.frames.some((f) => f.tween)) { clearTimeout(this._tw); this._tw = setTimeout(() => this.tween(true), 150); }
  }

  mirrorPose() {
    const r = this.rig, pair = new Map();
    const swap = (n) => n.replace(/links|rechts|left|right/gi, (m) => ({ links: 'rechts', rechts: 'links', left: 'right', right: 'left' }[m.toLowerCase()]));
    for (const b of r.bones) { const o = r.bones.find((x) => x.id !== b.id && x.name.toLowerCase() === swap(b.name).toLowerCase()); pair.set(b.id, o ? o.id : b.id); }
    this.editPose((p) => {
      const src = JSON.parse(JSON.stringify(p));
      Object.keys(p).forEach((k) => delete p[k]);
      for (const [id, rot] of Object.entries(src)) p[pair.get(+id)] = [rot[0], -rot[1], -rot[2]];
    });
  }

  /** Voxel eines Frames aus seiner Pose neu berechnen */
  regen(i) {
    const f = this.anim.frames[i];
    if (!f || !f.pose || !this.rig.active) return;
    const { voxels, owner } = this.rig.apply(f.pose);
    if (i === this.anim.current) {
      const m = this.app.model;
      this._regen = true;
      m.voxels = voxels; m.undoStack = []; m.redoStack = []; m.batch = null; m._all = true;
      m.emit();
      this._regen = false;
      this.owner = owner;
    } else f.voxels = voxels;
  }

  regenAll() {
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
    // aktiver Frame muss in der Liste bleiben
    a.replaceFrames(out, active || keys[0]);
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
      this.autoRig('auto');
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
  async applyKeys(keys, { steps = 3, loop = true, quiet = false } = {}) {
    const a = this.anim;
    let append = false;
    const used = a.count > 1 || a.frames.some((f) => f.pose && Object.keys(f.pose).length);
    if (used && !quiet) {
      const r = await this.app.modal(`<h2>KI-Animation</h2><p>Es gibt schon ${a.count} Frame(s). Sollen die ${keys.length} neuen Keyframes sie ersetzen oder hinten angehängt werden?</p>`, ['Abbrechen', 'Anhängen', 'Ersetzen']);
      if (r !== 1 && r !== 2) return false;
      append = r === 1;
    }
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
    this.app.timeline?.refresh(true);
    this.render();
    this.refreshOverlay();
    this.app.scheduleAutosave();
    return true;
  }

  // ---------- Rig anlegen ----------
  autoRig(kind) {
    const m = this.app.model;
    if (!m.voxels.size) return this.app.toast('Das Modell ist leer – baue zuerst eine Figur.', 'error');
    const res = this.rig.autoRig(m.voxels, kind);
    if (!res.ok) return this.app.toast(res.msg, 'error');
    this.selected = res.root;
    this.mode = 'select';
    const kinds = { human: 'Figur', animal: 'Tier', single: 'Ein Knochen' };
    this.app.toast(`${kinds[res.kind] || 'Rig'} erkannt: ${res.bones} Knochen. Prüfe die Farben – falsche Teile mit „Zuweisen“ korrigieren.`, 'ok', 5000);
    this.render();
    this.refreshOverlay();
    this.app.scheduleAutosave();
  }

  addBone() {
    const r = this.rig, parent = r.bone(this.selected);
    const p = parent ? parent.pivot : [0, 0, 0];
    this.selected = r.addBone(null, [p[0], p[1] + 1, p[2]], parent ? parent.id : null);
    this.mode = 'assign';
    this.render();
    this.app.toast('Neuer Knochen – jetzt die passenden Voxel zuweisen und danach mit „Gelenk“ den Drehpunkt setzen.', 'info', 4000);
  }

  async takeRest() {
    const f = this.frame, posed = f.pose && Object.values(f.pose).some((r) => r.some((v) => Math.abs(v) > 0.01));
    if (posed && !(await this.app.confirm('Der aktuelle Frame ist gedreht. Seine Form wird zur neuen Ruhepose – alle Posen beziehen sich danach darauf. Fortfahren?', 'Übernehmen'))) return;
    this.rig.setRest(this.app.model.voxels);
    if (f.pose) f.pose = {};
    this.regenAll();
    this.app.toast('Ruhepose übernommen', 'ok');
  }

  async clearRig() {
    if (!(await this.app.confirm('Rig entfernen? Die Frames bleiben als Voxel erhalten, Posen und Knochen gehen verloren.', 'Entfernen'))) return;
    this.anim.frames.forEach((f) => { delete f.pose; delete f.tween; });
    this.rig.clear();
    this.rig.changed('clear');
    this.anim.changed();
    this.app.scheduleAutosave();
  }

  // ---------- 3D-Ansicht ----------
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

  onDown(hit, e) {
    if (!this.rig.active) return;
    if (!hit?.voxel) return;
    const at = this.boneAt(hit.voxel);
    if (this.mode === 'select' || e.altKey) { if (at) this.select(at.bone); return; }
    if (this.mode === 'pivot') {
      if (!this.rig.bone(this.selected)) return;
      const p = new THREE.Vector3(Math.round(hit.point.x * 2) / 2, Math.round(hit.point.y * 2) / 2, Math.round(hit.point.z * 2) / 2);
      const restP = at ? this.rig.toRest(p, at.bone, this.pose) : p;
      this.rig.bone(this.selected).pivot = [restP.x, restP.y, restP.z].map((v) => Math.round(v * 2) / 2);
      this.regenAll();
      this.rig.changed('pivot');
      this.app.status(`Gelenk von „${this.rig.bone(this.selected).name}“ gesetzt`);
      return;
    }
    if (this.mode === 'assign' && this.rig.bone(this.selected)) {
      this.dragging = true;
      this.assignAt(at);
    }
  }

  onMove(e) {
    const vp = this.app.viewport, hit = vp.pick(e);
    vp.updateCursor(hit?.voxel ? hit : null, 'paint');
    if (hit?.voxel) {
      const at = this.boneAt(hit.voxel), b = at && this.rig.bone(at.bone);
      this.app.setCoords(hit.voxel, this.app.model.get(...hit.voxel), b ? `Knochen: ${b.name}` : '');
      if (this.dragging) this.assignAt(at);
    }
  }

  onUp() {
    if (!this.dragging) return;
    this.dragging = false;
    this.regenAll();
    this.rig.changed('assign');
  }

  assignAt(at) {
    if (!at) return;
    const r = this.rig, target = this.selected;
    if (at.bone === target) return;
    if (this.connected) {
      // alle verbundenen Voxel (Ruhepose), die bisher zum selben Knochen gehörten
      const from = at.bone, st = [at.src], seen = new Set([at.src]);
      while (st.length) {
        const k = st.pop();
        r.assign.set(k, target);
        const [x, y, z] = unk(k);
        for (const [dx, dy, dz] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]) {
          const n = key(x + dx, y + dy, z + dz);
          if (!seen.has(n) && r.assign.get(n) === from) { seen.add(n); st.push(n); }
        }
      }
    } else r.assign.set(at.src, target);
    if (this.frame.pose) this.regen(this.anim.current);
    this.owner = null;
    this.refreshOverlay();
  }

  refreshOverlay() {
    for (const c of [...this.group.children]) { c.geometry?.dispose(); c.material?.dispose(); }
    this.group.clear();
    if (!this.visible || !this.rig.active) return;
    const owner = this.ownerMap(), byBone = new Map();
    for (const [cell, src] of owner) {
      const b = this.rig.assign.get(src);
      let m = byBone.get(b);
      if (!m) byBone.set(b, (m = new Map()));
      m.set(cell, 0);
    }
    for (const [id, vox] of byBone) {
      const b = this.rig.bone(id);
      if (!b) continue;
      const sel = id === this.selected;
      const mat = new THREE.MeshBasicMaterial({ color: b.color, transparent: true, opacity: sel ? 0.55 : 0.3, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -2 });
      const mesh = new THREE.Mesh(buildGeometry(vox, { ao: false }), mat);
      mesh.raycast = () => {};
      mesh.renderOrder = 6;
      this.group.add(mesh);
    }
    // Gelenke + Knochenlinien
    const mats = this.rig.matrices(this.pose);
    const pts = [];
    for (const b of this.rig.bones) {
      const p = this.rig.posedPivot(b.id, mats), sel = b.id === this.selected;
      const s = new THREE.Mesh(new THREE.SphereGeometry(sel ? 0.42 : 0.28, 14, 10), new THREE.MeshBasicMaterial({ color: sel ? '#ffffff' : b.color, depthTest: false, transparent: true, opacity: 0.95 }));
      s.position.copy(p); s.renderOrder = 20; s.raycast = () => {};
      this.group.add(s);
      if (b.parent != null && this.rig.bone(b.parent)) pts.push(p, this.rig.posedPivot(b.parent, mats));
    }
    if (pts.length) {
      const l = new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({ color: '#ffffff', depthTest: false, transparent: true, opacity: 0.7 }));
      l.renderOrder = 19; l.raycast = () => {};
      this.group.add(l);
    }
    this.app.viewport.requestRender?.();
  }
}
