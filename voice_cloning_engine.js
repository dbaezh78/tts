// ============================================================================
// ZERO-SHOT VOICE CLONING ENGINE & ACOUSTIC PROFILER
// Supports:
//  1. Real Acoustic F0 / Formant / Cadence Profiling via Web Audio API
//  2. Live Microphone Recording + Real-Time Waveform Visualizer
//  3. Noiz.ai Voice Clone API (POST /v1/voices + POST /v1/text-to-speech v3)
//  4. Custom Zero-Shot Endpoint (F5-TTS / XTTS-v2 / Fish-Speech / Gradio / Cloud)
//  5. IndexedDB Reference Audio Vault (blobs + compressed base64 persistence)
// ============================================================================

import { audioBufferToWavBlob } from "./browser_tts_engine.js?v=3.3";

const REF_DB_NAME = "NoizStudioVoiceVaultDB";
const REF_STORE_NAME = "reference_audios";

// ============================================================================
// 1. INDEXEDDB REFERENCE AUDIO VAULT (FOR "MI VOZ" & ATTACHED REFERENCE AUDIOS)
// ============================================================================
function openRefVaultDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(REF_DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(REF_STORE_NAME)) {
        db.createObjectStore(REF_STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function saveReferenceAudioToVault(voiceId, { blob, filename, mimeType, durationSec, refText, acousticProfile }) {
  try {
    const db = await openRefVaultDB();
    const record = {
      voiceId,
      blob,
      filename: filename || `${voiceId}_ref.wav`,
      mimeType: mimeType || blob.type || "audio/wav",
      durationSec: durationSec || 0,
      refText: refText || "",
      acousticProfile: acousticProfile || null,
      savedAt: new Date().toISOString()
    };
    return new Promise((resolve, reject) => {
      const tx = db.transaction(REF_STORE_NAME, "readwrite");
      tx.objectStore(REF_STORE_NAME).put(record, voiceId);
      tx.oncomplete = () => resolve(record);
      tx.onerror = () => reject(tx.error);
    });
  } catch (err) {
    console.warn("Vault save warning:", err);
    return null;
  }
}

export async function getReferenceAudioFromVault(voiceId) {
  try {
    const db = await openRefVaultDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(REF_STORE_NAME, "readonly");
      const req = tx.objectStore(REF_STORE_NAME).get(voiceId);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
  } catch (_) {
    return null;
  }
}

export async function deleteReferenceAudioFromVault(voiceId) {
  try {
    const db = await openRefVaultDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(REF_STORE_NAME, "readwrite");
      tx.objectStore(REF_STORE_NAME).delete(voiceId);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => reject(tx.error);
    });
  } catch (_) {
    return false;
  }
}

export async function listVaultVoiceIds() {
  try {
    const db = await openRefVaultDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(REF_STORE_NAME, "readonly");
      const req = tx.objectStore(REF_STORE_NAME).getAllKeys();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error);
    });
  } catch (_) {
    return [];
  }
}

// ============================================================================
// 2. BLOB <-> BASE64 & WAV NORMALIZATION HELPERS
// ============================================================================
export function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const res = String(reader.result || "");
      const idx = res.indexOf(",");
      resolve(idx >= 0 ? res.slice(idx + 1) : res);
    };
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}

export function base64ToBlob(base64, mimeType = "audio/wav") {
  const clean = base64.replace(/^data:audio\/[a-z0-9.+-]+;base64,/i, "");
  const binStr = atob(clean);
  const len = binStr.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binStr.charCodeAt(i);
  }
  return new Blob([bytes], { type: mimeType });
}

