#!/usr/bin/env python3
"""
VoxelForge-Brücke: kleiner HTTP-Server für den Linux-Rechner (oder Dual-Boot),
der ein Bild von VoxelForge annimmt, ein beliebiges Bild-zu-3D-Programm startet
(Pixal3D, Hunyuan3D, TRELLIS …) und das fertige GLB zurückgibt.

Nur Python-Standardbibliothek. Beispiele:

  # Test ohne KI (liefert ein einfaches Demo-Modell):
  python3 voxelforge_bridge.py --demo

  # Über ComfyUI (Windows mit AMD möglich, z. B. comfyui-rocm) mit Hunyuan3D 2:
  python voxelforge_bridge.py --comfyui http://127.0.0.1:8188

  # Mit echtem Modell: {input} = Bilddatei, {output} = GLB, das das Programm schreiben soll
  python3 voxelforge_bridge.py --host 0.0.0.0 \
      --command "python3 /pfad/zu/run.py --image {input} --output {output}" \
      --workdir /pfad/zum/modell

Schnittstelle (für VoxelForge):
  GET  /health            -> {"name","model","busy","demo"}
  POST /generate          JSON {"image": "<base64>", "name": "...", "options": {...}} -> {"job": id}
  GET  /job/<id>          -> {"state": queued|running|done|error, "message", "log", "seconds"}
  GET  /job/<id>/result   -> GLB-Bytes
"""
import argparse
import random
import urllib.parse
import urllib.request
import base64
import json
import os
import queue
import shlex
import struct
import subprocess
import sys
import tempfile
import threading
import time
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

MAX_UPLOAD = 25 * 1024 * 1024
JOBS = {}
WORK = queue.Queue()
ARGS = None


# ---------- Demo-Modell (Haus aus Quader + Dach) als GLB ----------
def demo_glb():
    # Quader 0..1 (x,z), 0..0.7 (y) und Satteldach bis y=1.1
    P, C, I = [], [], []

    def quad(a, b, c, d, col):
        n = len(P)
        P.extend([a, b, c, d])
        C.extend([col] * 4)
        I.extend([n, n + 1, n + 2, n, n + 2, n + 3])

    def tri(a, b, c, col):
        n = len(P)
        P.extend([a, b, c])
        C.extend([col] * 3)
        I.extend([n, n + 1, n + 2])

    w, r = (0.92, 0.9, 0.86, 1.0), (0.65, 0.2, 0.15, 1.0)
    h, t = 0.7, 1.1
    quad((0, 0, 1), (1, 0, 1), (1, h, 1), (0, h, 1), w)  # vorne
    quad((1, 0, 0), (0, 0, 0), (0, h, 0), (1, h, 0), w)  # hinten
    quad((0, 0, 0), (0, 0, 1), (0, h, 1), (0, h, 0), w)  # links
    quad((1, 0, 1), (1, 0, 0), (1, h, 0), (1, h, 1), w)  # rechts
    quad((0, 0, 0), (1, 0, 0), (1, 0, 1), (0, 0, 1), w)  # Boden
    tri((0, h, 1), (0, t, 0.5), (0, h, 0), w)  # Giebel links
    tri((1, h, 0), (1, t, 0.5), (1, h, 1), w)  # Giebel rechts
    quad((0, h, 1), (1, h, 1), (1, t, 0.5), (0, t, 0.5), r)  # Dach vorne
    quad((1, h, 0), (0, h, 0), (0, t, 0.5), (1, t, 0.5), r)  # Dach hinten

    pos = b"".join(struct.pack("<3f", *p) for p in P)
    col = b"".join(struct.pack("<4f", *c) for c in C)
    idx = b"".join(struct.pack("<I", i) for i in I)
    pad = lambda b: b + b"\0" * (-len(b) % 4)
    binbuf = pad(pos) + pad(col) + pad(idx)
    gltf = {
        "asset": {"version": "2.0", "generator": "voxelforge_bridge demo"},
        "scene": 0, "scenes": [{"nodes": [0]}], "nodes": [{"mesh": 0}],
        "meshes": [{"primitives": [{"attributes": {"POSITION": 0, "COLOR_0": 1}, "indices": 2, "material": 0}]}],
        "materials": [{"pbrMetallicRoughness": {"baseColorFactor": [1, 1, 1, 1]}, "doubleSided": True}],
        "buffers": [{"byteLength": len(binbuf)}],
        "bufferViews": [
            {"buffer": 0, "byteOffset": 0, "byteLength": len(pos)},
            {"buffer": 0, "byteOffset": len(pad(pos)), "byteLength": len(col)},
            {"buffer": 0, "byteOffset": len(pad(pos)) + len(pad(col)), "byteLength": len(idx)},
        ],
        "accessors": [
            {"bufferView": 0, "componentType": 5126, "count": len(P), "type": "VEC3",
             "min": [min(p[i] for p in P) for i in range(3)], "max": [max(p[i] for p in P) for i in range(3)]},
            {"bufferView": 1, "componentType": 5126, "count": len(C), "type": "VEC4"},
            {"bufferView": 2, "componentType": 5125, "count": len(I), "type": "SCALAR"},
        ],
    }
    js = json.dumps(gltf).encode()
    js += b" " * (-len(js) % 4)
    total = 12 + 8 + len(js) + 8 + len(binbuf)
    return (struct.pack("<4sII", b"glTF", 2, total) + struct.pack("<I4s", len(js), b"JSON") + js
            + struct.pack("<I4s", len(binbuf), b"BIN\0") + binbuf)


