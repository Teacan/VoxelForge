// Zeitleiste unter der 3D-Ansicht: Frames anlegen/ordnen, abspielen, Onion-Skin
import * as THREE from 'three';
import { buildGeometry } from '../core/mesher.js';
import { icon } from './icons.js';

const ONION_PREV = '#ff5d6c';
const ONION_NEXT = '#4fb4ff';

export class Timeline {
  constructor(app, el) {
    this.app = app;
    this.anim = app.anim;
    this.el = el;
    this.playing = false;
    this.onionGroup = new THREE.Group();
    this.onionGroup.renderOrder = 5;
    app.viewport.scene.add(this.onionGroup);
    this.thumbs = []; // Canvas je Frame
    this.render();
    this.anim.addEventListener('change', () => { this.refresh(true); this.updateOnion(); });
    app.model.addEventListener('change', () => {
      if (this.playing) return;
      clearTimeout(this._t);
      this._t = setTimeout(() => { this.drawThumb(this.anim.current); this.updateOnion(); }, 250);
    });
    app.materials.addEventListener('any', () => { clearTimeout(this._t2); this._t2 = setTimeout(() => this.refresh(true), 300); });
    // Malen/Bauen hält die Wiedergabe an
    app.viewport.renderer.domElement.addEventListener('pointerdown', (e) => { if (e.button === 0 && this.playing) this.togglePlay(false); }, true);
    this.refresh(true);
  }

  render() {
    const a = this.anim;
    this.el.innerHTML = `
      <div class="tl-group">
        <button class="tbtn" id="tl-prev" title="Vorheriger Frame (,)">${icon('stepback')}</button>
        <button class="tbtn" id="tl-play" title="Abspielen / Stopp (Enter)">${icon('play')}</button>
        <button class="tbtn" id="tl-next" title="Nächster Frame (.)">${icon('stepfwd')}</button>
      </div>
      <div class="tl-frames" id="tl-frames"></div>
      <div class="tl-group">
        <button class="tbtn" id="tl-add" title="Frame hinzufügen – Kopie des aktuellen (Alt+N)">${icon('plus')}</button>
        <button class="tbtn" id="tl-add-empty" title="Leeren Frame hinzufügen">${icon('new')}</button>
        <button class="tbtn" id="tl-left" title="Frame nach links schieben">‹</button>
        <button class="tbtn" id="tl-right" title="Frame nach rechts schieben">›</button>
        <button class="tbtn" id="tl-del" title="Frame löschen">${icon('trash')}</button>
      </div>
      <div class="tl-group tl-opts">
        <label class="mini" title="Bilder pro Sekunde">FPS <input type="number" id="tl-fps" min="1" max="60" value="${a.fps}"></label>
        <label class="mini" title="Wie viele Takte dieser Frame stehen bleibt">Halten <input type="number" id="tl-hold" min="1" max="60" value="1"></label>
        <button class="tbtn toggle ${a.loop ? 'on' : ''}" id="tl-loop" title="Endlos wiederholen">${icon('loop')}</button>
        <button class="tbtn toggle ${a.pingpong ? 'on' : ''}" id="tl-pp" title="Ping-Pong (vor und zurück)">⇄</button>
      </div>
      <div class="tl-group tl-opts">
        <button class="tbtn toggle ${a.onion.on ? 'on' : ''}" id="tl-onion" title="Onion-Skin: Nachbar-Frames durchscheinend zeigen (O+Shift)">${icon('onion')}</button>
        <label class="mini" title="Frames davor (rot)"><span class="dot" style="background:${ONION_PREV}"></span><input type="number" id="tl-ob" min="0" max="5" value="${a.onion.before}"></label>
        <label class="mini" title="Frames danach (blau)"><span class="dot" style="background:${ONION_NEXT}"></span><input type="number" id="tl-oa" min="0" max="5" value="${a.onion.after}"></label>
        <input type="range" id="tl-oo" min="0.1" max="0.8" step="0.05" value="${a.onion.opacity}" title="Deckkraft des Onion-Skins">
      </div>`;
    const $ = (id) => this.el.querySelector('#' + id);
    this.$ = $;
    $('tl-prev').addEventListener('click', () => this.step(-1));
    $('tl-next').addEventListener('click', () => this.step(1));
    $('tl-play').addEventListener('click', () => this.togglePlay());
    $('tl-add').addEventListener('click', () => this.add(true));
    $('tl-add-empty').addEventListener('click', () => this.add(false));
    $('tl-del').addEventListener('click', () => this.remove());
    $('tl-left').addEventListener('click', () => this.anim.move(this.anim.current, -1));
    $('tl-right').addEventListener('click', () => this.anim.move(this.anim.current, 1));
    $('tl-fps').addEventListener('change', (e) => { a.fps = Math.max(1, Math.min(60, +e.target.value || 8)); e.target.value = a.fps; this.app.scheduleAutosave(); });
    $('tl-hold').addEventListener('change', (e) => { a.frames[a.current].hold = Math.max(1, Math.min(60, +e.target.value || 1)); e.target.value = a.frames[a.current].hold; this.refresh(); this.app.scheduleAutosave(); });
    $('tl-loop').addEventListener('click', () => { a.loop = !a.loop; $('tl-loop').classList.toggle('on', a.loop); this.app.scheduleAutosave(); });
    $('tl-pp').addEventListener('click', () => { a.pingpong = !a.pingpong; $('tl-pp').classList.toggle('on', a.pingpong); this.app.scheduleAutosave(); });
    $('tl-onion').addEventListener('click', () => this.toggleOnion());
    const on = (id, k, f) => $(id).addEventListener('input', (e) => { a.onion[k] = f(e.target.value); this.updateOnion(); this.app.scheduleAutosave(); });
    on('tl-ob', 'before', (v) => Math.max(0, Math.min(5, v | 0)));
    on('tl-oa', 'after', (v) => Math.max(0, Math.min(5, v | 0)));
    on('tl-oo', 'opacity', (v) => +v);
    this.el.querySelectorAll('input').forEach((i) => i.addEventListener('keydown', (e) => e.stopPropagation()));
  }