// Convert any uploaded/recorded audio (webm/ogg/m4a/mp3/wav) into clean 24kHz mono WAV Blob
// (ensures maximum compatibility with Noiz.ai, F5-TTS, XTTS-v2, and Fish-Speech!)
export async function normalizeAudioToCleanWav(fileOrBlob, maxSeconds = 30) {
  const arrBuf = await fileOrBlob.arrayBuffer();
  const audioCtx = new (window.AudioContext || window.webkitAudioContext)();
  const decoded = await audioCtx.decodeAudioData(arrBuf);
  const targetRate = 24000;
  const durationSec = Math.min(decoded.duration, maxSeconds);
  const frameCount = Math.max(1024, Math.floor(durationSec * targetRate));

  const offline = new OfflineAudioContext(1, frameCount, targetRate);
  const src = offline.createBufferSource();
  src.buffer = decoded;

  // Light high-pass at 65Hz to remove mic rumble before zero-shot cloning
  const hp = offline.createBiquadFilter();
  hp.type = "highpass";
  hp.frequency.value = 65;

  src.connect(hp);
  hp.connect(offline.destination);
  src.start(0);

  const rendered = await offline.startRendering();
  try { await audioCtx.close(); } catch (_) {}

  return {
    wavBlob: audioBufferToWavBlob(rendered),
    audioBuffer: rendered,
    durationSec: Number(decoded.duration.toFixed(1)),
    trimmedDurationSec: Number(durationSec.toFixed(1))
  };
}

// ============================================================================
// 3. REAL ACOUSTIC PROFILER (F0 AUTOCORRELATION + FORMANT BRIGHTNESS + CADENCE)
// Used for automatic DSP fallback & acoustic parameter matching when offline
// ============================================================================
export async function analyzeVoiceReferenceAudio(fileOrBlob) {
  const arrBuf = await fileOrBlob.arrayBuffer();
  const audioCtx = new (window.AudioContext || window.webkitAudioContext)();
  const decoded = await audioCtx.decodeAudioData(arrBuf);
  try { await audioCtx.close(); } catch (_) {}

  const sr = decoded.sampleRate;
  const ch = decoded.getChannelData(0);
  const durationSec = Number(decoded.duration.toFixed(1));

  // Analyze up to 15 seconds in 50ms windows
  const maxSamples = Math.min(ch.length, sr * 15);
  const frameSize = Math.floor(sr * 0.045); // 45ms window
  const hopSize = Math.floor(sr * 0.025);
  const f0Values = [];
  const rmsValues = [];
  const zcrValues = [];

  let activeFrames = 0;
  let totalFrames = 0;

  for (let start = 0; start + frameSize < maxSamples; start += hopSize) {
    totalFrames++;
    let sumSq = 0;
    let zeroCrossings = 0;
    for (let i = 0; i < frameSize; i++) {
      const s = ch[start + i];
      sumSq += s * s;
      if (i > 0 && ((s >= 0 && ch[start + i - 1] < 0) || (s < 0 && ch[start + i - 1] >= 0))) {
        zeroCrossings++;
      }
    }
    const rms = Math.sqrt(sumSq / frameSize);
    rmsValues.push(rms);

    if (rms > 0.015) {
      activeFrames++;
      zcrValues.push(zeroCrossings / (frameSize / sr));
      const f0 = estimatePitchAutocorrelation(ch, start, frameSize, sr);
      if (f0 >= 70 && f0 <= 420) {
        f0Values.push(f0);
      }
    }
  }

  // Median F0 (robust against octave errors)
  f0Values.sort((a, b) => a - b);
  const medianF0 = f0Values.length > 0 ? Math.round(f0Values[Math.floor(f0Values.length * 0.5)]) : 155;

  // Dynamic range (dB)
  const sortedRms = rmsValues.filter(v => v > 0.002).sort((a, b) => a - b);
  const lowRms = sortedRms[Math.floor(sortedRms.length * 0.1)] || 0.005;
  const highRms = sortedRms[Math.floor(sortedRms.length * 0.9)] || 0.1;
  const dynamicRangeDb = Math.round(20 * Math.log10(Math.max(1.1, highRms / Math.max(0.0005, lowRms))));

  // Spectral brightness (proxy for formant center via ZCR)
  const avgZcr = zcrValues.length > 0 ? zcrValues.reduce((a, b) => a + b, 0) / zcrValues.length : 1200;
  const voiceActivityRatio = totalFrames > 0 ? activeFrames / totalFrames : 0.65;

  // Infer gender, age, base Piper model, pitchHz, ratePct, and DSP profile
  const detectedGender = medianF0 >= 168 ? "Femenino" : "Masculino";
  let detectedAge = "Adulto";
  let recommendedDsp = "natural";
  let recommendedBaseModel = detectedGender === "Femenino" ? "es_ES-sharvard-medium" : "es_ES-davefx-medium";
  let recommendedSpeakerId = detectedGender === "Femenino" ? 1 : 0;

  if (medianF0 >= 255) {
    detectedAge = "Niño";
    recommendedDsp = "child";
    recommendedBaseModel = "es_MX-claude-high";
    recommendedSpeakerId = 0;
  } else if (medianF0 >= 210 && avgZcr > 1450) {
    detectedAge = "Adolescente";
    recommendedDsp = "teen";
    recommendedBaseModel = detectedGender === "Femenino" ? "es_MX-claude-high" : "es_MX-ald-medium";
    recommendedSpeakerId = 0;
  } else if (medianF0 <= 118 && voiceActivityRatio < 0.72) {
    detectedAge = "Mayor";
    recommendedDsp = "warm_elder";
    recommendedBaseModel = "es_ES-davefx-medium";
    recommendedSpeakerId = 0;
  } else if (detectedGender === "Femenino" && medianF0 <= 188 && avgZcr < 1150) {
    detectedAge = "Mayor";
    recommendedDsp = "warm_elder";
    recommendedBaseModel = "es_AR-daniela-high";
    recommendedSpeakerId = 0;
  } else if (avgZcr < 1050) {
    recommendedDsp = "warm";
  }

  // Compute relative pitch shift (Hz) compared to typical neural baseline (Female ~205Hz, Male ~132Hz)
  const baselineF0 = detectedGender === "Femenino" ? 205 : 132;
  const semitoneDiff = 12 * Math.log2(medianF0 / baselineF0);
  const recommendedPitchHz = Math.max(-28, Math.min(38, Math.round(semitoneDiff * 6.5)));

  // Cadence estimation -> ratePct
  const recommendedRatePct =
    voiceActivityRatio > 0.78 ? 5 : voiceActivityRatio < 0.56 ? -8 : 0;

  // Custom EQ signature derived from measured brightness & F0
  const formantWarmthGain = avgZcr < 1150 ? 4.5 : avgZcr > 1600 ? -1.5 : 2.0;
  const presenceGain = avgZcr > 1400 ? 3.5 : 1.5;

  return {
    durationSec,
    f0Hz: medianF0,
    dynamicRangeDb,
    spectralBrightnessHz: Math.round(avgZcr),
    cadenceRatio: Number(voiceActivityRatio.toFixed(2)),
    detectedGender,
    detectedAge,
    recommendedBaseModel,
    recommendedSpeakerId,
    recommendedPitchHz,
    recommendedRatePct,
    recommendedDsp,
    formantWarmthGain,
    presenceGain
  };
}