# ---------- ComfyUI: Hunyuan3D 2 (nur Form) über die ComfyUI-API ----------
def comfy_workflow(image_name, ckpt, steps, cfg, octree, rmbg=False):
    wf = {
        "1": {"class_type": "ImageOnlyCheckpointLoader", "inputs": {"ckpt_name": ckpt}},
        "2": {"class_type": "ModelSamplingAuraFlow", "inputs": {"model": ["1", 0], "shift": 1.0}},
        "3": {"class_type": "LoadImage", "inputs": {"image": image_name}},
        "4": {"class_type": "CLIPVisionEncode", "inputs": {"clip_vision": ["1", 1], "image": ["3", 0], "crop": "none"}},
        "5": {"class_type": "Hunyuan3Dv2Conditioning", "inputs": {"clip_vision_output": ["4", 0]}},
        "6": {"class_type": "EmptyLatentHunyuan3Dv2", "inputs": {"resolution": 3072, "batch_size": 1}},
        "7": {"class_type": "KSampler", "inputs": {"model": ["2", 0], "positive": ["5", 0], "negative": ["5", 1], "latent_image": ["6", 0],
                                                   "seed": random.randint(0, 2**48), "steps": steps, "cfg": cfg,
                                                   "sampler_name": "euler", "scheduler": "normal", "denoise": 1.0}},
        "8": {"class_type": "VAEDecodeHunyuan3D", "inputs": {"samples": ["7", 0], "vae": ["1", 2], "num_chunks": 8000, "octree_resolution": octree}},
        "9": {"class_type": "VoxelToMesh", "inputs": {"voxel": ["8", 0], "algorithm": "surface net", "threshold": 0.6}},
        "10": {"class_type": "SaveGLB", "inputs": {"mesh": ["9", 0], "filename_prefix": "voxelforge/vf"}},
    }
    if rmbg:
        # Hintergrund freistellen (ComfyUI-RMBG) und auf Weiß setzen, wie Hunyuan3D es erwartet
        wf["11"] = {"class_type": "RMBG", "inputs": {"image": ["3", 0], "model": "RMBG-2.0", "sensitivity": 1.0, "process_res": 1024,
                                                     "mask_blur": 0, "mask_offset": 0, "invert_output": False, "refine_foreground": False,
                                                     "background": "Color", "background_color": "#FFFFFF"}}
        wf["4"]["inputs"]["image"] = ["11", 0]
    return wf


def http_json(url, data=None, headers=None, timeout=60):
    req = urllib.request.Request(url, data=data, headers=headers or {})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read() or b"{}")


def comfy_upload(base, path):
    boundary = "----vf" + uuid.uuid4().hex
    with open(path, "rb") as f:
        img = f.read()
    name = "voxelforge_" + os.path.basename(os.path.dirname(path)) + os.path.splitext(path)[1]
    body = (f"--{boundary}\r\nContent-Disposition: form-data; name=\"image\"; filename=\"{name}\"\r\n"
            f"Content-Type: application/octet-stream\r\n\r\n").encode() + img + \
           f"\r\n--{boundary}\r\nContent-Disposition: form-data; name=\"overwrite\"\r\n\r\ntrue\r\n--{boundary}--\r\n".encode()
    r = http_json(f"{base}/upload/image", body, {"Content-Type": f"multipart/form-data; boundary={boundary}"})
    return (r.get("subfolder") + "/" if r.get("subfolder") else "") + r["name"]


