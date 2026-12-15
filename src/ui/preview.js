// Vorschau-Tab: Drehteller mit Licht-Stimmungen, Screenshots, Sprite-Sheets, GIF & Video
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { buildGeometry } from '../core/mesher.js';
import { encodeGIF } from '../core/gif.js';
import { saveFile, canvasToBytes } from '../core/platform.js';
import { makeCanvas } from '../core/materials.js';
import { icon } from './icons.js';

const LIGHTS = {
  studio: { name: 'Studio', bg: ['#2b3040', '#14161c'], hemi: ['#ffffff', '#40384a', 1.1], sun: ['#ffffff', 2.2, [1, 1.6, 0.8]], fill: ['#9ab8ff', 0.6], env: 0.35 },
  sunny: { name: 'Sonnig', bg: ['#8fc6ff', '#dcefff'], hemi: ['#cfe6ff', '#7a6a4a', 1.3], sun: ['#fff1d0', 2.8, [1.2, 2, 0.5]], fill: ['#ffd7a0', 0.3], env: 0.25 },
  sunset: { name: 'Sonnenuntergang', bg: ['#ff9b6a', '#3b2a5a'], hemi: ['#ffc59a', '#3a2850', 0.9], sun: ['#ff9a50', 2.6, [1.6, 0.6, 0.3]], fill: ['#7a6aff', 0.7], env: 0.2 },
  night: { name: 'Nacht', bg: ['#141a35', '#05060c'], hemi: ['#6a7cc8', '#0a0a14', 0.6], sun: ['#a9c1ff', 1.1, [-0.8, 1.5, 0.6]], fill: ['#4a6aff', 0.4], env: 0.1 },
  neon: { name: 'Neon', bg: ['#1a0b2e', '#070312'], hemi: ['#ff4fd8', '#00e5ff', 0.9], sun: ['#ff4fd8', 1.6, [1, 1, 0.3]], fill: ['#00e5ff', 1.6], env: 0.15 },
  flat: { name: 'Flach (ohne Schatten)', bg: ['#e9ecf2', '#e9ecf2'], hemi: ['#ffffff', '#ffffff', 2.6], sun: ['#ffffff', 0.4, [1, 2, 1]], fill: ['#ffffff', 0], env: 0 },
};

export class Preview {
  constructor(root, app) {
    this.root = root;
    this.app = app;
    this.playing = true;
    this.speed = 0.5; // Umdrehungen pro ... siehe update
    this.dir = 1;
    this.elev = 25;
    this.dist = 1.0;
    this.angle = 0;
    this.light = 'studio';
    this.bgMode = 'gradient';
    this.shadows = true;
    this.pedestal = true;
    this.ortho = false;
    this.dirty = true;

    this.render();
    this.init();
    app.model.addEventListener('change', () => (this.dirty = true));
    app.materials.addEventListener('any', () => (this.dirty = true));
    app.paint.addEventListener('layout', () => (this.dirty = true));
    app.anim.addEventListener('change', () => { this.dirty = true; this.updateAnimUI(); });
    this.animOn = true;
    this.animTime = 0;
    this.frameGeos = [];
  }

