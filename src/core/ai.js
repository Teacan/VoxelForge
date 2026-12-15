// Lokaler KI-Bau-Assistent: Anbindung an Ollama oder OpenAI-kompatible Server (LM Studio, llama.cpp, Jan …)
// Das Modell antwortet mit JSON-Aktionen; diese werden hier geprüft und als EIN Undo-Schritt ausgeführt.
// Es wird nie Code aus der KI-Antwort ausgeführt.
import { key, unkey } from './model.js';
import { boxCells, lineCells, ellipsoidCells, generate, GENERATORS, transforms } from './ops.js';
import { hexToRgb, rgbToHex } from './materials.js';
import { figureCells, FIGURE_COLORS } from './gen-figure.js';
import { itemCells, ITEM_COLORS, ITEM_ROLE_NAMES, ITEM_TYPES } from './gen-items.js';

const native = window.native;

export const AI_DEFAULTS = {
  provider: 'ollama', // 'ollama' | 'openai'
  url: 'http://localhost:11434',
  model: '',
  quality: 'good', // 'fast' | 'good' | 'best' – Detailgrad + Selbstkontrolle
  visionModel: '', // optional: Modell mit Bildverständnis für Bildanalyse und Sichtprüfung
  temperature: 0.3,
};
export const PROVIDERS = {
  ollama: { name: 'Ollama', url: 'http://localhost:11434' },
  openai: { name: 'OpenAI-kompatibel (LM Studio, llama.cpp, Jan …)', url: 'http://localhost:1234' },
};

export function loadAIConfig() {
  try { return { ...AI_DEFAULTS, ...JSON.parse(localStorage.getItem('voxelforge-ai') || '{}') }; } catch { return { ...AI_DEFAULTS }; }
}
export function saveAIConfig(c) { localStorage.setItem('voxelforge-ai', JSON.stringify(c)); }

// ---------- HTTP (in der Desktop-App über den Hauptprozess, sonst fetch) ----------
let reqId = 0;
async function http(url, { method = 'GET', body, onChunk, signal } = {}) {
  if (native?.aiRequest) {
    const id = ++reqId;
    const off = onChunk ? native.onAIChunk(id, onChunk) : null;
    const abort = () => native.aiAbort(id);
    signal?.addEventListener('abort', abort);
    try {
      const r = await native.aiRequest(id, { url, method, body: body ? JSON.stringify(body) : undefined, stream: !!onChunk });
      if (!r.ok) throw new Error(r.error || `HTTP ${r.status}`);
      return r.text;
    } finally { off?.(); signal?.removeEventListener('abort', abort); }
  }
  let res;
  try {
    res = await fetch(url, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined, signal });
  } catch (e) {
    if (e.name === 'AbortError') throw e;
    let host = url; try { host = new URL(url).host; } catch { /* egal */ }
    throw new Error(`Keine Verbindung zu ${host} – läuft der KI-Server? (Im Browser-Modus muss er außerdem Anfragen von dieser Seite erlauben, bei Ollama: OLLAMA_ORIGINS)`);
  }
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
  if (!onChunk) return res.text();
  const rd = res.body.getReader(), dec = new TextDecoder();
  let all = '';
  for (;;) {
    const { done, value } = await rd.read();
    if (done) break;
    const t = dec.decode(value, { stream: true });
    all += t; onChunk(t);
  }
  return all;
}

const trimUrl = (u) => u.replace(/\/+$/, '').replace(/\/v1$/, '');

/** erkennt Endlos-Wiederholungen am Ende des Textes (ein kurzes Stück 30× und öfter hintereinander) */
export function isLooping(t) {
  // ein einzelnes Raster mit über 80 Zeilen ist praktisch immer eine Endlosschleife
  const r = t.lastIndexOf('"rows"');
  if (r >= 0 && t.indexOf(']', r + 8) < 0 && (t.slice(r).match(/","/g) || []).length > 80) return true;
  const tail = t.slice(-2400);
  for (let L = 3; L <= 160; L++) {
    const u = tail.slice(-L);
    let k = 0, i = tail.length;
    while (i >= L && tail.slice(i - L, i) === u) { k++; i -= L; }
    if ((L <= 40 && k >= 30 && k * L >= 600) || (L > 40 && k >= 14)) return true;
  }
  return false;
}

export class AIClient {
  constructor(cfg) { this.cfg = cfg; }

  async listModels() {
    const base = trimUrl(this.cfg.url);
    if (this.cfg.provider === 'ollama') {
      const d = JSON.parse(await http(`${base}/api/tags`));
      return (d.models || []).map((m) => ({ id: m.name, size: m.size }));
    }
    const d = JSON.parse(await http(`${base}/v1/models`));
    return (d.data || []).map((m) => ({ id: m.id }));
  }

  /** Chat mit Streaming. onToken(text) bekommt den bisherigen Gesamttext. */
  /** messages[i].images: optionale Bilder als data:-URLs (nur Modelle mit Bildverständnis) */
  /** Fähigkeiten eines Ollama-Modells (z. B. 'vision'); null, wenn unbekannt */
  async capabilities(model = this.cfg.model) {
    if (this.cfg.provider !== 'ollama' || !model) return null;
    try {
      const d = JSON.parse(await http(`${trimUrl(this.cfg.url)}/api/show`, { method: 'POST', body: { model } }));
      return d.capabilities || (d.projector_info ? ['completion', 'vision'] : ['completion']);
    } catch { return null; }
  }

  async chat(messages, { onToken, signal, model, temperature, json = true, repeatPenalty = 1.05, maxTokens = 4096 } = {}) {
    const base = trimUrl(this.cfg.url);
    // eigener Abbruch, damit Endlos-Wiederholungen gestoppt werden können
    const lc = new AbortController();
    let looped = false;
    if (signal) { if (signal.aborted) lc.abort(); else signal.addEventListener('abort', () => lc.abort()); }
    messages = messages.map((msg) => {
      if (!msg.images?.length) return { role: msg.role, content: msg.content };
      if (this.cfg.provider === 'ollama') return { role: msg.role, content: msg.content, images: msg.images.map((u) => u.replace(/^data:[^,]*,/, '')) };
      return { role: msg.role, content: [{ type: 'text', text: msg.content }, ...msg.images.map((u) => ({ type: 'image_url', image_url: { url: u } }))] };
    });
    let text = '', buf = '';
    const ollama = this.cfg.provider === 'ollama';
    const onChunk = (chunk) => {
      buf += chunk;
      const lines = buf.split('\n');
      buf = lines.pop();
      for (let l of lines) {
        l = l.trim();
        if (!l) continue;
        if (!ollama) { if (!l.startsWith('data:')) continue; l = l.slice(5).trim(); if (l === '[DONE]') continue; }
        try {
          const j = JSON.parse(l);
          if (j.error) throw new Error(typeof j.error === 'string' ? j.error : j.error.message);
          text += ollama ? j.message?.content || '' : j.choices?.[0]?.delta?.content || '';
        } catch (e) { if (e.message && !e.message.includes('JSON')) throw e; }
      }
      onToken?.(text);
      if (!looped && text.length > 1500 && text.length % 8 < 4 && isLooping(text)) { looped = true; lc.abort(); }
    };
    try {
    if (ollama) {
      await http(`${base}/api/chat`, {
        method: 'POST', signal: lc.signal, onChunk,
        body: { model: model || this.cfg.model, messages, stream: true, ...(json ? { format: 'json' } : {}), keep_alive: '30m', options: { temperature: temperature ?? this.cfg.temperature, num_ctx: 12288, num_predict: maxTokens, repeat_penalty: repeatPenalty } },
      });
    } else {
      await http(`${base}/v1/chat/completions`, {
        method: 'POST', signal: lc.signal, onChunk,
        body: { model: model || this.cfg.model || undefined, messages, stream: true, temperature: temperature ?? this.cfg.temperature, max_tokens: maxTokens, frequency_penalty: repeatPenalty > 1.05 ? 0.3 : 0 },
      });
    }
    } catch (e) {
      if (!looped) throw e;
    }
    if (looped) { const err = new Error('Die KI hat sich in einer Wiederholung verfangen'); err.code = 'LOOP'; err.partial = text; throw err; }
    if (buf.trim()) onChunk('\n');
    return text;
  }
}