function estimatePitchAutocorrelation(buf, start, size, sampleRate) {
  const minLag = Math.floor(sampleRate / 420); // 420 Hz max
  const maxLag = Math.min(Math.floor(sampleRate / 70), Math.floor(size / 2)); // 70 Hz min

  let bestLag = -1;
  let bestCorr = 0;

  // Normalize energy
  let norm = 0;
  for (let i = 0; i < size - maxLag; i++) {
    const v = buf[start + i];
    norm += v * v;
  }
  if (norm < 1e-6) return 0;

  for (let lag = minLag; lag <= maxLag; lag++) {
    let corr = 0;
    for (let i = 0; i < size - maxLag; i++) {
      corr += buf[start + i] * buf[start + i + lag];
    }
    const r = corr / norm;
    if (r > bestCorr) {
      bestCorr = r;
      bestLag = lag;
    }
  }

  if (bestCorr < 0.35 || bestLag <= 0) return 0;
  return sampleRate / bestLag;
}

// ============================================================================
// 4. LIVE MICROPHONE RECORDER WITH REAL-TIME WAVEFORM VISUALIZER
// ============================================================================
export class LiveVoiceRecorder {
  constructor(canvasEl, timerEl) {
    this.canvas = canvasEl;
    this.timerEl = timerEl;
    this.mediaStream = null;
    this.mediaRecorder = null;
    this.audioCtx = null;
    this.analyser = null;
    this.chunks = [];
    this.animId = null;
    this.startTime = 0;
    this.isRecording = false;
  }

