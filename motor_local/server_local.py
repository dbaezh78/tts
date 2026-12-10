#!/usr/bin/env python3
"""
server_local.py — Servidor API Local 100% Offline de Clonación Zero-Shot
Noiz AI Studio V3 Pro (dbaeztts) · FastAPI + Uvicorn en http://127.0.0.1:7860

Motores soportados en disco (./modelos_locales/):
  1. F5-TTS Español Zero-Shot (jpgallegoar/F5-Spanish + Vocos 24 kHz)
  2. Coqui XTTS-v2 (respaldo automático si está instalado en ./modelos_locales/xtts_v2)

Endpoints:
  - GET  /health                   -> Estado del motor, modelo cargado, GPU/CPU, voces en disco
  - POST /clone_synthesize         -> Recibe { ref_audio_base64, ref_text, target_text, speed } y devuelve WAV 24 kHz
  - POST /tts_clone                -> Alias compatible con el frontend
  - POST /save_voice_disk          -> Guarda perfil .json y audio .wav en ./voces_guardadas/
  - GET  /list_voices_disk         -> Lista todos los perfiles .json guardados en ./voces_guardadas/
  - GET  /voice_audio_disk/{id}    -> Sirve el archivo .wav de referencia guardado en disco
  - DELETE /delete_voice_disk/{id} -> Elimina un perfil y su audio de ./voces_guardadas/
"""

import base64
import io
import json
import os
import re
import shutil
import tempfile
import threading
import time
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import numpy as np
import soundfile as sf
from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse, Response
from pydantic import BaseModel, Field
from scipy import signal

# ============================================================================
# DIRECTORIOS LOCALES
# ============================================================================
ROOT_DIR = Path(__file__).resolve().parent.parent
MODELS_DIR = ROOT_DIR / "modelos_locales"
F5_SPANISH_DIR = MODELS_DIR / "f5_spanish"
VOCOS_DIR = MODELS_DIR / "vocos"
XTTS_DIR = MODELS_DIR / "xtts_v2"
PIPER_DIR = MODELS_DIR / "piper"
SAVED_VOICES_DIR = ROOT_DIR / "voces_guardadas"

SAVED_VOICES_DIR.mkdir(parents=True, exist_ok=True)
MODELS_DIR.mkdir(parents=True, exist_ok=True)

# Forzar modo 100% offline en HuggingFace/Transformers si ya tenemos pesos locales
if (F5_SPANISH_DIR / "model_1200000.safetensors").exists() and (VOCOS_DIR / "config.yaml").exists():
    os.environ.setdefault("HF_HUB_OFFLINE", "1")
    os.environ.setdefault("TRANSFORMERS_OFFLINE", "1")