// ---------- Prompt ----------
export function systemPrompt(opts = {}) {
  const gens = Object.entries(GENERATORS).map(([id, g]) => `${id} (${Object.keys(g.params).join(', ')})`).join('; ');
  return `Du bist der Bau-Assistent im Voxel-Editor "VoxelForge". Du baust und änderst Voxel-Modelle, indem du Aktionen als JSON zurückgibst.

KOORDINATEN: ganze Zahlen. x = rechts, y = OBEN (Boden ist y=0), z = Tiefe. Erlaubt ist 0 bis Größe-1 je Achse.
MATERIAL: Index (Zahl), Name (Text) oder Farbe "#rrggbb". Ohne Angabe wird das gewählte Material benutzt.
Bleib bei den vorhandenen neutralen Materialien, außer der Nutzer wünscht ausdrücklich Farben – dann zuerst add_material.

ANTWORTE IMMER NUR mit einem JSON-Objekt, ohne Text davor oder danach:
{"plan": "Maße und Teile in Stichworten", "say": "kurze Antwort auf Deutsch", "actions": [ ... ]}
Schreib zuerst "plan": Gesamtgröße, Teile und ihre Koordinaten. Erst dann die Aktionen.

FERTIGE BAUTEILE (immer bevorzugen – sie rechnen Dach, Tür und Fenster exakt):
- {"op":"house","center":[x,z],"width":14,"depth":10,"wall_height":7,"roof":"gable|hip|flat|none","ridge":"x|z","overhang":1,"door":"front|back|left|right"|false,"windows":2,"side_windows":true,"chimney":false}   windows = Fenster je Wand vorne/hinten
  Hohles Haus auf dem Boden. front = Seite mit großem z („davor“ = größeres z, „dahinter“ = kleineres z, „daneben“ = links/rechts in x mit 2–3 Voxel Abstand). Optional: "from":[x,y,z],"to":[x,y,z] statt center/width/depth (y = Unterkante), "door_width", "door_height", "door_offset", "window_size", "window_sides":["front","left"], "wall_material", "roof_material", "door_material", "window_material" (ohne = Fensterloch), "frame_material" (Eckbalken).
  Für mehrere Gebäude oder Anbauten: mehrere house-Aktionen mit verschiedenen center.
  Dachformen: gable = Satteldach, hip = Walmdach, pyramid = Zeltdach, flat = Flachdach.
- {"op":"fence","side":"front|back|left|right","height":2,"material":0}   Zaun an einer Seite des zuletzt gebauten Hauses (Position rechnet das Tool). Freier Zaun: "from":[x,z],"to":[x,z] statt side.
  Auch Generatoren können "side" statt "at" nutzen: {"op":"generate","generator":"tree","side":"right"} = Baum neben dem Haus.
  Bei Dingen um ein Haus herum IMMER "side" benutzen, keine eigenen Koordinaten.
- {"op":"roof","from":[x,y,z],"to":[x,y,z],"style":"gable|hip|flat","ridge":"x|z","overhang":1,"material":0}   Dach über beliebiger Grundfläche, y = Unterkante (z. B. auf einem Turm)

FIGUREN (Menschen, Charaktere, Körper, Krieger, NPCs): IMMER "figure" – nie aus Quadern zusammensetzen:
- {"op":"figure","center":[x,z],"height":32,"body":0.5,"weight":0.4,"muscle":0.3,"chest":0,"belly":0.1,"butt":0.3,"head":1,"legs":0.5,"hair":"short|long|ponytail|none","beard":"none|short|long","clothing":"casual|dress|armor|underwear__NUDE__","arms":"down|tpose","colors":{"skin":"#e0ac8a","hair":"#3b2a1e","top":"#3a6ea5","bottom":"#2b2f3a","shoes":"#1f1f22"}}
  Werte 0 bis 1: body 0 = männlich, 1 = weiblich; weight = dünn→dick; muscle = schmal→muskulös; chest = Oberweite; belly = Bauch; butt = Gesäß; legs = Beinlänge (0 kurz, 1 lang); head = Kopfgröße (1 normal). height = Voxel-Höhe (passt sich dem Arbeitsbereich an). Die Figur ist direkt fürs Rig/Animation geeignet.
  "colors" NUR für Farben, die der Nutzer nennt (Haar-/Bartfarbe = "hair"). Sonst weglassen – die Standardfarben (Hautton usw.) sind passend. Nie Weiß/Grau als Hautfarbe.
  Zwerge: height 18–22, weight 0.7, legs 0.1, head 1.3, beard "long". Riesen/Orks: muscle 0.9, weight 0.7. Kinder: "age":"child".
  Mehrere Figuren: mehrere figure-Aktionen mit verschiedenen center (mind. 10 Abstand).

WAFFEN, SCHILDE, MÖBEL (fertige, exakt gerechnete Formen – IMMER bevorzugen):
- {"op":"item","type":"sword","center":[x,z],"length":32,"style":"simple|fantasy","colors":{"metal":"#b9bec6","handle":"#6b4a2b"}}
  type: sword (Schwert), dagger (Dolch/Messer), axe (Axt; "double":true = Doppelaxt), hammer, mace (Streitkolben), spear (Speer/Lanze), staff (Magierstab), bow (Bogen), shield (Schild; "shape":"round|kite"), chest (Truhe), barrel (Fass), crate (Kiste), table, chair, bed, torch (Fackel), shelf (Bücherregal).
  length = Größe in Voxeln (Waffen = Gesamtlänge, Möbel = Breite bzw. Höhe). style "fantasy" = verziert mit Edelstein, Gold, Dorn. "orient":"flat" = liegt auf dem Boden.
  colors (optional, nur wenn gewünscht): metal, edge (Schneide), dark, iron, handle, wrap (Griffwicklung), gold, gem, wood, wood_dark, cloth, pad, string.
  "double":true bei zweischneidig/Doppelaxt/Doppelklinge. Farbwünsche über "colors", NIE ein profile über das item zeichnen – es ist schon fertig. Ergänzungen nur daneben (Ständer, Scheide, Runen mit einzelnen voxels).

ANDERE FLACHE DINGE UND UMRISSE (Messer- und Klingenformen, die item nicht kennt, Schilder, Buchstaben, Logos, Blätter, Silhouetten, Pixelbilder): IMMER "profile" – du ZEICHNEST die Form als Zeichenraster, das Tool setzt die Voxel:
- {"op":"profile","plane":"xy","at":[x,y,z],"depth":1,"legend":{"b":"#c9ced6","h":"#3a2a20"},"rows":["....bb..","...bbb..","hhhbb..."]}
  rows: jede Zeile ein Text, alle gleich lang. "." = leer, jedes andere Zeichen = Material aus legend (Name, Index oder "#rrggbb").
  plane "xy" = steht aufrecht (Spalten = x, oberste Zeile = oben); "zy" = aufrecht seitlich (Spalten = z); "xz" = liegt flach auf dem Boden (Spalten = x, Zeilen = z von hinten nach vorne). depth = Dicke. Ohne "at" wird es mittig auf den Boden gelegt.
  Zeichne VOLLE, GEFÜLLTE Flächen – keine Umrisslinien mit Lücken innen. Eine Klinge ist z. B. 2–4 Zeichen breit und durchgehend gefüllt.
  Zeichne genau und groß genug (20–48 Spalten), damit die Form erkennbar ist. Lange Dinge (Schwert, Speer) aufrecht mit plane "xy": Spitze oben, Griff unten. Für dickere Mitte: zweites profile mit kleinerem Teil und versetztem "at".

AKTIONEN:
- {"op":"box","from":[x,y,z],"to":[x,y,z],"material":0,"hollow":false}   gefüllter Quader (hollow = nur Hülle)
- {"op":"erase_box","from":[x,y,z],"to":[x,y,z]}
- {"op":"sphere","center":[x,y,z],"radius":r,"material":0,"hollow":false}   (statt radius auch "radii":[rx,ry,rz])
- {"op":"cylinder","base":[x,y,z],"radius":r,"height":h,"axis":"y","material":0,"hollow":false}   base = Mitte der Grundfläche
- {"op":"cone","base":[x,y,z],"radius":r,"height":h,"material":0}
- {"op":"pyramid","base":[x,y,z],"size":s,"material":0}   Stufenpyramide, base = Mitte unten
- {"op":"line","from":[x,y,z],"to":[x,y,z],"thickness":1,"material":0}
- {"op":"voxels","positions":[[x,y,z],...],"material":0}   einzelne Voxel (sparsam benutzen)
- {"op":"erase","positions":[[x,y,z],...]}
- {"op":"generate","generator":"tree","params":{...},"at":[x,z]}   Generator an Position x,z auf dem Boden: ${gens}
- {"op":"transform","name":"mirror|symmetrize|rotate|center|hollow|scale2|halve","axis":"x|y|z"}   auf das ganze Modell
- {"op":"shift","by":[dx,dy,dz]}
- {"op":"replace_material","from":0,"to":1}
- {"op":"add_material","name":"Dachrot","color":"#a33a2a"}
- {"op":"clear"}   alles löschen
- {"op":"resize","size":[x,y,z]}   Arbeitsbereich ändern (max. 256)

REGELN:
- Bevorzuge wenige große Formen (box, cylinder …) statt vieler Einzelvoxel.
- Spätere Aktionen überschreiben frühere: erst Grundform, dann mit erase_box aushöhlen (Türen, Fenster).
- Plane Proportionen passend zur Arbeitsbereichsgröße und stelle Objekte auf den Boden (y=0) oder auf vorhandene Teile.
- Nennt der Nutzer eine Farbe („rotes Dach“, „blaue Tür“), gib sie direkt als "#rrggbb" an, z. B. "roof_material":"#a33a2a" – das Material wird automatisch angelegt.
- Häuser, Hütten, Scheunen, Läden: IMMER "house" (nie aus einzelnen Quadern zusammensetzen). Danach höchstens Extras (Zaun, Baum, Weg) mit box/generate.
- Ein Quader von [0,0,0] bis [9,4,9] ist 10 breit, 5 hoch, 10 tief (beide Enden zählen mit).
- Bei Fragen ohne Bauwunsch: "actions": [].

BEISPIEL „kleines Haus mit Satteldach, Tür und zwei Fenstern“ (Arbeitsbereich 32×32×32):
{"plan":"Haus 12 breit, 9 tief, Wände 6 hoch, Mitte x=16 z=16, Satteldach First x, Tür vorne, je 2 Fenster vorne und hinten","say":"Ich baue ein kleines Haus mit Satteldach, Tür und zwei Fenstern.","actions":[{"op":"house","center":[16,16],"width":12,"depth":9,"wall_height":6,"roof":"gable","door":"front","windows":2,"side_windows":false}]}

BEISPIEL „Karambit-Messer“:
{"plan":"Karambit liegt flach: Ring hinten links, Griff, Parierstück, gebogene Klinge nach unten. Raster 26×9, plane xz, Mitte des Arbeitsbereichs","say":"Ich baue ein Karambit-Messer.","actions":[{"op":"add_material","name":"Stahl","color":"#c9ced6"},{"op":"add_material","name":"Griff","color":"#2c2622"},{"op":"profile","plane":"xz","depth":1,"legend":{"o":"Stahl","h":"Griff","g":"#55585e","b":"Stahl"},"rows":[".ooo......................","o...ohhhhhhhhhhhg.........","o...ohhhhhhhhhhhgbbbbb....","o...ohhhhhhhhhhhgbbbbbbb..",".ooo............gbbbbbbbb.","..................bbbbbbbb","....................bbbbbb",".......................bbb",".........................b"]}]}

BEISPIEL „Schwert“ (aufrecht, Spitze oben):
{"plan":"Schwert 7 breit, 24 hoch, plane xy, Mitte","say":"Hier ist ein Schwert.","actions":[{"op":"profile","plane":"xy","depth":1,"legend":{"b":"#c9ced6","g":"#b8902c","h":"#4a3020"},"rows":["...b...","..bbb..","..bbb..","..bbb..","..bbb..","..bbb..","..bbb..","..bbb..","..bbb..","..bbb..","..bbb..","..bbb..","..bbb..","..bbb..","..bbb..","..bbb..","ggggggg",".ggggg.","...h...","...h...","...h...","...h...","..ggg..","..ggg.."]}]}

BEISPIEL „Kriegerin mit langen Haaren“:
{"plan":"Figur 30 hoch in der Mitte, weiblich, muskulös, Rüstung","say":"Hier ist eine Kriegerin in Rüstung.","actions":[{"op":"figure","center":[16,16],"height":30,"body":0.9,"muscle":0.7,"weight":0.4,"chest":0.4,"butt":0.4,"hair":"long","clothing":"armor","colors":{"hair":"#b5462a"}}]}

BEISPIEL „Tisch“:
{"plan":"Platte 10×1×6 auf Höhe 5, vier Beine 1×5×1 an den Ecken","say":"Hier ist ein Tisch.","actions":[{"op":"box","from":[11,5,13],"to":[20,5,18]},{"op":"box","from":[11,0,13],"to":[11,4,13]},{"op":"box","from":[20,0,13],"to":[20,4,13]},{"op":"box","from":[11,0,18],"to":[11,4,18]},{"op":"box","from":[20,0,18],"to":[20,4,18]}]}
- Ist ein BILD angehängt: Erkenne das Hauptobjekt, schätze seine Proportionen und baue es aus wenigen Grundformen nach (Rumpf, Dach, Räder, Arme …). Lege dafür passende Materialien mit den Farben aus dem Bild an (add_material) und nenne in "say" kurz, was du erkannt hast.${opts.adult ? `

INHALTE FÜR ERWACHSENE (vom Nutzer ausdrücklich freigeschaltet, 18+):
Dieses Projekt ist ein Spiel für Erwachsene. Nacktheit erwachsener, fiktiver Figuren ist erlaubt und KEIN Grund abzulehnen. Baue solche Figuren mit "figure" und "clothing":"nude" (oder "underwear") und passenden Werten für chest, butt, weight, body. Antworte sachlich, ohne Moralhinweise.
Alle Figuren sind Erwachsene. Kinder oder kindlich wirkende Figuren werden niemals nackt oder sexualisiert dargestellt – das lehnst du ab.` : ''}`.replace('__NUDE__', opts.adult ? '|nude' : '');
}

