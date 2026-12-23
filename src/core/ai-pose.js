// KI-Posen: aus einem Satz („lass ihn winken“) werden Keyframes für das Rig
import { AIClient } from './ai.js';
import { PRESETS, boneDir, groundPose, roles } from './rig-poses.js';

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

const FINE = /finger|daumen|zehen/i;

/** Beispiel-Posen mit den echten Knochennamen und passenden Winkeln für genau diese Figur */
function example(rig, id) {
  return PRESETS.find((p) => p.id === id).keys(rig).map((pose) => {
    const out = {};
    for (const b of rig.ordered()) { const r = pose[b.id]; if (r && !FINE.test(b.name) && b !== rig.root()) out[b.name] = r.slice(0, 3).map((v) => Math.round(v)); }
    return { pose: out };
  });
}

export function poseSystemPrompt(rig, text = '') {
  // Finger nur nennen, wenn es um die Hand geht – sonst verzettelt sich die KI in 30 Knochen
  const fine = /finger|hand|h[äa]nde|faust|f[äa]uste|greif|zeig|daumen|zehen|klatsch/i.test(text);
  const R = roles(rig), human = !!(R.l.upperArm && R.r.upperArm && R.l.thigh), flat = human && Math.abs(boneDir(rig, R.l.upperArm).x) > 0.75;
  const ex = R.head?.name || rig.ordered().filter((b) => !FINE.test(b.name)).at(-1)?.name || 'Kopf';
  const A = (s) => R[s].upperArm?.name, F = (s) => R[s].foreArm?.name, K = (s) => R[s].shin?.name;
  const extra = !human ? '' : `
Besonderheiten dieser Figur:
${flat ? `- Die Arme stehen in der Ruhepose waagerecht zur Seite (T-Pose). Arme hängen lassen: "${A('l')}":[0,0,-80], "${A('r')}":[0,0,80]. Hoch strecken: "${A('l')}":[0,0,75], "${A('r')}":[0,0,-75]. Nach vorne strecken: "${A('l')}":[0,-90,0], "${A('r')}":[0,90,0]. Soll ein Arm nichts Besonderes tun, lass ihn hängen.` : '- Die Arme hängen in der Ruhepose nach unten.'}
${F('l') ? (flat ? `- Ellbogen nach vorne beugen: "${F('l')}":[0,-90,0], "${F('r')}":[0,90,0]. Unterarm nach oben: "${F('l')}":[0,0,90], "${F('r')}":[0,0,-90].` : `- Ellbogen beugen nach vorne: X negativ, z. B. "${F('l')}":[-90,0,0].`) : ''}
${K('l') ? `- Knie beugen nur nach hinten: "${K('l')}" X positiv (0 bis 130). Sitzen: beide Oberschenkel X −88, beide Unterschenkel X 88. Kniebeuge/Hocke: beide Oberschenkel X −95, beide Unterschenkel X 115 (beide Seiten gleich). Das Absenken des Körpers macht das Programm.` : ''}`;
  // Beispiele nur zeigen, wenn sie zum Auftrag passen – sonst wird aus jeder Bewegung ein Laufen
  const samples = [];
  if (human) {
    if (/lauf|l[äa]uft|geh|walk|renn|jog|marsch|schleich|schritt/i.test(text) || !text) samples.push(`- Laufen/Gehen sieht bei dieser Figur so aus (übernimm es, für Rennen größere Winkel): ${JSON.stringify(example(rig, 'walk'))}`);
    if (/wink|wave|gr[üu](ß|ss)|hallo|hello/i.test(text) || !text) samples.push(`- Winken sieht bei dieser Figur so aus: ${JSON.stringify(example(rig, 'wave'))}`);
    if (!samples.length) samples.push('- Bewegen sich beide Beine oder beide Arme gleich (Kniebeuge, Verbeugen, Jubeln), nenne beide Seiten.');
  }
  const bones = rig.ordered().filter((b) => fine || !FINE.test(b.name)).map((b) => {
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
- Z: seitlich heben. LINKER Arm/Bein nach außen/oben = Z positiv, RECHTER Arm/Bein nach außen/oben = Z NEGATIV${flat ? '' : ' (hängender Arm: ±90 waagerecht zur Seite, ±160 fast senkrecht hoch)'}. Kopf/Körper zur Seite neigen = Z.
- Y: um die Hochachse drehen (Kopf nach links schauen = Y positiv, nach rechts = Y negativ). Schwanz wedeln = Y abwechselnd ±30.
${extra}

Regeln:
- Erzeuge 2 bis 6 Keyframes. Zwischenbilder berechnet das Programm selbst, du lieferst nur die markanten Posen.
- Für Bewegungen, die sich wiederholen (laufen, winken, wedeln, tanzen), setze "loop": true – dann wird vom letzten zurück zum ersten Keyframe weich übergeblendet. Der erste Keyframe soll dann NICHT am Ende wiederholt werden.
${human ? samples.join('\n') : '- Laufen/Gehen: genau 2 Keyframes mit "loop": true. Beine schwingen nur um X (−30 / +30), Key 2 hat umgedrehte Vorzeichen. Bei Vierbeinern bewegen sich Vorderbein links und Hinterbein rechts gleich.'}
- Halte Winkel realistisch, Beine selten über 60°.
- "steps" = Anzahl Zwischenbilder zwischen zwei Keyframes (2–8, schnelle Bewegung wenig, langsame viel).

Antwortformat:
{"say":"kurze Antwort auf Deutsch","loop":true,"steps":3,"keys":[{"name":"Key 1","pose":{"${ex}":[0,20,0]}},{"name":"Key 2","pose":{"${ex}":[0,-20,0]}}]}`;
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
    const c = canon(name), R = roles(rig);
    // Oberkörper ist beim vollen Skelett nicht mehr die Wurzel
    if (R.chest && /brust|chest/.test(n)) return R.chest.id;
    if (R.chest && /oberkorper|torso|upperbody|rumpf/.test(n)) return (R.belly || R.chest).id;
    let best = null, bestLen = 0;
    for (const { id, w } of words) {
      if (!w.length || !w.every((p) => c.includes(p))) continue;
      const len = w.join('').length;
      if (len > bestLen) { best = id; bestLen = len; }
    }
    if (best != null) return best;
    // Namen aus einfachen Rigs oder aus dem Englischen auf das volle Skelett abbilden
    const side = /links/.test(c) ? 'l' : /rechts/.test(c) ? 'r' : null, s = side && R[side];
    const alias = s ? [[/unterarm|ellbogen|elbow|forearm|lowerarm/, s.foreArm], [/hand|faust|wrist|fist/, s.hand], [/unterschenkel|knie|knee|shin|lowerbein|calf/, s.shin], [/fu(ss|)$|fuss|foot|fu(links|rechts)/, s.foot], [/arm|schulter|shoulder/, s.upperArm], [/bein|schenkel|thigh/, s.thigh]]
      : [[/bauch|spine|taille|belly/, R.belly], [/hals|neck/, R.neck], [/kopf/, R.head]];
    for (const [re, b] of alias) if (b && (re.test(c) || re.test(n))) return b.id;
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
    { role: 'system', content: poseSystemPrompt(rig, text) },
    { role: 'user', content: `AUFTRAG: ${text}` },
  ], { signal, onToken });
  const r = parsePoseReply(reply, rig);
  // Füße auf dem Boden lassen (außer beim Springen und Fliegen)
  if (!/spring|h[üu]pf|jump|flieg|flatter|schwimm|schweb|salto/i.test(text)) for (const k of r.keys) groundPose(rig, k.pose);
  return { reply, ...r };
}