# ============================================================================
# ESTADO DEL MOTOR NEURONAL LOCAL (LAZY-LOADED + THREAD-SAFE)
# ============================================================================
class LocalZeroShotEngineManager:
    def __init__(self) -> None:
        self.lock = threading.Lock()
        self.engine_type: str = "not_loaded"  # f5_tts | xtts_v2 | unavailable
        self.engine_label: str = "Sin cargar"
        self.device: str = "cpu"
        self.gpu_name: Optional[str] = None
        self.f5_model: Any = None
        self.xtts_model: Any = None
        self.load_error: Optional[str] = None
        self._detect_hardware()

    def _detect_hardware(self) -> None:
        try:
            import torch

            if torch.cuda.is_available():
                self.device = "cuda"
                self.gpu_name = torch.cuda.get_device_name(0)
            else:
                self.device = "cpu"
                # Optimizar hilos de CPU para inferencia rápida en Windows 11
                cpu_cnt = os.cpu_count() or 4
                torch.set_num_threads(max(2, min(cpu_cnt, 12)))
        except Exception:
            self.device = "cpu"

    def available_local_models(self) -> Dict[str, Any]:
        piper_files = []
        if PIPER_DIR.exists():
            piper_files = sorted([p.stem for p in PIPER_DIR.glob("*.onnx")])
        return {
            "f5_spanish_ready": (F5_SPANISH_DIR / "model_1200000.safetensors").exists(),
            "vocos_ready": (VOCOS_DIR / "config.yaml").exists(),
            "xtts_v2_ready": (XTTS_DIR / "model.pth").exists(),
            "piper_models": piper_files,
        }

    def ensure_loaded(self) -> str:
        with self.lock:
            if self.engine_type in ("f5_tts", "xtts_v2"):
                return self.engine_type

            self.load_error = None

            # 1. Intentar cargar F5-TTS Español Local desde ./modelos_locales/f5_spanish/
            ckpt_path = F5_SPANISH_DIR / "model_1200000.safetensors"
            vocab_path = F5_SPANISH_DIR / "vocab.txt"
            if ckpt_path.exists() and vocab_path.exists():
                try:
                    from f5_tts.api import F5TTS

                    kwargs: Dict[str, Any] = {
                        "model": "F5TTS_v1_Base",
                        "ckpt_file": str(ckpt_path),
                        "vocab_file": str(vocab_path),
                        "device": self.device,
                    }
                    if (VOCOS_DIR / "config.yaml").exists():
                        kwargs["vocoder_local_path"] = str(VOCOS_DIR)
                    try:
                        self.f5_model = F5TTS(**kwargs)
                    except TypeError:
                        # Compatibilidad con versiones anteriores de f5-tts
                        kwargs["model"] = "F5-TTS"
                        self.f5_model = F5TTS(**kwargs)

                    self.engine_type = "f5_tts"
                    self.engine_label = f"F5-TTS Español Local ({self.device.upper()})"
                    return self.engine_type
                except Exception as exc:
                    self.load_error = f"F5-TTS: {exc}"

            # 2. Alternativa: Coqui XTTS-v2 desde ./modelos_locales/xtts_v2/
            if (XTTS_DIR / "model.pth").exists() and (XTTS_DIR / "config.json").exists():
                try:
                    from TTS.tts.configs.xtts_config import XttsConfig
                    from TTS.tts.models.xtts import Xtts

                    cfg = XttsConfig()
                    cfg.load_json(str(XTTS_DIR / "config.json"))
                    model = Xtts.init_from_config(cfg)
                    model.load_checkpoint(cfg, checkpoint_dir=str(XTTS_DIR), eval=True)
                    if self.device == "cuda":
                        model.cuda()
                    self.xtts_model = (model, cfg)
                    self.engine_type = "xtts_v2"
                    self.engine_label = f"Coqui XTTS-v2 Local ({self.device.upper()})"
                    return self.engine_type
                except Exception as exc:
                    self.load_error = f"{self.load_error or ''} | XTTS-v2: {exc}".strip(" |")

            # 3. Fallback si f5-tts está instalado pero sin checkpoint español aún
            try:
                from f5_tts.api import F5TTS

                self.f5_model = F5TTS(device=self.device)
                self.engine_type = "f5_tts"
                self.engine_label = f"F5-TTS Local ({self.device.upper()})"
                return self.engine_type
            except Exception as exc:
                self.load_error = self.load_error or str(exc)

            self.engine_type = "unavailable"
            self.engine_label = "Modelos Zero-Shot no descargados aún (ejecuta instalar_todo_offline.bat)"
            return self.engine_type

    def synthesize_clone(
        self,
        ref_wav_path: str,
        ref_text: str,
        target_text: str,
        speed: float = 0.91,
        language: str = "es",
        pause_period_sec: float = 0.42,
        pause_paragraph_sec: float = 0.80,
    ) -> Tuple[np.ndarray, int, str]:
        eng = self.ensure_loaded()
        if eng == "unavailable":
            raise RuntimeError(
                f"Motor local Zero-Shot no cargado ({self.load_error}). "
                "Ejecuta instalar_todo_offline.bat para descargar F5-TTS Español en ./modelos_locales/."
            )

        clean_text = strip_v3_tags(target_text)
        segments = split_text_cleanly(clean_text, max_chars=230, period_pause=pause_period_sec, para_pause=pause_paragraph_sec)
        if not segments:
            raise ValueError("El texto a sintetizar está vacío.")

        wav_chunks: List[np.ndarray] = []
        out_sr = 24000

        with self.lock:
            for idx, (seg_text, pause_after) in enumerate(segments):
                if eng == "f5_tts" and self.f5_model is not None:
                    wav, sr, _ = self.f5_model.infer(
                        ref_file=ref_wav_path,
                        ref_text=ref_text or "",
                        gen_text=seg_text,
                        speed=float(max(0.5, min(1.8, speed))),
                        remove_silence=False,
                    )
                    out_sr = int(sr)
                    arr = np.asarray(wav, dtype=np.float32)
                    if arr.ndim > 1:
                        arr = arr.mean(axis=0 if arr.shape[0] <= 2 else 1)
                    wav_chunks.append(arr)

                elif eng == "xtts_v2" and self.xtts_model is not None:
                    model, cfg = self.xtts_model
                    gpt_cond_latent, speaker_embedding = model.get_conditioning_latents(audio_path=[ref_wav_path])
                    out = model.inference(
                        text=seg_text,
                        language=(language or "es")[:2],
                        gpt_cond_latent=gpt_cond_latent,
                        speaker_embedding=speaker_embedding,
                        speed=float(max(0.5, min(1.8, speed))),
                        temperature=0.65,
                    )
                    out_sr = 24000
                    wav_chunks.append(np.asarray(out["wav"], dtype=np.float32))

                if idx < len(segments) - 1 and pause_after > 0:
                    wav_chunks.append(np.zeros(int(out_sr * pause_after), dtype=np.float32))

        merged = np.concatenate(wav_chunks) if len(wav_chunks) > 1 else wav_chunks[0]
        # Peak normalize cleanly (-1 dB headroom, zero clipping)
        peak = float(np.max(np.abs(merged))) if merged.size > 0 else 0.0
        if peak > 0.01:
            merged = (merged / peak) * 0.90
        return merged.astype(np.float32), out_sr, self.engine_label