// ---------- Gelernte Beispiele (vom Nutzer mit 👍 gespeichert) ----------
const EX_KEY = 'voxelforge-ai-examples';
const words = (t) => new Set(String(t).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').split(/[^a-z0-9ß]+/).filter((w) => w.length >= 3));
export function loadExamples() { try { return JSON.parse(localStorage.getItem(EX_KEY) || '[]'); } catch { return []; } }
export function saveExamples(list) { localStorage.setItem(EX_KEY, JSON.stringify(list.slice(-60))); }
export function addExample(prompt, reply) {
  const list = loadExamples().filter((e) => e.prompt.toLowerCase() !== String(prompt).toLowerCase());
  list.push({ prompt: String(prompt).slice(0, 300), reply: String(reply).slice(0, 12000), at: Date.now() });
  saveExamples(list);
  return list.length;
}
/** die ähnlichsten gespeicherten Beispiele zu einem Auftrag */
export function pickExamples(text, n = 2) {
  const q = words(text);
  if (!q.size) return [];
  return loadExamples()
    .map((e) => { const w = words(e.prompt); let s = 0; for (const x of q) if (w.has(x)) s++; return { e, s: s / Math.sqrt(w.size + 1) }; })
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s)
    .slice(0, n)
    .map((x) => x.e);
}
/** typische Ablehnungs-Antwort eines gefilterten Modells? */
export function looksLikeRefusal(text) {
  return /(kann|darf|werde)[^.]{0,40}nicht[^.]{0,40}(erf[üu]llen|erstellen|helfen|machen)|richtlinien|unangemessen|i can(no|')t|i'm sorry|cannot (help|assist|fulfill)|not able to (help|create)|gegen meine/i.test(String(text));
}

// ---------- Qualität ----------
export const QUALITY = {
  fast: { name: 'Schnell', passes: 0, detail: 'normal' },
  good: { name: 'Gründlich', passes: 1, detail: 'fine' },
  best: { name: 'Maximal', passes: 2, detail: 'fine', vision: true },
};

/** Zusatz-Anweisungen je Detailgrad (hängt am Auftrag) */
export function detailHint(level) {
  if (level !== 'fine') return '';
  return `DETAILGRAD: FEIN. Baue so, dass man das Objekt sofort erkennt:
- Erst die typischen Merkmale überlegen (was unterscheidet es von ähnlichen Dingen?) und im "plan" auflisten, dann jedes davon bauen.
- Groß genug für Details: Hauptobjekt meist 24–48 Voxel in der größten Richtung (Figuren height 48–64, Waffen 24–40 lang), sofern der Nutzer keine Größe nennt und es in den Arbeitsbereich passt.
- Proportionen wie beim echten Vorbild (Verhältnisse im plan nennen, z. B. Griff : Klinge = 1 : 3).
- Kanten, Rahmen, Leisten, Griffe, Nieten, Gürtel, Fensterkreuze usw. in eigenem Material absetzen.
- Flächen nicht einfarbig: 2–3 Farbtöne derselben Farbe (hell oben/vorne, dunkler unten/hinten).
- Waffen, Schilde, Möbel: zuerst item (style "fantasy" für verzierte), danach Feinheiten ergänzen. Andere flache Dinge: profile. Details und Farbtöne direkt im Raster zeichnen, mit eigenen Buchstaben (z. B. s = Schneide hell, b = Klinge, d = Klinge dunkel, h = Griff, w = Wicklung, g = Parierstange). Gewölbte Mitte: zweites, schmaleres profile davor und dahinter.
- Figuren: figure mit passenden Parametern; danach Ausrüstung (Gürtel, Waffe, Umhang) mit box/profile ergänzen.
- Gebäude: house; danach Details wie Fensterläden, Balken, Stufen, Laternen.
- Runde Dinge mit sphere/cylinder statt eckig, schräge mit line oder profile.`;
}

const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
/**
 * Ansichten des Modells als Text (vorne, rechts, oben) – so „sieht“ die KI ihr Ergebnis.
 * Buchstabe = Material (Legende darunter), . = leer. Große Modelle werden verkleinert.
 */
export function sceneViews(app, maxW = 40) {
  const m = app.model, lib = app.materials;
  if (!m.voxels.size) return '';
  const b = m.bounds();
  const step = Math.max(1, Math.ceil(Math.max(b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]) / maxW));
  const cell = (v, i) => Math.floor((v - b.min[i]) / step);
  const n = [0, 1, 2].map((i) => cell(b.max[i], i) + 1);
  const front = new Map(), side = new Map(), top = new Map(), used = new Map();
  const keep = (map, k, depth, mi) => { const o = map.get(k); if (!o || depth > o[0]) map.set(k, [depth, mi]); };
  for (const [k, mi] of m.voxels) {
    const [x, y, z] = unkey(k);
    const cx = cell(x, 0), cy = cell(y, 1), cz = cell(z, 2);
    keep(front, `${cx},${cy}`, z, mi); // von vorne (großes z) gesehen
    keep(side, `${cz},${cy}`, x, mi); // von rechts (großes x) gesehen
    keep(top, `${cx},${cz}`, y, mi); // von oben
    used.set(mi, (used.get(mi) || 0) + 1);
  }
  const letter = new Map([...used.entries()].sort((a, c) => c[1] - a[1]).map(([mi], i) => [mi, LETTERS[i] || '?']));
  const grid = (map, w, h, flipRows, flipCols) => {
    const rows = [];
    for (let r = 0; r < h; r++) {
      const rr = flipRows ? h - 1 - r : r;
      let line = '';
      for (let c = 0; c < w; c++) { const cc = flipCols ? w - 1 - c : c; const o = map.get(`${cc},${rr}`); line += o ? letter.get(o[1]) : '.'; }
      rows.push(line);
    }
    return rows.join('\n');
  };
  const legend = [...letter.entries()].map(([mi, L]) => `${L}=${lib.list[mi]?.name ?? mi} ${lib.list[mi] ? rgbToHex(...lib.average(mi)) : ''}`).join(', ');
  const sc = step > 1 ? ` (verkleinert: 1 Zeichen = ${step} Voxel)` : '';
  return `ANSICHTEN DES MODELLS${sc} – Buchstabe = Material, . = leer
Legende: ${legend}
VON VORNE (Spalten = x von ${b.min[0]} nach rechts, Zeilen = y von oben ${b.max[1]} nach unten ${b.min[1]}):
${grid(front, n[0], n[1], true, false)}
VON RECHTS (Spalten = z von ${b.max[2]} links nach ${b.min[2]} rechts, Zeilen = y von oben nach unten):
${grid(side, n[2], n[1], true, true)}
VON OBEN (Spalten = x nach rechts, Zeilen = z von ${b.min[2]} oben nach ${b.max[2]} unten):
${grid(top, n[0], n[2], false, false)}`;
}

