// VoxelForge – Electron-Hauptprozess
// Fenster, Dateidialoge, Einstellungen und die Aseprite-Brücke.
const { app, BrowserWindow, ipcMain, dialog, protocol, net, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawn, execFile } = require('child_process');
const { pathToFileURL } = require('url');
const updater = require('./updater');

const ROOT = path.join(__dirname, '..');

// Eigenes "app://"-Schema, damit ES-Module + Import-Maps sauber laden
protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } },
]);

// ---------- Einstellungen ----------
const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');
function loadSettings() {
  try { return JSON.parse(fs.readFileSync(settingsFile(), 'utf8')); } catch { return {}; }
}
function saveSettings(s) {
  fs.mkdirSync(path.dirname(settingsFile()), { recursive: true });
  fs.writeFileSync(settingsFile(), JSON.stringify(s, null, 2));
}

// ---------- GPU-Stabilität ----------
// Auf manchen Windows-Builds/Treibern stürzt Chromiums GPU-Prozess in der Sandbox ab
// (exit_code -1073740791). Ohne GPU-Sandbox läuft WebGL normal mit Hardwarebeschleunigung.
app.commandLine.appendSwitch('disable-gpu-sandbox');
// Falls die GPU trotzdem ausfällt: Software-WebGL erlauben statt leerem Bild
app.commandLine.appendSwitch('enable-unsafe-swiftshader');
if (process.argv.includes('--software-gl') || loadSettings().softwareGL) {
  app.disableHardwareAcceleration();
}
let gpuCrashes = 0;
app.on('child-process-gone', (_e, d) => {
  if (d.type !== 'GPU' || d.reason === 'clean-exit') return;
  gpuCrashes++;
  console.warn(`[VoxelForge] GPU-Prozess beendet (${d.reason}, ${d.exitCode}) – Versuch ${gpuCrashes}`);
  if (gpuCrashes >= 3 && !loadSettings().softwareGL) {
    // Dauerhaft auf Software-Rendering umstellen und neu starten
    saveSettings({ ...loadSettings(), softwareGL: true });
    app.relaunch();
    app.exit(0);
  }
});

// ---------- Aseprite finden ----------
function asepriteCandidates() {
  const c = [];
  if (process.platform === 'win32') {
    const pf = process.env['ProgramFiles'] || 'C:\\Program Files';
    const pf86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    c.push(
      path.join(pf, 'Aseprite', 'Aseprite.exe'),
      path.join(pf86, 'Aseprite', 'Aseprite.exe'),
      path.join(pf86, 'Steam', 'steamapps', 'common', 'Aseprite', 'Aseprite.exe'),
      path.join(pf, 'Steam', 'steamapps', 'common', 'Aseprite', 'Aseprite.exe'),
      path.join(os.homedir(), 'AppData', 'Local', 'Programs', 'Aseprite', 'Aseprite.exe'),
    );
    for (const d of 'DEFGH') c.push(`${d}:\\SteamLibrary\\steamapps\\common\\Aseprite\\Aseprite.exe`);
  } else if (process.platform === 'darwin') {
    c.push('/Applications/Aseprite.app/Contents/MacOS/aseprite',
      path.join(os.homedir(), 'Library/Application Support/Steam/steamapps/common/Aseprite/Aseprite.app/Contents/MacOS/aseprite'));
  } else {
    c.push('/usr/bin/aseprite', '/usr/local/bin/aseprite',
      path.join(os.homedir(), '.steam/steam/steamapps/common/Aseprite/aseprite'));
  }
  return c;
}
function findAseprite() {
  const s = loadSettings();
  if (s.asepritePath && fs.existsSync(s.asepritePath)) return s.asepritePath;
  return asepriteCandidates().find((p) => fs.existsSync(p)) || null;
}