engine_mgr = LocalZeroShotEngineManager()


# ============================================================================
# UTILIDADES DE AUDIO & TEXTO (NORMALIZACIÓN 15s WAV MONO 24 kHz)
# ============================================================================
def strip_v3_tags(text: str) -> str:
    cleaned = re.sub(r"\[Pause\s+[\d.]+s?\]", "\n", text or "", flags=re.IGNORECASE)
    cleaned = re.sub(r"\[[A-Za-z0-9_\-\s]+\]", " ", cleaned)
    cleaned = re.sub(r"[ \t]+", " ", cleaned)
    return cleaned.strip()


def split_text_cleanly(
    text: str,
    max_chars: int = 230,
    period_pause: float = 0.42,
    para_pause: float = 0.80,
) -> List[Tuple[str, float]]:
    paragraphs = [p.strip() for p in re.split(r"\n+", text) if p.strip()]
    results: List[Tuple[str, float]] = []
    for p_idx, para in enumerate(paragraphs):
        is_last_para = p_idx == len(paragraphs) - 1
        end_pause = 0.0 if is_last_para else para_pause
        if len(para) <= max_chars:
            results.append((para, end_pause))
            continue

        sentences = [s.strip() for s in re.split(r"(?<=[.!?¡¿;:])\s+", para) if s.strip()]
        buf = ""
        for s in sentences:
            candidate = f"{buf} {s}".strip() if buf else s
            if len(candidate) <= max_chars:
                buf = candidate
            else:
                if buf:
                    results.append((buf, period_pause))
                    buf = ""
                if len(s) <= max_chars:
                    buf = s
                else:
                    words = s.split()
                    wbuf = ""
                    for w in words:
                        wc = f"{wbuf} {w}".strip() if wbuf else w
                        if len(wc) <= max_chars:
                            wbuf = wc
                        else:
                            if wbuf:
                                results.append((wbuf, 0.25))
                            wbuf = w
                    buf = wbuf
        if buf:
            results.append((buf, end_pause))
    return results


def decode_and_normalize_ref_audio(ref_audio_base64: str, max_seconds: float = 15.0) -> Tuple[np.ndarray, int]:
    """
    Decodifica cualquier formato (.wav, .mp3, .m4a, .ogg, .webm) desde Base64,
    recorta a máximo 15 segundos y normaliza a WAV PCM Mono 24 kHz limpio.
    """
    clean_b64 = re.sub(r"^data:audio/[a-zA-Z0-9.+-]+;base64,", "", ref_audio_base64.strip())
    raw_bytes = base64.b64decode(clean_b64)
    if len(raw_bytes) < 128:
        raise ValueError("El audio de referencia está vacío o corrupto.")

    target_sr = 24000
    samples: Optional[np.ndarray] = None
    src_sr = target_sr

    # Intento 1: lectura directa con soundfile (WAV / FLAC / OGG)
    try:
        data, sr = sf.read(io.BytesIO(raw_bytes), dtype="float32", always_2d=False)
        samples = np.asarray(data, dtype=np.float32)
        src_sr = int(sr)
    except Exception:
        # Intento 2: pydub + ffmpeg (MP3 / M4A / WEBM / AAC)
        try:
            from pydub import AudioSegment

            seg = AudioSegment.from_file(io.BytesIO(raw_bytes))
            seg = seg.set_channels(1).set_frame_rate(target_sr).set_sample_width(2)
            max_ms = int(max_seconds * 1000)
            if len(seg) > max_ms:
                seg = seg[:max_ms]
            raw_i16 = np.frombuffer(seg.raw_data, dtype=np.int16).astype(np.float32)
            samples = raw_i16 / 32768.0
            src_sr = target_sr
        except Exception as exc:
            raise ValueError(f"No se pudo decodificar el audio de referencia (verifica ffmpeg): {exc}") from exc

    # Convertir a mono
    if samples.ndim > 1:
        samples = samples.mean(axis=1)

    # Recortar a máximo 15 segundos
    max_frames = int(src_sr * max_seconds)
    if samples.shape[0] > max_frames:
        samples = samples[:max_frames]

    # Remuestrear a 24 kHz si es necesario
    if src_sr != target_sr:
        num_out = max(1024, int(round(samples.shape[0] * (target_sr / float(src_sr)))))
        samples = signal.resample(samples, num_out).astype(np.float32)

    # Filtro pasa-altos suave a 60 Hz para eliminar zumbido de micrófono
    sos = signal.butter(2, 60.0, btype="highpass", fs=target_sr, output="sos")
    samples = signal.sosfilt(sos, samples).astype(np.float32)

    # Normalización de amplitud segura
    peak = float(np.max(np.abs(samples))) if samples.size > 0 else 0.0
    if peak > 0.005:
        samples = (samples / peak) * 0.90

    return samples, target_sr


