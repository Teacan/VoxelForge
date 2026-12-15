# Bild → 3D → Voxel: Anleitung für Klausi (Claude)

Diese Datei erklärt einem anderen Claude, wie die Bild-zu-3D-Anbindung von VoxelForge funktioniert und wie man sie auf einem neuen Rechner einrichtet, für **AMD** und **NVIDIA**. Antworte dem Nutzer auf Deutsch.

---

## 1. Überblick

```
VoxelForge (Electron/Browser)
   │  Datei → „Bild → 3D-Modell …“  (src/ui/bridge-dialog.js)
   │  HTTP, Port 8642
   ▼
voxelforge_bridge.py   (dieser Ordner, nur Python-Standardbibliothek)
   │  einer von drei Modi:
   ├─ --comfyui URL  → ComfyUI-API (Hunyuan3D 2, optional Hintergrund freistellen)
   ├─ --command "…"  → beliebiges Programm, das aus {input}-Bild ein {output}.glb macht
   └─ --demo         → liefert ein eingebautes Test-Haus (ohne KI, zum Testen)
   ▼
GLB-Datei → VoxelForge voxelisiert sie (voxelizeMesh) → app.applyImport
```

Die Brücke kapselt die KI. VoxelForge kennt nur die Brücke und weiß nicht, ob dahinter ComfyUI, ein Linux-Rechner oder etwas anderes steckt.

---

## 2. Protokoll der Brücke

| Anfrage | Antwort |
|---|---|
| `GET /health` | `{name, model, busy, demo, removeBackground}` |
| `POST /generate` mit `{image: base64-PNG, name, removeBackground: bool}` | `{job}` |
| `GET /job/<id>` | `{state: queued/running/done/error, message, log, seconds, queue}` |
| `GET /job/<id>/result` | GLB-Datei (binär) |

Weitere Eigenschaften:
- Es gibt CORS-Header und eine Warteschlange mit einem einzigen Arbeiter.
- Uploads sind auf höchstens 25 MB begrenzt.
- In Electron laufen die Anfragen über IPC `ai-request` (`electron/main.js`). Mit `binary: true` kommt die Antwort als base64 zurück.

**Bildvorbereitung im Dialog:** VoxelForge legt das Bild mittig auf ein **weißes 1024×1024-Quadrat mit 8 % Rand**. Ohne das schneidet Hunyuan3D nicht-quadratische Bilder ab. Die Brücke nutzt außerdem `crop: "none"`.

---

## 3. Der ComfyUI-Ablauf (`--comfyui`)

Die Brücke macht drei Schritte:
1. Sie lädt das Bild per `POST /upload/image` hoch.
2. Sie schickt mit `POST /prompt` diesen API-Workflow:
   ```
   LoadImage → [RMBG (optional, Hintergrund → weiß)] → CLIPVisionEncode(crop none)
   ImageOnlyCheckpointLoader(hunyuan3d-dit-v2_fp16.safetensors) → ModelSamplingAuraFlow(shift 1)
   Hunyuan3Dv2Conditioning → KSampler(20 Schritte, cfg 5.5, euler, normal) ← EmptyLatentHunyuan3Dv2(3072)
   VAEDecodeHunyuan3D(octree 256) → VoxelToMesh(surface net, 0.6) → SaveGLB(voxelforge/vf)
   ```
3. Sie fragt `/history/<prompt_id>` ab und holt das GLB über `/view?filename=…&subfolder=…&type=output`.

Was du wissen solltest:
- **Benötigt:** ComfyUI in einer aktuellen Version (die Hunyuan3D-Knoten sind fest eingebaut) und das Modell
  `https://huggingface.co/Comfy-Org/hunyuan3D_2.0_repackaged/resolve/main/split_files/hunyuan3d-dit-v2_fp16.safetensors` (4,6 GB) in `models/checkpoints`.
