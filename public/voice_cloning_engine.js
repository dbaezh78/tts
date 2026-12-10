// ============================================================================
// ZERO-SHOT VOICE CLONING ENGINE & ACOUSTIC PROFILER (v3.5)
// 100% Autonomous Client-Side — Works on Static GitHub Pages & Static IIS!
// Features:
//  1. Mandatory Pre-Processing: Trims ANY reference audio in memory to max 15s
//     WAV PCM Mono 24 kHz via OfflineAudioContext before Noiz.ai / Gradio upload
//  2. Priority 1: Official Noiz.ai Voice Clone API (Natural Fidelity-v3 + similarity_enh)
//  3. Priority 2: Custom Zero-Shot Endpoint or CORS-Enabled Gradio Spaces
//     with bulletproof SSE parser (handles `event: error` / `data: null` cleanly)
//  4. Real Acoustic F0 / Formant / Cadence Profiling via Web Audio API
//  5. Live Microphone Recording + Real-Time Waveform Visualizer
//  6. IndexedDB Reference Audio Vault + Export/Import Voice Profile JSON
// ============================================================================

import { audioBufferToWavBlob } from "./browser_tts_engine.js?v=3.8";

export const DEFAULT_LOCAL_PYTHON_URL = "http://127.0.0.1:7860";

const REF_DB_NAME = "NoizStudioVoiceVaultDB";
const REF_STORE_NAME = "reference_audios";
const MAX_REF_SECONDS = 15; // Strict 15s max for Gradio Spaces & Noiz.ai stability
const GRADIO_CALL_TIMEOUT_MS = 40000;

// In-memory cache of uploaded Gradio server file paths so Book Mode & repeated
// syntheses only upload a voice's reference audio ONCE per session per Space!
const gradioUploadPathCache = new Map();

// Verified live, free, CORS-enabled Zero-Shot Neural Voice Cloning Spaces
const ZERO_SHOT_CLOUD_SPACES = [
  {
    id: "chatterbox-es",
    name: "Chatterbox Multilingual ES (Clon Real IA)",
    baseUrl: "https://resembleai-chatterbox-multilingual-tts-es-es.hf.space",
    apiName: "generate_tts_audio",
    languages: ["es"],
    hasLanguageParam: false,
    maxCharsPerCall: 265
  },
  {
    id: "chatterbox-multi",
    name: "Chatterbox Multilingual IA (Clon Real)",
    baseUrl: "https://resembleai-chatterbox-multilingual-tts.hf.space",
    apiName: "generate_tts_audio",
    languages: ["es", "en", "fr", "pt", "de", "it", "ja", "ko", "zh", "multi"],
    hasLanguageParam: true,
    maxCharsPerCall: 265
  }
];

// ============================================================================
// 0. LOCAL PYTHON ZERO-SHOT SERVER CLIENT (http://127.0.0.1:7860 · 100% OFFLINE)
// Endpoints: GET /health, POST /clone_synthesize, POST /save_voice_disk, GET /list_voices_disk
// ============================================================================
export async function checkLocalOfflineEngineHealth(baseUrl = DEFAULT_LOCAL_PYTHON_URL, timeoutMs = 800) {
  const cleanBase = String(baseUrl || DEFAULT_LOCAL_PYTHON_URL).trim().replace(/\/$/, "");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(300, Number(timeoutMs) || 800));
  try {
    const res = await fetch(`${cleanBase}/health`, {
      method: "GET",
      cache: "no-store",
      signal: controller.signal
    });
    if (!res.ok) return { online: false, baseUrl: cleanBase };
    const data = await res.json();
    return {
      online: Boolean(data && data.status === "online"),
      baseUrl: cleanBase,
      ...data
    };
  } catch (_) {
    return { online: false, baseUrl: cleanBase };
  } finally {
    clearTimeout(timer);
  }
}