def safe_voice_id(raw_id: str) -> str:
    cleaned = re.sub(r"[^a-zA-Z0-9_-]", "_", (raw_id or "").strip())
    return cleaned[:64] or f"voz_{int(time.time())}"


# ============================================================================
# FASTAPI APP & ENDPOINTS LOCALES
# ============================================================================
app = FastAPI(
    title="Noiz AI Studio V3 Pro — Motor Local Offline Zero-Shot",
    version="3.7.0",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
    expose_headers=["X-Engine-Used", "X-Device-Used", "X-Duration-Sec"],
)


class CloneSynthesizeRequest(BaseModel):
    ref_audio_base64: str = Field(..., description="Audio de referencia en Base64 (.wav/.mp3/.webm/.m4a)")
    ref_text: str = Field(default="", description="Transcripción exacta del audio de referencia")
    target_text: str = Field(..., description="Texto a sintetizar con la voz clonada")
    speed: float = Field(default=0.91, ge=0.5, le=2.0)
    language: str = Field(default="es")
    pause_period_sec: float = Field(default=0.45, ge=0.05, le=3.0)
    pause_paragraph_sec: float = Field(default=0.85, ge=0.1, le=4.0)


class SaveVoiceDiskRequest(BaseModel):
    profile: Dict[str, Any]
    ref_audio_base64: Optional[str] = None


@app.get("/health")
def health_check() -> JSONResponse:
    models_status = engine_mgr.available_local_models()
    saved_count = len(list(SAVED_VOICES_DIR.glob("*.json")))
    clone_ready = models_status["f5_spanish_ready"] or models_status["xtts_v2_ready"] or engine_mgr.engine_type in ("f5_tts", "xtts_v2")
    return JSONResponse(
        {
            "status": "online",
            "offline_mode": True,
            "engine": engine_mgr.engine_type,
            "engine_label": engine_mgr.engine_label,
            "model_loaded": engine_mgr.engine_type in ("f5_tts", "xtts_v2"),
            "clone_ready": clone_ready,
            "device": engine_mgr.device,
            "gpu_name": engine_mgr.gpu_name,
            "saved_voices_count": saved_count,
            "models": models_status,
            "saved_voices_dir": str(SAVED_VOICES_DIR),
            "models_dir": str(MODELS_DIR),
        }
    )


@app.post("/clone_synthesize")
@app.post("/tts_clone")
def clone_synthesize(req: CloneSynthesizeRequest) -> Response:
    if not req.target_text or not req.target_text.strip():
        raise HTTPException(status_code=400, detail="target_text no puede estar vacío.")

    try:
        ref_samples, ref_sr = decode_and_normalize_ref_audio(req.ref_audio_base64, max_seconds=15.0)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Audio de referencia inválido: {exc}") from exc

    tmp_ref_path = None
    try:
        with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as tf:
            tmp_ref_path = tf.name
        sf.write(tmp_ref_path, ref_samples, ref_sr, subtype="PCM_16")

        out_wav, out_sr, used_engine = engine_mgr.synthesize_clone(
            ref_wav_path=tmp_ref_path,
            ref_text=req.ref_text,
            target_text=req.target_text,
            speed=req.speed,
            language=req.language,
            pause_period_sec=req.pause_period_sec,
            pause_paragraph_sec=req.pause_paragraph_sec,
        )

        wav_buf = io.BytesIO()
        sf.write(wav_buf, out_wav, out_sr, format="WAV", subtype="PCM_16")
        wav_bytes = wav_buf.getvalue()
        dur_sec = round(float(out_wav.shape[0]) / float(out_sr), 2)

        return Response(
            content=wav_bytes,
            media_type="audio/wav",
            headers={
                "X-Engine-Used": used_engine,
                "X-Device-Used": engine_mgr.device.upper(),
                "X-Duration-Sec": str(dur_sec),
            },
        )
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    finally:
        if tmp_ref_path and os.path.exists(tmp_ref_path):
            try:
                os.remove(tmp_ref_path)
            except OSError:
                pass


