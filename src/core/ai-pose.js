// KI-Posen: aus einem Satz („lass ihn winken“) werden Keyframes für das Rig
import { AIClient } from './ai.js';

const clampA = (v) => Math.max(-180, Math.min(180, Number(v) || 0));
const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]/g, '');

/** Erkennt, ob ein Auftrag eine Bewegung/Pose beschreibt */
export const POSE_WORDS = /\b(anim\w*|pose\w*|wink\w*|wave|lauf\w*|l[äa]uft|geh\w*|walk\w*|renn\w*|spring\w*|h[üu]pf\w*|jump\w*|tanz\w*|dance|nick\w*|sch[üu]ttel\w*|wedel\w*|beweg\w*|dreh\w*\s+(den|die|das|sich)|heb\w*|klatsch\w*|schwimm\w*|flieg\w*|flatter\w*|kick\w*|schlag\w*|box\w*|verbeug\w*|salut\w*|jubel\w*|idle|atm\w*|setz\w*\s+sich|krabbel\w*|schleich\w*|kopfnicken|keyframe\w*)\b/i;

function sideOf(rig, b) {
  const n = b.name.toLowerCase();
  if (/links|left/.test(n)) return 'L';
  if (/rechts|right/.test(n)) return 'R';
  const root = rig.root();
  if (!root || root.id === b.id) return '';
  return b.pivot[0] > root.pivot[0] + 0.5 ? 'L' : b.pivot[0] < root.pivot[0] - 0.5 ? 'R' : '';
}

export function poseSystemPrompt(rig) {
  const bones = rig.ordered().map((b) => {
    const par = rig.bone(b.parent);
    const s = sideOf(rig, b);
    return `- "${b.name}"${par ? ` (hängt an "${par.name}")` : ' (Wurzel, dreht alles)'}${s ? ` – Seite ${s === 'L' ? 'links (+x)' : 'rechts (−x)'}` : ''}`;
  }).join('\n');
  return `Du bist ein Animator für Voxel-Figuren mit Knochen-Rig. Du antwortest NUR mit JSON.

Die Figur schaut nach vorne (+z), oben ist +y, ihre linke Seite ist +x.
Knochen:
${bones}

Eine Pose gibt für jeden Knochen, der sich bewegt, Drehwinkel [X, Y, Z] in Grad (−180 bis 180) um sein Gelenk an. Nicht genannte Knochen bleiben gerade (0,0,0). Winkel gelten relativ zum Elternknochen.
Drehrichtungen (genau so verwenden):
- X: nach vorne/hinten schwenken. Arm oder Bein nach VORNE = X negativ (−90 = waagerecht nach vorn), nach HINTEN = X positiv. Kopf nach UNTEN schauen = X positiv, nach oben = X negativ. Schwanz hoch = X negativ.
- Z: seitlich abspreizen. LINKER Arm/Bein nach außen/oben = Z positiv (+90 waagerecht zur Seite, +160 fast senkrecht hoch). RECHTER Arm/Bein nach außen/oben = Z NEGATIV (−90, −160). Kopf/Körper zur Seite neigen = Z.
- Y: um die Hochachse drehen (Kopf nach links schauen = Y positiv, nach rechts = Y negativ). Schwanz wedeln = Y abwechselnd ±30.

Regeln:
- Erzeuge 2 bis 6 Keyframes. Zwischenbilder berechnet das Programm selbst, du lieferst nur die markanten Posen.
- Für Bewegungen, die sich wiederholen (laufen, winken, wedeln, tanzen), setze "loop": true – dann wird vom letzten zurück zum ersten Keyframe weich übergeblendet. Der erste Keyframe soll dann NICHT am Ende wiederholt werden.
- Laufen/Gehen: genau 2 Keyframes mit "loop": true. Beine UND Arme schwingen nur um X (vor/zurück), nie um Z. Key 1: "Bein links":[-30,0,0], "Bein rechts":[30,0,0], "Arm links":[30,0,0], "Arm rechts":[-30,0,0]. Key 2: alle Vorzeichen umgedreht. Bei Vierbeinern bewegen sich Vorderbein links und Hinterbein rechts gleich.
- Winken: Arm weit seitlich hoch (|Z| 140–160) und dann zwischen den Keys um ±20 hin und her.
- Halte Winkel realistisch, Beine selten über 60°.
- "steps" = Anzahl Zwischenbilder zwischen zwei Keyframes (2–8, schnelle Bewegung wenig, langsame viel).

Antwortformat:
{"say":"kurze Antwort auf Deutsch","loop":true,"steps":3,"keys":[{"name":"Arm hoch","pose":{"Arm links":[0,0,150]}},{"name":"Arm zur Seite","pose":{"Arm links":[0,0,120]}}]}`;
}

