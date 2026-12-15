// Chat-Panel des KI-Bau-Assistenten (unten in der 3D-Ansicht)
import { AIClient, PROVIDERS, loadAIConfig, saveAIConfig, systemPrompt, describeScene, parseReply, runActions, pickExamples, addExample, loadExamples, saveExamples, looksLikeRefusal, modelToActions } from '../core/ai.js';
import { POSE_WORDS } from '../core/ai-pose.js';
import { icon } from './icons.js';
import { openFile, bytesToImage } from '../core/platform.js';

/** Bild verkleinern (max. 768 px) und als JPEG-data:-URL liefern */
async function imageToDataUrl(img) {
  const k = Math.min(1, 768 / Math.max(img.width, img.height));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(img.width * k)); c.height = Math.max(1, Math.round(img.height * k));
  const g = c.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); // Transparenz -> weiß
  g.imageSmoothingEnabled = img.width * k >= 64; // Pixel-Art scharf halten
  g.drawImage(img, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', 0.9);
}

const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const EXAMPLES = [
  'Baue ein kleines Haus mit Satteldach, Tür und zwei Fenstern',
  'Setze einen Baum neben das Modell',
  'Mach das Modell hohl',
  'Baue einen runden Turm mit Zinnen, 16 hoch',
  'Spiegle das Modell an der X-Achse',
];