export async function synthesizeWithLocalPythonServer({
  baseUrl = DEFAULT_LOCAL_PYTHON_URL,
  refAudioBlob,
  refText = "",
  targetText,
  speed = 0.91,
  language = "es",
  pausePeriodSec = 0.45,
  pauseParagraphSec = 0.85
}) {
  if (!refAudioBlob) {
    throw new Error("No hay audio de referencia para clonar en el motor local.");
  }
  const cleanBase = String(baseUrl || DEFAULT_LOCAL_PYTHON_URL).trim().replace(/\/$/, "");
  const norm = await normalizeAudioToCleanWav(refAudioBlob, MAX_REF_SECONDS);
  const refAudioBase64 = await blobToBase64(norm.wavBlob);

  const res = await fetch(`${cleanBase}/clone_synthesize`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      ref_audio_base64: refAudioBase64,
      ref_text: refText || "",
      target_text: targetText,
      speed: Number(speed) || 0.91,
      language: (language || "es").slice(0, 2),
      pause_period_sec: Number(pausePeriodSec) || 0.45,
      pause_paragraph_sec: Number(pauseParagraphSec) || 0.85
    })
  });

  if (!res.ok) {
    let errDetail = `HTTP ${res.status}`;
    try {
      const errJson = await res.json();
      if (errJson && errJson.detail) errDetail = errJson.detail;
    } catch (_) {}
    throw new Error(`Motor Local (${cleanBase}): ${errDetail}`);
  }

  const blob = await res.blob();
  const engineUsed = res.headers.get("X-Engine-Used") || "F5-TTS / XTTS Local";
  const deviceUsed = res.headers.get("X-Device-Used") || "LOCAL";

  return {
    blob,
    ext: "wav",
    engineLabel: `Motor Local Offline (${engineUsed} · ${deviceUsed})`,
    mode: "active"
  };
}

export async function saveVoiceToLocalDisk({ baseUrl = DEFAULT_LOCAL_PYTHON_URL, profile, refAudioBlob = null }) {
  const cleanBase = String(baseUrl || DEFAULT_LOCAL_PYTHON_URL).trim().replace(/\/$/, "");
  let refAudioBase64 = "";
  if (refAudioBlob) {
    try {
      const norm = await normalizeAudioToCleanWav(refAudioBlob, MAX_REF_SECONDS);
      refAudioBase64 = await blobToBase64(norm.wavBlob);
    } catch (_) {
      refAudioBase64 = await blobToBase64(refAudioBlob);
    }
  }
  const res = await fetch(`${cleanBase}/save_voice_disk`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      profile,
      ref_audio_base64: refAudioBase64 || null
    })
  });
  if (!res.ok) throw new Error(`Error guardando voz en disco (HTTP ${res.status})`);
  return await res.json();
}

export async function listVoicesFromLocalDisk(baseUrl = DEFAULT_LOCAL_PYTHON_URL) {
  const cleanBase = String(baseUrl || DEFAULT_LOCAL_PYTHON_URL).trim().replace(/\/$/, "");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2500);
  try {
    const res = await fetch(`${cleanBase}/list_voices_disk`, { cache: "no-store", signal: controller.signal });
    if (!res.ok) return [];
    const data = await res.json();
    return Array.isArray(data.voices) ? data.voices : [];
  } catch (_) {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

export async function deleteVoiceFromLocalDisk(baseUrl = DEFAULT_LOCAL_PYTHON_URL, voiceId) {
  const cleanBase = String(baseUrl || DEFAULT_LOCAL_PYTHON_URL).trim().replace(/\/$/, "");
  try {
    await fetch(`${cleanBase}/delete_voice_disk/${encodeURIComponent(voiceId)}`, { method: "DELETE" });
    return true;
  } catch (_) {
    return false;
  }
}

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
    for (const key of gradioUploadPathCache.keys()) {
      if (key.includes(`::${voiceId}::`)) {
        gradioUploadPathCache.delete(key);
      }
    }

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
// 2. BLOB <-> BASE64 & MANDATORY 15s WAV PCM MONO 24kHz PRE-PROCESSING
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
  const clean = String(base64 || "").replace(/^data:audio\/[a-z0-9.+-]+;base64,/i, "");
  const binStr = atob(clean);
  const len = binStr.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binStr.charCodeAt(i);
  }
  return new Blob([bytes], { type: mimeType });
}

// Convert any uploaded/recorded audio (.mp3/.wav/.m4a/.ogg/.webm) into clean
// WAV PCM Mono 24 kHz trimmed to maxSeconds (default 15s) to prevent Gradio
// ZeroGPU / Noiz.ai timeouts and `data: null` errors on long MP3 files!
export async function normalizeAudioToCleanWav(fileOrBlob, maxSeconds = MAX_REF_SECONDS) {
  const safeMax = Math.max(3, Math.min(MAX_REF_SECONDS, Number(maxSeconds) || MAX_REF_SECONDS));
  const arrBuf = await fileOrBlob.arrayBuffer();
  const audioCtx = new (window.AudioContext || window.webkitAudioContext)();
  let decoded;
  try {
    decoded = await audioCtx.decodeAudioData(arrBuf);
  } finally {
    try { await audioCtx.close(); } catch (_) {}
  }

  const targetRate = 24000;
  const durationSec = Math.min(decoded.duration, safeMax);
  const frameCount = Math.max(1024, Math.floor(durationSec * targetRate));

  const offline = new OfflineAudioContext(1, frameCount, targetRate);
  const src = offline.createBufferSource();
  src.buffer = decoded;

  // Light sub-bass high-pass at 60 Hz to strip mic rumble without thinning baritone warmth
  const hp = offline.createBiquadFilter();
  hp.type = "highpass";
  hp.frequency.value = 60;

  src.connect(hp);
  hp.connect(offline.destination);
  src.start(0);

  const rendered = await offline.startRendering();

  return {
    wavBlob: audioBufferToWavBlob(rendered),
    audioBuffer: rendered,
    durationSec: Number(decoded.duration.toFixed(1)),
    trimmedDurationSec: Number(durationSec.toFixed(1))
  };
}