/** Antwort lesen und Knochennamen auf ids abbilden */
export function parsePoseReply(text, rig) {
  let t = String(text).trim().replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
  const s = t.indexOf('{'), e = t.lastIndexOf('}');
  if (s < 0 || e < s) return { error: 'Keine JSON-Antwort', say: text.trim(), keys: [] };
  let j;
  try { j = JSON.parse(t.slice(s, e + 1)); } catch {
    try { j = JSON.parse(t.slice(s, e + 1).replace(/,\s*([}\]])/g, '$1')); } catch { return { error: 'Antwort war kein gültiges JSON', say: '', keys: [] }; }
  }
  const byName = new Map(rig.bones.map((b) => [norm(b.name), b.id]));
  const SYN = [[/linke[rsnm]?|left|li\b/g, 'links'], [/rechte[rsnm]?|right|re\b/g, 'rechts'], [/vorne|vorder|front/g, 'vorder'], [/hinten|hinter|back|rear|hind/g, 'hinter'],
    [/arms?/g, 'arm'], [/legs?|beine/g, 'bein'], [/head|kopfe?/g, 'kopf'], [/tail|schweif/g, 'schwanz'], [/body|torso|oberkorper|rumpf|korper|chest|hip|hufte/g, 'korper']];
  const canon = (x) => SYN.reduce((acc, [re, to]) => acc.replace(re, to), norm(x));
  const words = rig.bones.map((b) => ({ id: b.id, w: canon(b.name.replace(/\s+/g, ' ')).length ? b.name.split(/\s+/).map(canon).filter(Boolean) : [] }));
  const find = (name) => {
    const n = norm(name);
    if (byName.has(n)) return byName.get(n);
    const c = canon(name);
    let best = null, bestLen = 0;
    for (const { id, w } of words) {
      if (!w.length || !w.every((p) => c.includes(p))) continue;
      const len = w.join('').length;
      if (len > bestLen) { best = id; bestLen = len; }
    }
    if (best != null) return best;
    if (c.includes('korper')) return rig.root()?.id ?? null;
    return null;
  };
  const rawKeys = Array.isArray(j.keys) ? j.keys : Array.isArray(j.keyframes) ? j.keyframes : Array.isArray(j.poses) ? j.poses : Array.isArray(j) ? j : [];
  const unknown = new Set();
  const keys = rawKeys.slice(0, 12).map((k, i) => {
    const src = k.pose || k.bones || k.rotations || k;
    const pose = {};
    for (const [name, rot] of Object.entries(src || {})) {
      if (['name', 'label', 'hold'].includes(name)) continue;
      const id = find(name);
      if (id == null) { unknown.add(name); continue; }
      let r = rot;
      if (r && !Array.isArray(r) && typeof r === 'object') r = [r.x ?? r.X ?? 0, r.y ?? r.Y ?? 0, r.z ?? r.Z ?? 0];
      if (!Array.isArray(r)) continue;
      pose[id] = [clampA(r[0]), clampA(r[1]), clampA(r[2])];
    }
    return { name: String(k.name || k.label || `Key ${i + 1}`), pose };
  }).filter((k) => Object.keys(k.pose).length || rawKeys.length <= 2);
  const steps = Math.max(0, Math.min(12, Math.round(Number(j.steps ?? j.inbetweens ?? 3))));
  return { say: String(j.say || j.message || ''), loop: j.loop !== false && j.loop !== 'false', steps: Number.isFinite(steps) ? steps : 3, keys, unknown: [...unknown] };
}

/** Auftrag an die KI schicken und Ergebnis lesen */
export async function requestPoses(cfg, rig, text, { signal, onToken } = {}) {
  const reply = await new AIClient(cfg).chat([
    { role: 'system', content: poseSystemPrompt(rig) },
    { role: 'user', content: `AUFTRAG: ${text}` },
  ], { signal, onToken });
  return { reply, ...parsePoseReply(reply, rig) };
}