// ---------- Fenster ----------
let win;
function createWindow() {
  win = new BrowserWindow({
    width: 1600, height: 960, minWidth: 1100, minHeight: 700,
    backgroundColor: '#15171c',
    title: 'VoxelForge',
    autoHideMenuBar: true,
    show: !process.env.VF_SMOKE, // Selbsttest läuft unsichtbar
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: !process.env.VF_SMOKE,
    },
  });
  win.loadURL('app://local/src/index.html');
  // Selbsttest: VF_SMOKE=1 npm start  -> prüft Start und beendet sich
  if (process.env.VF_SMOKE) {
    win.webContents.on('console-message', (_e, level, msg) => { if (level >= 2) console.log('[renderer]', msg); });
    win.webContents.once('did-finish-load', () => setTimeout(async () => {
      const r = await win.webContents.executeJavaScript('({ ok: !!window.voxelforge?.viewport, voxels: window.voxelforge?.model.count, desktop: !!window.native, fatal: !!document.querySelector(".fatal"), gl: (() => { const g = document.createElement("canvas").getContext("webgl2"); const e = g.getExtension("WEBGL_debug_renderer_info"); return g.getParameter(e.UNMASKED_RENDERER_WEBGL); })() })');
      console.log('SMOKE', JSON.stringify(r), 'aseprite:', findAseprite());
      // optional: KI-Anbindung prüfen (VF_SMOKE_AI=http://localhost:11434)
      if (process.env.VF_SMOKE_AI) {
        const ai = await win.webContents.executeJavaScript(`(async () => {
          const m = await import('./core/ai.js');
          const c = new m.AIClient({ provider: 'ollama', url: ${JSON.stringify(process.env.VF_SMOKE_AI)}, model: '', temperature: 0.3 });
          try {
            const models = await c.listModels();
            c.cfg.model = models[0]?.id;
            let chunks = 0;
            const txt = await c.chat([{ role: 'user', content: 'Test' }], { onToken: () => chunks++ });
            const r = m.parseReply(txt);
            const before = window.voxelforge.model.count;
            const res = m.runActions(window.voxelforge, r.actions, 'KI-Test');
            window.voxelforge.model.undo();
            return { models: models.map((x) => x.id), chunks, actions: r.actions.length, placed: res.placed, errors: res.errors.length, restored: window.voxelforge.model.count === before };
          } catch (e) { return { error: e.message }; }
        })()`);
        console.log('SMOKE_AI', JSON.stringify(ai));
        const bad = await win.webContents.executeJavaScript(`import('./core/ai.js').then((m) => new m.AIClient({ provider: 'ollama', url: 'http://localhost:1' }).listModels()).then(() => 'unerwartet ok', (e) => e.message)`);
        console.log('SMOKE_AI_OFFLINE', bad);
        // Bild-KI (Tiefe über WebGPU) + Bild → Voxel
        const vis = await win.webContents.executeJavaScript(`(async () => {
          try {
            const V = await import('./core/vision.js'), I = await import('./core/image3d.js');
            const c = document.createElement('canvas'); c.width = c.height = 128;
            const g = c.getContext('2d'); g.fillStyle = '#888'; g.fillRect(0, 0, 128, 128);
            const gr = g.createRadialGradient(55, 55, 4, 64, 64, 45); gr.addColorStop(0, '#fbb'); gr.addColorStop(1, '#700');
            g.fillStyle = gr; g.beginPath(); g.arc(64, 64, 45, 0, 7); g.fill();
            const t0 = performance.now();
            const d = await V.estimateDepth(c);
            const mask = V.depthMask(d, 128, 128);
            const r = I.depthToVoxels(I.toImageData(c), d, mask, { height: 24, mode: 'sym' });
            return { device: d.device, ms: Math.round(performance.now() - t0), voxels: r.voxels.length, dims: r.dims };
          } catch (e) { return { error: e.message }; }
        })()`);
        console.log('SMOKE_VISION', JSON.stringify(vis));
      }
      app.quit();
    }, 3000));
  }
  win.webContents.setWindowOpenHandler(({ url }) => { shell.openExternal(url); return { action: 'deny' }; });
}

app.whenReady().then(() => {
  protocol.handle('app', (req) => {
    const u = new URL(req.url);
    const rel = decodeURIComponent(u.pathname).replace(/^\/+/, '');
    const file = path.normalize(path.join(ROOT, rel));
    if (!file.startsWith(ROOT)) return new Response('Forbidden', { status: 403 });
    // über fs lesen statt net.fetch(file://): fs kann auch aus app.asar der fertigen exe lesen
    const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.wasm': 'application/wasm', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.gif': 'image/gif', '.ico': 'image/x-icon' };
    return fs.promises.readFile(file).then(
      (buf) => new Response(buf, { headers: { 'content-type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream' } }),
      () => { if (process.env.VF_SMOKE) console.log('[404]', rel); return new Response('Not found', { status: 404 }); },
    );
  });
  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });

// ---------- IPC: Dateien ----------
const toBuf = (data) => (typeof data === 'string' ? Buffer.from(data, 'utf8') : Buffer.from(data));

