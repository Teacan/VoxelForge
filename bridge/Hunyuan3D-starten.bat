@echo off
rem Startet ComfyUI (comfyui-rocm) und die VoxelForge-Bruecke fuer Bild -> 3D mit Hunyuan3D 2.
rem In VoxelForge dann: Datei -> "Bild -> 3D-Modell" -> Adresse http://127.0.0.1:8642
cd /d "%~dp0..\comfyui-rocm"
if not exist python_env\python.exe (
  echo ComfyUI ist noch nicht installiert. Bitte zuerst install.bat im Ordner comfyui-rocm ausfuehren.
  pause
  exit /b 1
)
if not exist comfyui-user.bat copy comfyui-rocm.bat comfyui-user.bat >nul
rem Nur die RX 6950 XT nutzen (Grafikkarte 1), nicht die Prozessor-Grafik (0)
set HIP_VISIBLE_DEVICES=1
start "ComfyUI" cmd /k comfyui-user.bat
cd /d "%~dp0"
echo Warte auf ComfyUI ...
"%~dp0..\comfyui-rocm\python_env\python.exe" voxelforge_bridge.py --comfyui http://127.0.0.1:8188
pause