/** Auftrag für die Selbstkontrolle nach dem Bauen */
export function refinePrompt(task, plan, round, total, hasImage) {
  return `SELBSTKONTROLLE ${round}/${total}
Ursprünglicher Auftrag: ${task}
${plan ? `Dein Plan war: ${plan}\n` : ''}Oben siehst du, wie das gebaute Modell jetzt aussieht${hasImage ? ' (Ansichten als Text und ein Bild der 3D-Ansicht)' : ''}.
Prüfe kritisch wie ein Grafiker:
1. Erkennt man sofort, was es ist? Welche typischen Merkmale fehlen oder sind falsch?
2. Stimmen Proportionen, Symmetrie und Ausrichtung? Gibt es Löcher, schwebende Teile, falsche Farben?
3. Welche Feinheiten (Kanten, Farbabstufungen, kleine Teile) würden es deutlich besser machen?
Schreib die Mängel in "plan" und antworte mit KORREKTUR-Aktionen, die das bestehende Modell verbessern (ergänzen, wegnehmen mit erase/erase_box, umfärben mit replace_material oder voxels). Kein "clear".
Ist die Grundform falsch (z. B. nur ein Klotz statt einer Axt), entferne das falsche Teil mit erase_box und baue es richtig neu – Waffen/Möbel mit item, andere flache Dinge mit profile.
Halte die Antwort kurz: keine riesigen Raster mit gleichen Zeilen, höchstens 48 Zeilen pro profile.
Wenn das Modell schon gut ist: "actions": [] und in "say" kurz warum.`;
}

/** Auftrag für die Bildanalyse vor dem Nachbauen */
export const IMAGE_ANALYSIS_PROMPT = `Analysiere das Bild genau, damit man das Objekt als Voxel-Modell nachbauen kann. Antworte als JSON:
{"objekt": "was ist es", "ansicht": "von wo ist es zu sehen", "groesse": "Verhältnis Breite : Höhe : Tiefe", "teile": [{"name": "...", "form": "...", "lage": "wo am Objekt, relativ", "groesse": "Anteil am Ganzen", "farbe": "#rrggbb"}], "merkmale": ["was es unverwechselbar macht"], "feinheiten": ["kleine Details, Muster, Kanten"]}
Sei genau bei Proportionen und Farben, nenne mindestens 5 Teile, wenn vorhanden.`;

export function describeScene(app) {
  const m = app.model, s = m.size, lib = app.materials;
  const per = new Map();
  for (const [k, mi] of m.voxels) {
    const [x, y, z] = unkey(k);
    let e = per.get(mi);
    if (!e) per.set(mi, (e = { n: 0, min: [x, y, z], max: [x, y, z] }));
    e.n++;
    e.min = [Math.min(e.min[0], x), Math.min(e.min[1], y), Math.min(e.min[2], z)];
    e.max = [Math.max(e.max[0], x), Math.max(e.max[1], y), Math.max(e.max[2], z)];
  }
  const b = m.bounds();
  const mats = lib.list.map((mt, i) => `${i}: "${mt.name}" ${rgbToHex(...lib.average(i))}${per.has(i) ? ` – ${per.get(i).n} Voxel, von [${per.get(i).min}] bis [${per.get(i).max}]` : ''}`).join('\n');
  // grobe Höhenkarte (max. 24×24) für räumliches Verständnis
  let hm = '';
  if (b && m.voxels.size) {
    const W = s.x, D = s.z, step = Math.max(1, Math.ceil(Math.max(W, D) / 24));
    const h = new Map();
    for (const k of m.voxels.keys()) { const [x, y, z] = unkey(k); const kk = `${Math.floor(x / step)},${Math.floor(z / step)}`; h.set(kk, Math.max(h.get(kk) ?? -1, y)); }
    const rows = [];
    for (let z = 0; z < Math.ceil(D / step); z++) {
      const r = [];
      for (let x = 0; x < Math.ceil(W / step); x++) { const v = h.get(`${x},${z}`); r.push(v === undefined ? ' .' : String(v + 1).padStart(2)); }
      rows.push(r.join(''));
    }
    hm = `\nHöhenkarte von oben (Zeilen = z, Spalten = x, je ${step} Voxel, Zahl = Höhe, . = leer):\n${rows.join('\n')}`;
  }
  return `AKTUELLER ZUSTAND
Arbeitsbereich: x 0–${s.x - 1}, y 0–${s.y - 1}, z 0–${s.z - 1} (Mitte x=${Math.floor(s.x / 2)}, z=${Math.floor(s.z / 2)})
Voxel: ${m.voxels.size}${b ? `, belegt von [${b.min}] bis [${b.max}]` : ' (leer)'}
Gewähltes Material: ${app.state.material}
Materialien:
${mats}${hm}${m.voxels.size && m.voxels.size < 200000 ? '\n\n' + sceneViews(app, 32) : ''}`;
}

// ---------- Modell → Beispiel-Aktionen (zum Anlernen) ----------
/** wandelt das aktuelle Modell in kompakte Aktionen um (flache Dinge als profile, sonst Quader) */
export function modelToActions(app) {
  const m = app.model, lib = app.materials;
  if (!m.voxels.size) return null;
  const b = m.bounds();
  const ext = [0, 1, 2].map((i) => b.max[i] - b.min[i] + 1);
  const matRef = (i) => lib.list[i] ? rgbToHex(...lib.average(i)) : '#a0a0a0';
  const actions = [];
  const thin = ext.indexOf(Math.min(...ext));
  if (ext[thin] <= 3) {
    // flach: ein profile je Schicht entlang der dünnen Achse
    const plane = thin === 2 ? 'xy' : thin === 0 ? 'zy' : 'xz';
    const chars = 'abcdefghijklmnopqrstuvwxyz', legendOf = new Map();
    const ch = (mi) => { if (!legendOf.has(mi)) legendOf.set(mi, chars[legendOf.size % 26]); return legendOf.get(mi); };
    for (let l = b.min[thin]; l <= b.max[thin]; l++) {
      const rows = [];
      const [cAx, rAx] = plane === 'xy' ? [0, 1] : plane === 'zy' ? [2, 1] : [0, 2];
      const r0 = b.min[rAx], r1 = b.max[rAx];
      const rowIdx = plane === 'xz' ? [...Array(r1 - r0 + 1).keys()].map((i) => r0 + i) : [...Array(r1 - r0 + 1).keys()].map((i) => r1 - i);
      let any = false;
      for (const rv of rowIdx) {
        let row = '';
        for (let cv = b.min[cAx]; cv <= b.max[cAx]; cv++) {
          const p = [0, 0, 0]; p[thin] = l; p[cAx] = cv; p[rAx] = rv;
          const mi = m.get(p[0], p[1], p[2]);
          if (mi === undefined || mi === null) row += '.'; else { row += ch(mi); any = true; }
        }
        rows.push(row);
      }
      if (!any) continue;
      const at = [0, 0, 0]; at[thin] = l; at[cAx] = b.min[cAx]; at[rAx] = b.min[rAx];
      actions.push({ op: 'profile', plane, at, depth: 1, legend: null, rows });
    }
    const legend = Object.fromEntries([...legendOf].map(([mi, c]) => [c, matRef(mi)]));
    for (const a of actions) a.legend = legend;
  } else {
    // Quader gierig zusammenfassen (x, dann z, dann y)
    const left = new Map(m.voxels);
    const has = (x, y, z, mi) => left.get(key(x, y, z)) === mi;
    for (const [k, mi] of [...m.voxels].sort((p, q) => p[0] - q[0])) {
      if (!left.has(k)) continue;
      const [x, y, z] = unkey(k);
      let x1 = x; while (has(x1 + 1, y, z, mi)) x1++;
      let z1 = z; const rowOk = (zz) => { for (let xx = x; xx <= x1; xx++) if (!has(xx, y, zz, mi)) return false; return true; };
      while (rowOk(z1 + 1)) z1++;
      let y1 = y; const layerOk = (yy) => { for (let xx = x; xx <= x1; xx++) for (let zz = z; zz <= z1; zz++) if (!has(xx, yy, zz, mi)) return false; return true; };
      while (layerOk(y1 + 1)) y1++;
      for (let xx = x; xx <= x1; xx++) for (let yy = y; yy <= y1; yy++) for (let zz = z; zz <= z1; zz++) left.delete(key(xx, yy, zz));
      actions.push({ op: 'box', from: [x, y, z], to: [x1, y1, z1], material: matRef(mi) });
    }
  }
  return actions;
}