  render() {
    this.root.innerHTML = `
      <section class="pv-stage" id="pv-stage">
        <div class="pv-hud">
          <button class="tbtn big" id="pv-play" title="Abspielen/Pause (Leertaste)">${icon('pause')}</button>
          <div class="pv-angle" id="pv-angle">0°</div>
        </div>
      </section>
      <aside class="panel pv-side">
        <div class="panel-head">Drehteller</div>
        <label class="mini row">Geschwindigkeit <input type="range" id="pv-speed" min="0.05" max="2" step="0.05" value="0.5"><span id="pv-speed-v">0.5</span></label>
        <label class="mini row">Blickhöhe <input type="range" id="pv-elev" min="-30" max="89" value="25"><span id="pv-elev-v">25°</span></label>
        <label class="mini row">Abstand <input type="range" id="pv-dist" min="0.5" max="2.5" step="0.05" value="1"><span id="pv-dist-v">1.0</span></label>
        <div class="seg" id="pv-dir"><button data-v="1" class="active">↻ Rechts</button><button data-v="-1">↺ Links</button></div>
        <div class="seg" id="pv-proj"><button data-v="0" class="active">Perspektive</button><button data-v="1">Isometrisch</button></div>
        <div class="seg" id="pv-snap"><button data-a="0">Vorne</button><button data-a="90">Rechts</button><button data-a="180">Hinten</button><button data-a="270">Links</button></div>

        <div class="pv-anim" id="pv-anim">
          <div class="panel-head">Animation <span class="muted" id="pv-anim-info"></span></div>
          <label class="chk"><input type="checkbox" id="pv-anim-on" checked> Frames abspielen</label>
          <label class="chk"><input type="checkbox" id="pv-anim-spin"> Beim Export zusätzlich drehen</label>
          <div class="btn-grid"><button class="btn" id="pv-anim-gif">${icon('film')} Animation als GIF</button><button class="btn" id="pv-anim-sheet">Frames als Sheet</button></div>
        </div>

        <div class="panel-head">Licht &amp; Bühne</div>
        <select id="pv-light">${Object.entries(LIGHTS).map(([k, v]) => `<option value="${k}">${v.name}</option>`).join('')}</select>
        <div class="seg" id="pv-bg"><button data-v="gradient" class="active">Verlauf</button><button data-v="solid">Farbe</button><button data-v="transparent">Transparent</button></div>
        <input type="color" id="pv-bgcolor" value="#20232b" class="wide">
        <label class="chk"><input type="checkbox" id="pv-shadows" checked> Schatten</label>
        <label class="chk"><input type="checkbox" id="pv-pedestal" checked> Podest</label>
        <label class="chk"><input type="checkbox" id="pv-ao" checked> Ambient Occlusion</label>

        <div class="panel-head">Aufnehmen</div>
        <label class="mini row">Auflösung <select id="pv-res"><option value="512">512 px</option><option value="1024" selected>1024 px</option><option value="2048">2048 px</option><option value="4096">4096 px</option></select></label>
        <button class="btn accent" id="pv-shot">${icon('camera')} Screenshot (PNG)</button>
        <label class="mini row">Frames <select id="pv-frames"><option>4</option><option selected>8</option><option>16</option><option>24</option><option>36</option></select> Größe <select id="pv-fsize"><option>64</option><option selected>128</option><option>256</option><option>512</option></select></label>
        <button class="btn" id="pv-sheet">Sprite-Sheet (alle Winkel)</button>
        <button class="btn" id="pv-gif">Animiertes GIF</button>
        <button class="btn" id="pv-video">${icon('video')} Video (WebM, 1 Umdrehung)</button>
        <div class="mini muted">Tipp: Linke Maustaste dreht frei, Mausrad zoomt. Doppelklick setzt zurück.</div>
      </aside>`;
  }