@app.post("/save_voice_disk")
def save_voice_disk(req: SaveVoiceDiskRequest) -> JSONResponse:
    profile = dict(req.profile or {})
    voice_id = safe_voice_id(str(profile.get("id") or profile.get("name") or ""))
    profile["id"] = voice_id

    wav_path = SAVED_VOICES_DIR / f"{voice_id}.wav"
    json_path = SAVED_VOICES_DIR / f"{voice_id}.json"

    ref_b64 = req.ref_audio_base64 or (
        profile.get("cloning_reference", {}).get("ref_audio_base64")
        if isinstance(profile.get("cloning_reference"), dict)
        else ""
    )

    saved_wav = False
    if ref_b64 and len(ref_b64) > 100:
        try:
            samples, sr = decode_and_normalize_ref_audio(ref_b64, max_seconds=15.0)
            sf.write(str(wav_path), samples, sr, subtype="PCM_16")
            saved_wav = True
        except Exception as exc:
            raise HTTPException(status_code=400, detail=f"Error guardando audio WAV en disco: {exc}") from exc

    # Guardar JSON limpio en disco (sin duplicar megabytes de Base64 dentro del .json si ya existe .wav en disco)
    profile_to_store = json.loads(json.dumps(profile))
    if saved_wav and isinstance(profile_to_store.get("cloning_reference"), dict):
        profile_to_store["cloning_reference"]["ref_audio_base64"] = ""
        profile_to_store["cloning_reference"]["disk_wav_file"] = wav_path.name

    json_path.write_text(json.dumps(profile_to_store, ensure_ascii=False, indent=2), encoding="utf-8")

    return JSONResponse(
        {
            "ok": True,
            "id": voice_id,
            "json_file": json_path.name,
            "wav_file": wav_path.name if saved_wav else None,
            "has_disk_wav": wav_path.exists(),
        }
    )


@app.get("/list_voices_disk")
def list_voices_disk() -> JSONResponse:
    voices: List[Dict[str, Any]] = []
    for jfile in sorted(SAVED_VOICES_DIR.glob("*.json")):
        try:
            data = json.loads(jfile.read_text(encoding="utf-8"))
            if not isinstance(data, dict):
                continue
            vid = safe_voice_id(str(data.get("id") or jfile.stem))
            data["id"] = vid
            wav_path = SAVED_VOICES_DIR / f"{vid}.wav"
            data["_disk_has_wav"] = wav_path.exists()
            data["_disk_audio_url"] = f"http://127.0.0.1:7860/voice_audio_disk/{vid}" if wav_path.exists() else None
            voices.append(data)
        except Exception:
            continue
    return JSONResponse({"ok": True, "count": len(voices), "voices": voices})


@app.get("/voice_audio_disk/{voice_id}")
def get_voice_audio_disk(voice_id: str) -> FileResponse:
    vid = safe_voice_id(voice_id)
    wav_path = SAVED_VOICES_DIR / f"{vid}.wav"
    if not wav_path.exists():
        raise HTTPException(status_code=404, detail="Audio de referencia no encontrado en disco.")
    return FileResponse(str(wav_path), media_type="audio/wav", filename=wav_path.name)


@app.delete("/delete_voice_disk/{voice_id}")
def delete_voice_disk(voice_id: str) -> JSONResponse:
    vid = safe_voice_id(voice_id)
    removed = []
    for ext in (".json", ".wav"):
        p = SAVED_VOICES_DIR / f"{vid}{ext}"
        if p.exists():
            p.unlink()
            removed.append(p.name)
    return JSONResponse({"ok": True, "removed": removed})


if __name__ == "__main__":
    import uvicorn

    port = int(os.environ.get("LOCAL_CLONE_PORT", "7860"))
    print(f"[Noiz AI Studio Local] Iniciando servidor Zero-Shot en http://127.0.0.1:{port} (device={engine_mgr.device.upper()})")
    uvicorn.run(app, host="127.0.0.1", port=port, log_level="info")