def comfy_run(job):
    base = ARGS.comfyui.rstrip("/")
    job["message"] = "Bild an ComfyUI senden …"
    name = comfy_upload(base, job["input"])
    wf = comfy_workflow(name, ARGS.ckpt, ARGS.steps, ARGS.cfg, ARGS.octree, job.get("rmbg", False))
    r = http_json(f"{base}/prompt", json.dumps({"prompt": wf, "client_id": "voxelforge"}).encode(), {"Content-Type": "application/json"})
    if r.get("node_errors"):
        raise RuntimeError("ComfyUI lehnt den Ablauf ab: " + json.dumps(r["node_errors"])[:400])
    pid = r["prompt_id"]
    t0 = time.time()
    while True:
        time.sleep(1.5)
        if time.time() - t0 > ARGS.timeout:
            raise RuntimeError("Zeitüberschreitung")
        h = http_json(f"{base}/history/{pid}").get(pid)
        if not h:
            q = http_json(f"{base}/queue")
            ahead = len(q.get("queue_pending", []))
            job["message"] = f"ComfyUI rechnet … ({int(time.time() - t0)} s{', ' + str(ahead) + ' in Warteschlange' if ahead else ''})"
            continue
        st = h.get("status", {})
        if st.get("status_str") == "error":
            msgs = [m[1].get("exception_message", "") for m in st.get("messages", []) if m[0] == "execution_error"]
            raise RuntimeError("ComfyUI-Fehler: " + (" ".join(msgs) or "unbekannt")[:500])
        for out in h.get("outputs", {}).values():
            for items in out.values():
                for it in items if isinstance(items, list) else []:
                    if isinstance(it, dict) and str(it.get("filename", "")).lower().endswith(".glb"):
                        qs = urllib.parse.urlencode({"filename": it["filename"], "subfolder": it.get("subfolder", ""), "type": it.get("type", "output")})
                        with urllib.request.urlopen(f"{base}/view?{qs}", timeout=120) as resp, open(job["output"], "wb") as f:
                            f.write(resp.read())
                        return
        if st.get("completed"):
            raise RuntimeError("ComfyUI ist fertig, hat aber kein GLB gespeichert")


# ---------- Arbeiter: ein Auftrag nach dem anderen (die Grafikkarte schafft eh nur einen) ----------
def worker():
    while True:
        jid = WORK.get()
        job = JOBS.get(jid)
        if not job:
            continue
        job.update(state="running", started=time.time(), message="Modell rechnet …")
        try:
            if ARGS.comfyui:
                comfy_run(job)
            elif ARGS.demo:
                time.sleep(ARGS.demo_delay)
                with open(job["output"], "wb") as f:
                    f.write(demo_glb())
            else:
                cmd = [a.replace("{input}", job["input"]).replace("{output}", job["output"]).replace("{dir}", job["dir"])
                       for a in shlex.split(ARGS.command)]
                p = subprocess.Popen(cmd, cwd=ARGS.workdir or None, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                                     text=True, errors="replace")
                job["proc"] = p
                for line in p.stdout:
                    job["log"] = (job["log"] + line)[-4000:]
                    line = line.strip()
                    if line:
                        job["message"] = line[:200]
                code = p.wait(timeout=ARGS.timeout)
                if code != 0:
                    raise RuntimeError(f"Programm endete mit Code {code}")
            if not os.path.exists(job["output"]) or os.path.getsize(job["output"]) < 20:
                found = find_glb(job["dir"])
                if not found:
                    raise RuntimeError("Das Programm hat keine GLB-Datei geschrieben")
                job["output"] = found
            job.update(state="done", message="fertig")
        except Exception as e:  # noqa: BLE001
            job.update(state="error", message=str(e))
        finally:
            job["finished"] = time.time()
            job.pop("proc", None)


def find_glb(d):
    best = None
    for root, _, files in os.walk(d):
        for f in files:
            if f.lower().endswith(".glb"):
                p = os.path.join(root, f)
                if not best or os.path.getmtime(p) > os.path.getmtime(best):
                    best = p
    return best