  init() {
    const $ = (id) => this.root.querySelector('#' + id);
    this.$ = $;
    const stage = $('pv-stage');
    const r = (this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true }));
    r.setPixelRatio(Math.min(devicePixelRatio, 2));
    r.shadowMap.enabled = true;
    r.shadowMap.type = THREE.PCFSoftShadowMap;
    r.toneMapping = THREE.ACESFilmicToneMapping;
    stage.prepend(r.domElement);

    this.scene = new THREE.Scene();
    const pm = new THREE.PMREMGenerator(r);
    this.envTex = pm.fromScene(new RoomEnvironment(), 0.04).texture;
    this.scene.environment = this.envTex;

    this.persp = new THREE.PerspectiveCamera(35, 1, 0.1, 5000);
    this.orthoCam = new THREE.OrthographicCamera(-1, 1, 1, -1, -5000, 5000);
    this.camera = this.persp;

    this.hemi = new THREE.HemisphereLight();
    this.sun = new THREE.DirectionalLight();
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    this.sun.shadow.bias = -0.0004;
    this.sun.shadow.normalBias = 0.03;
    this.fill = new THREE.DirectionalLight();
    this.scene.add(this.hemi, this.sun, this.sun.target, this.fill);

    this.pivot = new THREE.Group();
    this.scene.add(this.pivot);
    this.mesh = new THREE.Mesh(new THREE.BufferGeometry(), []);
    this.mesh.castShadow = this.mesh.receiveShadow = true;
    this.pivot.add(this.mesh);

    this.pedestalMesh = new THREE.Mesh(new THREE.CylinderGeometry(1, 1.04, 1, 64), new THREE.MeshStandardMaterial({ color: '#2a2e38', roughness: 0.6, metalness: 0.1 }));
    this.pedestalMesh.receiveShadow = true;
    this.pivot.add(this.pedestalMesh);
    this.ground = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.ShadowMaterial({ opacity: 0.3 }));
    this.ground.rotation.x = -Math.PI / 2;
    this.ground.receiveShadow = true;
    this.scene.add(this.ground);

    this.controls = new OrbitControls(this.persp, r.domElement);
    this.controls.enablePan = false;
    this.controls.enableDamping = true;
    this.controls.addEventListener('start', () => (this.userOrbit = true));
    r.domElement.addEventListener('dblclick', () => { this.userOrbit = false; this.placeCamera(); });

    // UI
    $('pv-play').addEventListener('click', () => this.togglePlay());
    const slider = (id, prop, fmt) => $(id).addEventListener('input', (e) => { this[prop] = +e.target.value; $(id + '-v').textContent = fmt(this[prop]); this.userOrbit = false; this.placeCamera(); });
    slider('pv-speed', 'speed', (v) => v.toFixed(2));
    slider('pv-elev', 'elev', (v) => v + '°');
    slider('pv-dist', 'dist', (v) => v.toFixed(2));
    this.seg('pv-dir', (v) => (this.dir = +v));
    this.seg('pv-proj', (v) => { this.ortho = v === '1'; if (this.ortho) { this.elev = 30; $('pv-elev').value = 30; $('pv-elev-v').textContent = '30°'; } this.userOrbit = false; this.placeCamera(); });
    $('pv-snap').querySelectorAll('button').forEach((b) => b.addEventListener('click', () => this.snapTo(+b.dataset.a)));
    $('pv-light').addEventListener('change', (e) => { this.light = e.target.value; this.applyLight(); });
    this.seg('pv-bg', (v) => { this.bgMode = v; this.applyLight(); });
    $('pv-bgcolor').addEventListener('input', () => { this.bgMode = 'solid'; this.root.querySelectorAll('#pv-bg button').forEach((b) => b.classList.toggle('active', b.dataset.v === 'solid')); this.applyLight(); });
    $('pv-shadows').addEventListener('change', (e) => { this.shadows = e.target.checked; this.applyLight(); });
    $('pv-pedestal').addEventListener('change', (e) => { this.pedestal = e.target.checked; this.layout(); });
    $('pv-ao').addEventListener('change', () => (this.dirty = true));
    $('pv-shot').addEventListener('click', () => this.screenshot());
    $('pv-sheet').addEventListener('click', () => this.spriteSheet());
    $('pv-gif').addEventListener('click', () => this.gif());
    $('pv-video').addEventListener('click', () => this.video());
    $('pv-anim-on').addEventListener('change', (e) => { this.animOn = e.target.checked; this.dirty = true; });
    $('pv-anim-gif').addEventListener('click', () => this.animGif());
    $('pv-anim-sheet').addEventListener('click', () => this.animSheet());
    this.updateAnimUI();

    new ResizeObserver(() => this.resize()).observe(stage);
    this.applyLight();
    this.clock = new THREE.Clock();
    this.loop();
  }

  seg(id, fn) {
    const el = this.$(id);
    el.querySelectorAll('button').forEach((b) => b.addEventListener('click', () => {
      el.querySelectorAll('button').forEach((x) => x.classList.toggle('active', x === b));
      fn(b.dataset.v);
    }));
  }

  togglePlay() {
    this.playing = !this.playing;
    if (this.playing && this.snap?.t >= 1) this.snap = null; // nach Seitenansicht sofort weiterdrehen
    this.$('pv-play').innerHTML = icon(this.playing ? 'pause' : 'play');
  }

  applyLight() {
    const L = LIGHTS[this.light];
    this.hemi.color.set(L.hemi[0]); this.hemi.groundColor.set(L.hemi[1]); this.hemi.intensity = L.hemi[2];
    this.sun.color.set(L.sun[0]); this.sun.intensity = L.sun[1];
    this.fill.color.set(L.fill[0]); this.fill.intensity = L.fill[1];
    this.scene.environmentIntensity = L.env;
    this.sun.castShadow = this.shadows && this.light !== 'flat';
    this.ground.visible = this.sun.castShadow;
    const stage = this.$('pv-stage');
    if (this.bgMode === 'gradient') {
      this.renderer.setClearColor(0x000000, 0);
      stage.style.background = `radial-gradient(ellipse at 50% 35%, ${L.bg[0]}, ${L.bg[1]})`;
    } else if (this.bgMode === 'solid') {
      this.renderer.setClearColor(this.$('pv-bgcolor').value, 1);
      stage.style.background = '';
    } else {
      this.renderer.setClearColor(0x000000, 0);
      stage.style.background = 'repeating-conic-gradient(#2a2d35 0% 25%, #22252c 0% 50%) 50% / 24px 24px';
    }
    this.pedestalMesh.material.color.set(this.light === 'flat' ? '#cfd3dc' : this.light === 'sunny' ? '#e8e2d6' : '#2a2e38');
    this.layout();
  }

  updateAnimUI() {
    const a = this.app.anim, box = this.$?.('pv-anim');
    if (!box) return;
    box.style.display = a.count > 1 ? '' : 'none';
    this.$('pv-anim-info').textContent = `${a.count} Frames · ${a.fps} fps`;
  }

  get animActive() { return this.animOn && this.app.anim.count > 1; }

  rebuild() {
    this.dirty = false;
    const m = this.app.model, anim = this.app.anim;
    const b = this.animActive ? anim.bounds() : m.bounds();
    const transparent = new Set();
    this.app.materials.list.forEach((x, i) => { if (x.opacity < 1) transparent.add(i); });
    const c = b ? [(b.min[0] + b.max[0] + 1) / 2, b.min[1], (b.min[2] + b.max[2] + 1) / 2] : [0, 0, 0];
    for (const g of this.frameGeos) g.dispose();
    this.frameGeos = [];
    if (!this.frameGeos.includes(this.mesh.geometry)) this.mesh.geometry.dispose();
    const lib = this.app.materials, paint = this.app.paint;
    const opts = { ao: this.$('pv-ao').checked, transparent, center: c, paint, paintBase: lib.list.length * 3 };
    if (this.animActive) {
      this.frameGeos = anim.frames.map((_, i) => buildGeometry(anim.frameVoxels(i), opts));
      this.showAnimFrame(this.animIndex());
    } else this.mesh.geometry = buildGeometry(m.voxels, opts);
    this.mesh.material = lib.threeArray().concat(paint.materials(lib));
    this.size = b ? [b.max[0] - b.min[0] + 1, b.max[1] - b.min[1] + 1, b.max[2] - b.min[2] + 1] : [1, 1, 1];
    this.layout();
  }

  layout() {
    const [sx, sy, sz] = this.size || [1, 1, 1];
    const footprint = Math.hypot(sx, sz) / 2;
    const ph = Math.max(0.5, Math.max(sx, sy, sz) * 0.06);
    this.pedestalMesh.visible = this.pedestal;
    this.pedestalMesh.scale.set(footprint + 1.5, ph, footprint + 1.5);
    this.pedestalMesh.position.y = -ph / 2;
    const base = this.pedestal ? -ph : 0;
    this.ground.position.y = base - 0.01;
    this.ground.scale.setScalar(footprint * 8 + 10);
    this.radius = Math.max(Math.hypot(sx, sy, sz) / 2, 1);
    this.centerY = sy / 2;
    const R = this.radius * 3;
    this.sun.shadow.camera.left = this.sun.shadow.camera.bottom = -R;
    this.sun.shadow.camera.right = this.sun.shadow.camera.top = R;
    this.sun.shadow.camera.far = R * 6;
    this.sun.shadow.camera.updateProjectionMatrix();
    const L = LIGHTS[this.light];
    const d = this.radius * 3;
    this.sun.position.set(L.sun[2][0] * d, L.sun[2][1] * d, L.sun[2][2] * d);
    this.sun.target.position.set(0, this.centerY * 0.5, 0);
    this.fill.position.set(-d, d * 0.4, -d * 0.6);
    this.placeCamera();
  }

  placeCamera() {
    if (this.userOrbit) return;
    const cam = this.ortho ? this.orthoCam : this.persp;
    if (cam !== this.camera) { this.camera = cam; this.controls.object = cam; this.resize(); }
    const R = this.radius || 5;
    const fovDist = R / Math.sin(THREE.MathUtils.degToRad(this.persp.fov / 2));
    const dist = fovDist * 1.1 * this.dist;
    const el = THREE.MathUtils.degToRad(this.elev);
    const target = new THREE.Vector3(0, this.centerY || 0, 0);
    cam.position.set(Math.sin(Math.PI / 4) * Math.cos(el) * dist, target.y + Math.sin(el) * dist, Math.cos(Math.PI / 4) * Math.cos(el) * dist);
    this.controls.target.copy(target);
    cam.lookAt(target);
    if (this.ortho) { this.orthoHalf = R * 1.15 * this.dist; this.resize(); }
    this.controls.update();
  }

  resize() {
    const stage = this.$('pv-stage');
    const w = stage.clientWidth, h = stage.clientHeight;
    if (!w || !h) return;
    this.renderer.setSize(w, h);
    this.persp.aspect = w / h; this.persp.updateProjectionMatrix();
    const half = this.orthoHalf || 10;
    Object.assign(this.orthoCam, { left: -half * w / h, right: half * w / h, top: half, bottom: -half });
    this.orthoCam.updateProjectionMatrix();
  }

  // Seite anfahren: kurz hindrehen, 2 s zeigen, danach weiterdrehen (falls die Drehung läuft)
  snapTo(deg) {
    const full = Math.PI * 2, target = THREE.MathUtils.degToRad(deg);
    let d = (target - this.angle) % full;
    if (d > Math.PI) d -= full;
    if (d < -Math.PI) d += full;
    this.snap = { from: this.angle, to: this.angle + d, t: 0, hold: 2 };
  }

  animIndex(t = this.animTime) {
    const seq = this.app.anim.sequence();
    return seq[Math.floor(t * this.app.anim.fps) % seq.length] || 0;
  }

  showAnimFrame(i) {
    const g = this.frameGeos[i];
    if (g) this.mesh.geometry = g;
  }

  loop() {
    requestAnimationFrame(() => this.loop());
    const dt = this.clock.getDelta();
    if (!this.root.offsetParent || this.recording) return;
    if (this.dirty) this.rebuild();
    if (this.animActive) { this.animTime += dt; this.showAnimFrame(this.animIndex()); }
    if (this.snap) {
      const sn = this.snap;
      if (sn.t < 1) {
        sn.t = Math.min(1, sn.t + dt / 0.45);
        const e = sn.t < 0.5 ? 2 * sn.t * sn.t : 1 - (-2 * sn.t + 2) ** 2 / 2;
        this.angle = sn.from + (sn.to - sn.from) * e;
      } else if (this.playing && (sn.hold -= dt) <= 0) this.snap = null;
      else this.angle = sn.to;
    } else if (this.playing) this.angle += dt * this.speed * this.dir * 1.2;
    this.pivot.rotation.y = this.angle;
    this.$('pv-angle').textContent = `${Math.round(((THREE.MathUtils.radToDeg(this.angle) % 360) + 360) % 360)}°`;
    this.controls.update();
    this.mesh.material.forEach?.((x) => (x.wireframe = false));
    this.renderer.render(this.scene, this.camera);
  }

  onKey(e) {
    if (e.code === 'Space') { e.preventDefault(); this.togglePlay(); return true; }
    return false;
  }

  // ---------- Aufnahme ----------
  // Rendert ein Bild in gewünschter Größe (Hintergrund wird mitgezeichnet)
  renderFrame(w, h, angle) {
    const r = this.renderer;
    const oldSize = r.getSize(new THREE.Vector2()), oldPR = r.getPixelRatio();
    r.setPixelRatio(1);
    r.setSize(w, h, false);
    const cam = this.camera;
    if (cam.isPerspectiveCamera) { cam.aspect = w / h; cam.updateProjectionMatrix(); }
    else { const half = this.orthoHalf || 10; Object.assign(cam, { left: -half * w / h, right: half * w / h, top: half, bottom: -half }); cam.updateProjectionMatrix(); }
    if (angle !== undefined) this.pivot.rotation.y = angle;
    this.mesh.material.forEach?.((x) => (x.wireframe = false));
    r.render(this.scene, cam);
    const out = makeCanvas(w, h);
    const ctx = out.getContext('2d');
    if (this.bgMode === 'gradient') {
      const L = LIGHTS[this.light];
      const g = ctx.createRadialGradient(w / 2, h * 0.35, 0, w / 2, h * 0.35, Math.max(w, h) * 0.75);
      g.addColorStop(0, L.bg[0]); g.addColorStop(1, L.bg[1]);
      ctx.fillStyle = g; ctx.fillRect(0, 0, w, h);
    }
    ctx.drawImage(r.domElement, 0, 0, w, h);
    r.setPixelRatio(oldPR);
    r.setSize(oldSize.x, oldSize.y);
    this.resize();
    return out;
  }

  async screenshot() {
    const s = +this.$('pv-res').value;
    const stage = this.$('pv-stage');
    const aspect = stage.clientWidth / stage.clientHeight;
    const w = aspect >= 1 ? s : Math.round(s * aspect), h = aspect >= 1 ? Math.round(s / aspect) : s;
    const c = this.renderFrame(w, h);
    await saveFile(`${this.app.fileStem()}_vorschau.png`, await canvasToBytes(c), 'png');
    this.app.toast('Screenshot gespeichert', 'ok');
  }

  frameAngles(n) { return Array.from({ length: n }, (_, i) => (i / n) * Math.PI * 2 * this.dir); }

  async spriteSheet() {
    const n = +this.$('pv-frames').value, fs = +this.$('pv-fsize').value;
    const cols = Math.min(n, 8), rows = Math.ceil(n / cols);
    const sheet = makeCanvas(cols * fs, rows * fs);
    const ctx = sheet.getContext('2d');
    this.recording = true;
    this.frameAngles(n).forEach((a, i) => ctx.drawImage(this.renderFrame(fs, fs, a), (i % cols) * fs, Math.floor(i / cols) * fs));
    this.recording = false;
    await saveFile(`${this.app.fileStem()}_spritesheet_${n}x${fs}.png`, await canvasToBytes(sheet), 'png');
    this.app.toast(`Sprite-Sheet mit ${n} Winkeln gespeichert`, 'ok');
  }

  async gif() {
    const fs = +this.$('pv-fsize').value;
    const n = Math.max(24, +this.$('pv-frames').value);
    this.app.toast('GIF wird erstellt …', 'info', 1200);
    await new Promise((r) => setTimeout(r, 30));
    this.recording = true;
    const frames = this.frameAngles(n).map((a) => this.renderFrame(fs, fs, a).getContext('2d').getImageData(0, 0, fs, fs).data);
    this.recording = false;
    const bytes = encodeGIF(frames, fs, fs, { delayMs: Math.round(5000 / n / Math.max(0.2, this.speed * 2)), transparent: this.bgMode === 'transparent' });
    await saveFile(`${this.app.fileStem()}_drehung.gif`, bytes, 'gif');
    this.app.toast('GIF gespeichert', 'ok');
  }

  // Animation (alle Frames) als GIF / Sprite-Sheet
  animFrames(fs) {
    const a = this.app.anim, seq = a.sequence();
    if (!this.animActive) { this.animOn = true; this.$('pv-anim-on').checked = true; }
    this.rebuild();
    const spin = this.$('pv-anim-spin').checked;
    const base = this.angle;
    this.recording = true;
    const out = seq.map((fi, i) => { this.showAnimFrame(fi); return this.renderFrame(fs, fs, spin ? base + (i / seq.length) * Math.PI * 2 * this.dir : base); });
    this.recording = false;
    this.pivot.rotation.y = this.angle;
    return { out, seq };
  }

  async animGif() {
    if (this.app.anim.count < 2) return this.app.toast('Lege zuerst im Modellieren-Tab mehrere Frames an', 'error');
    const fs = +this.$('pv-fsize').value;
    this.app.toast('Animations-GIF wird erstellt …', 'info', 1200);
    await new Promise((r) => setTimeout(r, 30));
    const { out } = this.animFrames(fs);
    const frames = out.map((c) => c.getContext('2d').getImageData(0, 0, fs, fs).data);
    const bytes = encodeGIF(frames, fs, fs, { delayMs: Math.round(1000 / this.app.anim.fps), transparent: this.bgMode === 'transparent', loop: this.app.anim.loop });
    await saveFile(`${this.app.fileStem()}_animation.gif`, bytes, 'gif');
    this.app.toast('Animation gespeichert', 'ok');
  }

  async animSheet() {
    if (this.app.anim.count < 2) return this.app.toast('Lege zuerst im Modellieren-Tab mehrere Frames an', 'error');
    const fs = +this.$('pv-fsize').value;
    const { out } = this.animFrames(fs);
    const n = out.length, cols = Math.min(n, 8), rows = Math.ceil(n / cols);
    const sheet = makeCanvas(cols * fs, rows * fs);
    const ctx = sheet.getContext('2d');
    out.forEach((c, i) => ctx.drawImage(c, (i % cols) * fs, Math.floor(i / cols) * fs));
    await saveFile(`${this.app.fileStem()}_frames_${n}x${fs}.png`, await canvasToBytes(sheet), 'png');
    this.app.toast(`Sprite-Sheet mit ${n} Frames gespeichert`, 'ok');
  }

  async video() {
    if (!window.MediaRecorder) { this.app.toast('Video-Aufnahme wird hier nicht unterstützt', 'error'); return; }
    const size = Math.min(1024, +this.$('pv-res').value);
    const canvas = makeCanvas(size, size);
    const ctx = canvas.getContext('2d');
    const stream = canvas.captureStream(30);
    const mime = MediaRecorder.isTypeSupported('video/webm;codecs=vp9') ? 'video/webm;codecs=vp9' : 'video/webm';
    const rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 8e6 });
    const chunks = [];
    rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    const done = new Promise((r) => (rec.onstop = r));
    this.recording = true;
    rec.start();
    const frames = 150; // 5 s @ 30 fps
    this.app.toast('Video wird aufgenommen (5 s) …', 'info', 5000);
    for (let i = 0; i < frames; i++) {
      const a = (i / frames) * Math.PI * 2 * this.dir;
      ctx.drawImage(this.renderFrame(size, size, a), 0, 0);
      await new Promise((r) => setTimeout(r, 1000 / 30));
    }
    rec.stop();
    await done;
    this.recording = false;
    const blob = new Blob(chunks, { type: 'video/webm' });
    await saveFile(`${this.app.fileStem()}_drehung.webm`, new Uint8Array(await blob.arrayBuffer()), 'webm');
    this.app.toast('Video gespeichert', 'ok');
  }
}
