// Referenzbilder (wie in Blockbench): PNG/JPG als Bildschirm-Hintergrund oder als Ebene im 3D-Raum
import * as THREE from 'three';
import { openFile, bytesToImage } from '../core/platform.js';
import { icon } from './icons.js';

const $ = (s, r = document) => r.querySelector(s);

export const REF_MODES = [
  ['screen', 'Bildschirm-Hintergrund'],
  ['front', 'Vorne (hinter Modell)'],
  ['back', 'Hinten'],
  ['left', 'Links'],
  ['right', 'Rechts'],
  ['top', 'Boden (von oben)'],
];

let uid = 1;

export class References {
  constructor(app, viewport) {
    this.app = app;
    this.vp = viewport;
    this.list = [];
    this.group = new THREE.Group();
    this.group.name = 'Referenzbilder';
    viewport.scene.add(this.group);
    // Bildschirm-Hintergrund: eigene Szene mit Ortho-Kamera, wird vor dem Modell gezeichnet
    this.bgScene = new THREE.Scene();
    this.bgCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 10);
    viewport.beforeRender = () => this.renderBackground();
  }

  async addFromFile() {
    const f = await openFile(['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp']);
    if (!f) return;
    const ext = f.name.split('.').pop().toLowerCase();
    const mime = ext === 'jpg' ? 'image/jpeg' : `image/${ext}`;
    const img = await bytesToImage(f.bytes, mime);
    const c = document.createElement('canvas');
    c.width = img.naturalWidth; c.height = img.naturalHeight;
    c.getContext('2d').drawImage(img, 0, 0);
    this.add({ name: f.name, src: c.toDataURL(mime === 'image/jpeg' ? 'image/jpeg' : 'image/png', 0.92) });
  }

  async addFromBytes(name, bytes, mime) {
    const img = await bytesToImage(bytes, mime);
    const c = document.createElement('canvas');
    c.width = img.naturalWidth; c.height = img.naturalHeight;
    c.getContext('2d').drawImage(img, 0, 0);
    this.add({ name, src: c.toDataURL('image/png') });
  }

  add(d, silent = false) {
    const r = {
      id: uid++, name: d.name || 'Referenz', src: d.src, mode: d.mode || 'front',
      opacity: d.opacity ?? 0.6, scale: d.scale ?? 1, x: d.x ?? 0, y: d.y ?? 0, dist: d.dist ?? 2,
      visible: d.visible ?? true, overlay: d.overlay ?? false, pixelated: d.pixelated ?? true,
    };
    const img = new Image();
    img.onload = () => {
      r.aspect = img.naturalWidth / img.naturalHeight || 1;
      r.tex.needsUpdate = true;
      this.update(r);
    };
    r.tex = new THREE.Texture(img);
    r.tex.colorSpace = THREE.SRGBColorSpace;
    r.mat = new THREE.MeshBasicMaterial({ map: r.tex, transparent: true, side: THREE.DoubleSide, depthWrite: false, toneMapped: false });
    r.mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), r.mat);
    r.mesh.renderOrder = -1;
    r.aspect = 1;
    img.src = r.src;
    this.list.push(r);
    this.update(r);
    if (!silent) { this.render(); this.app.scheduleAutosave(); this.app.toast(`Referenzbild „${r.name}“ hinzugefügt`, 'ok'); }
    return r;
  }

  remove(r) {
    r.mesh.parent?.remove(r.mesh);
    r.tex.dispose(); r.mat.dispose(); r.mesh.geometry.dispose();
    this.list = this.list.filter((x) => x !== r);
    this.render();
    this.app.scheduleAutosave();
  }

  clear() { [...this.list].forEach((r) => { r.mesh.parent?.remove(r.mesh); r.tex.dispose(); r.mat.dispose(); }); this.list = []; this.render(); }

  // Ebene im Raum oder auf dem Bildschirm platzieren
  update(r) {
    const s = this.app.model.size;
    r.mat.opacity = r.opacity;
    r.mesh.visible = r.visible;
    r.tex.magFilter = r.pixelated ? THREE.NearestFilter : THREE.LinearFilter;
    r.tex.needsUpdate = true;
    r.mat.depthTest = !r.overlay;
    r.mesh.renderOrder = r.overlay ? 999 : -1;
    r.mesh.rotation.set(0, 0, 0);
    if (r.mode === 'screen') {
      if (r.mesh.parent !== this.bgScene) this.bgScene.add(r.mesh);
      this.fitScreen(r);
      return;
    }
    if (r.mesh.parent !== this.group) this.group.add(r.mesh);
    // Höhe = Arbeitsbereichshöhe × Größe; Bild steht auf dem Boden
    const h = s.y * r.scale, w = h * r.aspect;
    r.mesh.scale.set(w, h, 1);
    const cx = s.x / 2, cz = s.z / 2, d = r.dist;
    const y = h / 2 + r.y;
    switch (r.mode) {
      case 'front': r.mesh.position.set(cx + r.x, y, -d); break;
      case 'back': r.mesh.position.set(cx - r.x, y, s.z + d); r.mesh.rotation.y = Math.PI; break;
      case 'left': r.mesh.position.set(-d, y, cz - r.x); r.mesh.rotation.y = Math.PI / 2; break;
      case 'right': r.mesh.position.set(s.x + d, y, cz + r.x); r.mesh.rotation.y = -Math.PI / 2; break;
      case 'top': {
        const sz = Math.max(s.x, s.z) * r.scale;
        r.mesh.scale.set(sz * r.aspect, sz, 1);
        r.mesh.rotation.x = -Math.PI / 2;
        r.mesh.position.set(cx + r.x, -0.02 - d * 0.01, cz - r.y);
        break;
      }
    }
  }

  fitScreen(r) {
    const el = this.vp.renderer.domElement, va = el.clientWidth / Math.max(1, el.clientHeight);
    // "contain": ganzes Bild sichtbar, dann Größe und Versatz anwenden
    let w = 2, h = 2;
    if (r.aspect > va) h = (2 * va) / r.aspect; else w = (2 * r.aspect) / va;
    r.mesh.scale.set(w * r.scale, h * r.scale, 1);
    r.mesh.position.set(r.x / 50, r.y / 50, -1);
  }

  renderBackground() {
    const bg = this.list.filter((r) => r.mode === 'screen' && r.visible);
    if (!bg.length) return false;
    bg.forEach((r) => this.fitScreen(r));
    const rr = this.vp.renderer;
    const tm = rr.toneMapping;
    rr.render(this.bgScene, this.bgCam);
    rr.toneMapping = tm;
    return true;
  }

  serialize() {
    return this.list.map(({ name, src, mode, opacity, scale, x, y, dist, visible, overlay, pixelated }) => ({ name, src, mode, opacity, scale, x, y, dist, visible, overlay, pixelated }));
  }

  deserialize(arr) {
    this.clear();
    (arr || []).forEach((d) => this.add(d, true));
    this.render();
  }

  relayout() { this.list.forEach((r) => this.update(r)); }

  // ---------- Panel ----------
  render() {
    const el = $('#ref-list');
    if (!el) return;
    if (!this.list.length) { el.innerHTML = '<div class="mini muted">Keine Referenzbilder. PNG/JPG laden oder in die Ansicht ziehen.</div>'; return; }
    el.innerHTML = '';
    for (const r of this.list) {
      const card = document.createElement('div');
      card.className = 'ref-card';
      card.innerHTML = `
        <div class="ref-top">
          <img src="${r.src}" alt="">
          <span class="ref-name" title="${r.name}">${r.name}</span>
          <button class="icon-btn" data-a="vis" title="Ein-/Ausblenden">${icon(r.visible ? 'eye' : 'eyeOff')}</button>
          <button class="icon-btn" data-a="del" title="Entfernen">${icon('trash')}</button>
        </div>
        <select data-k="mode">${REF_MODES.map(([v, n]) => `<option value="${v}" ${v === r.mode ? 'selected' : ''}>${n}</option>`).join('')}</select>
        <label class="mini row">Deckkraft <input type="range" data-k="opacity" min="0.05" max="1" step="0.05" value="${r.opacity}"></label>
        <label class="mini row">Größe <input type="range" data-k="scale" min="0.1" max="4" step="0.05" value="${r.scale}"></label>
        <label class="mini row">Versatz X <input type="range" data-k="x" min="-64" max="64" step="0.5" value="${r.x}"></label>
        <label class="mini row">Versatz Y <input type="range" data-k="y" min="-64" max="64" step="0.5" value="${r.y}"></label>
        <label class="mini row ref-3d">Abstand <input type="range" data-k="dist" min="0" max="64" step="0.5" value="${r.dist}"></label>
        <label class="chk ref-3d"><input type="checkbox" data-k="overlay" ${r.overlay ? 'checked' : ''}> Vor dem Modell anzeigen</label>
        <label class="chk"><input type="checkbox" data-k="pixelated" ${r.pixelated ? 'checked' : ''}> Pixelig (keine Glättung)</label>`;
      const sync = () => card.querySelectorAll('.ref-3d').forEach((e) => (e.style.display = r.mode === 'screen' ? 'none' : ''));
      sync();
      card.addEventListener('input', (e) => {
        const k = e.target.dataset.k;
        if (!k) return;
        r[k] = e.target.type === 'checkbox' ? e.target.checked : e.target.tagName === 'SELECT' ? e.target.value : +e.target.value;
        if (k === 'mode') sync();
        this.update(r);
        this.app.scheduleAutosave();
      });
      card.querySelector('[data-a=vis]').addEventListener('click', () => { r.visible = !r.visible; this.update(r); this.render(); this.app.scheduleAutosave(); });
      card.querySelector('[data-a=del]').addEventListener('click', () => this.remove(r));
      el.append(card);
    }
  }
}