// Cleanly stitch multiple WAV/audio Blobs into one continuous WAV Blob with natural pauses
async function concatenateAudioBlobsWithPauses(blobItems, targetSampleRate = 24000) {
  if (blobItems.length === 1) return blobItems[0].blob;

  const audioCtx = new (window.AudioContext || window.webkitAudioContext)();
  const decodedSegments = [];
  let totalFrames = 0;

  try {
    for (let i = 0; i < blobItems.length; i++) {
      const item = blobItems[i];
      const arr = await item.blob.arrayBuffer();
      const dec = await audioCtx.decodeAudioData(arr);

      let mono;
      if (dec.sampleRate === targetSampleRate && dec.numberOfChannels === 1) {
        mono = dec.getChannelData(0);
      } else {
        const outLen = Math.max(256, Math.ceil(dec.duration * targetSampleRate));
        const off = new OfflineAudioContext(1, outLen, targetSampleRate);
        const s = off.createBufferSource();
        s.buffer = dec;
        s.connect(off.destination);
        s.start(0);
        const rend = await off.startRendering();
        mono = rend.getChannelData(0);
      }

      decodedSegments.push({ samples: mono, pauseAfterSec: item.pauseAfterSec || 0.40 });
      totalFrames += mono.length;
      if (i < blobItems.length - 1) {
        totalFrames += Math.floor(targetSampleRate * (item.pauseAfterSec || 0.40));
      }
    }
  } finally {
    try { await audioCtx.close(); } catch (_) {}
  }

  const outOffline = new OfflineAudioContext(1, Math.max(1024, totalFrames), targetSampleRate);
  const outBuf = outOffline.createBuffer(1, Math.max(1024, totalFrames), targetSampleRate);
  const outData = outBuf.getChannelData(0);

  let offset = 0;
  for (let i = 0; i < decodedSegments.length; i++) {
    const seg = decodedSegments[i];
    outData.set(seg.samples, offset);
    offset += seg.samples.length;
    if (i < decodedSegments.length - 1) {
      offset += Math.floor(targetSampleRate * seg.pauseAfterSec);
    }
  }

  return audioBufferToWavBlob(outBuf);
}

// Split any paragraph cleanly into <= maxChars chunks without ever cutting words
function splitTextForZeroShot(rawText, maxChars = 255, defaultPauseSec = 0.40) {
  const cleaned = String(rawText || "")
    .replace(/\[Pause\s+([\d.]+)s\]/gi, "\n")
    .replace(/\[[A-Za-z0-9_\-\s]+\]/g, " ")
    .replace(/[ \t]+/g, " ")
    .trim();

  if (!cleaned) return [];
  if (cleaned.length <= maxChars) {
    return [{ text: cleaned, pauseAfterSec: defaultPauseSec }];
  }

  const paragraphs = cleaned.split(/\n+/).map(p => p.trim()).filter(Boolean);
  const segments = [];

  for (let pIdx = 0; pIdx < paragraphs.length; pIdx++) {
    const para = paragraphs[pIdx];
    const isLastPara = pIdx === paragraphs.length - 1;
    const paraPause = isLastPara ? defaultPauseSec : Math.max(defaultPauseSec, 0.65);

    if (para.length <= maxChars) {
      segments.push({ text: para, pauseAfterSec: paraPause });
      continue;
    }

    const sentences = para.split(/(?<=[.!?¡¿;:])\s+/).filter(Boolean);
    let buf = "";
    for (let sIdx = 0; sIdx < sentences.length; sIdx++) {
      const s = sentences[sIdx];
      if ((buf ? `${buf} ${s}` : s).length <= maxChars) {
        buf = buf ? `${buf} ${s}` : s;
      } else {
        if (buf) {
          segments.push({ text: buf, pauseAfterSec: defaultPauseSec });
          buf = "";
        }
        if (s.length <= maxChars) {
          buf = s;
        } else {
          const words = s.split(/\s+/);
          let wBuf = "";
          for (const w of words) {
            if ((wBuf ? `${wBuf} ${w}` : w).length <= maxChars) {
              wBuf = wBuf ? `${wBuf} ${w}` : w;
            } else {
              if (wBuf) segments.push({ text: wBuf, pauseAfterSec: 0.25 });
              wBuf = w;
            }
          }
          buf = wBuf;
        }
      }
    }
    if (buf) {
      segments.push({ text: buf, pauseAfterSec: paraPause });
    }
  }

  return segments;
}