  async start() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error("Tu navegador no permite acceso al micrófono (requiere HTTPS o localhost).");
    }

    this.mediaStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: false
      }
    });

    this.audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    const source = this.audioCtx.createMediaStreamSource(this.mediaStream);
    this.analyser = this.audioCtx.createAnalyser();
    this.analyser.fftSize = 256;
    source.connect(this.analyser);

    this.chunks = [];
    const mimeType = MediaRecorder.isTypeSupported("audio/webm;codecs=opus")
      ? "audio/webm;codecs=opus"
      : MediaRecorder.isTypeSupported("audio/webm")
      ? "audio/webm"
      : "";

    this.mediaRecorder = mimeType
      ? new MediaRecorder(this.mediaStream, { mimeType })
      : new MediaRecorder(this.mediaStream);

    this.mediaRecorder.ondataavailable = ev => {
      if (ev.data && ev.data.size > 0) this.chunks.push(ev.data);
    };

    this.mediaRecorder.start(150);
    this.isRecording = true;
    this.startTime = Date.now();
    this._drawLoop();
  }

  _drawLoop() {
    if (!this.isRecording || !this.canvas || !this.analyser) return;
    const ctx = this.canvas.getContext("2d");
    const dataArray = new Uint8Array(this.analyser.frequencyBinCount);
    this.analyser.getByteTimeDomainData(dataArray);

    ctx.fillStyle = "#0d0e13";
    ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);

    ctx.lineWidth = 2.2;
    ctx.strokeStyle = "#22c55e";
    ctx.beginPath();
    const sliceWidth = this.canvas.width / dataArray.length;
    let x = 0;
    for (let i = 0; i < dataArray.length; i++) {
      const v = dataArray[i] / 128.0;
      const y = (v * this.canvas.height) / 2;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
      x += sliceWidth;
    }
    ctx.lineTo(this.canvas.width, this.canvas.height / 2);
    ctx.stroke();

    if (this.timerEl) {
      const elapsedSec = Math.floor((Date.now() - this.startTime) / 1000);
      const mins = String(Math.floor(elapsedSec / 60)).padStart(2, "0");
      const secs = String(elapsedSec % 60).padStart(2, "0");
      this.timerEl.textContent = `${mins}:${secs}`;
    }

    this.animId = requestAnimationFrame(() => this._drawLoop());
  }

  async stop() {
    if (!this.isRecording || !this.mediaRecorder) return null;
    this.isRecording = false;
    cancelAnimationFrame(this.animId);

    const blob = await new Promise(resolve => {
      this.mediaRecorder.onstop = () => {
        const rawBlob = new Blob(this.chunks, {
          type: this.mediaRecorder.mimeType || "audio/webm"
        });
        resolve(rawBlob);
      };
      this.mediaRecorder.stop();
    });

    if (this.mediaStream) {
      this.mediaStream.getTracks().forEach(t => t.stop());
      this.mediaStream = null;
    }
    if (this.audioCtx) {
      try { await this.audioCtx.close(); } catch (_) {}
      this.audioCtx = null;
    }

    return blob;
  }
}