export class Assistant {
  constructor(app, host) {
    this.app = app;
    this.cfg = loadAIConfig();
    this.history = []; // { role, content }
    this.busy = null;
    const el = (this.el = document.createElement('div'));
    el.className = 'ai-panel';
    el.innerHTML = `
      <div class="ai-head">
        <span class="ai-title" title="Zum Verschieben ziehen · Doppelklick = zurücksetzen">${icon('wand')} KI-Assistent</span>
        <span class="ai-model mini muted" id="ai-model"></span>
        <button class="icon-btn" id="ai-teach" title="Anlernen: das aktuelle Modell als Vorbild speichern – die KI orientiert sich bei ähnlichen Aufträgen daran">🎓</button>
        <button class="icon-btn" id="ai-clear" title="Unterhaltung leeren">${icon('trash')}</button>
        <button class="icon-btn" id="ai-set" title="KI-Einstellungen">${icon('settings')}</button>
        <button class="icon-btn" id="ai-close" title="Schließen (Strg+K)">✕</button>
      </div>
      <div class="ai-log" id="ai-log"></div>
      <div class="ai-attach" id="ai-attach"></div>
      <div class="ai-input">
        <button class="icon-btn" id="ai-img" title="Bild anhängen (auch Strg+V oder hierher ziehen) – braucht ein Modell mit Bildverständnis, z. B. gemma3:12b">${icon('image')}</button>
        <textarea id="ai-text" rows="2" placeholder="Was soll ich bauen oder ändern? (Enter = senden, Shift+Enter = neue Zeile)"></textarea>
        <button class="btn accent" id="ai-send">Senden</button>
      </div>`;
    host.append(el);
    this.fab = document.createElement('button');
    this.fab.className = 'ai-fab';
    this.fab.title = 'KI-Assistent (Strg+K)';
    this.fab.innerHTML = `${icon('wand')} KI`;
    host.append(this.fab);
    this.fab.addEventListener('click', () => this.toggle(true));
    $('#ai-close', el).addEventListener('click', () => this.toggle(false));
    $('#ai-set', el).addEventListener('click', () => this.settings());
    $('#ai-clear', el).addEventListener('click', () => { this.history = []; this.renderIntro(); });
    $('#ai-teach', el).addEventListener('click', () => this.teach());
    $('#ai-send', el).addEventListener('click', () => (this.busy ? this.stop() : this.send()));
    this.images = [];
    $('#ai-img', el).addEventListener('click', async () => { const f = await openFile(['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp']); if (f) this.attach(await bytesToImage(f.bytes, 'image/*'), f.name); });
    el.addEventListener('dragover', (e) => { if ([...e.dataTransfer.types].includes('Files')) { e.preventDefault(); e.stopPropagation(); el.classList.add('drop'); } });
    el.addEventListener('dragleave', () => el.classList.remove('drop'));
    el.addEventListener('drop', async (e) => {
      el.classList.remove('drop');
      const f = [...e.dataTransfer.files].find((x) => x.type.startsWith('image/'));
      if (!f) return;
      e.preventDefault(); e.stopPropagation();
      this.attach(await bytesToImage(new Uint8Array(await f.arrayBuffer()), f.type), f.name);
    });
    const ta = $('#ai-text', el);
    ta.addEventListener('paste', async (e) => {
      const it = [...(e.clipboardData?.items || [])].find((x) => x.type.startsWith('image/'));
      if (!it) return;
      e.preventDefault();
      const f = it.getAsFile();
      this.attach(await bytesToImage(new Uint8Array(await f.arrayBuffer()), f.type), 'Eingefügtes Bild');
    });
    ta.addEventListener('keydown', (e) => {
      e.stopPropagation(); // keine Werkzeug-Kürzel beim Tippen
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); this.send(); }
      if (e.key === 'Escape') this.toggle(false);
    });
    ['pointerdown', 'wheel', 'contextmenu'].forEach((t) => el.addEventListener(t, (e) => e.stopPropagation()));
    this.initDrag(host);
    this.updateModelLabel();
    this.renderIntro();
  }

  // Fenster an der Kopfzeile verschieben; Position bleibt gespeichert, Doppelklick setzt zurück
  initDrag(host) {
    const el = this.el, head = $('.ai-head', el), KEY = 'voxelforge-ai-pos';
    const place = (x, y, save) => {
      const W = host.clientWidth, H = host.clientHeight;
      x = Math.max(0, Math.min(x, W - el.offsetWidth));
      y = Math.max(0, Math.min(y, H - Math.min(el.offsetHeight, H)));
      Object.assign(el.style, { left: `${x}px`, top: `${y}px`, bottom: 'auto', transform: 'none' });
      el.classList.add('moved');
      if (save) localStorage.setItem(KEY, JSON.stringify({ x: x / Math.max(1, W), y: y / Math.max(1, H) }));
    };
    this.resetPos = () => {
      localStorage.removeItem(KEY);
      el.classList.remove('moved');
      Object.assign(el.style, { left: '', top: '', bottom: '', transform: '' });
    };
    this.restorePos = () => {
      try {
        const p = JSON.parse(localStorage.getItem(KEY) || 'null');
        if (p) place(p.x * host.clientWidth, p.y * host.clientHeight, false);
      } catch { /* ignorieren */ }
    };
    let drag = null;
    head.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || e.target.closest('button')) return;
      const r = el.getBoundingClientRect(), hr = host.getBoundingClientRect();
      drag = { dx: e.clientX - r.left, dy: e.clientY - r.top, hx: hr.left, hy: hr.top };
      head.setPointerCapture(e.pointerId);
      el.classList.add('dragging');
      e.preventDefault();
    });
    head.addEventListener('pointermove', (e) => {
      if (drag) place(e.clientX - drag.hx - drag.dx, e.clientY - drag.hy - drag.dy, false);
    });
    const end = (e) => {
      if (!drag) return;
      drag = null;
      el.classList.remove('dragging');
      if (head.hasPointerCapture(e.pointerId)) head.releasePointerCapture(e.pointerId);
      const r = el.getBoundingClientRect(), hr = host.getBoundingClientRect();
      place(r.left - hr.left, r.top - hr.top, true);
    };
    head.addEventListener('pointerup', end);
    head.addEventListener('pointercancel', end);
    head.addEventListener('dblclick', (e) => { if (!e.target.closest('button')) this.resetPos(); });
    window.addEventListener('resize', () => { if (el.classList.contains('open') && el.classList.contains('moved')) this.restorePos(); });
  }

  toggle(open = !this.el.classList.contains('open')) {
    this.el.classList.toggle('open', open);
    if (open) this.restorePos();
    this.fab.style.display = open ? 'none' : '';
    if (open) setTimeout(() => $('#ai-text', this.el).focus(), 30);
  }

  updateModelLabel() {
    $('#ai-model', this.el).textContent = this.cfg.model ? `${PROVIDERS[this.cfg.provider].name.split(' ')[0]} · ${this.cfg.model}` : 'kein Modell gewählt';
  }

  log() { return $('#ai-log', this.el); }
  scroll() { const l = this.log(); l.scrollTop = l.scrollHeight; }

  renderIntro() {
    const l = this.log();
    l.innerHTML = `<div class="ai-msg sys">
      <p>Beschreibe, was gebaut oder geändert werden soll. Die KI läuft lokal auf deinem Rechner (Ollama oder LM Studio) – nichts geht ins Internet.</p>
      <div class="ai-chips">${EXAMPLES.map((x) => `<button class="chip">${esc(x)}</button>`).join('')}</div>
      ${this.cfg.model ? '' : '<p class="mini">Zuerst unter ⚙ einen KI-Server und ein Modell wählen.</p>'}
    </div>`;
    l.querySelectorAll('.chip').forEach((c) => c.addEventListener('click', () => { $('#ai-text', this.el).value = c.textContent; this.send(); }));
  }

  add(cls, html) {
    const d = document.createElement('div');
    d.className = `ai-msg ${cls}`;
    d.innerHTML = html;
    this.log().append(d);
    this.scroll();
    return d;
  }

  async attach(img, name) {
    this.images = [{ url: await imageToDataUrl(img), name }]; // ein Bild pro Nachricht reicht und schont den Speicher
    this.renderAttach();
    this.toggle(true);
  }

  renderAttach() {
    const a = $('#ai-attach', this.el);
    a.innerHTML = this.images.map((im, i) => `<div class="ai-thumb"><img src="${im.url}" alt=""><span class="mini">${esc(im.name)}</span><button class="icon-btn" data-i="${i}" title="Entfernen">✕</button></div>`).join('');
    a.querySelectorAll('button').forEach((b) => b.addEventListener('click', () => { this.images.splice(+b.dataset.i, 1); this.renderAttach(); }));
  }

  stop() { this.busy?.abort(); }

  /** Aktuelles Modell als Vorbild für die KI speichern */
  async teach() {
    const acts = modelToActions(this.app);
    if (!acts) return this.app.toast('Das Modell ist leer – erst etwas bauen oder korrigieren.', 'error');
    const json = JSON.stringify({ plan: '', say: '', actions: acts });
    if (json.length > 12000) return this.app.toast(`Das Modell ist zu groß als Vorbild (${acts.length} Teile). Gut geeignet sind kleinere Objekte wie Waffen, Möbel, Schilder.`, 'error', 6000);
    let name = '';
    const r = await this.app.modal(`<h2>KI anlernen</h2>
      <p class="mini">Das aktuelle Modell wird als Vorbild gespeichert (${acts.length} ${acts[0].op === 'profile' ? 'Umriss-Schichten' : 'Quader'}). Bei ähnlichen Aufträgen sieht die KI es als Beispiel und baut danach.</p>
      <label class="mini row">Was ist das? <input type="text" id="teach-name" placeholder="z. B. Karambit-Messer, Fantasy-Axt" style="flex:1"></label>`,
      ['Abbrechen', 'Speichern'], (m) => { const i = $('#teach-name', m); i.focus(); i.addEventListener('input', () => (name = i.value)); i.addEventListener('keydown', (e) => e.stopPropagation()); });
    if (r !== 1 || !name.trim()) return;
    const sayName = name.trim();
    const n = addExample(sayName, JSON.stringify({ plan: `Vorbild „${sayName}“ aus gespeichertem Beispiel`, say: `Ich baue ${sayName}.`, actions: acts }));
    this.app.toast(`Gelernt: „${sayName}“ (${n} Vorbilder gespeichert)`, 'ok');
  }

  async send() {
    const ta = $('#ai-text', this.el), images = this.images.map((x) => x.url);
    let text = ta.value.trim();
    if ((!text && !images.length) || this.busy) return;
    if (!this.cfg.model) { this.settings(); return; }
    if (!text) text = 'Baue das Objekt aus dem Bild nach.';
    ta.value = '';
    this.images = []; this.renderAttach();
    this.add('user', `${images.map((u) => `<img class="ai-msg-img" src="${u}" alt="">`).join('')}${esc(text)}`);
    const out = this.add('bot pending', '<span class="ai-dots">denkt nach</span>');
    const btn = $('#ai-send', this.el);
    btn.textContent = 'Stopp';
    const ac = (this.busy = new AbortController());
    if (!images.length && POSE_WORDS.test(text) && this.app.model.voxels.size && this.app.rigUI) {
      try {
        const rig = this.app.rig, had = rig.active, tStart = performance.now();
        const r = await this.app.rigUI.aiAnimate(text, { signal: ac.signal, onToken: (t) => { out.innerHTML = `<span class="ai-dots">plant Bewegung … ${t.length} Zeichen</span>`; } });
        out.className = 'ai-msg bot';
        if (!r) out.innerHTML = '<p>Keine Animation erstellt.</p>';
        else if (r.cancelled) out.innerHTML = '<p>Abgebrochen – nichts geändert.</p>';
        else if (!r.keys.length) out.innerHTML = `<p>${esc(r.say || 'Ich konnte daraus keine Posen machen.')}</p><p class="mini warn">Keine gültigen Posen in der Antwort. Ein größeres Modell hilft oft.</p>`;
        else {
          const names = r.keys.map((k) => esc(k.name)).join(' → ');
          out.innerHTML = `<p>${esc(r.say || 'Animation erstellt.')}</p><div class="ai-res mini">${had ? '' : 'Rig automatisch erstellt · '}${r.keys.length} Keyframes${r.loop ? ' (Schleife)' : ''} · ${this.app.anim.count} Frames · ${((performance.now() - tStart) / 1000).toFixed(1)} s</div>
            <details class="mini muted"><summary>Keyframes</summary><div>${names}</div>${r.unknown.length ? `<div class="warn">Unbekannte Knochen ignoriert: ${esc(r.unknown.join(', '))}</div>` : ''}</details>
            <button class="btn small ai-play">▶ Abspielen</button>`;
          out.querySelector('.ai-play')?.addEventListener('click', () => this.app.timeline?.togglePlay(true));
          this.app.setTool('rig');
        }
        this.history.push({ role: 'user', content: text }, { role: 'assistant', content: `(Animation: ${r?.keys?.length || 0} Keyframes)` });
      } catch (e) {
        out.className = 'ai-msg bot err';
        out.innerHTML = e.name === 'AbortError' || /Abgebrochen/.test(e.message) ? '<p>Abgebrochen.</p>' : `<p>Fehler: ${esc(e.message)}</p><p class="mini">Läuft der KI-Server (Ollama)?</p>`;
      } finally {
        this.busy = null; btn.textContent = 'Senden'; this.scroll();
      }
      return;
    }
    const learned = images.length ? [] : pickExamples(text, 2);
    const msgs = [
      { role: 'system', content: systemPrompt({ adult: !!this.cfg.adult }) },
      ...learned.flatMap((e) => [{ role: 'user', content: `AUFTRAG: ${e.prompt}` }, { role: 'assistant', content: e.reply }]),
      ...this.history.slice(-12).filter((h) => !(h.role === 'assistant' && looksLikeRefusal(h.content))),
      { role: 'user', content: `${describeScene(this.app)}\n\nAUFTRAG: ${text}${images.length ? '\n(Bild angehängt)' : ''}`, images },
    ];
    const t0 = performance.now();
    try {
      const reply = await new AIClient(this.cfg).chat(msgs, {
        signal: ac.signal,
        onToken: (t) => { out.innerHTML = `<span class="ai-dots">schreibt … ${t.length} Zeichen</span>`; },
      });
      const r = parseReply(reply);
      this.history.push({ role: 'user', content: images.length ? `[Bild] ${text}` : text }, { role: 'assistant', content: reply });
      let html = `<p>${esc(r.say || (r.actions.length ? 'Erledigt.' : reply.slice(0, 400)))}</p>`;
      if (r.parseError) html += '<p class="mini warn">Die Antwort war kein gültiges JSON – nichts geändert. Ein größeres Modell hilft oft.</p>';
      if (!r.actions.length && looksLikeRefusal(r.say || reply)) {
        html += this.cfg.adult
          ? `<p class="mini warn">Das Modell <b>${esc(this.cfg.model)}</b> blockt solche Inhalte trotz 18+-Einstellung. Unter ⚙ ein weniger gefiltertes Modell wählen (z. B. <code>qwen2.5:14b</code>) – siehe „Modelle für 18+“.</p>`
          : '<p class="mini warn">Das Modell lehnt ab. Für Spiele für Erwachsene unter ⚙ „Inhalte für Erwachsene (18+)“ einschalten und ggf. ein weniger gefiltertes Modell wählen.</p>';
      }
      if (learned.length) html += `<div class="mini muted">Gelernte Beispiele benutzt: ${learned.map((e) => '„' + esc(e.prompt.slice(0, 40)) + '“').join(', ')}</div>`;
      if (r.actions.length) {
        const res = runActions(this.app, r.actions, `KI: ${text.slice(0, 30)}`, { adult: !!this.cfg.adult });
        const changed = res.placed + res.removed > 0 || res.log.some((x) => x.startsWith('Material') || x.startsWith('Arbeits'));
        html += `<div class="ai-res mini">${res.placed ? `+${res.placed} Voxel ` : ''}${res.removed ? `−${res.removed} Voxel ` : ''}· ${r.actions.length} Aktion(en) · ${((performance.now() - t0) / 1000).toFixed(1)} s
          ${changed ? '<button class="btn small ai-undo">↶ Rückgängig</button>' : ''}
          ${changed ? '<button class="btn small ai-good" title="Dieses Ergebnis merken – bei ähnlichen Aufträgen dient es der KI als Vorbild">👍 Gut, merken</button>' : ''}</div>
          <details class="mini muted"><summary>Details</summary>${res.log.map((x) => `<div>${esc(x)}</div>`).join('')}${res.errors.map((x) => `<div class="warn">⚠ ${esc(x)}</div>`).join('')}</details>`;
        if (res.errors.length) html += `<p class="mini warn">${res.errors.length} Aktion(en) übersprungen.</p>`;
        this.app.renderMaterials?.();
      }
      out.className = 'ai-msg bot';
      out.innerHTML = html;
      out.querySelector('.ai-undo')?.addEventListener('click', (e) => { this.app.cmd('undo'); e.target.disabled = true; e.target.textContent = 'rückgängig gemacht'; });
      out.querySelector('.ai-good')?.addEventListener('click', (e) => {
        const n = addExample(text, JSON.stringify({ plan: '', say: r.say, actions: r.actions }));
        e.target.disabled = true; e.target.textContent = `gemerkt (${n})`;
      });
    } catch (e) {
      out.className = 'ai-msg bot err';
      out.innerHTML = e.name === 'AbortError' || /Abgebrochen/.test(e.message)
        ? '<p>Abgebrochen.</p>'
        : images.length && /image|vision|multimodal/i.test(e.message)
          ? `<p>Fehler: ${esc(e.message)}</p><p class="mini">Das gewählte Modell versteht keine Bilder. Ein Modell mit Bildverständnis laden, z. B. <code>ollama pull gemma3:12b</code> oder <code>qwen2.5vl:7b</code>, und unter ⚙ auswählen.</p>`
          : `<p>Fehler: ${esc(e.message)}</p><p class="mini">Läuft der KI-Server? Für Ollama: Programm starten bzw. <code>ollama serve</code>, Modell z. B. mit <code>ollama pull qwen2.5:14b</code> laden. Adresse und Modell unter ⚙ prüfen.</p>`;
    } finally {
      this.busy = null;
      btn.textContent = 'Senden';
      this.scroll();
    }
  }

  async settings() {
    const c = { ...this.cfg };
    const r = await this.app.modal(`
      <h2>KI-Assistent</h2>
      <p class="mini muted">Verbindet sich mit einem KI-Server auf deinem Rechner (oder im lokalen Netz). Es werden keine Daten ins Internet gesendet.</p>
      <label class="mini row">Server <select id="ai-prov">${Object.entries(PROVIDERS).map(([k, p]) => `<option value="${k}" ${k === c.provider ? 'selected' : ''}>${p.name}</option>`).join('')}</select></label>
      <label class="mini row">Adresse <input type="text" id="ai-url" value="${esc(c.url)}" spellcheck="false"></label>
      <div class="mini row"><span style="text-align:left">Modell</span><select id="ai-mod" style="flex:1"><option value="${esc(c.model)}">${esc(c.model || '– erst „Verbinden“ –')}</option></select>
        <button class="btn small" id="ai-test">Verbinden</button></div>
      <div class="mini" id="ai-stat"></div>
      <label class="mini row">Kreativität <input type="range" id="ai-temp" min="0" max="1" step="0.05" value="${c.temperature}"><span id="ai-temp-v">${c.temperature}</span></label>
      <label class="chk"><input type="checkbox" id="ai-adult" ${c.adult ? 'checked' : ''}> Inhalte für Erwachsene erlauben (18+)</label>
      <p class="mini muted" style="margin-top:-4px">Für Spiele für Erwachsene: erlaubt nackte erwachsene Figuren (Befehl „figure“). Junge/kindliche Figuren bleiben immer bekleidet.</p>
      <div class="mini row"><span style="text-align:left;flex:1">Gelernte Beispiele: <b id="ai-ex-n">${loadExamples().length}</b> <span class="muted">(mit 👍 gemerkt)</span></span>
        <button class="btn small" id="ai-ex-exp">Sichern</button><button class="btn small" id="ai-ex-imp">Laden</button><button class="btn small" id="ai-ex-del">Löschen</button></div>
      <details class="mini"><summary>Modelle für 18+ / bessere Genauigkeit</summary>
        <p>Manche Modelle (z. B. <code>gemma3</code>) lehnen Erwachseneninhalte grundsätzlich ab. <code>qwen2.5:14b</code> baut mit eingeschalteter 18+-Option meist ohne Ablehnung und liefert zuverlässigeres JSON. Gemma3 nur für Bild→Modell nutzen.</p>
        <p>Noch freizügiger sind „abliterated“-Varianten aus der Ollama-Bibliothek (Suchbegriff <i>abliterated</i>, z. B. Qwen 2.5 14B) – laden mit <code>ollama pull &lt;name&gt;</code>.</p>
      </details>
      <details class="mini"><summary>Einrichtung (Ollama)</summary>
        <ol>
          <li>Ollama installieren und starten.</li>
          <li>Modell laden, z. B. <code>ollama pull qwen2.5:14b</code> (16 GB Grafikspeicher) oder <code>qwen2.5:7b</code> (kleinere Karten).</li>
          <li>Hier „Verbinden“ klicken und das Modell wählen.</li>
        </ol>
        <p>LM Studio: Im Reiter „Developer“ den lokalen Server starten, Server oben auf „OpenAI-kompatibel“ stellen.</p>
      </details>`, ['Abbrechen', 'Speichern'], (m) => {
      const prov = $('#ai-prov', m), url = $('#ai-url', m), stat = $('#ai-stat', m), sel = $('#ai-mod', m);
      prov.addEventListener('change', () => { if (Object.values(PROVIDERS).some((p) => p.url === url.value)) url.value = PROVIDERS[prov.value].url; });
      $('#ai-temp', m).addEventListener('input', (e) => ($('#ai-temp-v', m).textContent = e.target.value));
      const test = async () => {
        stat.textContent = 'Verbinde …'; stat.className = 'mini';
        try {
          const list = await new AIClient({ provider: prov.value, url: url.value.trim() }).listModels();
          if (!list.length) { stat.textContent = 'Verbunden, aber keine Modelle installiert.'; stat.className = 'mini warn'; return; }
          const cur = sel.value;
          sel.innerHTML = list.map((x) => `<option value="${esc(x.id)}">${esc(x.id)}${x.size ? ` (${(x.size / 1e9).toFixed(1)} GB)` : ''}</option>`).join('');
          sel.value = list.some((x) => x.id === cur) ? cur : list[0].id;
          stat.textContent = `✓ Verbunden – ${list.length} Modell(e)`; stat.className = 'mini ok';
        } catch (e) { stat.textContent = `✗ ${e.message}`; stat.className = 'mini warn'; }
      };
      $('#ai-test', m).addEventListener('click', test);
      $('#ai-ex-del', m).addEventListener('click', () => { saveExamples([]); $('#ai-ex-n', m).textContent = '0'; });
      $('#ai-ex-exp', m).addEventListener('click', () => {
        const blob = new Blob([JSON.stringify(loadExamples(), null, 1)], { type: 'application/json' });
        const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'voxelforge-ki-beispiele.json'; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
      });
      $('#ai-ex-imp', m).addEventListener('click', () => {
        const inp = document.createElement('input'); inp.type = 'file'; inp.accept = '.json,application/json';
        inp.onchange = async () => {
          try {
            const add = JSON.parse(await inp.files[0].text());
            if (!Array.isArray(add)) throw new Error('keine Liste');
            const cur = loadExamples(), seen = new Set(cur.map((e) => e.prompt.toLowerCase()));
            for (const e of add) if (e?.prompt && e?.reply && !seen.has(String(e.prompt).toLowerCase())) cur.push({ prompt: String(e.prompt), reply: String(e.reply), at: e.at || Date.now() });
            saveExamples(cur); $('#ai-ex-n', m).textContent = String(loadExamples().length);
          } catch (err) { stat.textContent = `✗ Beispiele: ${err.message}`; }
        };
        inp.click();
      });
      test();
    });
    if (r !== 1) return;
    this.cfg = { provider: $('#ai-prov').value, url: $('#ai-url').value.trim(), model: $('#ai-mod').value, temperature: +$('#ai-temp').value, adult: $('#ai-adult').checked };
    saveAIConfig(this.cfg);
    this.updateModelLabel();
    this.renderIntro();
  }
}
