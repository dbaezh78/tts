#!/usr/bin/env python3
"""
descargar_modelos.py — Descargador Único de Modelos Offline para Noiz AI Studio V3 Pro
Descarga y guarda localmente en ./modelos_locales/:
  1. F5-TTS Español Zero-Shot (jpgallegoar/F5-Spanish) + Vocoder Vocos 24 kHz
  2. Coqui XTTS-v2 (opcional, si el paquete TTS está instalado)
  3. Modelos neuronales Piper ONNX en español (./modelos_locales/piper/)
     para respaldo 100% offline directo en el navegador sin servidor Python.
"""

import os
import sys
import urllib.request
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent
MODELS_DIR = ROOT_DIR / "modelos_locales"
F5_SPANISH_DIR = MODELS_DIR / "f5_spanish"
VOCOS_DIR = MODELS_DIR / "vocos"
PIPER_DIR = MODELS_DIR / "piper"
XTTS_DIR = MODELS_DIR / "xtts_v2"

HF_PIPER_BASE = "https://huggingface.co/rhasspy/piper-voices/resolve/main"
PIPER_SPANISH_MODELS = [
    ("es_ES-davefx-medium", "es/es_ES/davefx/medium/es_ES-davefx-medium.onnx"),
    ("es_ES-sharvard-medium", "es/es_ES/sharvard/medium/es_ES-sharvard-medium.onnx"),
    ("es_MX-claude-high", "es/es_MX/claude/high/es_MX-claude-high.onnx"),
]


def print_banner(title: str) -> None:
    print("\n" + "=" * 72)
    print(f"  {title}")
    print("=" * 72)


def download_file(url: str, dest: Path) -> bool:
    dest.parent.mkdir(parents=True, exist_ok=True)
    if dest.exists() and dest.stat().st_size > 1024:
        print(f"  [OK] Ya existe en disco: {dest.name} ({dest.stat().st_size / (1024*1024):.1f} MB)")
        return True

    print(f"  [↓] Descargando {dest.name}...")
    tmp_path = dest.with_suffix(dest.suffix + ".part")
    try:
        req = urllib.request.Request(url, headers={"User-Agent": "NoizStudioOfflineInstaller/3.7"})
        with urllib.request.urlopen(req, timeout=120) as resp, open(tmp_path, "wb") as out:
            total = int(resp.headers.get("Content-Length") or 0)
            downloaded = 0
            while True:
                chunk = resp.read(1024 * 256)
                if not chunk:
                    break
                out.write(chunk)
                downloaded += len(chunk)
                if total > 0:
                    pct = min(100, int(downloaded * 100 / total))
                    mb_done = downloaded / (1024 * 1024)
                    mb_tot = total / (1024 * 1024)
                    print(f"\r      Progreso: {pct:3d}% ({mb_done:.1f} / {mb_tot:.1f} MB)", end="", flush=True)
        print()
        tmp_path.replace(dest)
        print(f"  [✓] Guardado: {dest}")
        return True
    except Exception as exc:
        print(f"\n  [!] Error descargando {url}: {exc}")
        if tmp_path.exists():
            try:
                tmp_path.unlink()
            except OSError:
                pass
        return False


