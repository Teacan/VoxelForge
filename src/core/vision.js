// Lokale Bild-KI im Programm selbst (transformers.js + ONNX Runtime über WebGPU → läuft auf AMD/NVIDIA/Intel).
// Das Modell wird beim ersten Benutzen einmalig von huggingface.co geladen und danach im Cache gehalten.
// Freistellen geschieht über die Tiefenkarte (Vordergrund = nah), dafür ist kein zweites Modell nötig.

export const DEPTH_MODEL = { id: 'onnx-community/depth-anything-v2-small', name: 'Depth Anything V2 Small', license: 'Apache-2.0', mb: '50–100' };

let tf = null, depthPipe = null;

async function lib() {
  if (tf) return tf;
  const base = new URL('../vendor/transformers/', import.meta.url).href;
  tf = await import(base + 'transformers.min.js');
  tf.env.allowLocalModels = false;
  tf.env.useBrowserCache = true;
  tf.env.useWasmCache = false; // sonst Laden per blob:-Import (CSP)
  tf.env.backends.onnx.wasm.wasmPaths = { mjs: base + 'ort-wasm-simd-threaded.asyncify.js', wasm: base + 'ort-wasm-simd-threaded.asyncify.wasm' };
  return tf;
}

export async function hasWebGPU() {
  try { return !!(await navigator.gpu?.requestAdapter()); } catch { return false; }
}

/** Ist das Modell schon im Cache? (dann kein Download nötig) */
export async function depthModelCached() {
  try {
    for (const n of await caches.keys()) {
      const ks = await (await caches.open(n)).keys();
      if (ks.some((k) => k.url.includes(DEPTH_MODEL.id) && k.url.endsWith('.onnx'))) return true;
    }
  } catch { /* Cache-API nicht verfügbar */ }
  return false;
}

async function pipe(onProgress) {
  if (depthPipe) return depthPipe;
  const t = await lib();
  const gpu = await hasWebGPU();
  const m = DEPTH_MODEL;
  const files = new Map();
  const progress = (p) => {
    if (p.status === 'progress' && p.total) {
      files.set(p.file, [p.loaded, p.total]);
      let a = 0, b = 0;
      for (const [l, tt] of files.values()) { a += l; b += tt; }
      onProgress?.({ text: `Lade ${m.name} … ${(a / 1e6).toFixed(0)} / ${(b / 1e6).toFixed(0)} MB`, pct: a / b });
    }
  };
  onProgress?.({ text: `Starte ${m.name} (${gpu ? 'Grafikkarte' : 'Prozessor'}) …` });
  const opts = { device: gpu ? 'webgpu' : 'wasm', dtype: gpu ? 'fp16' : 'q8', progress_callback: progress };
  try {
    depthPipe = await t.pipeline('depth-estimation', m.id, opts);
  } catch (e) {
    if (!gpu) throw e;
    console.warn('WebGPU fp16 fehlgeschlagen, versuche fp32', e);
    depthPipe = await t.pipeline('depth-estimation', m.id, { ...opts, dtype: 'fp32' });
  }
  depthPipe.device = opts.device;
  return depthPipe;
}

/** Tiefenkarte: { width, height, data(Uint8, hell = nah), channels } in Bildgröße */
export async function estimateDepth(canvas, onProgress) {
  const p = await pipe(onProgress);
  onProgress?.({ text: 'Berechne Tiefe …' });
  const t = await lib();
  const r = await p(t.RawImage.fromCanvas(canvas));
  const d = r.depth;
  return { width: d.width, height: d.height, data: d.data, channels: d.channels, device: p.device };
}

/**
 * Vordergrund-Maske aus der Tiefenkarte (Otsu-Schwelle, kleine Inseln entfernt).
 * bias: -1 … +1 verschiebt die Schwelle (positiv = strenger, nur das Nächste).
 */
export function depthMask(depth, w, h, bias = 0) {
  const { width: dw, height: dh, data, channels: ch } = depth;
  const hist = new Float64Array(256);
  for (let i = 0; i < dw * dh; i++) hist[data[i * ch]]++;
  const total = dw * dh;
  let sum = 0;
  for (let i = 0; i < 256; i++) sum += i * hist[i];
  let sB = 0, wB = 0, best = 0, thr = 127;
  for (let i = 0; i < 256; i++) {
    wB += hist[i];
    if (!wB) continue;
    const wF = total - wB;
    if (!wF) break;
    sB += i * hist[i];
    const mB = sB / wB, mF = (sum - sB) / wF;
    const v = wB * wF * (mB - mF) ** 2;
    if (v > best) { best = v; thr = i; }
  }
  thr = Math.max(1, Math.min(254, thr + bias * 60));
  const m = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const v = data[(Math.min(dh - 1, Math.floor((y * dh) / h)) * dw + Math.min(dw - 1, Math.floor((x * dw) / w))) * ch];
    m[y * w + x] = v > thr ? 255 : 0;
  }
  return removeIslands(m, w, h, Math.max(4, (w * h) / 400));
}

/** Zusammenhängende Flächen kleiner als minArea entfernen */
export function removeIslands(m, w, h, minArea) {
  const seen = new Uint8Array(w * h), st = [], comp = [];
  for (let s = 0; s < w * h; s++) {
    if (!m[s] || seen[s]) continue;
    comp.length = 0; st.push(s); seen[s] = 1;
    while (st.length) {
      const i = st.pop(); comp.push(i);
      const x = i % w, y = (i / w) | 0;
      for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, y > 0 ? i - w : -1, y < h - 1 ? i + w : -1]) if (j >= 0 && m[j] && !seen[j]) { seen[j] = 1; st.push(j); }
    }
    if (comp.length < minArea) for (const i of comp) m[i] = 0;
  }
  return m;
}
