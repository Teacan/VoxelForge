// Update-Prüfung über GitHub-Releases.
// Vergleicht die eigene Version mit dem neuesten Release und kann die portable exe ersetzen.
const { app } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawn } = require('child_process');

const REPO = 'Teacan/VoxelForge';
const API = `https://api.github.com/repos/${REPO}/releases/latest`;
const UA = { 'User-Agent': 'VoxelForge-Updater', Accept: 'application/vnd.github+json' };

// "v1.2.3" → [1,2,3]
const parse = (v) => String(v || '').replace(/^v/i, '').split(/[.-]/).slice(0, 3).map((n) => parseInt(n, 10) || 0);
function isNewer(latest, current) {
  const a = parse(latest), b = parse(current);
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i];
  return false;
}

// Pfad der laufenden portablen exe (nur bei der gebauten Version gesetzt)
const portableExe = () => process.env.PORTABLE_EXECUTABLE_FILE || null;

async function check() {
  const current = app.getVersion();
  let res;
  try {
    res = await fetch(API, { headers: UA, signal: AbortSignal.timeout(10000) });
  } catch (e) {
    return { ok: false, current, error: 'Keine Verbindung zu GitHub' };
  }
  if (res.status === 404) return { ok: true, current, newer: false, latest: current, note: 'Noch kein Release veröffentlicht' };
  if (!res.ok) return { ok: false, current, error: `GitHub antwortet mit HTTP ${res.status}` };
  const rel = await res.json();
  const latest = String(rel.tag_name || '').replace(/^v/i, '');
  const asset = (rel.assets || []).find((a) => /\.exe$/i.test(a.name));
  return {
    ok: true,
    current,
    latest,
    newer: isNewer(latest, current),
    name: rel.name || `v${latest}`,
    notes: String(rel.body || '').slice(0, 4000),
    page: rel.html_url,
    asset: asset ? { name: asset.name, url: asset.browser_download_url, size: asset.size } : null,
    canInstall: !!(asset && portableExe() && process.platform === 'win32'),
  };
}

// Lädt die neue exe herunter, ersetzt die alte nach dem Beenden und startet neu.
async function install(info, onProgress) {
  const exe = portableExe();
  if (!exe || !info?.asset?.url) throw new Error('Automatisches Aktualisieren geht nur mit der portablen exe');
  const dir = path.dirname(exe);
  // Steht die Version im Dateinamen, bekommt die neue exe einen passenden Namen
  const versioned = /voxelforge[ ._-]*\d+\.\d+\.\d+\.exe$/i.test(path.basename(exe));
  const target = versioned ? path.join(dir, `VoxelForge-${info.latest}.exe`) : exe;
  const tmp = path.join(dir, `VoxelForge-update-${info.latest}.download`);

  const res = await fetch(info.asset.url, { headers: { 'User-Agent': UA['User-Agent'] }, redirect: 'follow' });
  if (!res.ok) throw new Error(`Download fehlgeschlagen (HTTP ${res.status})`);
  const total = +res.headers.get('content-length') || info.asset.size || 0;
  const out = fs.createWriteStream(tmp);
  const rd = res.body.getReader();
  let got = 0;
  try {
    for (;;) {
      const { done, value } = await rd.read();
      if (done) break;
      got += value.length;
      if (!out.write(Buffer.from(value))) await new Promise((r) => out.once('drain', r));
      onProgress?.(total ? got / total : 0, got, total);
    }
  } finally {
    await new Promise((r) => out.end(r));
  }
  if (info.asset.size && got !== info.asset.size) { fs.rmSync(tmp, { force: true }); throw new Error('Download unvollständig'); }

  // Kleines Skript: wartet, bis die alte exe frei ist, tauscht sie aus und startet die neue
  const cmd = path.join(os.tmpdir(), `voxelforge-update-${Date.now()}.cmd`);
  const q = (p) => `"${p}"`;
  // Erst die alte exe löschen (klappt erst, wenn sie beendet ist), dann die neue an ihren Platz
  const lines = [
    '@echo off',
    'setlocal',
    'set n=0',
    ':wait',
    'timeout /t 1 /nobreak >nul',
    `del /f /q ${q(exe)} >nul 2>&1`,
    `if exist ${q(exe)} (`,
    '  set /a n+=1',
    '  if %n% lss 120 goto wait',
    '  exit /b 1',
    ')',
    `move /y ${q(tmp)} ${q(target)} >nul`,
    `start "" ${q(target)}`,
    '(goto) 2>nul & del "%~f0"',
  ];
  fs.writeFileSync(cmd, lines.join('\r\n'), 'utf8');
  spawn('cmd.exe', ['/c', cmd], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
  setTimeout(() => app.quit(), 300);
  return { ok: true, target };
}

module.exports = { check, install, isNewer };