// Zuletzt benutzte Projekte. Nur diese (vom Nutzer im Dialog gewählten) Dateien dürfen ohne Dialog geschrieben werden
const recent = () => (loadSettings().recent || []).filter((r) => r && typeof r.path === 'string');
function remember(p) {
  if (!/\.vxf$/i.test(p)) return;
  saveSettings({ ...loadSettings(), recent: [{ path: p, time: Date.now() }, ...recent().filter((r) => r.path !== p)].slice(0, 10) });
}
ipcMain.handle('recent-projects', () => recent().map((r) => ({ ...r, name: path.basename(r.path), dir: path.dirname(r.path), exists: fs.existsSync(r.path) })));
ipcMain.handle('open-recent', (_e, p) => {
  if (!recent().some((r) => r.path === p)) return { ok: false, error: 'Unbekannte Datei' };
  try { const data = fs.readFileSync(p); remember(p); return { ok: true, name: path.basename(p), path: p, data }; } catch {
    saveSettings({ ...loadSettings(), recent: recent().filter((r) => r.path !== p) });
    return { ok: false, error: 'Die Datei gibt es nicht mehr' };
  }
});
ipcMain.handle('write-project', (_e, { path: p, data }) => {
  if (!recent().some((r) => r.path === p) || !/\.vxf$/i.test(p)) return { ok: false, error: 'Unbekannte Datei' };
  if (!fs.existsSync(p)) return { ok: false, error: 'Die Datei gibt es nicht mehr' };
  const tmp = `${p}.neu`;
  try { // erst vollständig daneben schreiben, dann austauschen: ein Absturz zerstört die alte Datei nicht
    fs.writeFileSync(tmp, toBuf(data)); fs.renameSync(tmp, p); remember(p);
    return { ok: true, name: path.basename(p) };
  } catch (err) { fs.rmSync(tmp, { force: true }); return { ok: false, error: err.message }; }
});

ipcMain.handle('save-file', async (_e, { defaultName, filters, data }) => {
  const s = loadSettings();
  const r = await dialog.showSaveDialog(win, {
    defaultPath: path.join(s.lastDir || app.getPath('documents'), defaultName),
    filters,
  });
  if (r.canceled || !r.filePath) return null;
  fs.writeFileSync(r.filePath, toBuf(data));
  saveSettings({ ...loadSettings(), lastDir: path.dirname(r.filePath) });
  remember(r.filePath);
  return r.filePath;
});

// Mehrere Dateien (z. B. OBJ + MTL + PNG) in einen Ordner schreiben
ipcMain.handle('save-files', async (_e, { baseName, files }) => {
  const s = loadSettings();
  const r = await dialog.showSaveDialog(win, {
    defaultPath: path.join(s.lastDir || app.getPath('documents'), baseName),
    properties: ['createDirectory'],
  });
  if (r.canceled || !r.filePath) return null;
  const dir = path.dirname(r.filePath);
  const stem = path.basename(r.filePath).replace(/\.[^.]+$/, '');
  const written = [];
  for (const f of files) {
    const name = f.name.replace('{name}', stem);
    const data = typeof f.data === 'string' ? f.data.split('{name}').join(stem) : f.data;
    fs.writeFileSync(path.join(dir, name), toBuf(data));
    written.push(name);
  }
  saveSettings({ ...loadSettings(), lastDir: dir });
  return { dir, written };
});

ipcMain.handle('open-file', async (_e, { filters }) => {
  const s = loadSettings();
  const r = await dialog.showOpenDialog(win, {
    defaultPath: s.lastDir || app.getPath('documents'),
    filters, properties: ['openFile'],
  });
  if (r.canceled || !r.filePaths[0]) return null;
  const p = r.filePaths[0];
  saveSettings({ ...loadSettings(), lastDir: path.dirname(p) });
  remember(p);
  return { name: path.basename(p), path: p, data: fs.readFileSync(p) };
});

ipcMain.handle('get-settings', () => ({ ...loadSettings(), asepriteFound: findAseprite() }));
ipcMain.handle('set-settings', (_e, patch) => { saveSettings({ ...loadSettings(), ...patch }); return true; });

ipcMain.handle('pick-aseprite', async () => {
  const r = await dialog.showOpenDialog(win, {
    title: 'Aseprite-Programm auswählen',
    properties: ['openFile'],
    filters: process.platform === 'win32' ? [{ name: 'Programm', extensions: ['exe'] }] : [],
  });
  if (r.canceled || !r.filePaths[0]) return null;
  saveSettings({ ...loadSettings(), asepritePath: r.filePaths[0] });
  return r.filePaths[0];
});

// ---------- IPC: Aseprite-Live-Bearbeitung ----------
const watchers = new Map(); // key -> { watcher, timer }
const asepriteDir = () => {
  const d = path.join(os.tmpdir(), 'voxelforge-aseprite');
  fs.mkdirSync(d, { recursive: true });
  return d;
};