class Handler(BaseHTTPRequestHandler):
    server_version = "VoxelForgeBridge/1.0"

    def log_message(self, fmt, *a):
        sys.stderr.write("[bridge] " + (fmt % a) + "\n")

    def cors(self):
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")

    def send_json(self, obj, code=200):
        b = json.dumps(obj).encode()
        self.send_response(code)
        self.cors()
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(b)))
        self.end_headers()
        self.wfile.write(b)

    def do_OPTIONS(self):
        self.send_response(204)
        self.cors()
        self.end_headers()

    def do_GET(self):
        parts = [p for p in self.path.split("?")[0].split("/") if p]
        if parts == ["health"]:
            busy = any(j["state"] in ("queued", "running") for j in JOBS.values())
            return self.send_json({"name": "VoxelForge-Brücke", "model": ARGS.name, "busy": busy, "demo": ARGS.demo, "removeBackground": bool(ARGS.comfyui)})
        if len(parts) >= 2 and parts[0] == "job" and parts[1] in JOBS:
            job = JOBS[parts[1]]
            if len(parts) == 2:
                end = job.get("finished") or time.time()
                return self.send_json({"state": job["state"], "message": job["message"], "log": job["log"][-1500:],
                                       "seconds": round(end - job.get("started", end), 1),
                                       "queue": sum(1 for j in JOBS.values() if j["state"] == "queued")})
            if parts[2:] == ["result"] and job["state"] == "done":
                with open(job["output"], "rb") as f:
                    data = f.read()
                self.send_response(200)
                self.cors()
                self.send_header("Content-Type", "model/gltf-binary")
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                return self.wfile.write(data)
        self.send_json({"error": "nicht gefunden"}, 404)

    def do_POST(self):
        if self.path.split("?")[0].rstrip("/") != "/generate":
            return self.send_json({"error": "nicht gefunden"}, 404)
        n = int(self.headers.get("Content-Length") or 0)
        if n <= 0 or n > MAX_UPLOAD:
            return self.send_json({"error": "Bild fehlt oder ist zu groß"}, 413)
        try:
            body = json.loads(self.rfile.read(n))
            img = base64.b64decode(body["image"].split(",")[-1])
        except Exception:  # noqa: BLE001
            return self.send_json({"error": "Ungültige Anfrage"}, 400)
        ext = ".png" if img[:4] == b"\x89PNG" else ".jpg"
        jid = uuid.uuid4().hex[:12]
        d = tempfile.mkdtemp(prefix=f"vf_{jid}_")
        inp, out = os.path.join(d, "input" + ext), os.path.join(d, "output.glb")
        with open(inp, "wb") as f:
            f.write(img)
        JOBS[jid] = {"state": "queued", "message": "wartet …", "log": "", "input": inp, "output": out, "dir": d,
                     "name": str(body.get("name", ""))[:80], "rmbg": bool(body.get("removeBackground", False))}
        WORK.put(jid)
        self.send_json({"job": jid})


def main():
    global ARGS
    ap = argparse.ArgumentParser(description="VoxelForge-Brücke für Bild-zu-3D-Modelle")
    ap.add_argument("--host", default="127.0.0.1", help="0.0.0.0 = im Heimnetz erreichbar")
    ap.add_argument("--port", type=int, default=8642)
    ap.add_argument("--command", help='Befehl mit {input} und {output}, z. B. "python3 run.py --image {input} --output {output}"')
    ap.add_argument("--workdir", help="Ordner, in dem der Befehl läuft (z. B. der Modell-Ordner)")
    ap.add_argument("--name", default="Bild-zu-3D", help="Anzeigename in VoxelForge")
    ap.add_argument("--timeout", type=int, default=1800, help="max. Sekunden pro Modell")
    ap.add_argument("--comfyui", help="ComfyUI-Adresse, z. B. http://127.0.0.1:8188 (nutzt Hunyuan3D 2)")
    ap.add_argument("--ckpt", default="hunyuan3d-dit-v2_fp16.safetensors", help="Modelldatei in ComfyUI/models/checkpoints")
    ap.add_argument("--steps", type=int, default=20)
    ap.add_argument("--cfg", type=float, default=5.5)
    ap.add_argument("--octree", type=int, default=256, help="Feinheit der Form (128 = schneller, 256 = genauer)")
    ap.add_argument("--demo", action="store_true", help="ohne KI testen: liefert immer ein Demo-Haus")
    ap.add_argument("--demo-delay", type=float, default=3.0)
    ARGS = ap.parse_args()
    if not (ARGS.demo or ARGS.command or ARGS.comfyui):
        ap.error("--comfyui, --command oder --demo angeben")
    if ARGS.comfyui:
        ARGS.name = "Hunyuan3D 2 über ComfyUI"
        try:
            http_json(ARGS.comfyui.rstrip("/") + "/system_stats", timeout=5)
        except Exception:  # noqa: BLE001
            print(f"Hinweis: ComfyUI unter {ARGS.comfyui} antwortet noch nicht – bitte starten.", flush=True)
    if ARGS.demo:
        ARGS.name = "Demo (ohne KI)"
    threading.Thread(target=worker, daemon=True).start()
    ThreadingHTTPServer.allow_reuse_address = os.name != "nt"  # Windows: belegten Port melden statt teilen
    try:
        srv = ThreadingHTTPServer((ARGS.host, ARGS.port), Handler)
    except OSError as e:
        sys.exit(f"Port {ARGS.port} ist belegt ({e}). Anderen Port wählen: --port 8643")
    print(f"VoxelForge-Brücke läuft auf http://{ARGS.host}:{ARGS.port}  ({ARGS.name})", flush=True)
    if ARGS.host == "0.0.0.0":
        print("Im Heimnetz erreichbar – in VoxelForge die IP dieses Rechners eintragen.", flush=True)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