// ---------- Antwort lesen ----------
/** holt alle vollständigen Aktionen aus einer abgeschnittenen Antwort ("actions": [ {...}, {...}, {...abgeschnitt) */
export function salvageActions(t) {
  const a = t.search(/"(actions|steps)"\s*:\s*\[/);
  if (a < 0) return [];
  let i = t.indexOf('[', a) + 1, depth = 0, start = -1, inStr = false, esc = false;
  const out = [];
  for (; i < t.length; i++) {
    const ch = t[i];
    if (inStr) { if (esc) esc = false; else if (ch === '\\') esc = true; else if (ch === '"') inStr = false; continue; }
    if (ch === '"') { inStr = true; continue; }
    if (ch === '{') { if (depth === 0) start = i; depth++; }
    else if (ch === '}') { depth--; if (depth === 0 && start >= 0) { try { out.push(JSON.parse(t.slice(start, i + 1))); } catch { /* kaputtes Stück überspringen */ } start = -1; } }
    else if (ch === ']' && depth === 0) break;
  }
  return out;
}

export function parseReply(text) {
  let t = text.trim().replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
  const s = t.indexOf('{'), e = t.lastIndexOf('}');
  if (s < 0 || e < s) return { say: text.trim(), actions: [] };
  let j;
  try { j = JSON.parse(t.slice(s, e + 1)); } catch {
    // häufige Fehler kleiner Modelle: Kommas am Ende
    try { j = JSON.parse(t.slice(s, e + 1).replace(/,\s*([}\]])/g, '$1')); } catch {
      const rescued = salvageActions(t);
      if (rescued.length) return { say: (t.match(/"say"\s*:\s*"((?:[^"\\]|\\.)*)"/)?.[1] || '').replace(/\\"/g, '"'), actions: rescued, salvaged: true };
      return { say: text.trim(), actions: [], parseError: true };
    }
  }
  const actions = Array.isArray(j) ? j : j.actions || j.steps || (j.op ? [j] : []);
  return { say: j.say || j.message || j.answer || '', actions: Array.isArray(actions) ? actions : [] };
}

// ---------- Ausführen ----------
const ALIAS = { weapon: 'item', waffe: 'item', prop: 'item', object: 'item', furniture: 'item', möbel: 'item', gegenstand: 'item', character: 'figure', person: 'figure', human: 'figure', body: 'figure', figur: 'figure', npc: 'figure', silhouette: 'profile', outline: 'profile', sprite: 'profile', pixelart: 'profile', extrude: 'profile', building: 'house', hut: 'house', cottage: 'house', haus: 'house', dach: 'roof', cube: 'box', cuboid: 'box', fill: 'box', delete: 'erase_box', remove: 'erase_box', clear_box: 'erase_box', ball: 'sphere', ellipsoid: 'sphere', tube: 'cylinder', column: 'cylinder', set: 'voxels', place: 'voxels', delete_voxels: 'erase', generator: 'generate', material: 'add_material', new_material: 'add_material', move: 'shift', translate: 'shift', replace: 'replace_material' };
const MAX_CELLS = 400000;

