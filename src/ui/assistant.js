// Chat-Panel des KI-Bau-Assistenten (unten in der 3D-Ansicht)
import { AIClient, PROVIDERS, loadAIConfig, saveAIConfig, systemPrompt, describeScene, parseReply, runActions, pickExamples, addExample, loadExamples, saveExamples, looksLikeRefusal, modelToActions, salvageActions, QUALITY, detailHint, refinePrompt, IMAGE_ANALYSIS_PROMPT } from '../core/ai.js';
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
        <select id="ai-q" class="ai-q" title="Qualität: Schnell = ein Durchgang · Gründlich = feine Details + Selbstkontrolle · Maximal = zwei Kontrollrunden, mit Bildmodell auch Sichtprüfung">${Object.entries(QUALITY).map(([k, q]) => `<option value="${k}">${q.name}</option>`).join('')}</select>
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
    const qs = $('#ai-q', el);
    qs.value = QUALITY[this.cfg.quality] ? this.cfg.quality : 'good';
    qs.addEventListener('change', () => { this.cfg.quality = qs.value; saveAIConfig(this.cfg); });
    qs.addEventListener('pointerdown', (e) => e.stopPropagation());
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
    const t0 = performance.now();
    const Q = QUALITY[this.cfg.quality] || QUALITY.good;
    const client = new AIClient(this.cfg);
    const status = (t) => { out.innerHTML = `<span class="ai-dots">${t}</span>`; };
    const tick = (label) => (t) => status(`${label} … ${t.length} Zeichen · ${((performance.now() - t0) / 1000).toFixed(0)} s`);
    const steps = 1 + Q.passes;
    // Anfrage mit einem zweiten Versuch, falls die KI in eine Endlos-Wiederholung gerät
    const ask = async (m, o) => {
      try { return await client.chat(m, o); } catch (e) {
        if (e.code !== 'LOOP' || ac.signal.aborted) throw e;
        // vollständige Aktionen vor der Wiederholung behalten, statt alles neu anzufragen
        if (e.partial && salvageActions(e.partial).length) return e.partial;
        return client.chat(m, { ...o, repeatPenalty: 1.18, temperature: Math.min(1, (o.temperature ?? this.cfg.temperature) + 0.2) });
      }
    };
    try {
      // Bildmodell: eigenes (gemma3 …) oder das Hauptmodell, wenn es Bilder versteht
      let visionModel = null;
      if (images.length || Q.vision) {
        if (this.cfg.visionModel) visionModel = this.cfg.visionModel;
        else if ((await client.capabilities())?.includes('vision')) visionModel = this.cfg.model;
      }
      // 1) Bild zuerst genau analysieren lassen (Teile, Proportionen, Farben)
      let analysis = '';
      if (images.length && Q.passes > 0) {
        const a = await ask([{ role: 'user', content: `${IMAGE_ANALYSIS_PROMPT}\n\nZusatz vom Nutzer: ${text}`, images }], { signal: ac.signal, model: visionModel || undefined, temperature: 0.2, onToken: tick('analysiert Bild') });
        analysis = a.trim().slice(0, 3000);
      }
      // 2) Bauen
      const learned = images.length ? [] : pickExamples(text, 2);
      const hint = detailHint(Q.detail);
      const msgs = [
        { role: 'system', content: systemPrompt({ adult: !!this.cfg.adult }) },
        ...learned.flatMap((e) => [{ role: 'user', content: `AUFTRAG: ${e.prompt}` }, { role: 'assistant', content: e.reply }]),
        ...this.history.slice(-12).filter((h) => !(h.role === 'assistant' && looksLikeRefusal(h.content))),
        { role: 'user', content: `${describeScene(this.app)}\n\nAUFTRAG: ${text}${images.length ? '\n(Bild angehängt)' : ''}${analysis ? `\n\nBILDANALYSE (genau so nachbauen):\n${analysis}` : ''}${hint ? `\n\n${hint}` : ''}`, images: analysis && visionModel !== this.cfg.model ? [] : images },
      ];
      const reply = await ask(msgs, { signal: ac.signal, onToken: tick(steps > 1 ? `Schritt 1/${steps}: baut` : 'schreibt') });
      const r = parseReply(reply);
      this.history.push({ role: 'user', content: images.length ? `[Bild] ${text}` : text }, { role: 'assistant', content: reply });
      const allActions = [...r.actions], rounds = [];
      let placed = 0, removed = 0, undoCount = 0, log = [], errors = [];
      const protect = new Set();
      const apply = (acts, label, refine = false) => {
        const before = this.app.model.undoStack.length;
        const res = runActions(this.app, acts, label, { adult: !!this.cfg.adult, protect, task: text, refine, mirror: this.mirrorFn() });
        const changed = this.app.model.undoStack.length > before;
        if (changed) undoCount++;
        placed += res.placed; removed += res.removed; log = log.concat(res.log); errors = errors.concat(res.errors);
        this.app.renderMaterials?.();
        return changed;
      };
      if (r.actions.length) apply(r.actions, `KI: ${text.slice(0, 30)}`);
      // 3) Selbstkontrolle: Ergebnis ansehen und nachbessern
      if (r.actions.length && placed > 0) {
        let plan = String(reply.match(/"plan"\s*:\s*"((?:[^"\\]|\\.)*)"/)?.[1] || '').slice(0, 800);
        for (let i = 1; i <= Q.passes; i++) {
          if (ac.signal.aborted) break;
          let shot = [];
          if (Q.vision && visionModel) shot = [await this.snapshot()];
          const rq = refinePrompt(text, plan, i, Q.passes, shot.length > 0);
          let rr;
          try { rr = await ask([
            { role: 'system', content: systemPrompt({ adult: !!this.cfg.adult }) },
            { role: 'user', content: `${describeScene(this.app)}\n\n${rq}${hint ? `\n\n${hint}` : ''}`, images: shot },
          ], { signal: ac.signal, model: shot.length ? visionModel : undefined, temperature: 0.3, maxTokens: 3072, onToken: tick(`Schritt ${i + 1}/${steps}: prüft und verfeinert`) }); }
          catch (e) { if (e.code === 'LOOP') { rounds.push({ say: 'Kontrolle abgebrochen (Wiederholung)', n: 0 }); break; } throw e; }
          const fr = parseReply(rr);
          const fix = fr.actions.filter((x) => !/^(clear|resize)$/i.test(String(x.op || x.action || '')));
          rounds.push({ say: fr.say, n: fix.length });
          if (!fix.length) break;
          apply(fix, `KI verfeinert ${i}`, true);
          allActions.push(...fix);
          plan = '';
        }
      }
      // Ergebnis anzeigen
      let html = `<p>${esc(r.say || (r.actions.length ? 'Erledigt.' : reply.slice(0, 400)))}</p>`;
      if (r.parseError) html += '<p class="mini warn">Die Antwort war kein gültiges JSON – nichts geändert. Ein größeres Modell hilft oft.</p>';
      if (r.salvaged) html += '<p class="mini muted">Antwort war abgeschnitten – die vollständigen Aktionen wurden trotzdem ausgeführt.</p>';
      if (!r.actions.length && looksLikeRefusal(r.say || reply)) {
        html += this.cfg.adult
          ? `<p class="mini warn">Das Modell <b>${esc(this.cfg.model)}</b> blockt solche Inhalte trotz 18+-Einstellung. Unter ⚙ ein weniger gefiltertes Modell wählen (z. B. <code>qwen2.5:14b</code>) – siehe „Modelle für 18+“.</p>`
          : '<p class="mini warn">Das Modell lehnt ab. Für Spiele für Erwachsene unter ⚙ „Inhalte für Erwachsene (18+)“ einschalten und ggf. ein weniger gefiltertes Modell wählen.</p>';
      }
      if (rounds.length) html += `<div class="mini muted">Selbstkontrolle: ${rounds.map((x, i) => `${i + 1}. ${x.n ? `${x.n} Verbesserung(en)` : 'passt'}${x.say ? ` – ${esc(x.say.slice(0, 120))}` : ''}`).join(' · ')}</div>`;
      if (analysis) html += `<details class="mini muted"><summary>Bildanalyse</summary><pre class="ai-pre">${esc(analysis)}</pre></details>`;
      if (learned.length) html += `<div class="mini muted">Gelernte Beispiele benutzt: ${learned.map((e) => '„' + esc(e.prompt.slice(0, 40)) + '“').join(', ')}</div>`;
      if (allActions.length) {
        html += `<div class="ai-res mini">${placed ? `+${placed} Voxel ` : ''}${removed ? `−${removed} Voxel ` : ''}· ${allActions.length} Aktion(en) · ${((performance.now() - t0) / 1000).toFixed(1)} s
          ${undoCount ? '<button class="btn small ai-undo">↶ Rückgängig</button>' : ''}
          ${undoCount ? '<button class="btn small ai-refine" title="Noch eine Runde: die KI sieht sich das Ergebnis an und bessert nach">✨ Verfeinern</button>' : ''}
          ${undoCount ? '<button class="btn small ai-good" title="Dieses Ergebnis merken – bei ähnlichen Aufträgen dient es der KI als Vorbild">👍 Gut, merken</button>' : ''}</div>
          <details class="mini muted"><summary>Details</summary>${log.map((x) => `<div>${esc(x)}</div>`).join('')}${errors.map((x) => `<div class="warn">⚠ ${esc(x)}</div>`).join('')}</details>`;
        if (errors.length) html += `<p class="mini warn">${errors.length} Aktion(en) übersprungen.</p>`;
      }
      out.className = 'ai-msg bot';
      out.innerHTML = html;
      out.querySelector('.ai-undo')?.addEventListener('click', (e) => { for (let i = 0; i < undoCount; i++) this.app.cmd('undo'); e.target.disabled = true; e.target.textContent = 'rückgängig gemacht'; });
      out.querySelector('.ai-refine')?.addEventListener('click', (e) => { e.target.disabled = true; this.refine(text); });
      out.querySelector('.ai-good')?.addEventListener('click', (e) => {
        const n = addExample(text, JSON.stringify({ plan: '', say: r.say, actions: allActions }));
        e.target.disabled = true; e.target.textContent = `gemerkt (${n})`;
      });
    } catch (e) {
      out.className = 'ai-msg bot err';
      out.innerHTML = e.name === 'AbortError' || /Abgebrochen/.test(e.message)
        ? '<p>Abgebrochen.</p>'
        : images.length && /image|vision|multimodal/i.test(e.message)
          ? `<p>Fehler: ${esc(e.message)}</p><p class="mini">Das gewählte Modell versteht keine Bilder. Ein Modell mit Bildverständnis laden, z. B. <code>ollama pull gemma3:12b</code>, und unter ⚙ als „Bildmodell“ auswählen.</p>`
          : `<p>Fehler: ${esc(e.message)}</p><p class="mini">Läuft der KI-Server? Für Ollama: Programm starten bzw. <code>ollama serve</code>, Modell z. B. mit <code>ollama pull qwen2.5:14b</code> laden. Adresse und Modell unter ⚙ prüfen.</p>`;
    } finally {
      this.busy = null;
      btn.textContent = 'Senden';
      this.scroll();
    }
  }

  /** Spiegel-Funktion, wenn „Auch die KI baut gespiegelt“ an ist */
  mirrorFn() {
    const st = this.app.state, sym = st.symmetry;
    if (!st.symAI || !(sym.x || sym.y || sym.z) || !this.app.viewport) return null;
    return (c) => this.app.viewport.symCells(c);
  }

  /** Bild der 3D-Ansicht (schräg von vorne) für die Sichtprüfung */
  async snapshot() {
    const vp = this.app.viewport;
    vp.frame();
    vp.setView('iso');
    const url = vp.screenshot();
    const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = url; });
    return imageToDataUrl(img);
  }

  /** Eine weitere Verfeinerungs-Runde für den letzten Auftrag */
  refine(task) {
    const ta = $('#ai-text', this.el);
    ta.value = `Verfeinere das Modell (${task}): prüfe es kritisch und ergänze fehlende Merkmale und Feinheiten. Nichts neu bauen, nur verbessern.`;
    this.send();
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
      <div class="mini row"><span style="text-align:left" title="Modell mit Bildverständnis (z. B. gemma3:12b) – analysiert angehängte Bilder und prüft bei „Maximal“ das Ergebnis per Bild">Bildmodell</span><select id="ai-vis" style="flex:1"><option value="${esc(c.visionModel || '')}">${esc(c.visionModel || '– keins (Hauptmodell) –')}</option></select></div>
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
          const vis = $('#ai-vis', m), vcur = vis.value;
          vis.innerHTML = '<option value="">– keins (Hauptmodell) –</option>' + list.map((x) => `<option value="${esc(x.id)}">${esc(x.id)}</option>`).join('');
          vis.value = list.some((x) => x.id === vcur) ? vcur : (list.find((x) => /gemma3|llava|vl|vision|minicpm/i.test(x.id))?.id || '');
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
    this.cfg = { provider: $('#ai-prov').value, url: $('#ai-url').value.trim(), model: $('#ai-mod').value, temperature: +$('#ai-temp').value, adult: $('#ai-adult').checked, visionModel: $('#ai-vis').value, quality: this.cfg.quality || 'good' };
    saveAIConfig(this.cfg);
    this.updateModelLabel();
    this.renderIntro();
  }
}