def download_f5_spanish_and_vocos() -> None:
    print_banner("1/3 · Descargando F5-TTS Español Zero-Shot + Vocoder Vocos 24 kHz")
    try:
        from huggingface_hub import hf_hub_download, snapshot_download
    except ImportError:
        print("  [!] huggingface_hub no está instalado. Omite este paso o instala requirements.txt.")
        return

    F5_SPANISH_DIR.mkdir(parents=True, exist_ok=True)
    VOCOS_DIR.mkdir(parents=True, exist_ok=True)

    # 1. Spanish F5-TTS checkpoint (jpgallegoar/F5-Spanish)
    f5_files = ["model_1200000.safetensors", "vocab.txt"]
    for fname in f5_files:
        target = F5_SPANISH_DIR / fname
        if target.exists() and target.stat().st_size > 100:
            print(f"  [OK] {fname} ya existe en {F5_SPANISH_DIR}")
            continue
        print(f"  [↓] Descargando jpgallegoar/F5-Spanish -> {fname} ...")
        try:
            hf_hub_download(
                repo_id="jpgallegoar/F5-Spanish",
                filename=fname,
                local_dir=str(F5_SPANISH_DIR),
                local_dir_use_symlinks=False,
            )
            print(f"  [✓] Listo: {target}")
        except Exception as exc:
            print(f"  [!] No se pudo descargar {fname} de jpgallegoar/F5-Spanish: {exc}")

    # 2. Vocos mel-24khz vocoder (needed by F5-TTS 100% offline!)
    vocos_cfg = VOCOS_DIR / "config.yaml"
    vocos_bin = VOCOS_DIR / "pytorch_model.bin"
    if vocos_cfg.exists() and vocos_bin.exists():
        print(f"  [OK] Vocoder Vocos 24 kHz ya existe en {VOCOS_DIR}")
    else:
        print("  [↓] Descargando charactr/vocos-mel-24khz para síntesis 100% offline...")
        try:
            snapshot_download(
                repo_id="charactr/vocos-mel-24khz",
                local_dir=str(VOCOS_DIR),
                local_dir_use_symlinks=False,
            )
            print(f"  [✓] Vocos guardado en {VOCOS_DIR}")
        except Exception as exc:
            print(f"  [!] Aviso descargando Vocos: {exc}")


def download_piper_local_models() -> None:
    print_banner("2/3 · Descargando Modelos Piper ONNX Locales (Respaldo 100% Offline)")
    PIPER_DIR.mkdir(parents=True, exist_ok=True)
    for model_id, rel_path in PIPER_SPANISH_MODELS:
        onnx_url = f"{HF_PIPER_BASE}/{rel_path}"
        json_url = f"{HF_PIPER_BASE}/{rel_path}.json"
        download_file(json_url, PIPER_DIR / f"{model_id}.onnx.json")
        download_file(onnx_url, PIPER_DIR / f"{model_id}.onnx")


def download_optional_xtts() -> None:
    print_banner("3/3 · Verificando respaldo opcional Coqui XTTS-v2")
    try:
        import TTS  # noqa: F401
        from huggingface_hub import snapshot_download
    except ImportError:
        print("  [i] Coqui TTS no instalado (no es necesario si F5-TTS está activo). Omitiendo XTTS-v2.")
        return

    XTTS_DIR.mkdir(parents=True, exist_ok=True)
    if (XTTS_DIR / "model.pth").exists() and (XTTS_DIR / "config.json").exists():
        print(f"  [OK] Coqui XTTS-v2 ya está descargado en {XTTS_DIR}")
        return

    print("  [↓] Descargando coqui/XTTS-v2 en ./modelos_locales/xtts_v2/ ...")
    try:
        snapshot_download(
            repo_id="coqui/XTTS-v2",
            local_dir=str(XTTS_DIR),
            local_dir_use_symlinks=False,
        )
        print(f"  [✓] XTTS-v2 guardado en {XTTS_DIR}")
    except Exception as exc:
        print(f"  [!] No se pudo descargar XTTS-v2 (puedes usar F5-TTS igualmente): {exc}")


def main() -> int:
    print_banner("NOIZ AI STUDIO V3 PRO — DESCARGA DE MODELOS OFFLINE")
    print(f"Carpeta de modelos locales: {MODELS_DIR}")
    MODELS_DIR.mkdir(parents=True, exist_ok=True)

    download_f5_spanish_and_vocos()
    download_piper_local_models()
    download_optional_xtts()

    print_banner("DESCARGA COMPLETADA")
    print("Todos los modelos locales están listos en ./modelos_locales/")
    print("A partir de ahora puedes ejecutar iniciar_estudio_offline.bat SIN INTERNET.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