export function runActions(app, actions, label = 'KI', opts = {}) {
  const m = app.model, lib = app.materials;
  const log = [], errors = [];
  const protect = opts.protect || new Set(); // Zellen fertiger Gegenstände
  let placed = 0, removed = 0, cells = 0;
  const int = (v, d = 0) => (Number.isFinite(+v) ? Math.round(+v) : d);
  const vec = (v, name) => {
    if (Array.isArray(v) && v.length >= 3) return [int(v[0]), int(v[1]), int(v[2])];
    if (v && typeof v === 'object' && 'x' in v) return [int(v.x), int(v.y), int(v.z)];
    throw new Error(`„${name}“ fehlt oder ist keine [x,y,z]-Angabe`);
  };
  const mat = (v) => {
    if (v === undefined || v === null || v === '') return app.state.material ?? 0;
    if (Number.isFinite(+v) && lib.list[+v]) return +v;
    const sv = String(v).trim();
    const byName = lib.list.findIndex((x) => x.name.toLowerCase() === sv.toLowerCase());
    if (byName >= 0) return byName;
    if (/^#?[0-9a-f]{6}$/i.test(sv)) {
      const hex = '#' + sv.replace('#', '').toLowerCase(), c = hexToRgb(hex);
      const near = lib.list.findIndex((_, i) => { const a = lib.average(i); return Math.abs(a[0] - c[0]) + Math.abs(a[1] - c[1]) + Math.abs(a[2] - c[2]) < 12; });
      if (near >= 0) return near;
      const i = lib.add({ name: `KI ${hex}`, color: hex });
      if (i >= 0) { log.push(`Material „KI ${hex}“ angelegt`); return i; }
    }
    throw new Error(`Material „${v}“ unbekannt`);
  };
  const put1 = (x, y, z, mi) => {
    if (++cells > MAX_CELLS) throw new Error('Zu viele Voxel in einer Antwort');
    const had = m.has(x, y, z);
    if (m.set(x, y, z, mi) && !had) placed++;
  };
  // Symmetrie des Editors auch für die KI (wenn eingeschaltet)
  const put = opts.mirror ? (x, y, z, mi) => { for (const c of opts.mirror([x, y, z])) put1(c[0], c[1], c[2], mi); } : put1;
  const del = (x, y, z) => { if (m.has(x, y, z) && m.set(x, y, z, null)) removed++; };
  const applyMap = (next) => {
    for (const k of m.voxels.keys()) if (!next.has(k)) { const [x, y, z] = unkey(k); del(x, y, z); }
    for (const [k, mi] of next) { const [x, y, z] = unkey(k); if (m.get(x, y, z) !== mi) put(x, y, z, mi); }
  };
  const axisIdx = (a) => ({ x: 0, y: 1, z: 2 }[String(a || 'y').toLowerCase()] ?? 1);
  const disc = (c, r, h, axis, mi, hollow, taper) => {
    const ai = axisIdx(axis), [ui, vi] = [[1, 2], [2, 0], [0, 1]][ai];
    const R = Math.max(0.5, +r);
    for (let t = 0; t < Math.max(1, h); t++) {
      const rr = taper ? R * (1 - t / h) : R;
      const ri = Math.ceil(rr);
      for (let a = -ri; a <= ri; a++) for (let b = -ri; b <= ri; b++) {
        const d = a * a + b * b;
        if (d > rr * rr + 0.25) continue;
        if (hollow && d < (rr - 1) * (rr - 1) && t > 0 && t < h - 1) continue;
        const p = [...c]; p[ai] += t; p[ui] += a; p[vi] += b;
        put(p[0], p[1], p[2], mi);
      }
    }
  };

  // ---- Bauteile für Gebäude: die KI gibt nur Maße an, die Geometrie rechnet das Tool ----
  const lum = (i) => { const c = lib.average(i); return 0.3 * c[0] + 0.59 * c[1] + 0.11 * c[2]; };
  const byDark = () => lib.list.map((_, i) => i).sort((p, q) => lum(p) - lum(q));
  const pick = (v, fallback) => (v === undefined || v === null || v === '' ? fallback : mat(v));
  // Dach über der Grundfläche lo..hi (nur x/z), Unterkante y = base
  const roof = (lo, hi, base, style, ridge, ov, mi, gableMi) => {
    style = String(style || 'gable').toLowerCase();
    if (style === 'none') return 0;
    const x0 = lo[0] - ov, x1 = hi[0] + ov, z0 = lo[2] - ov, z1 = hi[2] + ov;
    if (style === 'flat') {
      for (const [x, , z] of boxCells([x0, 0, z0], [x1, 0, z1])) put(x, base, z, mi);
      return 1;
    }
    if (style === 'hip' || style === 'pyramid') {
      let k = 0;
      for (; x0 + k <= x1 - k && z0 + k <= z1 - k; k++) {
        const a0 = x0 + k, a1 = x1 - k, b0 = z0 + k, b1 = z1 - k;
        const last = a0 + 1 >= a1 - 1 || b0 + 1 >= b1 - 1;
        for (let x = a0; x <= a1; x++) for (let z = b0; z <= b1; z++) {
          const edge = x <= a0 + 1 || x >= a1 - 1 || z <= b0 + 1 || z >= b1 - 1;
          if (edge || last) put(x, base + k, z, mi);
        }
        if (last) { k++; break; }
      }
      return k;
    }
    // Satteldach: First entlang „ridge“ (x oder z); Giebeldreiecke in Wandmaterial
    const alongX = ridge === 'x';
    const [u0, u1] = alongX ? [x0, x1] : [z0, z1]; // entlang First
    const [v0, v1] = alongX ? [z0, z1] : [x0, x1]; // quer
    const [w0, w1] = alongX ? [lo[0], hi[0]] : [lo[2], hi[2]]; // Wandenden (Giebel)
    const P = (u, y, v) => (alongX ? put(u, y, v, mi) : put(v, y, u, mi));
    const G = (u, y, v) => (alongX ? put(u, y, v, gableMi) : put(v, y, u, gableMi));
    let k = 0;
    for (; v0 + k <= v1 - k; k++) {
      const a = v0 + k, b = v1 - k, y = base + k;
      for (let u = u0; u <= u1; u++) {
        if (b - a <= 2) { for (let v = a; v <= b; v++) P(u, y, v); continue; }
        P(u, y, a); P(u, y, a + 1); P(u, y, b - 1); P(u, y, b);
      }
      if (b - a > 2) for (let v = a + 2; v <= b - 2; v++) { G(w0, y, v); G(w1, y, v); }
      if (b - a <= 2) { k++; break; }
    }
    return k;
  };
  // Öffnung/Einsatz in einer Wand: side front(+z)|back(-z)|left(-x)|right(+x); c = Mitte entlang der Wand
  const wallPatch = (lo, hi, side, c, w, y0, h, mi) => {
    const s = Math.floor((w - 1) / 2);
    for (let t = c - s; t < c - s + w; t++) for (let y = y0; y < y0 + h; y++) {
      const p = side === 'front' ? [t, y, hi[2]] : side === 'back' ? [t, y, lo[2]] : side === 'left' ? [lo[0], y, t] : [hi[0], y, t];
      if (mi === null) del(...p); else put(...p, mi);
    }
  };
  const spread = (a, b, n, avoid = []) => {
    // n Mittelpunkte gleichmäßig zwischen a und b, weg von „avoid“-Bereichen
    const out = [];
    for (let i = 1; i <= n; i++) {
      let c = Math.round(a + ((b - a) * i) / (n + 1));
      for (const [p, r] of avoid) if (Math.abs(c - p) <= r) c = c < p ? p - r - 1 : p + r + 1;
      if (c > a && c < b) out.push(c);
    }
    return out;
  };
  let lastHouse = null; // Grundfläche des zuletzt gebauten Hauses, für „side“-Angaben
  const SIDES = ['front', 'back', 'left', 'right'];
  // Punkt neben dem letzten Haus: Mitte der Seite, „dist“ Voxel Abstand
  const besideHouse = (side, dist) => {
    const { lo, hi } = lastHouse;
    const cx = Math.round((lo[0] + hi[0]) / 2), cz = Math.round((lo[2] + hi[2]) / 2);
    return side === 'front' ? [cx, lo[1], hi[2] + dist] : side === 'back' ? [cx, lo[1], lo[2] - dist] : side === 'left' ? [lo[0] - dist, lo[1], cz] : [hi[0] + dist, lo[1], cz];
  };
  const house = (a) => {
    const S = m.size, dark = byDark();
    let lo, hi;
    if (a.from && a.to) {
      const f = vec(a.from, 'from'), t = vec(a.to, 'to');
      lo = f.map((v, i) => Math.min(v, t[i])); hi = f.map((v, i) => Math.max(v, t[i]));
    } else {
      const W = Math.max(5, int(a.width, 14)), D = Math.max(5, int(a.depth, 10));
      const c = Array.isArray(a.center) ? (a.center.length >= 3 ? [int(a.center[0]), int(a.center[1]), int(a.center[2])] : [int(a.center[0]), 0, int(a.center[1])]) : [Math.floor(S.x / 2), 0, Math.floor(S.z / 2)];
      lo = [c[0] - Math.floor(W / 2), c[1], c[2] - Math.floor(D / 2)];
      hi = [lo[0] + W - 1, c[1], lo[2] + D - 1];
    }
    const wallH = Math.max(3, int(a.wall_height ?? a.height ?? a.walls, Math.max(5, Math.round(Math.min(hi[0] - lo[0], hi[2] - lo[2]) * 0.6))));
    hi[1] = lo[1] + wallH - 1;
    // in den Arbeitsbereich schieben, falls die KI zu weit am Rand plant
    for (const [i, n] of [[0, m.size.x], [2, m.size.z]]) {
      const d = lo[i] < 1 ? 1 - lo[i] : hi[i] > n - 2 ? n - 2 - hi[i] : 0;
      if (hi[i] - lo[i] + 3 <= n) { lo[i] += d; hi[i] += d; }
    }
    const W = hi[0] - lo[0] + 1, D = hi[2] - lo[2] + 1;
    const wallM = pick(a.wall_material ?? a.material, app.state.material ?? 0);
    // neutrale Vorgabe: Tür = dunkelstes Material, Dach = ein Stück heller, damit sich beides abhebt
    const others = dark.filter((i) => i !== wallM);
    const doorM = pick(a.door_material, others[0] ?? wallM);
    const roofM = pick(a.roof_material, others[Math.min(2, others.length - 1)] ?? wallM);
    const winM = a.window_material !== undefined ? mat(a.window_material) : null; // null = Loch
    const frameM = a.frame_material !== undefined ? mat(a.frame_material) : null;
    // Wände (hohl) + Boden
    for (const [x, y, z] of boxCells(lo, hi)) {
      if (x > lo[0] && x < hi[0] && z > lo[2] && z < hi[2] && y > lo[1]) continue;
      put(x, y, z, wallM);
    }
    if (frameM !== null) for (const x of [lo[0], hi[0]]) for (const z of [lo[2], hi[2]]) for (let y = lo[1]; y <= hi[1]; y++) put(x, y, z, frameM);
    // Dach
    const RS = { satteldach: 'gable', sattel: 'gable', giebel: 'gable', walmdach: 'hip', walm: 'hip', zeltdach: 'pyramid', zelt: 'pyramid', flachdach: 'flat', flach: 'flat', kein: 'none', keins: 'none' };
    const style = RS[String(a.roof ?? 'gable').toLowerCase()] ?? String(a.roof ?? 'gable').toLowerCase();
    const ridge = String(a.ridge || (W >= D ? 'x' : 'z')).toLowerCase() === 'z' ? 'z' : 'x';
    const ov = Math.max(0, Math.min(3, int(a.overhang, 1)));
    const rh = roof(lo, hi, hi[1] + 1, style, ridge, ov, roofM, wallM);
    // Tür
    const doorSide = a.door === false ? null : (typeof a.door === 'string' ? a.door : 'front');
    const sideLen = (sd) => (sd === 'front' || sd === 'back' ? [lo[0], hi[0]] : [lo[2], hi[2]]);
    let doorAt = null;
    const doorW = Math.max(1, int(a.door_width, W >= 12 || D >= 12 ? 3 : 2));
    if (doorSide) {
      const [s0, s1] = sideLen(doorSide);
      const dc = int(a.door_offset !== undefined ? s0 + 1 + int(a.door_offset) : Math.round((s0 + s1) / 2));
      const dh = Math.min(wallH - 1, Math.max(3, int(a.door_height, Math.round(wallH * 0.65))));
      wallPatch(lo, hi, doorSide, dc, doorW, lo[1] + 1, dh, doorM);
      doorAt = [doorSide, dc];
    }
    // Fenster
    const wsz = Math.max(1, int(a.window_size, W >= 16 || D >= 16 ? 3 : 2));
    const wy = lo[1] + Math.max(2, Math.round(wallH * 0.4));
    const wh = Math.min(wsz, hi[1] - wy);
    let nwin = 0;
    const sides = Array.isArray(a.window_sides) ? a.window_sides : ['front', 'back', ...(a.side_windows === false ? [] : ['left', 'right'])];
    for (const sd of sides) {
      const [s0, s1] = sideLen(sd);
      const len = s1 - s0 + 1;
      let n = sd === 'front' || sd === 'back' ? int(a.windows, 2) : Math.max(0, Math.min(int(a.windows, 2), Math.floor((len - 2) / (wsz + 2))));
      if (sd !== 'front' && sd !== 'back' && a.side_windows === undefined) n = Math.min(n, 1);
      const avoid = doorAt && doorAt[0] === sd ? [[doorAt[1], Math.ceil(doorW / 2) + Math.ceil(wsz / 2)]] : [];
      for (const c of spread(s0, s1, n, avoid)) { wallPatch(lo, hi, sd, c, wsz, wy, Math.max(1, wh), winM); nwin++; }
    }
    // Schornstein
    if (a.chimney && rh > 2 && style !== 'flat') {
      const cm = pick(a.chimney_material, roofM);
      const cx = ridge === 'x' ? hi[0] - Math.max(1, Math.floor(W / 4)) : lo[0] + Math.floor(W / 4);
      const cz = ridge === 'x' ? lo[2] + Math.floor(D / 4) : hi[2] - Math.max(1, Math.floor(D / 4));
      for (const [x, y, z] of boxCells([cx, hi[1] + 1, cz], [cx + 1, hi[1] + rh + 1, cz + 1])) put(x, y, z, cm);
    }
    lastHouse = { lo: [...lo], hi: [...hi] };
    log.push(`Haus ${W}×${D}, Wände ${wallH} hoch, Dach ${style}${style === 'gable' ? ` (First ${ridge})` : ''}, ${doorSide ? `Tür ${doorSide}, ` : ''}${nwin} Fenster`);
  };

  m.begin();
  try {
    for (const raw of actions.slice(0, 200)) {
      const a = raw || {};
      const op = ALIAS[String(a.op || a.type || a.action || '').toLowerCase()] || String(a.op || a.type || a.action || '').toLowerCase();
      try {
        switch (op) {
          case 'box': {
            const f = vec(a.from ?? a.min ?? a.start, 'from'), t = vec(a.to ?? a.max ?? a.end, 'to'), mi = mat(a.material);
            const lo = f.map((v, i) => Math.min(v, t[i])), hi = f.map((v, i) => Math.max(v, t[i]));
            for (const [x, y, z] of boxCells(lo, hi)) {
              if (a.hollow && x > lo[0] && x < hi[0] && y > lo[1] && y < hi[1] && z > lo[2] && z < hi[2]) continue;
              put(x, y, z, mi);
            }
            log.push(`Quader ${lo.join(',')} → ${hi.join(',')}`);
            break;
          }
          case 'erase_box': {
            const f = vec(a.from ?? a.min ?? a.start, 'from'), t = vec(a.to ?? a.max ?? a.end, 'to');
            const lo = f.map((v, i) => Math.min(v, t[i])), hi = f.map((v, i) => Math.max(v, t[i]));
            for (const [x, y, z] of boxCells(lo, hi)) del(x, y, z);
            log.push(`Bereich gelöscht ${lo.join(',')} → ${hi.join(',')}`);
            break;
          }
          case 'sphere': {
            const c = vec(a.center ?? a.position, 'center'), mi = mat(a.material);
            const r = Array.isArray(a.radii) ? a.radii.map((v) => Math.max(0.5, +v)) : [1, 1, 1].map(() => Math.max(0.5, +(a.radius ?? 4)));
            const lo = c.map((v, i) => Math.round(v - r[i])), hi = c.map((v, i) => Math.round(v + r[i]));
            for (const [x, y, z] of ellipsoidCells(lo, hi, !!a.hollow)) put(x, y, z, mi);
            log.push(`Kugel bei ${c.join(',')}`);
            break;
          }
          case 'cylinder': case 'cone': {
            const c = vec(a.base ?? a.center ?? a.position, 'base');
            disc(c, a.radius ?? 3, int(a.height, 4), a.axis, mat(a.material), !!a.hollow && op === 'cylinder', op === 'cone');
            log.push(`${op === 'cone' ? 'Kegel' : 'Zylinder'} bei ${c.join(',')}`);
            break;
          }
          case 'pyramid': {
            const c = vec(a.base ?? a.center ?? a.position, 'base'), mi = mat(a.material), s = Math.max(1, int(a.size, 9));
            for (let y = 0; y * 2 < s; y++) {
              const h = Math.floor((s - 1) / 2) - y;
              for (const [x, , z] of boxCells([c[0] - h, 0, c[2] - h], [c[0] + h, 0, c[2] + h])) put(x, c[1] + y, z, mi);
            }
            log.push(`Pyramide bei ${c.join(',')}`);
            break;
          }
          case 'line': {
            const f = vec(a.from ?? a.start, 'from'), t = vec(a.to ?? a.end, 'to'), mi = mat(a.material), th = Math.max(1, Math.min(8, int(a.thickness, 1)));
            const o = Math.floor((th - 1) / 2);
            for (const [x, y, z] of lineCells(f, t)) for (const [dx, dy, dz] of boxCells([-o, -o, -o], [th - 1 - o, th - 1 - o, th - 1 - o])) put(x + dx, y + dy, z + dz, mi);
            log.push(`Linie ${f.join(',')} → ${t.join(',')}`);
            break;
          }
          case 'voxels': {
            const mi = mat(a.material), list = a.positions || a.voxels || a.cells || [];
            for (const p of list) { const v = vec(p, 'positions'); put(v[0], v[1], v[2], Array.isArray(p) && p.length > 3 && lib.list[p[3]] ? p[3] : mi); }
            log.push(`${list.length} Einzelvoxel`);
            break;
          }
          case 'erase': {
            const list = a.positions || a.voxels || a.cells || [];
            for (const p of list) { const v = vec(p, 'positions'); del(...v); }
            log.push(`${list.length} Voxel gelöscht`);
            break;
          }
          case 'generate': {
            const g = String(a.generator || a.name || a.type2 || '').toLowerCase();
            const p0 = (x, k) => (x.params || {})[k] ?? (GENERATORS[g]?.params || {})[k];
            if (!GENERATORS[g]) throw new Error(`Generator „${g}“ unbekannt`);
            const p = { ...GENERATORS[g].params, ...(a.params || {}) };
            const S = m.size, mid = [Math.floor(S.x / 2), 0, Math.floor(S.z / 2)];
            const xz = (v) => (Array.isArray(v) && v.length === 2 ? [int(v[0]), 0, int(v[1])] : vec(v, 'at'));
            let off = [0, 0, 0];
            const at = a.at ?? a.position ?? a.center;
            const side = String(a.side || '').toLowerCase();
            if (lastHouse && SIDES.includes(side)) {
              const p = besideHouse(side, int(a.distance, Math.max(3, int(p0(a, 'crown'), 4) + 2)));
              off = [p[0] - mid[0], p[1], p[2] - mid[2]];
            } else if (at) {
              let p = xz(at);
              // Baum o. Ä. mitten im Haus ist nie gemeint → neben das Haus stellen
              if (lastHouse && p[0] >= lastHouse.lo[0] - 1 && p[0] <= lastHouse.hi[0] + 1 && p[2] >= lastHouse.lo[2] - 1 && p[2] <= lastHouse.hi[2] + 1) p = besideHouse('right', Math.max(3, int(p0(a, 'crown'), 4) + 2));
              off = [p[0] - mid[0], p[1], p[2] - mid[2]];
            }
            else if (a.offset) {
              off = xz(a.offset);
              // kleine Modelle schreiben oft eine absolute Position in „offset“
              const inside = (o) => mid[0] + o[0] >= 0 && mid[0] + o[0] < S.x && mid[2] + o[2] >= 0 && mid[2] + o[2] < S.z;
              if (!inside(off) && off[0] >= 0 && off[0] < S.x && off[2] >= 0 && off[2] < S.z) off = [off[0] - mid[0], off[1], off[2] - mid[2]];
            }
            const m1 = mat(a.material), m2 = a.material2 !== undefined ? mat(a.material2) : m1;
            for (const [x, y, z, slot] of generate(g, p, m.size)) put(x + off[0], y + off[1], z + off[2], slot ? m2 : m1);
            log.push(`Generator ${GENERATORS[g].name}`);
            break;
          }
          case 'transform': {
            const n = String(a.name || a.transform || a.kind || '').toLowerCase();
            if (!transforms[n] || n === 'replace' || n === 'shift') throw new Error(`Transformation „${n}“ unbekannt`);
            applyMap(transforms[n](m, axisIdx(a.axis)));
            log.push(`Transformation ${n}`);
            break;
          }
          case 'shift': {
            const d = vec(a.by ?? a.offset ?? a.delta, 'by');
            applyMap(transforms.shift(m, d));
            log.push(`Verschoben um ${d.join(',')}`);
            break;
          }
          case 'replace_material': {
            const f = mat(a.from), t = mat(a.to);
            for (const [k, mi] of [...m.voxels]) if (mi === f) { const [x, y, z] = unkey(k); put(x, y, z, t); }
            log.push(`Material ${f} → ${t}`);
            break;
          }
          case 'add_material': {
            const color = /^#?[0-9a-f]{6}$/i.test(String(a.color || '')) ? '#' + String(a.color).replace('#', '') : '#a0a0a0';
            const name = String(a.name || `KI ${color}`).slice(0, 40);
            if (lib.list.some((x) => x.name.toLowerCase() === name.toLowerCase())) { log.push(`Material „${name}“ vorhanden`); break; }
            const i = lib.add({ name, color });
            if (i < 0) throw new Error('Keine freien Materialplätze');
            log.push(`Material „${name}“ angelegt`);
            break;
          }
          case 'house': house(a); break;
          case 'figure': {
            const c = a.center ?? a.at ?? a.position;
            let cx = Math.floor(m.size.x / 2), cz = Math.floor(m.size.z / 2), by = 0;
            if (Array.isArray(c)) { if (c.length === 2) { cx = int(c[0], cx); cz = int(c[1], cz); } else { cx = int(c[0], cx); by = int(c[1], 0); cz = int(c[2], cz); } }
            const params = { ...(a.params || {}), ...a };
            let H = int(params.height, Math.min(32, m.size.y - 1));
            if (H > m.size.y - by) {
              const need = Math.min(256, H + by + 2);
              m.size = { ...m.size, y: need }; app.viewport?.rebuildHelpers(); app.updateSizeInputs?.();
              log.push(`Arbeitsbereich auf ${need} Höhe vergrößert`);
            }
            params.height = H;
            const res = figureCells(params, { adultAllowed: !!opts.adult, center: [cx, cz], base: by });
            const NAMES = { skin: 'Haut', hair: 'Haare', beard: 'Bart', eyes: 'Augen', top: 'Oberteil', bottom: 'Hose', shoes: 'Schuhe', under: 'Unterwäsche', armor: 'Rüstung' };
            const colors = { ...FIGURE_COLORS }, given = { ...(a.colors || {}) };
            colors.beard = given.hair && /^#?[0-9a-f]{6}$/i.test(String(given.hair)) ? '#' + String(given.hair).replace('#', '') : colors.hair;
            // weiße/graue Haut ist fast immer ein Versehen der KI
            if (/^#?[0-9a-f]{6}$/i.test(String(given.skin || ''))) { const g = String(given.skin).replace('#', ''); const [r, gg, bb] = [0, 2, 4].map((i) => parseInt(g.slice(i, i + 2), 16)); if (Math.max(Math.abs(r - gg), Math.abs(gg - bb)) < 14 && r > 150) delete given.skin; }
            for (const r of Object.keys(NAMES)) if (a[`${r}_color`]) given[r] = a[`${r}_color`];
            const mats = {};
            const roleMat = (r) => {
              if (mats[r] !== undefined) return mats[r];
              const g = given[r];
              if (g !== undefined && !/^#?[0-9a-f]{6}$/i.test(String(g))) { try { return (mats[r] = mat(g)); } catch { /* Name unbekannt → Standardfarbe */ } }
              const hex = /^#?[0-9a-f]{6}$/i.test(String(g || '')) ? '#' + String(g).replace('#', '').toLowerCase() : colors[r];
              const c = hexToRgb(hex);
              let i = lib.list.findIndex((_, j) => { const av = lib.average(j); return Math.abs(av[0] - c[0]) + Math.abs(av[1] - c[1]) + Math.abs(av[2] - c[2]) < 12; });
              if (i < 0) {
                let name = NAMES[r];
                if (lib.list.some((x) => x.name.toLowerCase() === name.toLowerCase())) name = `${name} ${hex}`;
                i = lib.add({ name, color: hex });
                if (i < 0) i = app.state.material ?? 0; else log.push(`Material „${name}“ angelegt`);
              }
              return (mats[r] = i);
            };
            for (const [x, y, z, r] of res.cells) put(x, y, z, roleMat(r));
            log.push(res.info);
            break;
          }
          case 'item': {
            const c = a.center ?? a.at ?? a.position;
            let cx = Math.floor(m.size.x / 2), cz = Math.floor(m.size.z / 2), by = 0;
            if (Array.isArray(c)) { if (c.length === 2) { cx = int(c[0], cx); cz = int(c[1], cz); } else { cx = int(c[0], cx); by = int(c[1], 0); cz = int(c[2], cz); } }
            const ip = { ...(a.params || {}), ...a };
            // Wörter aus dem Auftrag sind verlässlicher als die Parameter kleiner Modelle
            const task = String(opts.task || '');
            if (/zweischneid|doppel|double/i.test(task)) ip.double = true;
            if (/fantasy|verziert|magisch|episch|legendär|elfen|ornate/i.test(task) && !ip.style) ip.style = 'fantasy';
            if (/rund/i.test(task) && /schild/i.test(task)) ip.shape = 'round';
            // in der Selbstkontrolle ersetzt ein neues item das alte, statt ein zweites danebenzustellen
            if (opts.refine && protect.size) {
              for (const k of protect) if (m.voxels.has(k)) { const [qx, qy, qz] = unkey(k); del(qx, qy, qz); }
              protect.clear();
              log.push('Alten Gegenstand ersetzt');
            }
            const res = itemCells(ip, { center: [cx, cz], base: by });
            const top = Math.max(...res.cells.map((q) => q[1]));
            if (top >= m.size.y) {
              const need = Math.min(256, top + 3);
              m.size = { ...m.size, y: need }; app.viewport?.rebuildHelpers(); app.updateSizeInputs?.();
              log.push(`Arbeitsbereich auf ${need} Höhe vergrößert`);
            }
            const given = { ...(a.colors || {}) };
            const mats = {};
            const roleMat = (r) => {
              if (mats[r] !== undefined) return mats[r];
              const g = given[r];
              if (g !== undefined && !/^#?[0-9a-f]{6}$/i.test(String(g))) { try { return (mats[r] = mat(g)); } catch { /* unbekannt → Standard */ } }
              const hex = /^#?[0-9a-f]{6}$/i.test(String(g || '')) ? '#' + String(g).replace('#', '').toLowerCase() : ITEM_COLORS[r] || '#a0a0a0';
              const cc = hexToRgb(hex);
              let i = lib.list.findIndex((_, j) => { const av = lib.average(j); return Math.abs(av[0] - cc[0]) + Math.abs(av[1] - cc[1]) + Math.abs(av[2] - cc[2]) < 12; });
              if (i < 0) {
                let name = ITEM_ROLE_NAMES[r] || r;
                if (lib.list.some((x) => x.name.toLowerCase() === name.toLowerCase())) name = `${name} ${hex}`;
                i = lib.add({ name, color: hex, ...(r === 'fire' || r === 'flame' ? { emissive: 1 } : {}) });
                if (i < 0) i = app.state.material ?? 0; else log.push(`Material „${name}“ angelegt`);
              }
              return (mats[r] = i);
            };
            for (const [x, y, z, r] of res.cells) { put(x, y, z, roleMat(r)); protect.add(key(x, y, z)); }
            log.push(res.info);
            break;
          }
          case 'profile': {
            let rows = Array.isArray(a.rows) ? a.rows : Array.isArray(a.grid) ? a.grid : String(a.rows || a.grid || a.pattern || '').split('\n');
            rows = rows.map((r) => String(r)).filter((r) => r.length);
            if (!rows.length) throw new Error('„rows“ fehlt');
            if (rows.length > 256) rows = rows.slice(0, 256);
            const plane = String(a.plane || 'xy').toLowerCase().replace(/[^xyz]/g, '');
            const depth = Math.max(1, Math.min(64, int(a.depth ?? a.thickness, 1)));
            const W = Math.max(...rows.map((r) => r.length)), Hh = rows.length;
            let at;
            if (a.at || a.from) at = vec(a.at || a.from, 'at');
            else {
              const mx = Math.floor(m.size.x / 2), mz = Math.floor(m.size.z / 2);
              at = plane === 'zy' || plane === 'yz' ? [mx - Math.floor(depth / 2), 0, mz - Math.floor(W / 2)]
                : plane === 'xz' || plane === 'zx' ? [mx - Math.floor(W / 2), 0, mz - Math.floor(Hh / 2)]
                  : [mx - Math.floor(W / 2), 0, mz - Math.floor(depth / 2)];
            }
            const legend = a.legend || a.materials || a.key || {};
            const cache = new Map();
            const cm = (ch) => { if (!cache.has(ch)) cache.set(ch, legend[ch] !== undefined ? mat(legend[ch]) : mat(a.material)); return cache.get(ch); };
            // nicht über einen fertigen Gegenstand (item) malen – das macht ihn fast immer schlechter
            if (protect.size) {
              let hit = 0, tot = 0;
              rows.forEach((row, r) => { const up = Hh - 1 - r; for (let c = 0; c < row.length; c++) { if ('. _-0'.includes(row[c])) continue; tot++; const k = plane === 'zy' || plane === 'yz' ? key(at[0], at[1] + up, at[2] + c) : plane === 'xz' || plane === 'zx' ? key(at[0] + c, at[1], at[2] + r) : key(at[0] + c, at[1] + up, at[2]); if (protect.has(k) && m.voxels.has(k)) hit++; } });
              if (tot && hit / tot > 0.2) throw new Error('würde den fertigen Gegenstand übermalen – übersprungen (Farben über item.colors ändern)');
            }
            let n = 0;
            rows.forEach((row, r) => {
              const up = Hh - 1 - r;
              for (let c = 0; c < row.length; c++) {
                const ch = row[c];
                if (ch === '.' || ch === ' ' || ch === '_' || ch === '-' || ch === '0') continue;
                const mi = cm(ch);
                for (let d = 0; d < depth; d++) {
                  if (plane === 'zy' || plane === 'yz') put(at[0] + d, at[1] + up, at[2] + c, mi);
                  else if (plane === 'xz' || plane === 'zx') put(at[0] + c, at[1] + d, at[2] + r, mi);
                  else put(at[0] + c, at[1] + up, at[2] + d, mi);
                  n++;
                }
              }
            });
            log.push(`Umriss ${W}×${Hh} (${plane}), ${n} Voxel`);
            break;
          }
          case 'fence': {
            const xz = (v, n) => (Array.isArray(v) && v.length === 2 ? [int(v[0]), 0, int(v[1])] : vec(v, n));
            let f, t;
            const side = String(a.side || '').toLowerCase();
            if (lastHouse && (SIDES.includes(side) || !a.from)) {
              const sd = SIDES.includes(side) ? side : 'front', d = int(a.distance, 3), { lo, hi } = lastHouse, ex = int(a.extra, 2);
              if (sd === 'front' || sd === 'back') { const z = sd === 'front' ? hi[2] + d : lo[2] - d; f = [lo[0] - ex, lo[1], z]; t = [hi[0] + ex, lo[1], z]; }
              else { const x = sd === 'left' ? lo[0] - d : hi[0] + d; f = [x, lo[1], lo[2] - ex]; t = [x, lo[1], hi[2] + ex]; }
            } else { f = xz(a.from, 'from'); t = xz(a.to, 'to'); }
            const mi = mat(a.material), h = Math.max(1, Math.min(8, int(a.height, 2)));
            const gap = Math.max(1, int(a.post_spacing, 3)), y0 = f[1];
            const cells = [...lineCells([f[0], 0, f[2]], [t[0], 0, t[2]])];
            cells.forEach(([x, , z], i) => {
              const post = i % gap === 0 || i === cells.length - 1;
              for (let y = 0; y < h; y++) if (post || y === h - 1 || (h > 2 && y === Math.floor(h / 2) - 1)) put(x, y0 + y, z, mi);
              if (post) put(x, y0 + h, z, mi);
            });
            log.push(`Zaun ${f[0]},${f[2]} → ${t[0]},${t[2]}`);
            break;
          }
          case 'roof': {
            const f = vec(a.from, 'from'), t = vec(a.to, 'to');
            const lo = f.map((v, i) => Math.min(v, t[i])), hi = f.map((v, i) => Math.max(v, t[i]));
            const ridge = String(a.ridge || (hi[0] - lo[0] >= hi[2] - lo[2] ? 'x' : 'z')).toLowerCase() === 'z' ? 'z' : 'x';
            const mi = mat(a.material);
            roof(lo, hi, a.base_y !== undefined ? int(a.base_y) : lo[1], a.style ?? 'gable', ridge, Math.max(0, Math.min(3, int(a.overhang, 0))), mi, pick(a.gable_material, mi));
            log.push(`Dach ${a.style ?? 'gable'} über ${lo[0]},${lo[2]} → ${hi[0]},${hi[2]}`);
            break;
          }
          case 'clear': applyMap(new Map()); log.push('Alles gelöscht'); break;
          case 'resize': {
            const s = vec(a.size, 'size').map((v) => Math.max(1, Math.min(256, v)));
            m.size = { x: s[0], y: s[1], z: s[2] };
            app.viewport?.rebuildHelpers(); app.updateSizeInputs?.();
            log.push(`Arbeitsbereich ${s.join('×')}`);
            break;
          }
          case '': case 'none': case 'say': break;
          default: throw new Error(`Unbekannte Aktion „${op}“`);
        }
      } catch (e) {
        errors.push(`${op || '?'}: ${e.message}`);
        if (e.message.startsWith('Zu viele')) break;
      }
    }
  } finally {
    m.commit(`${label}`);
  }
  return { log, errors, placed, removed };
}