  toggleOnion(v = !this.anim.onion.on) {
    this.anim.onion.on = v;
    this.$('tl-onion').classList.toggle('on', v);
    this.updateOnion();
    this.app.scheduleAutosave();
    if (v && this.anim.count < 2) this.app.toast('Onion-Skin zeigt Nachbar-Frames – leg dafür zuerst einen zweiten Frame an (+).', 'info', 3500);
  }

  add(copy) {
    this.togglePlay(false);
    this.anim.add(copy);
    this.app.status(`Frame ${this.anim.current + 1} von ${this.anim.count} ${copy ? '(Kopie)' : '(leer)'}`);
    this.app.scheduleAutosave();
  }

  async remove() {
    if (this.anim.count <= 1) return this.app.toast('Der letzte Frame kann nicht gelöscht werden', 'error');
    if (this.app.model.count && !(await this.app.confirm(`Frame ${this.anim.current + 1} löschen?`, 'Löschen'))) return;
    this.togglePlay(false);
    this.anim.remove();
    this.app.scheduleAutosave();
  }

  step(d) {
    this.togglePlay(false);
    const n = this.anim.count;
    let i = this.anim.current + d;
    if (i < 0) i = n - 1;
    if (i >= n) i = 0;
    this.anim.go(i);
  }

  // ---------- Frame-Leiste ----------
  refresh(thumbs = false) {
    const a = this.anim, box = this.$('tl-frames');
    if (box.children.length !== a.count) {
      box.innerHTML = '';
      this.thumbs = a.frames.map((_, i) => {
        const b = document.createElement('button');
        b.className = 'tl-frame';
        const c = document.createElement('canvas');
        c.width = 48; c.height = 36;
        const n = document.createElement('span');
        b.append(c, n);
        b.addEventListener('click', () => { this.togglePlay(false); a.go(i); });
        b.addEventListener('dblclick', () => { this.togglePlay(false); a.go(i); this.$('tl-hold').focus(); });
        box.append(b);
        return c;
      });
      thumbs = true;
    }
    [...box.children].forEach((b, i) => {
      b.classList.toggle('active', i === a.current);
      b.classList.toggle('key', a.isKey(i));
      b.classList.toggle('tween', !!a.frames[i].tween);
      b.querySelector('span').textContent = a.frames[i].hold > 1 ? `${i + 1} ×${a.frames[i].hold}` : `${i + 1}`;
      b.title = `Frame ${i + 1}${a.frames[i].hold > 1 ? ` – hält ${a.frames[i].hold} Takte` : ''}`;
    });
    this.$('tl-hold').value = a.frames[a.current].hold;
    this.$('tl-del').disabled = a.count <= 1;
    this.el.classList.toggle('single', a.count <= 1);
    if (thumbs) { this._bounds = a.bounds(); a.frames.forEach((_, i) => this.drawThumb(i)); }
    box.children[a.current]?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }

  // Vorderansicht als Mini-Bild (vorderster Voxel je x/y, nach Tiefe abgedunkelt)
  drawThumb(i) {
    const c = this.thumbs[i];
    if (!c) return;
    const ctx = c.getContext('2d'), W = c.width, H = c.height;
    ctx.clearRect(0, 0, W, H);
    const b = this._bounds || this.anim.bounds();
    if (!b) return;
    const vox = this.anim.frameVoxels(i), lib = this.app.materials;
    const bw = b.max[0] - b.min[0] + 1, bh = b.max[1] - b.min[1] + 1, bd = b.max[2] - b.min[2] + 1;
    const s = Math.min((W - 4) / bw, (H - 4) / bh);
    const ox = (W - bw * s) / 2, oy = (H - bh * s) / 2;
    const front = new Map();
    for (const [k, m] of vox) {
      const z = (k % 1024) - 512, r = Math.floor(k / 1024), y = (r % 1024) - 512, x = Math.floor(r / 1024) - 512;
      const kk = x * 4096 + y, f = front.get(kk);
      if (!f || z > f[0]) front.set(kk, [z, m, x, y]);
    }
    const cols = lib.list.map((_, j) => lib.average(j));
    for (const [z, m, x, y] of front.values()) {
      const c3 = cols[m] || [200, 200, 200], f = 0.55 + 0.45 * ((z - b.min[2] + 1) / bd);
      ctx.fillStyle = `rgb(${c3[0] * f | 0},${c3[1] * f | 0},${c3[2] * f | 0})`;
      ctx.fillRect(ox + (x - b.min[0]) * s, oy + (b.max[1] - y) * s, Math.ceil(s), Math.ceil(s));
    }
  }

  // ---------- Abspielen ----------
  togglePlay(v = !this.playing) {
    if (v === this.playing) return;
    if (v && this.anim.count < 2) { this.app.toast('Für eine Animation brauchst du mindestens zwei Frames (+)', 'info'); return; }
    this.playing = v;
    this.$('tl-play').innerHTML = icon(v ? 'pause' : 'play');
    this.el.classList.toggle('playing', v);
    if (v) {
      this.seq = this.anim.sequence();
      this.seqPos = Math.max(0, this.seq.indexOf(this.anim.current));
      this.last = performance.now();
      this.acc = 0;
      const tick = (t) => {
        if (!this.playing) return;
        this.acc += t - this.last;
        this.last = t;
        const dt = 1000 / this.anim.fps;
        while (this.acc >= dt) {
          this.acc -= dt;
          this.seqPos++;
          if (this.seqPos >= this.seq.length) {
            if (!this.anim.loop) { this.togglePlay(false); return; }
            this.seqPos = 0;
          }
        }
        const f = this.seq[this.seqPos];
        if (f !== this.anim.current) this.anim.go(f);
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    }
    this.updateOnion();
  }

  // ---------- Onion-Skin ----------
  updateOnion() {
    for (const m of this.onionGroup.children) { m.geometry.dispose(); m.material.dispose(); }
    this.onionGroup.clear();
    const a = this.anim, o = a.onion;
    if (!o.on || this.playing || a.count < 2) return;
    const cur = a.frameVoxels(a.current);
    const ghost = (i, color, strength) => {
      if (i < 0 || i >= a.count || i === a.current) return;
      // nur zeigen, was sich vom aktuellen Frame unterscheidet
      const diff = new Map();
      for (const [k, m] of a.frameVoxels(i)) if (cur.get(k) !== m) diff.set(k, m);
      if (!diff.size) return;
      const geo = buildGeometry(diff, { ao: false });
      const mat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: o.opacity * strength, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.renderOrder = 5;
      mesh.raycast = () => {}; // nicht anklickbar
      this.onionGroup.add(mesh);
    };
    for (let d = 1; d <= o.before; d++) ghost(a.current - d, ONION_PREV, 1 - (d - 1) / (o.before + 1));
    for (let d = 1; d <= o.after; d++) ghost(a.current + d, ONION_NEXT, 1 - (d - 1) / (o.after + 1));
  }

  onKey(e) {
    if (e.ctrlKey || e.metaKey) return false;
    if (e.key === ',') { this.step(-1); return true; }
    if (e.key === '.') { this.step(1); return true; }
    if (e.key === 'Enter') { this.togglePlay(); return true; }
    if (e.altKey && e.key.toLowerCase() === 'n') { e.preventDefault(); this.add(true); return true; }
    if (e.shiftKey && e.key.toLowerCase() === 'o') { this.toggleOnion(); return true; }
    return false;
  }
}