// ============================================================================
// 3. ROBUST GRADIO 4/5 SSE PARSER & ZERO-SHOT CLOUD SPACES CLIENT
// ============================================================================
function buildHfHeaders(hfToken, extra = {}) {
  const headers = { ...extra };
  if (hfToken && hfToken.trim()) {
    headers["Authorization"] = `Bearer ${hfToken.trim()}`;
  }
  return headers;
}

async function fetchWithTimeout(url, options = {}, timeoutMs = GRADIO_CALL_TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } catch (err) {
    if (err && err.name === "AbortError") {
      throw new Error("Space externo saturado o en reposo (tiempo de espera agotado)");
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

// Parse Gradio 4/5 Server-Sent Events cleanly — NEVER leaks raw "null" errors!
function parseGradioSsePayload(sseBody) {
  const normalized = String(sseBody || "").replace(/\r\n/g, "\n");
  const blocks = normalized.split(/\n\n+/).map(b => b.trim()).filter(Boolean);

  let completedData = null;
  let errorMessage = null;

  for (const block of blocks) {
    let eventName = "";
    const dataLines = [];

    for (const line of block.split("\n")) {
      if (line.startsWith("event:")) {
        eventName = line.slice(6).trim().toLowerCase();
      } else if (line.startsWith("data:")) {
        dataLines.push(line.slice(5).trim());
      }
    }

    const rawData = dataLines.join("\n").trim();

    if (eventName === "error") {
      if (!rawData || rawData === "null" || rawData === "undefined" || rawData === "{}") {
        errorMessage = "Space externo saturado o en reposo";
      } else {
        try {
          const parsed = JSON.parse(rawData);
          if (parsed === null || parsed === undefined) {
            errorMessage = "Space externo saturado o en reposo";
          } else if (typeof parsed === "string") {
            errorMessage = parsed.trim() && parsed.trim() !== "null"
              ? parsed.trim()
              : "Space externo saturado o en reposo";
          } else {
            const candidate = parsed.message || parsed.error || parsed.detail || parsed.title || "";
            errorMessage = candidate && String(candidate) !== "null"
              ? String(candidate).slice(0, 160)
              : "Space externo saturado o en reposo";
          }
        } catch (_) {
          errorMessage = rawData.slice(0, 160) || "Space externo saturado o en reposo";
        }
      }
      if (/zerogpu|quota|gpu|limit|exceeded/i.test(errorMessage)) {
        errorMessage = "Space externo saturado o cuota ZeroGPU temporal alcanzada";
      }
    } else if (eventName === "complete") {
      if (!rawData || rawData === "null") {
        errorMessage = "Space externo saturado o en reposo (respuesta vacía)";
      } else {
        try {
          const parsed = JSON.parse(rawData);
          if (parsed === null || parsed === undefined) {
            errorMessage = "Space externo saturado o en reposo";
          } else {
            completedData = parsed;
          }
        } catch (_) {
          errorMessage = "Space externo devolvió una respuesta inválida";
        }
      }
    }
  }

  return { completedData, errorMessage };
}

async function uploadRefAudioToGradioSpace(baseUrl, wavBlob, voiceKey, hfToken = "") {
  const cacheKey = `${baseUrl}::${voiceKey}::${wavBlob.size}`;
  if (gradioUploadPathCache.has(cacheKey)) {
    return gradioUploadPathCache.get(cacheKey);
  }

  const form = new FormData();
  const safeFile = `${String(voiceKey || "ref").replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 28)}.wav`;
  form.append("files", wavBlob, safeFile);

  const res = await fetchWithTimeout(
    `${baseUrl}/gradio_api/upload`,
    {
      method: "POST",
      headers: buildHfHeaders(hfToken),
      body: form
    },
    25000
  );

  if (!res.ok) {
    throw new Error(`Space externo saturado o en reposo (HTTP ${res.status})`);
  }

  const uploadedPaths = await res.json().catch(() => null);
  if (!Array.isArray(uploadedPaths) || !uploadedPaths[0]) {
    throw new Error("Space externo saturado o en reposo (upload sin ruta)");
  }

  gradioUploadPathCache.set(cacheKey, uploadedPaths[0]);
  return uploadedPaths[0];
}

async function callGradioSseEndpoint(baseUrl, apiName, dataArray, hfToken = "") {
  const callRes = await fetchWithTimeout(
    `${baseUrl}/gradio_api/call/${apiName}`,
    {
      method: "POST",
      headers: buildHfHeaders(hfToken, { "Content-Type": "application/json" }),
      body: JSON.stringify({ data: dataArray })
    },
    25000
  );

  if (!callRes.ok) {
    throw new Error(`Space externo saturado o en reposo (HTTP ${callRes.status})`);
  }

  const callJson = await callRes.json().catch(() => null);
  const eventId = callJson && callJson.event_id;
  if (!eventId) {
    throw new Error("Space externo saturado o en reposo");
  }

  const sseRes = await fetchWithTimeout(
    `${baseUrl}/gradio_api/call/${apiName}/${eventId}`,
    { headers: buildHfHeaders(hfToken) },
    GRADIO_CALL_TIMEOUT_MS
  );

  if (!sseRes.ok) {
    throw new Error(`Space externo saturado o en reposo (SSE HTTP ${sseRes.status})`);
  }

  const sseBody = await sseRes.text();
  const { completedData, errorMessage } = parseGradioSsePayload(sseBody);

  if (errorMessage) {
    throw new Error(errorMessage);
  }
  if (!completedData) {
    throw new Error("Space externo saturado o en reposo");
  }

  const audioItem = Array.isArray(completedData) ? completedData[0] : completedData;
  const audioUrl =
    (audioItem && audioItem.url) ||
    (audioItem && audioItem.path ? `${baseUrl}/gradio_api/file=${audioItem.path}` : null);

  if (!audioUrl) {
    throw new Error("Space externo saturado o en reposo (sin audio generado)");
  }

  const audioResp = await fetchWithTimeout(audioUrl, { headers: buildHfHeaders(hfToken) }, 25000);
  if (!audioResp.ok) {
    throw new Error(`Space externo saturado o en reposo (descarga HTTP ${audioResp.status})`);
  }

  const blob = await audioResp.blob();
  if (!blob || blob.size < 1000) {
    throw new Error("Space externo saturado o en reposo (audio vacío)");
  }
  return blob;
}

export async function synthesizeWithZeroShotCloudSpaces({
  refAudioBlob,
  voiceId = "voice",
  targetText,
  language = "es",
  emotionalIntensity = 0.55,
  ratePct = 0,
  paragraphPauseSec = 0.45,
  hfToken = "",
  onStatusUpdate = null
}) {
  if (!refAudioBlob) {
    throw new Error("No hay audio de referencia para clonar el timbre real.");
  }

  // Mandatory pre-processing: max 15s WAV PCM Mono 24 kHz in memory!
  const norm = await normalizeAudioToCleanWav(refAudioBlob, MAX_REF_SECONDS);
  const langCode = (language || "es").toLowerCase().slice(0, 2);
  const isSpanish = langCode === "es" || langCode === "mu";

  const candidateSpaces = isSpanish
    ? ZERO_SHOT_CLOUD_SPACES
    : [ZERO_SHOT_CLOUD_SPACES[1]];

  const exaggeration = Number(Math.max(0.25, Math.min(0.85, 0.28 + emotionalIntensity * 0.36)).toFixed(2));
  const temperature = 0.72;
  const cfgw = Number(Math.max(0.35, Math.min(0.75, 0.56 - (ratePct / 100) * 0.25)).toFixed(2));
  const seed = 42;

  const segments = splitTextForZeroShot(targetText, 255, paragraphPauseSec);
  if (segments.length === 0) {
    throw new Error("El texto a sintetizar está vacío.");
  }

  let lastReason = "Space externo saturado o en reposo";

  for (const space of candidateSpaces) {
    try {
      if (onStatusUpdate) {
        onStatusUpdate("cloning", `⏳ Clonando timbre real en ${space.name}...`);
      }

      const uploadedPath = await uploadRefAudioToGradioSpace(
        space.baseUrl,
        norm.wavBlob,
        voiceId,
        hfToken
      );

      const fileObj = {
        path: uploadedPath,
        orig_name: `${voiceId}_ref_15s.wav`,
        mime_type: "audio/wav",
        meta: { _type: "gradio.FileData" }
      };

      const generatedSegments = [];

      for (let i = 0; i < segments.length; i++) {
        const seg = segments[i];
        if (onStatusUpdate && segments.length > 1) {
          onStatusUpdate("cloning", `⏳ Clonando timbre real (${i + 1}/${segments.length}) · ${space.name}...`);
        }

        const dataPayload = space.hasLanguageParam
          ? [seg.text, isSpanish ? "es" : langCode, fileObj, exaggeration, temperature, seed, cfgw]
          : [seg.text, fileObj, exaggeration, temperature, seed, cfgw];

        let segBlob;
        try {
          segBlob = await callGradioSseEndpoint(space.baseUrl, space.apiName, dataPayload, hfToken);
        } catch (segErr) {
          if (/not found|no such file|404/i.test(segErr.message)) {
            gradioUploadPathCache.delete(`${space.baseUrl}::${voiceId}::${norm.wavBlob.size}`);
            const freshPath = await uploadRefAudioToGradioSpace(space.baseUrl, norm.wavBlob, voiceId, hfToken);
            fileObj.path = freshPath;
            segBlob = await callGradioSseEndpoint(space.baseUrl, space.apiName, dataPayload, hfToken);
          } else {
            throw segErr;
          }
        }

        generatedSegments.push({ blob: segBlob, pauseAfterSec: seg.pauseAfterSec });
      }

      const finalWavBlob = await concatenateAudioBlobsWithPauses(generatedSegments, 24000);
      if (onStatusUpdate) {
        onStatusUpdate("active", `🟢 Clon Real Idéntico (${space.name})`);
      }

      return {
        blob: finalWavBlob,
        ext: "wav",
        engineLabel: `Clon Real Zero-Shot (${space.name})`,
        mode: "active"
      };
    } catch (err) {
      lastReason = err && err.message ? err.message : "Space externo saturado o en reposo";
      console.info(`[Zero-Shot] ${space.id}: ${lastReason}`);
      gradioUploadPathCache.delete(`${space.baseUrl}::${voiceId}::${norm.wavBlob.size}`);
    }
  }

  throw new Error(lastReason);
}

// ============================================================================
// 4. REAL ACOUSTIC PROFILER (F0 AUTOCORRELATION + FORMANT BRIGHTNESS + CADENCE)
// ============================================================================
export async function analyzeVoiceReferenceAudio(fileOrBlob) {
  const arrBuf = await fileOrBlob.arrayBuffer();
  const audioCtx = new (window.AudioContext || window.webkitAudioContext)();
  let decoded;
  try {
    decoded = await audioCtx.decodeAudioData(arrBuf);
  } finally {
    try { await audioCtx.close(); } catch (_) {}
  }

  const sr = decoded.sampleRate;
  const ch = decoded.getChannelData(0);
  const durationSec = Number(decoded.duration.toFixed(1));

  const maxSamples = Math.min(ch.length, sr * 15);
  const frameSize = Math.floor(sr * 0.045);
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

  f0Values.sort((a, b) => a - b);
  const medianF0 = f0Values.length > 0 ? Math.round(f0Values[Math.floor(f0Values.length * 0.5)]) : 155;

  const sortedRms = rmsValues.filter(v => v > 0.002).sort((a, b) => a - b);
  const lowRms = sortedRms[Math.floor(sortedRms.length * 0.1)] || 0.005;
  const highRms = sortedRms[Math.floor(sortedRms.length * 0.9)] || 0.1;
  const dynamicRangeDb = Math.round(20 * Math.log10(Math.max(1.1, highRms / Math.max(0.0005, lowRms))));

  const avgZcr = zcrValues.length > 0 ? zcrValues.reduce((a, b) => a + b, 0) / zcrValues.length : 1200;
  const voiceActivityRatio = totalFrames > 0 ? activeFrames / totalFrames : 0.65;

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
  } else if (medianF0 <= 125) {
    detectedAge = "Mayor";
    recommendedDsp = "fray_agustin";
    recommendedBaseModel = "es_ES-davefx-medium";
    recommendedSpeakerId = 0;
  } else if (detectedGender === "Femenino" && medianF0 <= 188 && avgZcr < 1150) {
    detectedAge = "Mayor";
    recommendedDsp = "warm";
    recommendedBaseModel = "es_AR-daniela-high";
    recommendedSpeakerId = 0;
  } else if (avgZcr < 1050) {
    recommendedDsp = "warm";
  }

  // Keep local fallback pitch at 0Hz (ZERO destructive detune/pitch shifting!)
  const recommendedPitchHz = 0;
  const recommendedRatePct = voiceActivityRatio > 0.78 ? 2 : voiceActivityRatio < 0.60 ? -9 : -4;
  const formantWarmthGain = 0;
  const presenceGain = 0;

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
  const minLag = Math.floor(sampleRate / 420);
  const maxLag = Math.min(Math.floor(sampleRate / 70), Math.floor(size / 2));

  let bestLag = -1;
  let bestCorr = 0;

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
// 5. LIVE MICROPHONE RECORDER WITH REAL-TIME WAVEFORM VISUALIZER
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
// 6. PRIORITY 1: NOIZ.AI VOICE CLONE API (15s WAV 24kHz + Natural Fidelity-v3)
// ============================================================================
export async function cloneVoiceOnNoizApi({ apiKey, wavBlob, displayName, language = "es", denoise = true, customProxyBase = "" }) {
  if (!apiKey || !apiKey.trim()) {
    throw new Error("No hay API Key de Noiz.ai configurada.");
  }

  // Always normalize & trim to max 15s WAV PCM Mono 24 kHz before uploading
  const norm = await normalizeAudioToCleanWav(wavBlob, MAX_REF_SECONDS);

  const form = new FormData();
  form.append("file", norm.wavBlob, `${(displayName || "cloned_voice").replace(/[^a-zA-Z0-9_-]/g, "_")}_15s.wav`);
  form.append("display_name", displayName || "Voz Clonada");
  form.append("language", language);
  form.append("denoise", String(denoise));

  const targetUrl = customProxyBase
    ? `${customProxyBase.replace(/\/$/, "")}/api/noiz/clone-voice`
    : "https://noiz.ai/v1/voices";

  const headers = customProxyBase
    ? { "X-Noiz-Api-Key": apiKey.trim() }
    : { Authorization: apiKey.trim() };

  const res = await fetchWithTimeout(
    targetUrl,
    {
      method: "POST",
      headers,
      body: form
    },
    30000
  );

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(`Noiz Clone API HTTP ${res.status}: ${errText.slice(0, 140)}`);
  }

  const data = await res.json();
  const voiceId =
    data.voice_id ||
    (data.data && data.data.voice_id) ||
    (data.voice && data.voice.voice_id);

  if (!voiceId) {
    throw new Error("Noiz.ai no devolvió un voice_id válido.");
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
  modelId = "Natural Fidelity-v3",
  speed = 0.91,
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
  form.append("model_id", modelId || "Natural Fidelity-v3");
  form.append("speed", String(Math.max(0.5, Math.min(2.0, Number(speed) || 1.0))));
  form.append("output_format", outputFormat === "mp3" ? "mp3" : "wav");
  form.append("similarity_enh", String(Boolean(similarityEnh)));
  if (trimSilence) form.append("trim_silence", "true");
  if (emo) form.append("emo", typeof emo === "string" ? emo : JSON.stringify(emo));

  if (voiceId) {
    form.append("voice_id", voiceId);
  } else if (referenceBlob) {
    const norm = await normalizeAudioToCleanWav(referenceBlob, MAX_REF_SECONDS);
    form.append("file", norm.wavBlob, "reference_15s.wav");
  }

  const targetUrl = customProxyBase
    ? `${customProxyBase.replace(/\/$/, "")}/api/noiz/tts-clone`
    : "https://noiz.ai/v1/text-to-speech";

  const headers = customProxyBase
    ? { "X-Noiz-Api-Key": apiKey.trim() }
    : { Authorization: apiKey.trim() };

  const res = await fetchWithTimeout(
    targetUrl,
    {
      method: "POST",
      headers,
      body: form
    },
    35000
  );

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(`Noiz TTS API HTTP ${res.status}: ${errText.slice(0, 140)}`);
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
// 7. CUSTOM ZERO-SHOT CLONING ENDPOINT (F5-TTS / XTTS-v2 / FISH-SPEECH / GRADIO 4-5)
// ============================================================================
export async function synthesizeWithCustomZeroShotEndpoint({
  endpointUrl,
  refAudioBlob,
  refText = "",
  targetText,
  speed = 0.91,
  language = "es",
  hfToken = ""
}) {
  if (!endpointUrl || !endpointUrl.trim()) {
    throw new Error("URL de motor de clonación propio no configurada.");
  }

  const cleanUrl = endpointUrl.trim().replace(/\/$/, "");
  // Mandatory pre-processing: max 15s WAV PCM Mono 24 kHz before sending!
  const norm = await normalizeAudioToCleanWav(refAudioBlob, MAX_REF_SECONDS);

  // Auto-detect Gradio 4/5 Space URL
  if (cleanUrl.includes(".hf.space") && !cleanUrl.includes("/api/predict")) {
    const infoRes = await fetchWithTimeout(`${cleanUrl}/gradio_api/info`, { headers: buildHfHeaders(hfToken) }, 15000);
    if (infoRes.ok) {
      const info = await infoRes.json();
      const endpoints = info.named_endpoints || {};
      const epKey = Object.keys(endpoints).find(k => /generate|predict|clone|infer|tts/i.test(k)) || Object.keys(endpoints)[0];
      if (epKey) {
        const apiName = epKey.replace(/^\//, "");
        const params = endpoints[epKey].parameters || [];
        const uploadedPath = await uploadRefAudioToGradioSpace(cleanUrl, norm.wavBlob, "custom_ref", hfToken);
        const fileObj = { path: uploadedPath, orig_name: "ref_15s.wav", mime_type: "audio/wav", meta: { _type: "gradio.FileData" } };

        const dataArr = params.map(p => {
          const pName = (p.parameter_name || "").toLowerCase();
          if (p.component === "Audio" || pName.includes("audio") || pName.includes("ref_audio")) return fileObj;
          if (pName.includes("ref_text")) return refText || "";
          if (pName.includes("lang")) return (language || "es").slice(0, 2);
          if (pName.includes("text") || pName.includes("gen_text")) return targetText;
          if (pName.includes("speed")) return Number(speed) || 1.0;
          if (p.parameter_has_default) return p.parameter_default;
          return "";
        });

        const blob = await callGradioSseEndpoint(cleanUrl, apiName, dataArr, hfToken);
        return {
          blob,
          ext: "wav",
          engineLabel: `Clon Real Externo (${new URL(cleanUrl).hostname})`
        };
      }
    }
  }

  const refAudioBase64 = await blobToBase64(norm.wavBlob);

  // Legacy Gradio v3 /api/predict format
  if (cleanUrl.includes("/api/predict")) {
    const res = await fetchWithTimeout(
      cleanUrl,
      {
        method: "POST",
        headers: buildHfHeaders(hfToken, { "Content-Type": "application/json" }),
        body: JSON.stringify({
          data: [
            `data:audio/wav;base64,${refAudioBase64}`,
            refText || "",
            targetText,
            Number(speed) || 1.0
          ]
        })
      },
      GRADIO_CALL_TIMEOUT_MS
    );
    if (!res.ok) throw new Error(`Space externo saturado o en reposo (HTTP ${res.status})`);
    const json = await res.json();
    const outItem = Array.isArray(json.data) ? json.data[0] : null;
    if (outItem && typeof outItem === "string" && outItem.startsWith("data:audio")) {
      return { blob: base64ToBlob(outItem, "audio/wav"), ext: "wav", engineLabel: "Clon Neuronal Externo (Gradio)" };
    }
    if (outItem && outItem.url) {
      const audioResp = await fetchWithTimeout(outItem.url, {}, 25000);
      return { blob: await audioResp.blob(), ext: "wav", engineLabel: "Clon Neuronal Externo (Gradio)" };
    }
    throw new Error("Space externo saturado o en reposo");
  }

  // Standard REST Zero-Shot Cloning contract
  const postUrl = cleanUrl.endsWith("/clone") || cleanUrl.endsWith("/tts") || cleanUrl.includes("/api/")
    ? cleanUrl
    : `${cleanUrl}/tts_clone`;

  let res;
  try {
    res = await fetchWithTimeout(
      postUrl,
      {
        method: "POST",
        headers: buildHfHeaders(hfToken, { "Content-Type": "application/json" }),
        body: JSON.stringify({
          ref_audio_base64: refAudioBase64,
          ref_text: refText || "",
          target_text: targetText,
          speed: Number(speed) || 1.0,
          language
        })
      },
      GRADIO_CALL_TIMEOUT_MS
    );
    if (res.status === 404 && postUrl !== cleanUrl) {
      res = await fetchWithTimeout(
        cleanUrl,
        {
          method: "POST",
          headers: buildHfHeaders(hfToken, { "Content-Type": "application/json" }),
          body: JSON.stringify({
            ref_audio_base64: refAudioBase64,
            ref_text: refText || "",
            target_text: targetText,
            speed: Number(speed) || 1.0,
            language
          })
        },
        GRADIO_CALL_TIMEOUT_MS
      );
    }
  } catch (networkErr) {
    throw new Error(`Motor propio no disponible (${cleanUrl}): ${networkErr.message}`);
  }

  if (!res.ok) {
    throw new Error(`Motor Zero-Shot propio no respondió (HTTP ${res.status})`);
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
    const audioResp = await fetchWithTimeout(resolvedUrl, {}, 25000);
    return {
      blob: await audioResp.blob(),
      ext: resolvedUrl.includes(".mp3") ? "mp3" : "wav",
      engineLabel: "Clon Neuronal Activo (F5-TTS / XTTS)"
    };
  }

  throw new Error("El endpoint de clonación respondió sin audio WAV/Base64.");
}