- **Hintergrund freistellen:** Dafür braucht es die Erweiterung `custom_nodes/ComfyUI-RMBG` (https://github.com/1038lab/ComfyUI-RMBG). Installiere **nicht** ihre volle `requirements.txt`: Die zieht schwere Pakete nach, und `onnxruntime-gpu` sowie `groundingdino` machen unter AMD Ärger. Es reichen:
  `pip install opencv-python huggingface-hub timm kornia einops transformers`
  Das Modell RMBG-2.0 lädt sich beim ersten Lauf selbst. Ladefehler bei den SAM-Knoten der Erweiterung sind harmlos.
- **Ergebnis:** Nur die Form, ohne Textur. Das passt, denn VoxelForge färbt neutral.
- **Optionen:** `--octree 128` ist schneller, `--steps`/`--cfg` steuern die Qualität, `--ckpt` wählt eine andere Modelldatei.
- **Dauer** mit einer RX 6950 XT: etwa 45 s Rechnen, beim ersten Lauf inklusive Laden 2–3 Minuten.

---

## 4. Einrichtung mit AMD (Windows), so auf diesem Rechner getestet

Hardware hier: RX 6950 XT (gfx1030, RDNA2) und zusätzlich die Grafik im Prozessor.

1. **ComfyUI für AMD:** https://github.com/patientx-cfz/comfyui-rocm (empfohlen statt ComfyUI-Zluda; der Zluda-Autor verweist selbst darauf). Es braucht **kein HIP SDK**, ROCm-PyTorch kommt per pip.
   - **Voraussetzungen:** Git, VC++-Runtime und Visual Studio (Build Tools) mit „Desktop-Entwicklung mit C++“.
   - **Installation:** In `E:\Clausi\comfyui-rocm` liegt ein Klon. Dort `install.bat` ausführen. Der Nutzer muss es selbst starten, weil der Installer viele fremde Pakete lädt.
2. **Falle Zeilenenden:** Nach `git clone` können die `.bat`-Dateien LF-Zeilenenden haben. Dann überspringt cmd stillschweigend Teile davon, zum Beispiel die Grundpakete aus `requirements.txt`. Lösung: Die .bat-Dateien nach CRLF umwandeln und notfalls `python_env\python.exe -m pip install -r requirements.txt` nachholen.
3. **Falle falsche GPU:** PyTorch nimmt sonst die Prozessor-Grafik als Gerät 0. Lösung: Vor dem Start `set HIP_VISIBLE_DEVICES=1` setzen (die Nummer mit `listgpus.bat` oder `torch.cuda.get_device_name(i)` prüfen). `--cuda-device` direkt in `comfyui-user.bat` hilft nicht, weil der Updater die Datei beim Start zurücksetzt.
4. **Start:** `bridge\Hunyuan3D-starten.bat`. Sie setzt `HIP_VISIBLE_DEVICES=1`, startet ComfyUI (`comfyui-user.bat`, Port 8188) und die Brücke mit `--comfyui http://127.0.0.1:8188`.
5. In VoxelForge die Adresse `http://127.0.0.1:8642` eintragen und auf „Prüfen“ klicken. Dann sollte „✓ Verbunden – Hunyuan3D 2 über ComfyUI“ erscheinen.

**WSL ist keine Option:** WSL-ROCm unterstützt keine RX-6000-Karten. Unter echtem Linux (Dual-Boot Ubuntu 24.04) laufen auch Modelle mit Textur.

---

## 5. Einrichtung mit NVIDIA (Windows oder Linux), nicht getestet

NVIDIA ist der einfachere Fall, denn alles ist auf CUDA ausgelegt.

**Weg A: ComfyUI (gleicher Ablauf wie bei AMD, empfohlen)**
1. ComfyUI Portable für NVIDIA herunterladen: https://github.com/comfyanonymous/ComfyUI/releases (`ComfyUI_windows_portable_nvidia.7z`). Entpacken und `run_nvidia_gpu.bat` starten (Port 8188).
2. Das Hunyuan3D-Modell nach `ComfyUI\models\checkpoints\` legen (Link siehe Abschnitt 3).
3. Optional ComfyUI-RMBG nach `ComfyUI\custom_nodes\` klonen und die Pakete aus Abschnitt 3 mit dem Python von ComfyUI installieren (`python_embeded\python.exe -m pip install …`). Unter NVIDIA kann man auch die volle requirements-Datei der Erweiterung nehmen.
4. Die Brücke starten (jedes Python ab 3.8 geht, sie braucht nur die Standardbibliothek):
   `python voxelforge_bridge.py --comfyui http://127.0.0.1:8188`
5. `Hunyuan3D-starten.bat` ist auf den AMD-Ordner zugeschnitten. Für NVIDIA am besten eine eigene .bat schreiben, die `run_nvidia_gpu.bat` startet, ohne `HIP_VISIBLE_DEVICES`.

**Weg B: eigenes Programm über `--command` (zum Beispiel mit Textur)**
Jedes Bild-zu-3D-Programm, das eine GLB-Datei schreibt, lässt sich so anbinden. Beispiele: das offizielle Hunyuan3D-2 mit Textur-Paint, TRELLIS, TripoSR oder Pixal3D.
```
python voxelforge_bridge.py --workdir /pfad/zum/modell --name "Hunyuan3D 2 mit Textur" \
  --command "python run.py --image {input} --output {output}"
```
- **Platzhalter:** `{input}` ist das hochgeladene PNG, `{output}` der Zielpfad der GLB-Datei, `{dir}` der Auftragsordner. Schreibt das Programm die GLB woandershin in `{dir}`, nimmt die Brücke die neueste .glb von dort.
- **Kein Shell-Aufruf:** Die Brücke ruft den Befehl ohne Shell auf (shlex). Pipes oder `&&` gehen also nicht, dafür ein kleines Skript schreiben.
- **Farben:** Bei Modellen mit Textur im VoxelForge-Dialog „Farben als Materialien“ wählen.

---

## 6. Zugriff von einem anderen Rechner

- Der KI-Rechner startet die Brücke mit `--host 0.0.0.0`. Nur in vertrauenswürdigen Netzen, denn es gibt keine Anmeldung.
- In VoxelForge trägt man dann `http://<IP-des-KI-Rechners>:8642` ein.
- ComfyUI selbst bleibt auf 127.0.0.1, denn nur die Brücke spricht mit ihm.

---

## 7. Fehlersuche

| Symptom | Ursache / Lösung |
|---|---|
| „Keine Verbindung“ bei „Prüfen“ | Die Brücke läuft nicht, oder ein anderes Programm belegt den Port. Unter Windows bricht die Brücke dann mit einer Meldung ab. |
| „✓ Verbunden“, aber `urlopen error 10061` | ComfyUI läuft nicht oder ist noch beim Start. |
| ComfyUI-Fehler „Node 'RMBG' not found“ | ComfyUI-RMBG fehlt oder ComfyUI wurde nach der Installation nicht neu gestartet. |
| Port 8188 belegt, neue Instanz ohne Wirkung | Eine alte ComfyUI-Instanz läuft noch. Prozess `python … main.py` beenden. |
| Modell zeigt nur Teile des Motivs | Das Bild wurde nicht quadratisch aufgefüllt (altes `bridge-dialog.js`). Oder das Freistellen hat Teile entfernt: dann ohne das Häkchen „Hintergrund entfernen“ testen. |
| ComfyUI sehr langsam, wenig VRAM | Falsche GPU. Im Log von ComfyUI steht „Device: …“. Siehe Abschnitt 4, Punkt 3. |
| Zum Testen ohne KI | `python voxelforge_bridge.py --demo` liefert ein Haus. |

---

## 8. Wichtige Dateien

- `bridge/voxelforge_bridge.py`: die Brücke (Server, Warteschlange und die Modi comfyui/command/demo).
- `bridge/Hunyuan3D-starten.bat`: Start für AMD.
- `src/ui/bridge-dialog.js`: der Dialog in VoxelForge. Er macht das Bild quadratisch, fragt den Auftragsstand ab und voxelisiert.
- `src/core/importers.js`: `readVoxelFile` (GLB) und `voxelizeMesh`.
- `electron/main.js`: IPC `ai-request` mit `binary`.
- `README.md`: Abschnitte „Bild → 3D-Modell über die Linux-Brücke“ und „Hunyuan3D 2 unter Windows (AMD) über ComfyUI“.