// ============================================================================
// 5. NOIZ.AI VOICE CLONE API CONNECTOR (POST /v1/voices + POST /v1/text-to-speech)
// ============================================================================
export async function cloneVoiceOnNoizApi({ apiKey, wavBlob, displayName, language = "es", denoise = true, customProxyBase = "" }) {
  if (!apiKey || !apiKey.trim()) {
    throw new Error("No hay API Key de Noiz.ai configurada.");
  }

  const form = new FormData();
  form.append("file", wavBlob, `${(displayName || "cloned_voice").replace(/[^a-zA-Z0-9_-]/g, "_")}.wav`);
  form.append("display_name", displayName || "Voz Clonada");
  form.append("language", language);
  form.append("denoise", String(denoise));

  // Try direct Noiz.ai endpoint first (or optional local proxy if configured)
  const targetUrl = customProxyBase
    ? `${customProxyBase.replace(/\/$/, "")}/api/noiz/clone-voice`
    : "https://noiz.ai/v1/voices";

  const headers = customProxyBase
    ? { "X-Noiz-Api-Key": apiKey.trim() }
    : { Authorization: apiKey.trim() };

  const res = await fetch(targetUrl, {
    method: "POST",
    headers,
    body: form
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(`Noiz Clone API HTTP ${res.status}: ${errText.slice(0, 180)}`);
  }

  const data = await res.json();
  const voiceId =
    data.voice_id ||
    (data.data && data.data.voice_id) ||
    (data.voice && data.voice.voice_id);

  if (!voiceId) {
    throw new Error("Noiz.ai no devolvió un voice_id válido: " + JSON.stringify(data).slice(0, 140));
  }

  return {
    clonedVoiceId: voiceId,
    raw: data
  };
}

export async function synthesizeWithNoizApi({
  apiKey,
  text,
  voiceId,
  referenceBlob = null,
  modelId = "v3",
  speed = 1.0,
  outputFormat = "wav",
  emo = "",
  similarityEnh = true,
  trimSilence = false,
  customProxyBase = ""
}) {
  if (!apiKey || !apiKey.trim()) {
    throw new Error("No hay API Key de Noiz.ai configurada.");
  }

  const form = new FormData();
  form.append("text", text);
  form.append("model_id", modelId || "v3");
  form.append("speed", String(Math.max(0.5, Math.min(2.0, Number(speed) || 1.0))));
  form.append("output_format", outputFormat === "mp3" ? "mp3" : "wav");
  form.append("similarity_enh", String(Boolean(similarityEnh)));
  if (trimSilence) form.append("trim_silence", "true");
  if (emo) form.append("emo", typeof emo === "string" ? emo : JSON.stringify(emo));

  if (voiceId) {
    form.append("voice_id", voiceId);
  } else if (referenceBlob) {
    form.append("file", referenceBlob, "reference.wav");
  }

  const targetUrl = customProxyBase
    ? `${customProxyBase.replace(/\/$/, "")}/api/noiz/tts-clone`
    : "https://noiz.ai/v1/text-to-speech";

  const headers = customProxyBase
    ? { "X-Noiz-Api-Key": apiKey.trim() }
    : { Authorization: apiKey.trim() };

  const res = await fetch(targetUrl, {
    method: "POST",
    headers,
    body: form
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(`Noiz TTS API HTTP ${res.status}: ${errText.slice(0, 180)}`);
  }

  const contentType = res.headers.get("content-type") || "";
  if (contentType.includes("application/json")) {
    const json = await res.json();
    throw new Error(json.message || json.error || "Respuesta inesperada de Noiz API.");
  }

  const blob = await res.blob();
  return {
    blob,
    ext: outputFormat === "mp3" ? "mp3" : "wav",
    engineLabel: `Noiz.ai Cloud (${modelId} · Clon Real)`
  };
}

// ============================================================================
// 6. CUSTOM ZERO-SHOT CLONING ENDPOINT (F5-TTS / XTTS-v2 / FISH-SPEECH / GRADIO)
// Sends { ref_audio_base64, ref_text, target_text, speed } and receives WAV/MP3!
// ============================================================================
export async function synthesizeWithCustomZeroShotEndpoint({
  endpointUrl,
  refAudioBlob,
  refText = "",
  targetText,
  speed = 1.0,
  language = "es"
}) {
  if (!endpointUrl || !endpointUrl.trim()) {
    throw new Error("URL de motor de clonación propio no configurada.");
  }

  const cleanUrl = endpointUrl.trim().replace(/\/$/, "");
  const refAudioBase64 = await blobToBase64(refAudioBlob);

  // Detect Gradio-style endpoint vs standard REST endpoint
  const isGradioCall = cleanUrl.includes("/gradio_api/") || cleanUrl.includes("/api/predict") || cleanUrl.includes(".hf.space");

  if (isGradioCall && cleanUrl.includes("/api/predict")) {
    // Gradio v3/v4 /api/predict format
    const res = await fetch(cleanUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        data: [
          `data:audio/wav;base64,${refAudioBase64}`,
          refText || "",
          targetText,
          Number(speed) || 1.0
        ]
      })
    });
    if (!res.ok) throw new Error(`Gradio Endpoint HTTP ${res.status}`);
    const json = await res.json();
    const outItem = Array.isArray(json.data) ? json.data[0] : null;
    if (outItem && typeof outItem === "string" && outItem.startsWith("data:audio")) {
      return { blob: base64ToBlob(outItem, "audio/wav"), ext: "wav", engineLabel: "Clon Neuronal Externo (Gradio)" };
    }
    if (outItem && outItem.url) {
      const audioResp = await fetch(outItem.url);
      return { blob: await audioResp.blob(), ext: "wav", engineLabel: "Clon Neuronal Externo (Gradio)" };
    }
    throw new Error("Formato de salida Gradio no reconocido.");
  }

  // Standard REST Zero-Shot Cloning contract:
  // POST { ref_audio_base64, ref_text, target_text, speed, language }
  // Accepts either raw audio/wav binary OR JSON { audio_base64 | wav_base64 | audio_url }
  const postUrl = cleanUrl.endsWith("/clone") || cleanUrl.endsWith("/tts") || cleanUrl.includes("/api/")
    ? cleanUrl
    : `${cleanUrl}/tts_clone`;

  let res;
  try {
    res = await fetch(postUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ref_audio_base64: refAudioBase64,
        ref_text: refText || "",
        target_text: targetText,
        speed: Number(speed) || 1.0,
        language
      })
    });
    if (res.status === 404 && postUrl !== cleanUrl) {
      // Retry root endpoint directly
      res = await fetch(cleanUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ref_audio_base64: refAudioBase64,
          ref_text: refText || "",
          target_text: targetText,
          speed: Number(speed) || 1.0,
          language
        })
      });
    }
  } catch (networkErr) {
    throw new Error(`No se pudo conectar al motor de clonación (${cleanUrl}): ${networkErr.message}`);
  }

  if (!res.ok) {
    const txt = await res.text().catch(() => "");
    throw new Error(`Motor Zero-Shot HTTP ${res.status}: ${txt.slice(0, 180)}`);
  }

  const contentType = (res.headers.get("content-type") || "").toLowerCase();
  if (contentType.includes("audio/") || contentType.includes("octet-stream")) {
    const blob = await res.blob();
    const ext = contentType.includes("mpeg") || contentType.includes("mp3") ? "mp3" : "wav";
    return {
      blob,
      ext,
      engineLabel: "Clon Neuronal Activo (F5-TTS / XTTS)"
    };
  }

  const json = await res.json();
  const b64 = json.audio_base64 || json.wav_base64 || json.audio || (json.data && json.data.audio_base64);
  if (b64) {
    return {
      blob: base64ToBlob(b64, "audio/wav"),
      ext: "wav",
      engineLabel: "Clon Neuronal Activo (F5-TTS / XTTS)"
    };
  }

  const audioUrl = json.audio_url || json.url || (json.data && json.data.url);
  if (audioUrl) {
    const resolvedUrl = audioUrl.startsWith("http") ? audioUrl : `${cleanUrl}${audioUrl.startsWith("/") ? "" : "/"}${audioUrl}`;
    const audioResp = await fetch(resolvedUrl);
    return {
      blob: await audioResp.blob(),
      ext: resolvedUrl.includes(".mp3") ? "mp3" : "wav",
      engineLabel: "Clon Neuronal Activo (F5-TTS / XTTS)"
    };
  }

  throw new Error("El endpoint de clonación respondió sin audio WAV/Base64.");
}