ipcMain.handle('aseprite-edit', async (_e, { key, png }) => {
  const exe = findAseprite();
  if (!exe) return { ok: false, error: 'Aseprite wurde nicht gefunden. Bitte Pfad in den Einstellungen festlegen.' };
  const safe = key.replace(/[^a-z0-9_-]/gi, '_');
  const file = path.join(asepriteDir(), `${safe}.png`);
  fs.writeFileSync(file, Buffer.from(png));

  if (watchers.has(key)) { watchers.get(key).watcher.close(); watchers.delete(key); }
  let lastMtime = fs.statSync(file).mtimeMs;
  const entry = { timer: null, watcher: null };
  entry.watcher = fs.watch(file, () => {
    clearTimeout(entry.timer);
    entry.timer = setTimeout(() => {
      try {
        const st = fs.statSync(file);
        if (st.mtimeMs === lastMtime) return;
        lastMtime = st.mtimeMs;
        const data = fs.readFileSync(file);
        if (data.length && win && !win.isDestroyed()) win.webContents.send('aseprite-updated', { key, png: data });
      } catch { /* Datei wird gerade geschrieben */ }
    }, 150);
  });
  watchers.set(key, entry);

  const child = spawn(exe, [file], { detached: true, stdio: 'ignore' });
  child.on('error', (err) => win && win.webContents.send('aseprite-error', { key, error: String(err) }));
  child.unref();
  return { ok: true, file };
});

ipcMain.handle('aseprite-stop', (_e, { key }) => {
  const w = watchers.get(key);
  if (w) { w.watcher.close(); watchers.delete(key); }
  return true;
});

// .aseprite/.ase per Aseprite-CLI in PNG umwandeln (erster Frame, alle sichtbaren Ebenen)
ipcMain.handle('aseprite-convert', async () => {
  const exe = findAseprite();
  if (!exe) return { ok: false, error: 'Aseprite wurde nicht gefunden.' };
  const r = await dialog.showOpenDialog(win, {
    filters: [{ name: 'Aseprite', extensions: ['aseprite', 'ase'] }], properties: ['openFile'],
  });
  if (r.canceled || !r.filePaths[0]) return null;
  const src = r.filePaths[0];
  const out = path.join(asepriteDir(), `import_${Date.now()}.png`);
  return new Promise((resolve) => {
    execFile(exe, ['-b', src, '--frame-range', '0,0', '--save-as', out], (err) => {
      if (err || !fs.existsSync(out)) return resolve({ ok: false, error: String(err || 'Konvertierung fehlgeschlagen') });
      resolve({ ok: true, name: path.basename(src), png: fs.readFileSync(out) });
    });
  });
});

ipcMain.handle('open-external', (_e, url) => shell.openExternal(url));

// ---------- Lokale KI (Ollama / LM Studio …): Anfragen laufen hier, ohne CORS ----------
const aiControllers = new Map();
ipcMain.handle('ai-request', async (e, { id, url, method, body, stream, binary }) => {
  let u;
  try { u = new URL(url); } catch { return { ok: false, error: 'Ungültige Adresse' }; }
  if (!/^https?:$/.test(u.protocol)) return { ok: false, error: 'Nur http(s)-Adressen erlaubt' };
  const ac = new AbortController();
  aiControllers.set(id, ac);
  try {
    const res = await fetch(u, { method: method || 'GET', headers: body ? { 'Content-Type': 'application/json' } : {}, body, signal: ac.signal });
    if (!res.ok) return { ok: false, status: res.status, error: `HTTP ${res.status}: ${(await res.text()).slice(0, 300)}` };
    if (binary) return { ok: true, status: res.status, base64: Buffer.from(await res.arrayBuffer()).toString('base64') };
    if (!stream) return { ok: true, status: res.status, text: await res.text() };
    const rd = res.body.getReader(), dec = new TextDecoder();
    let all = '';
    for (;;) {
      const { done, value } = await rd.read();
      if (done) break;
      const t = dec.decode(value, { stream: true });
      all += t;
      if (!e.sender.isDestroyed()) e.sender.send('ai-chunk', { id, text: t });
    }
    return { ok: true, status: res.status, text: all };
  } catch (err) {
    const msg = err.name === 'AbortError' ? 'Abgebrochen' : (err.cause?.code === 'ECONNREFUSED' || err.message === 'fetch failed') ? `Keine Verbindung zu ${u.host} – läuft der KI-Server?` : err.message;
    return { ok: false, error: msg };
  } finally { aiControllers.delete(id); }
});
ipcMain.handle('ai-abort', (_e, id) => { aiControllers.get(id)?.abort(); });
// ---------- Updates über GitHub-Releases ----------
let lastUpdate = null;
ipcMain.handle('update-check', async () => { lastUpdate = await updater.check(); return lastUpdate; });
ipcMain.handle('update-install', async (e) => {
  try {
    if (!lastUpdate?.newer) lastUpdate = await updater.check();
    return await updater.install(lastUpdate, (p) => { if (!e.sender.isDestroyed()) e.sender.send('update-progress', p); });
  } catch (err) { return { ok: false, error: err.message }; }
});
ipcMain.handle('app-version', () => app.getVersion());
ipcMain.handle('show-in-folder', (_e, p) => shell.showItemInFolder(p));

app.on('before-quit', () => { for (const w of watchers.values()) w.watcher.close(); });
