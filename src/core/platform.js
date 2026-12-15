// Plattform-Schicht: Desktop (Electron) oder Browser
export const native = window.native || null;
export const isDesktop = !!native;

const toBytes = async (data) => {
  if (data instanceof Blob) return new Uint8Array(await data.arrayBuffer());
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  if (typeof data === 'string' && data.startsWith('data:')) return dataUrlToBytes(data);
  return data; // string
};

export function dataUrlToBytes(url) {
  const b64 = url.split(',')[1];
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export const canvasToBytes = (canvas) => new Promise((res) => canvas.toBlob(async (b) => res(new Uint8Array(await b.arrayBuffer())), 'image/png'));

function download(name, data) {
  const blob = data instanceof Blob ? data : new Blob([data]);
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}

/** Eine Datei speichern. Rückgabe: Pfad/Name oder null */
export async function saveFile(name, data, ext) {
  const bytes = await toBytes(data);
  if (native) {
    return native.saveFile({ defaultName: name, filters: [{ name: ext.toUpperCase(), extensions: [ext] }, { name: 'Alle Dateien', extensions: ['*'] }], data: bytes });
  }
  download(name, typeof bytes === 'string' ? bytes : new Blob([bytes]));
  return name;
}

/** Mehrere Dateien mit gemeinsamem Namen ({name} wird ersetzt) */
export async function saveFiles(baseName, files) {
  const conv = [];
  for (const f of files) conv.push({ name: f.name, data: await toBytes(f.data) });
  if (native) return native.saveFiles({ baseName, files: conv });
  const stem = baseName.replace(/\.[^.]+$/, '');
  for (const f of conv) download(f.name.replace('{name}', stem), typeof f.data === 'string' ? f.data.replaceAll('{name}', stem) : new Blob([f.data]));
  return { written: conv.map((f) => f.name.replace('{name}', stem)) };
}

/** Datei öffnen: {name, bytes:Uint8Array} */
export async function openFile(exts) {
  if (native) {
    const r = await native.openFile({ filters: [{ name: exts.join(', ').toUpperCase(), extensions: exts }] });
    if (!r) return null;
    return { name: r.name, path: r.path, bytes: new Uint8Array(r.data) };
  }
  return new Promise((resolve) => {
    const inp = document.createElement('input');
    inp.type = 'file';
    inp.accept = exts.map((e) => '.' + e).join(',');
    inp.onchange = async () => {
      const f = inp.files[0];
      if (!f) return resolve(null);
      resolve({ name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) });
    };
    inp.click();
  });
}

export const bytesToText = (b) => new TextDecoder().decode(b);

export function bytesToImage(bytes, mime = 'image/png') {
  return new Promise((res, rej) => {
    const img = new Image();
    const url = URL.createObjectURL(new Blob([bytes], { type: mime }));
    img.onload = () => { URL.revokeObjectURL(url); res(img); };
    img.onerror = rej;
    img.src = url;
  });
}
