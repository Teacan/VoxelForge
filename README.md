# VoxelForge

3D-Voxel-Editor mit Textur-Malerei, Drehteller-Vorschau, Aseprite-Anbindung und 14+ Exportformaten.
Gebaut mit **Electron + Three.js** (JavaScript/WebGL): läuft als Desktop-App unter Windows/macOS/Linux und zur Not auch im Browser.

## Starten

```
npm install
npm start
```

`npm install` kopiert three.js und transformers.js automatisch nach `src/vendor` (`npm run vendor`), deshalb liegt dieser Ordner nicht im Repo.

Oder unter Windows einfach `VoxelForge-starten.bat` doppelklicken.

Browser-Modus (ohne automatisches Starten von Aseprite): `npm run web` → http://localhost:5173/src/index.html

Als einzelne `.exe` bauen: `npm run dist`

**Fertige Windows-exe:** unter [Releases](https://github.com/Teacan/VoxelForge/releases/latest) herunterladen und starten, keine Installation nötig.

## Updates
Die exe prüft beim Start, ob es auf GitHub ein neueres Release gibt (auch über *Hilfe → Nach Updates suchen…*). Ist eins da, bietet sie an, es herunterzuladen: VoxelForge schließt sich dann, tauscht die exe aus und startet neu. Mit „Diese Version überspringen“ fragt sie bis zum nächsten Release nicht mehr.

Neues Release veröffentlichen: Version in `package.json` erhöhen, `npm run dist`, dann
`gh release create vX.Y.Z "dist/VoxelForge-X.Y.Z.exe" --title "VoxelForge X.Y.Z" --notes "…"`.

## Tabs

| Tab | Inhalt |
|---|---|
| **Modellieren** | Zeichnen, Radieren, Bemalen (Pinselgröße 1–16), Füllen, Pipette, Box, Linie, Kugel, Extrudieren · Auswählen, Kopieren, Einfügen · Schnittansicht · Symmetrie X/Y/Z · Generatoren (Würfel, Kugel, Zylinder, Kegel, Pyramide, Torus, Landschaft, Baum) · Spiegeln/Drehen/Verschieben/Aushöhlen/×2/÷2 · Materialien mit Rauheit, Metall, Leuchten, Transparenz |
| **Texturen** | Pixel-Editor (Stift, Radierer, Füllen, Pipette, Linie, Rechteck, Schattieren, Dither, Pinselgröße, Spiegel-Malen, Kachel-Vorschau) · getrennte Texturen für Oben/Seiten/Unten · 10 Muster-Vorlagen · 3D-Würfel, auf den man direkt malen kann · **Aseprite Live-Sync** |
| **Vorschau** | Drehteller mit Geschwindigkeit, Richtung, Blickhöhe, Perspektive/Isometrisch, 6 Licht-Stimmungen, Podest, Schatten · Screenshot bis 4096 px, Sprite-Sheet aus N Winkeln, animiertes GIF, WebM-Video |
| **Export** | GLB, glTF, OBJ+MTL+PNG, USDZ, PLY, STL, MagicaVoxel .vox, Minecraft .schem, .mcfunction, JSON, CSV, GLB mit Skelett und Animation, Textur-Atlas, Sprite-Stack, Einzeltexturen · Skalierung, Zentrieren, Z-oben, AO backen |

Importe: VoxelForge-Projekt (`.vxf`), MagicaVoxel (`.vox`), Pixel-Art-Bild → Voxel, Aseprite-Datei → Voxel.

## Aseprite

* **In Aseprite bearbeiten (Live):** Die aktuelle Textur wird als PNG geöffnet; jedes Speichern in Aseprite (Strg+S) aktualisiert das Modell sofort.
* **.aseprite / .ase importieren:** wird über die Aseprite-Kommandozeile in PNG umgewandelt.
* Aseprite wird in den üblichen Ordnern gesucht (auch Steam). Sonst: *Datei → Einstellungen → Aseprite-Programm wählen*.

## Bedienung (Kurzfassung)

Rechte Maus = drehen · Mittlere Maus = verschieben · Rad = zoomen · `F` einpassen · Num `1/3/7` Ansichten · `Strg+Klick` Pipette · `Shift` beim Zeichnen = löschen · `1–9` Material · `Tab` nächster Tab · `?` Hilfe.

## Speichern
`Strg+S` speichert in dieselbe Datei, `Strg+Umschalt+S` fragt nach Ort und Name. Unten links steht, ob es ungespeicherte Änderungen gibt. *Datei → Zuletzt geöffnet…* zeigt die letzten 10 Projekte (nur Desktop-App).

Das Projekt wird außerdem automatisch zwischengespeichert und beim nächsten Start wiederhergestellt. *Datei → Frühere Stände…* holt eine ältere Fassung zurück: VoxelForge legt sie alle 10 Minuten an, wenn sich etwas geändert hat, und bevor ein ungespeichertes Projekt durch ein neues oder anderes ersetzt wird. Es bleiben die letzten 12, nur auf diesem Gerät.

## Auswählen (Werkzeug V)
Rahmen aufziehen oder klicken, `Umschalt` nimmt dazu, `Alt` nimmt weg. Ein Klick wählt je nach Modus einen Voxel (Rahmen), verbundene Voxel mit demselben Material (Fläche), alles Zusammenhängende (Teil) oder alle Voxel eines Materials (Material). Der Rahmen geht durch das Modell hindurch, mit „nur Sichtbares“ bleibt Verdecktes unberührt.

- **Verschieben:** an der Auswahl oder an den farbigen Pfeilen ziehen, oder mit den Pfeiltasten und `Bild↑`/`Bild↓` (mit `Umschalt` in 8er-Schritten). Was dabei überdeckt wird, kommt zurück, solange die Auswahl weiterwandert.
- **Kopieren, Ausschneiden, Einfügen, Duplizieren:** `Strg+C`, `Strg+X`, `Strg+V`, `Strg+D`, auch in ein anderes Projekt. Fehlende Materialien werden dort angelegt.
- **Drehen, Spiegeln, Färben, Löschen** (`Entf`) im Panel rechts. `Strg+A` wählt alles, `Esc` hebt die Auswahl auf.

Pixel-Bemalung wandert mit, auch beim Verschieben, Drehen und Spiegeln des ganzen Modells.

## Pinselgröße und Schnittansicht
Beim Zeichnen, Radieren und Umfärben ändern `+` und `-` die Pinselgröße (1–16), als Würfel, Kugel oder einlagige Platte.

Oben links in der Ansicht bei „Schnitt“ eine Achse wählen, um das Modell aufzuschneiden und innen zu arbeiten. Der Regler oder `Bild↑`/`Bild↓` bewegt den Schnitt, `⇄` zeigt die andere Seite. „1 Ebene“ zeigt nur eine Schicht, auf der man auch frei zeichnen kann. Ausgeblendete Voxel werden beim Zeichnen nicht verändert, Vorschau und Export zeigen immer das ganze Modell.

## Farben
**Palette laden** (Ordner-Symbol bei den Materialien) liest `.gpl`, `.pal`, `.hex`, Paint.NET-`.txt` und kleine Farbbilder. **Material ersetzen** tauscht ein Material überall gegen ein anderes, auf Wunsch in allen Frames.

## Direkt aufs Modell malen (Werkzeug M)
Umschalter oben im Malen-Panel: **Ganze Voxel** (Standard) färbt komplette Blöcke, die Farbe wird dabei automatisch zu einem Material; Pinselgröße = Anzahl Voxel. **Pixel** malt Details auf die Flächen. Im Pixel-Modus: jede Voxel-Fläche hat eigene Pixel (4–64 px pro Fläche). Pinsel, Radierer (stellt die Materialfarbe wieder her), „Fläche füllen“ und Pipette. Shift = radieren, Alt/Strg = Farbe aufnehmen. Symmetrie X/Y/Z gilt auch beim Malen, Strg+Z macht Striche rückgängig. Die Bemalung wird im Projekt gespeichert und in GLB/glTF, OBJ und USDZ mitexportiert. Voxel-Formate (VOX, Schematic, PLY …) nutzen weiterhin die Materialfarben.

## Referenzbilder
Unter „Referenzbilder“ PNG/JPG laden oder einfach in die 3D-Ansicht ziehen. Platzierung: Bildschirm-Hintergrund oder als Ebene vorne/hinten/links/rechts/Boden, mit Deckkraft, Größe, Versatz, Abstand und „Vor dem Modell anzeigen“. Referenzbilder werden im Projekt gespeichert, aber nicht exportiert.

## Modelle importieren (Datei → Voxel-/3D-Modell importieren, Strg+I, oder per Drag & Drop in die Ansicht)
| Art | Formate |
|---|---|
| Voxel-Editoren | MagicaVoxel `.vox` (mehrere Objekte, Szene), Qubicle `.qb` / `.qbt`, Goxel `.gox`, Voxlap `.kv6`, Build Engine `.kvx`, `.binvox` |
| Minecraft | Sponge `.schem` (v1–v3), MCEdit `.schematic`, Litematica `.litematic`, Strukturblock `.nbt` |
| Blockbench | `.bbmodel` (1 Pixel = 1 Voxel, Texturfarben werden übernommen) |
| 3D-Modelle → Voxel | `.glb` / `.gltf`, `.obj`, `.fbx`, `.stl`, `.ply`, `.3mf`, `.dae` (Auflösung wählbar, Innenraum füllen) |
| Listen | `.json`, `.csv` |

Im Import-Dialog wählst du: Modell ersetzen oder hinzufügen, und ob die Farben als Materialien übernommen, auf vorhandene Materialien abgebildet oder ganz neutral (nur Form, selbst bemalen) importiert werden.
Größere Modelle als 256 werden automatisch verkleinert. Selbsttest aller Leser: `tests/import-test.js`.

## Vorlage: Mensch in T-Pose
**Neues Projekt → Mensch (T-Pose)** startet mit einer anatomischen Grundfigur für eigene Charaktere. Wählbar sind Körperbau (männlich, neutral, weiblich) und Höhe (32, 64, 96 oder 128 Voxel), der Arbeitsbereich passt sich an. Die Figur ist exakt symmetrisch, blickt nach vorne und besteht aus einem Material „Haut“. Ab 96 Voxeln hat sie einzelne Finger. Das Rig-Werkzeug erkennt sie direkt, samt Ellbogen, Knien und Fingern.

## Rigging und Posen (Werkzeug K, ohne KI)
**Skelett erstellen** erkennt Figuren und Vierbeiner und setzt alle Gelenke: Hals, Schultern, Ellbogen, Handgelenke, Finger, Hüfte, Knie, Füße und Zehen, bei Tieren Beine mit Pfoten und Schwanzglieder. Einzelne Finger gibt es, wenn sie auch im Modell getrennt sind. Drei Modi:

- **Posieren:** Körperteil anfassen und ziehen oder an den farbigen Ringen drehen (Umschalt = 15°-Schritte), dazu Regler mit genauen Werten. „Faust“ beugt alle Finger einer Hand. „Linke und rechte Seite gleich bewegen“ spiegelt jede Drehung. Vorlagen: Stehen, Sitzen, Hocke, Deckung, Laufen und Winken, bei Tieren Laufen und Schwanzwedeln.
- **Gelenke:** Gelenk verschieben, löschen oder per Klick auf die Figur ein neues einfügen. So lässt sich auch ein Skelett ganz von Hand bauen, auf Wunsch beide Seiten gleichzeitig.
- **Zuweisen:** mit dem Pinsel festlegen, welche Voxel zu welchem Knochen gehören (auch durch das Modell hindurch oder das ganze verbundene Teil).

Animieren: Pose einstellen, neuen Frame anlegen, nächste Pose einstellen, **Zwischenframes berechnen**. „Gelenke beim Beugen auffüllen“ schließt Lücken an Knien und Ellbogen. Strg+Z und Strg+Y gelten im Rig-Werkzeug für Skelett und Posen.

**Export → GLB mit Skelett und Animation** (oder „GLB mit Skelett“ im Rig-Panel) schreibt Knochen, Gewichte und die Zeitleiste als Animation, für Godot, Unity, Unreal und Blender. Menschliche Figuren bekommen übliche Humanoid-Namen (`Hips`, `LeftUpperArm`, `LeftIndexProximal` …).

Die **KI-Animation** im selben Panel ist ein optionaler Zusatz: „lass ihn eine Kniebeuge machen“ erzeugt Keyframes, die sich normal weiterbearbeiten lassen.

## Textur aus dem Modell generieren
Im Textur-Editor unter „Ganzes Modell“ (oder rechts „✨ Textur aus Modell generieren…“): berechnet für alle sichtbaren Flächen eine Grundtextur aus der Materialfarbe mit Schatten in Ecken und Kehlen (AO), hellen Kanten oder dunkler Umrisslinie, Rauschen, Block-Unterschieden und optional eingebackenem Licht. Vorlagen: Weich, Pixel, Verwittert, Eingebacken. Das Ergebnis ist normale Bemalung – weitermalen in der Map oder am Modell, Export mit Textur (GLB/OBJ), Rückgängig mit Strg+Z. „Malvorlage (PNG)“ speichert die Map mit Blockraster und Umrissen der Teile zum Malen in Aseprite oder Photoshop.

## Maus
Ein Klick setzt oder entfernt genau einen Block, ein Strich mit dem Radierer trägt nur die sichtbare Schicht ab. Unter Datei → Einstellungen → Maus: Kamera-Tempo, Zoom-Tempo und „Schutz vor Versehen“ (ignoriert zu schnelle Doppelklicks auf dieselbe Stelle und Zittern beim Klicken).

## Spiegeln (Symmetrie)
Oben links in der Ansicht bei „Spiegeln“ die Achsen X/Y/Z einschalten (oder Alt+X / Alt+Y / Alt+Z, oder rechts im Panel): Zeichnen, Radieren, Malen und Formen werden exakt gespiegelt. Schon vor dem Klick zeigt eine Vorschau, wo die Gegenstücke landen. Farbige Spiegelebenen zeigen, wo gespiegelt wird (abschaltbar). „Auf Modell“ legt die Ebenen durch die Mitte des Modells, „Mitte“ zurück in die Mitte des Arbeitsbereichs. Mit „Auch die KI baut gespiegelt“ gilt die Symmetrie auch für den KI-Assistenten. Die Einstellung bleibt gespeichert, bei einem neuen oder anderen Projekt liegen die Ebenen wieder in der Mitte des Arbeitsbereichs.

Die Mitte der Arbeitsfläche ist gelb markiert, der Punkt ist auch durch das Modell hindurch zu sehen (abschaltbar unter „Ansicht → Mittelpunkt markieren“ im rechten Panel).

## KI-Bau-Assistent (lokal)
Qualität im Kopf des Assistenten: **Schnell** (ein Durchgang), **Gründlich** (feine Details, danach prüft die KI ihr Ergebnis anhand von Ansichten von vorne/rechts/oben und bessert nach) und **Maximal** (zwei Kontrollrunden, mit einem Bildmodell wie `gemma3:12b` auch per Bild der 3D-Ansicht). Angehängte Bilder werden zuerst genau analysiert (Teile, Proportionen, Farben). Fertige Bausteine: Häuser, Figuren und Gegenstände (Schwert, Dolch, Axt, Hammer, Streitkolben, Speer, Stab, Bogen, Schild, Truhe, Fass, Kiste, Tisch, Stuhl, Bett, Fackel, Regal). „✨ Verfeinern“ startet eine weitere Kontrollrunde.


Unten in der 3D-Ansicht: **KI**-Knopf oder **Strg+K**. Beschreibe auf Deutsch, was gebaut oder geändert werden soll („Baue einen Turm mit Zinnen“, „Mach das Modell hohl“). Die KI sieht Arbeitsbereich, Materialien und eine grobe Höhenkarte und antwortet mit Bau-Aktionen (Quader, Kugel, Zylinder, Linien, Generatoren, Spiegeln …). Jede Antwort ist **ein** Rückgängig-Schritt. Es wird nie Code aus der Antwort ausgeführt.

Einrichtung mit **Ollama**:
1. Ollama installieren (ollama.com) und starten.
2. Ein Modell laden, z. B. `ollama pull qwen2.5:14b` (passt in 16 GB Grafikspeicher, läuft auf AMD über ROCm/Vulkan). Für kleinere Karten `qwen2.5:7b`.
3. Im Assistenten ⚙ → „Verbinden“ → Modell wählen → Speichern.

**LM Studio** (oder llama.cpp-Server, Jan …): lokalen Server starten, in ⚙ „OpenAI-kompatibel“ wählen, Adresse `http://localhost:1234`.

In der Desktop-App laufen die Anfragen über den Hauptprozess. Im Browser-Modus muss der Server Anfragen von der Seite erlauben (Ollama: Umgebungsvariable `OLLAMA_ORIGINS`).

Selbsttest (läuft unsichtbar und beendet sich selbst): `VF_SMOKE=1 VF_SMOKE_AI=http://localhost:11434 npm start`

## Bild → Voxel

**Datei → Bild → Voxel** oder **Strg+B**. Zwei Wege:

- **Ansichten (Umriss):** Vorder-, Seiten- und/oder Draufsicht laden, z. B. Pixel-Art-Sprites. Aus den Umrissen wird der Körper herausgeschnitten, die Farben kommen aus der jeweiligen Ansicht. Mit nur einem Bild wird es gerade herausgezogen (Tiefe einstellbar). Bei Pixel-Art ist 1 Pixel = 1 Voxel voreingestellt.
- **Ein Bild + Tiefe (KI):** Ein Foto, Render oder eine Zeichnung. *Depth Anything V2 Small* (Apache-2.0) schätzt die Entfernung jedes Punkts. „Rundum“ baut ein volles Objekt, „Relief“ eine Vorderseite mit flacher Rückwand. Läuft im Programm selbst über **WebGPU**, also auch auf AMD-Karten unter Windows. Beim ersten Mal wird das Modell einmalig von huggingface.co geladen (50–100 MB), danach läuft es offline aus dem Cache.

Hintergrund entfernen: automatisch (Transparenz oder Farbe der Ecken), **KI (Tiefe)** (alles, was deutlich näher ist als der Rest) oder keiner.

Nach einem Update der Pakete: `npm run vendor` kopiert transformers.js und die ONNX-Runtime nach `src/vendor`.

## Bilder im KI-Assistenten

Im Chat über den Bild-Knopf, mit **Strg+V** oder per Hineinziehen ein Bild anhängen: „bau das nach“. Dafür braucht es ein Modell mit Bildverständnis, z. B. `ollama pull gemma3:12b` oder `qwen2.5vl:7b`. Das Bild wird verkleinert (max. 768 px) und nur an den lokalen KI-Server geschickt.

## Bild → 3D-Modell über die Linux-Brücke

Für große Bild-zu-3D-Modelle (Pixal3D, Hunyuan3D, TRELLIS …), die unter Windows mit AMD nicht laufen.

**In VoxelForge:** Datei → „Bild → 3D-Modell (Linux-Brücke / GLB)…“
- *Über Brücken-Server*: Adresse eintragen (z. B. `http://192.168.0.20:8642`), Bild laden, Erzeugen. Das fertige GLB wird automatisch voxelisiert.
- *GLB-Datei*: Übergangsweise ein woanders erzeugtes GLB laden – gleicher Weg.

**Auf dem Linux-Rechner** (nur Python 3, keine Pakete nötig):

```bash
# Test ohne KI – liefert ein Demo-Haus
python3 bridge/voxelforge_bridge.py --demo

# Echtes Modell: {input} = Bild, {output} = GLB, das das Programm schreiben soll
python3 bridge/voxelforge_bridge.py --host 0.0.0.0 --name "Pixal3D" \
  --workdir ~/Pixal3D \
  --command "python3 inference.py --image {input} --output {output}"
```

Den genauen Befehl findest du in der Anleitung des jeweiligen Modells. Schreibt das Programm sein GLB woanders hin als `{output}`, nimmt die Brücke automatisch das neueste GLB aus dem Auftragsordner (`{dir}`). `--host 0.0.0.0` macht den Server im Heimnetz erreichbar – nur in vertrauenswürdigen Netzen nutzen.

### Hunyuan3D 2 unter Windows (AMD) über ComfyUI

1. Im Ordner `comfyui-rocm` einmal `install.bat` ausführen (lädt Python, ROCm-PyTorch und Zusatzpakete, mehrere GB, kein HIP SDK nötig).
2. Das Modell `hunyuan3d-dit-v2_fp16.safetensors` liegt in `comfyui-rocm\models\checkpoints`.
3. `bridge\Hunyuan3D-starten.bat` starten – öffnet ComfyUI und die Brücke.
4. In VoxelForge: Datei → „Bild → 3D-Modell …“ → Adresse `http://127.0.0.1:8642`.

Erzeugt nur die Form (keine Textur) – passt zu neutralen Voxeln. Der erste Durchlauf dauert länger. Mit `--octree 128` geht es schneller, mit `--steps`/`--cfg` lässt sich die Qualität einstellen.
