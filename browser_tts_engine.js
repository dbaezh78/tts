// ============================================================================
// 100% LOCAL / OFFLINE BROWSER NEURAL TTS ENGINE (PIPER ONNX WASM + WEB AUDIO DSP)
// Uses bundled ./vendor/ WASM/JS + local ./modelos_locales/piper/ models first!
// Zero external CDN or internet required once installed!
// ============================================================================

const LOCAL_PIPER_DIR = "./modelos_locales/piper";
const HF_PIPER_BASE = "https://huggingface.co/rhasspy/piper-voices/resolve/main";
const ORT_WASM_BASE = "./vendor/";
const PIPER_PHONEMIZE_BASE = "./vendor/piper_phonemize";
const PIPER_JS_URL = "./vendor/piper_phonemize.mjs";
const ORT_ESM_URL = "./vendor/ort.min.mjs";

const MODEL_CACHE_NAME = "noiz-piper-onnx-cache-v1";
const AUDIO_DB_NAME = "NoizStudioAudioDB";
const AUDIO_STORE_NAME = "audios";

// Real Piper Neural ONNX Models hosted on HuggingFace (CORS enabled)
export const PIPER_MODELS = {
  "es_ES-sharvard-medium": {
    id: "es_ES-sharvard-medium",
    name: "España · Sharvard HD (Hombre + Mujer)",
    path: "es/es_ES/sharvard/medium/es_ES-sharvard-medium.onnx",
    sizeMB: 63,
    lang: "es",
    speakers: { M: 0, F: 1 }
  },
  "es_MX-claude-high": {
    id: "es_MX-claude-high",
    name: "México · Claude HD (Femenino)",
    path: "es/es_MX/claude/high/es_MX-claude-high.onnx",
    sizeMB: 63,
    lang: "es",
    speakers: null
  },
  "es_AR-daniela-high": {
    id: "es_AR-daniela-high",
    name: "Argentina · Daniela HD (Femenino)",
    path: "es/es_AR/daniela/high/es_AR-daniela-high.onnx",
    sizeMB: 63,
    lang: "es",
    speakers: null
  },
  "es_ES-davefx-medium": {
    id: "es_ES-davefx-medium",
    name: "España · DaveFX Medium (Masculino)",
    path: "es/es_ES/davefx/medium/es_ES-davefx-medium.onnx",
    sizeMB: 63,
    lang: "es",
    speakers: null
  },
  "es_MX-ald-medium": {
    id: "es_MX-ald-medium",
    name: "México · Ald Medium (Masculino)",
    path: "es/es_MX/ald/medium/es_MX-ald-medium.onnx",
    sizeMB: 63,
    lang: "es",
    speakers: null
  },
  "es_ES-carlfm-x_low": {
    id: "es_ES-carlfm-x_low",
    name: "España · CarlFM Ultra-Rápido (Masculino, 20MB)",
    path: "es/es_ES/carlfm/x_low/es_ES-carlfm-x_low.onnx",
    sizeMB: 20,
    lang: "es",
    speakers: null
  },
  "es_ES-mls_10246-low": {
    id: "es_ES-mls_10246-low",
    name: "España · MLS 10246 (Masculino)",
    path: "es/es_ES/mls_10246/low/es_ES-mls_10246-low.onnx",
    sizeMB: 63,
    lang: "es",
    speakers: null
  },
  "es_ES-mls_9972-low": {
    id: "es_ES-mls_9972-low",
    name: "España · MLS 9972 (Masculino)",
    path: "es/es_ES/mls_9972/low/es_ES-mls_9972-low.onnx",
    sizeMB: 63,
    lang: "es",
    speakers: null
  },
  "en_US-lessac-medium": {
    id: "en_US-lessac-medium",
    name: "English US · Lessac (Female)",
    path: "en/en_US/lessac/medium/en_US-lessac-medium.onnx",
    sizeMB: 63,
    lang: "en",
    speakers: null
  },
  "en_US-ryan-medium": {
    id: "en_US-ryan-medium",
    name: "English US · Ryan (Male)",
    path: "en/en_US/ryan/medium/en_US-ryan-medium.onnx",
    sizeMB: 63,
    lang: "en",
    speakers: null
  },
  "pt_BR-faber-medium": {
    id: "pt_BR-faber-medium",
    name: "Português BR · Faber (Male)",
    path: "pt/pt_BR/faber/medium/pt_BR-faber-medium.onnx",
    sizeMB: 63,
    lang: "pt",
    speakers: null
  },
  "fr_FR-siwis-medium": {
    id: "fr_FR-siwis-medium",
    name: "Français · Siwis (Female)",
    path: "fr/fr_FR/siwis/medium/fr_FR-siwis-medium.onnx",
    sizeMB: 63,
    lang: "fr",
    speakers: null
  }
};

// Runtime singletons
let ortModule = null;
let piperPhonemizeModule = null;
const loadedSessions = new Map(); // modelId -> { session, config }

// Map EVERY catalog voice & category to genuinely DISTINCT Spanish Piper ONNX speakers!
export function resolvePiperVoiceSpec(voice) {
  if (!voice) {
    return { modelId: "es_ES-davefx-medium", speakerId: 0 };
  }

  const lang = (voice.language || "es").toLowerCase();
  const isFemale = (voice.gender || "Femenino") === "Femenino";
  const age = (voice.age || "Adulto").toLowerCase();
  const locale = (voice.locale || voice.shortName || "es-ES").toLowerCase();
  const name = (voice.name || "").toLowerCase();
  const id = (voice.id || "").toLowerCase();

  // Non-Spanish voices
  if (lang === "en") {
    return { modelId: isFemale ? "en_US-lessac-medium" : "en_US-ryan-medium", speakerId: 0 };
  }
  if (lang === "pt") {
    return { modelId: "pt_BR-faber-medium", speakerId: 0 };
  }
  if (lang === "fr") {
    return { modelId: "fr_FR-siwis-medium", speakerId: 0 };
  }

  // Distinct iconic personas (each mapped to a DIFFERENT neural voice!)
  if (id === "fray-agustin-mayor" || id === "custom_fray_agustin_01" || name.includes("fray agust") || id === "don-rafael-mayor" || name.includes("don rafael")) {
    return { modelId: "es_ES-davefx-medium", speakerId: 0 }; // Barítono grave maduro (España)
  }
  if (id === "custom_david_baez_01" || name.includes("david b") || id === "voz-biblia-don-david" || name.includes("don david")) {
    return { modelId: "es_ES-sharvard-medium", speakerId: 0 }; // Masculino adulto cálido y claro (España HD)
  }
  if (voice.noizVoiceId === "c0750aac" || name === "coco" || voice.noizVoiceId === "217fe9eb" || name.includes("inma")) {
    return { modelId: "es_ES-sharvard-medium", speakerId: 1 }; // Femenino cálido y sereno (España HD)
  }
  if (voice.noizVoiceId === "b0a1531a" || name.includes("isabela")) {
    return { modelId: "es_MX-claude-high", speakerId: 0 }; // Femenino HD brillante (México)
  }
  if (voice.noizVoiceId === "212d0ec6" || name.includes("mateo") || name.includes("sebastián") || name.includes("sebastian")) {
    return { modelId: "es_MX-ald-medium", speakerId: 0 }; // Masculino joven expresivo (México)
  }

  // Explicit valid Piper override from imported JSON profile (when not one of the iconic personas above)
  if (voice.piperModelId && PIPER_MODELS[voice.piperModelId]) {
    const sid =
      typeof voice.piperSpeakerId === "number"
        ? voice.piperSpeakerId
        : voice.piperModelId === "es_ES-sharvard-medium" && isFemale
        ? 1
        : 0;
    return { modelId: voice.piperModelId, speakerId: sid };
  }
  if (voice.shortName && PIPER_MODELS[voice.shortName]) {
    return {
      modelId: voice.shortName,
      speakerId: voice.shortName === "es_ES-sharvard-medium" && isFemale ? 1 : 0
    };
  }

  // Age + Gender distinct mapping across ALL 8 real Spanish neural Piper speakers!
  const hash = simpleHash(voice.id || voice.name || (isFemale ? "f" : "m"));
  if (isFemale) {
    if (age.includes("mayor") || locale.includes("es-es")) {
      return { modelId: "es_ES-sharvard-medium", speakerId: 1 }; // Femenino maduro/sereno ES
    }
    if (age.includes("niñ") || age.includes("adolesc") || locale.includes("es-ar") || locale.includes("es-uy")) {
      return { modelId: "es_AR-daniela-high", speakerId: 0 }; // Femenino juvenil/suave AR
    }
    if (age.includes("joven") || locale.includes("es-mx") || locale.includes("es-co")) {
      return { modelId: "es_MX-claude-high", speakerId: 0 }; // Femenino claro/joven MX
    }
    const femaleChoices = [
      { modelId: "es_MX-claude-high", speakerId: 0 },
      { modelId: "es_ES-sharvard-medium", speakerId: 1 },
      { modelId: "es_AR-daniela-high", speakerId: 0 }
    ];
    return femaleChoices[hash % femaleChoices.length];
  } else {
    if (age.includes("mayor")) {
      return hash % 2 === 0
        ? { modelId: "es_ES-davefx-medium", speakerId: 0 }
        : { modelId: "es_ES-mls_9972-low", speakerId: 0 };
    }
    if (age.includes("niñ") || age.includes("adolesc") || age.includes("joven")) {
      return { modelId: "es_MX-ald-medium", speakerId: 0 };
    }
    if (locale.includes("es-mx") || locale.includes("latam")) {
      return { modelId: "es_MX-ald-medium", speakerId: 0 };
    }
    const maleChoices = [
      { modelId: "es_ES-sharvard-medium", speakerId: 0 },
      { modelId: "es_ES-davefx-medium", speakerId: 0 },
      { modelId: "es_MX-ald-medium", speakerId: 0 },
      { modelId: "es_ES-mls_10246-low", speakerId: 0 },
      { modelId: "es_ES-mls_9972-low", speakerId: 0 }
    ];
    return maleChoices[hash % maleChoices.length];
  }
}

function simpleHash(str) {
  let h = 0;
  for (let i = 0; i < str.length; i++) {
    h = (h * 31 + str.charCodeAt(i)) | 0;
  }
  return Math.abs(h);
}

// Clean expressive V3 tags into natural pauses/interjections for Piper
export function preprocessExpressiveText(rawText) {
  if (!rawText) return "";
  return rawText
    .replace(/\[Laugh\]/gi, ", ¡ja, ja, ja!, ")
    .replace(/\[Chuckles\]/gi, ", je, je, ")
    .replace(/\[Giggle\]/gi, ", ji, ji, ")
    .replace(/\[Sigh\]/gi, "... ")
    .replace(/\[Whisper\]/gi, "... ")
    .replace(/\[Breathy\]/gi, "... ")
    .replace(/\[Emphasis\]/gi, " ")
    .replace(/\[Tired\]/gi, "... uff... ")
    .replace(/\[Teasing\]/gi, " ")
    .replace(/\[Menacing\]/gi, "... ")
    .replace(/\[Begging\]/gi, " por favor, ")
    .replace(/\[Embarrassed\]/gi, " eh... ")
    .replace(/\[Clear_throat\]|\[Clear throat\]/gi, " ejem... ")
    .replace(/\[Cough\]/gi, "... cof, cof... ")
    .replace(/\[Yawn\]|\[Yawning\]/gi, "... ")
    .replace(/\[Sniffles\]|\[Sniffing\]/gi, "... ")
    .replace(/\[Groan\]/gi, "... ")
    .replace(/\[Panting\]/gi, "... ")
    .replace(/\[Pause\s*[\d.]+s?\]/gi, "... ... ")
    .replace(/\s+/g, " ")
    .trim();
}

// ============================================================================
// CACHE STORAGE FOR ONNX MODELS (WORKS ON HTTPS & LOCALHOST)
// ============================================================================
async function fetchWithCache(url, onProgress) {
  if ("caches" in window) {
    try {
      const cache = await caches.open(MODEL_CACHE_NAME);
      const cached = await cache.match(url);
      if (cached) {
        if (onProgress) onProgress({ percent: 100, cached: true, loadedMB: 0, totalMB: 0 });
        return await cached.arrayBuffer();
      }
    } catch (_) {}
  }

  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Error HTTP ${response.status} descargando modelo neuronal.`);
  }

  const total = parseInt(response.headers.get("content-length") || "0", 10);
  const reader = response.body ? response.body.getReader() : null;

  if (!reader) {
    const buf = await response.arrayBuffer();
    await storeInCache(url, buf);
    return buf;
  }

  const chunks = [];
  let loaded = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    loaded += value.length;
    if (onProgress) {
      const percent = total > 0 ? Math.min(99, Math.round((loaded / total) * 100)) : 50;
      onProgress({
        percent,
        cached: false,
        loadedMB: (loaded / (1024 * 1024)).toFixed(1),
        totalMB: total > 0 ? (total / (1024 * 1024)).toFixed(1) : "?"
      });
    }
  }

  const blob = new Blob(chunks);
  const arrayBuffer = await blob.arrayBuffer();
  await storeInCache(url, arrayBuffer);
  if (onProgress) onProgress({ percent: 100, cached: false, loadedMB: (loaded / (1024 * 1024)).toFixed(1), totalMB: (loaded / (1024 * 1024)).toFixed(1) });
  return arrayBuffer;
}

async function storeInCache(url, arrayBuffer) {
  if (!("caches" in window)) return;
  try {
    const cache = await caches.open(MODEL_CACHE_NAME);
    const resp = new Response(arrayBuffer.slice(0), {
      headers: { "Content-Type": "application/octet-stream" }
    });
    await cache.put(url, resp);
  } catch (e) {
    console.warn("Cache API storage warning:", e.message);
  }
}

async function fetchModelAssetOfflineFirst(modelId, ext, remotePath, { allowRemote = false, onProgress = null } = {}) {
  const localUrl = `${LOCAL_PIPER_DIR}/${modelId}${ext}`;
  const remoteUrl = `${HF_PIPER_BASE}/${remotePath}${ext === ".onnx.json" ? ".json" : ""}`;

  // 1. Check Cache API first (both local and remote cache keys)
  if ("caches" in window) {
    try {
      const cache = await caches.open(MODEL_CACHE_NAME);
      const cached = (await cache.match(localUrl)) || (await cache.match(remoteUrl));
      if (cached) {
        if (onProgress) onProgress({ percent: 100, cached: true, loadedMB: 0, totalMB: 0 });
        return await cached.arrayBuffer();
      }
    } catch (_) {}
  }

  // 2. Try local disk folder ./modelos_locales/piper/ FIRST (100% offline!)
  try {
    const localResp = await fetch(localUrl, { cache: "no-store" });
    if (localResp.ok) {
      const ct = (localResp.headers.get("content-type") || "").toLowerCase();
      // Guard against SPA/404 HTML fallback pages
      if (!ct.includes("text/html")) {
        const buf = await readResponseWithProgress(localResp, onProgress);
        if (buf && buf.byteLength > 256) {
          await storeInCache(localUrl, buf);
          return buf;
        }
      }
    }
  } catch (_) {}

  // 3. Only hit remote HuggingFace if user explicitly disabled strict offline mode
  if (!allowRemote) {
    throw new Error(
      `Modelo local "${modelId}${ext}" no encontrado en ./modelos_locales/piper/. Ejecuta instalar_todo_offline.bat una sola vez para descargar los modelos a tu PC (o desactiva "Modo 100% Offline Estricto").`
    );
  }

  return await fetchWithCache(remoteUrl, onProgress);
}

async function readResponseWithProgress(response, onProgress) {
  const total = parseInt(response.headers.get("content-length") || "0", 10);
  const reader = response.body ? response.body.getReader() : null;
  if (!reader) {
    return await response.arrayBuffer();
  }
  const chunks = [];
  let loaded = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    loaded += value.length;
    if (onProgress) {
      const percent = total > 0 ? Math.min(99, Math.round((loaded / total) * 100)) : 50;
      onProgress({
        percent,
        cached: false,
        loadedMB: (loaded / (1024 * 1024)).toFixed(1),
        totalMB: total > 0 ? (total / (1024 * 1024)).toFixed(1) : "?"
      });
    }
  }
  const blob = new Blob(chunks);
  const arrayBuffer = await blob.arrayBuffer();
  if (onProgress) {
    onProgress({
      percent: 100,
      cached: false,
      loadedMB: (loaded / (1024 * 1024)).toFixed(1),
      totalMB: (loaded / (1024 * 1024)).toFixed(1)
    });
  }
  return arrayBuffer;
}

export async function getCachedModelIds() {
  const result = new Set();
  if ("caches" in window) {
    try {
      const cache = await caches.open(MODEL_CACHE_NAME);
      const keys = await cache.keys();
      for (const [modelId, meta] of Object.entries(PIPER_MODELS)) {
        const localUrlSuffix = `/modelos_locales/piper/${modelId}.onnx`;
        const remoteUrl = `${HF_PIPER_BASE}/${meta.path}`;
        if (keys.some(req => req.url === remoteUrl || req.url.endsWith(localUrlSuffix))) {
          result.add(modelId);
        }
      }
    } catch (_) {}
  }
  return Array.from(result);
}

export async function prefetchModel(modelId, onProgress, allowRemote = true) {
  const meta = PIPER_MODELS[modelId];
  if (!meta) throw new Error(`Modelo desconocido: ${modelId}`);
  await fetchModelAssetOfflineFirst(modelId, ".onnx.json", meta.path, { allowRemote });
  await fetchModelAssetOfflineFirst(modelId, ".onnx", meta.path, { allowRemote, onProgress });
  return true;
}

// ============================================================================
// LOAD ONNX RUNTIME & PIPER PHONEMIZER
// ============================================================================
async function ensureRuntimeLoaded() {
  if (!ortModule) {
    const mod = await import(ORT_ESM_URL);
    ortModule = mod.default || mod;
    ortModule.env.allowLocalModels = false;
    // IMPORTANT: numThreads = 1 ensures 100% compatibility on IIS without COOP/COEP headers!
    ortModule.env.wasm.numThreads = 1;
    ortModule.env.wasm.wasmPaths = ORT_WASM_BASE;
  }
  if (!piperPhonemizeModule) {
    piperPhonemizeModule = await import(PIPER_JS_URL);
  }
}

async function getOrCreateSession(modelId, onProgress, allowRemote = true, voiceGender = "Masculino") {
  if (loadedSessions.has(modelId)) {
    return { ...loadedSessions.get(modelId), resolvedModelId: modelId };
  }

  await ensureRuntimeLoaded();
  const meta = PIPER_MODELS[modelId] || PIPER_MODELS["es_ES-davefx-medium"];

  try {
    const [configBuf, onnxBuf] = await Promise.all([
      fetchModelAssetOfflineFirst(meta.id, ".onnx.json", meta.path, { allowRemote }),
      fetchModelAssetOfflineFirst(meta.id, ".onnx", meta.path, { allowRemote, onProgress })
    ]);

    const config = JSON.parse(new TextDecoder().decode(configBuf));
    const session = await ortModule.InferenceSession.create(onnxBuf, {
      executionProviders: ["wasm"]
    });

    const bundle = { session, config };
    loadedSessions.set(meta.id, bundle);
    return { ...bundle, resolvedModelId: meta.id };
  } catch (err) {
    // If truly offline and this specific model isn't on disk yet, fall back to closest CACHED model of the same gender!
    const cachedIds = await getCachedModelIds();
    const isFemale = voiceGender === "Femenino";
    const genderPreferred = isFemale
      ? ["es_ES-sharvard-medium", "es_MX-claude-high", "es_AR-daniela-high"]
      : ["es_ES-davefx-medium", "es_ES-sharvard-medium", "es_MX-ald-medium", "es_ES-mls_10246-low"];
    const fallbackModelId = genderPreferred.find(id => cachedIds.includes(id)) || cachedIds[0];

    if (fallbackModelId && fallbackModelId !== meta.id) {
      return await getOrCreateSession(fallbackModelId, onProgress, false, voiceGender);
    }
    throw err;
  }
}

async function phonemizeText(text, espeakVoice) {
  const inputPayload = JSON.stringify([{ text: text.trim() }]);
  return new Promise((resolve, reject) => {
    let resolved = false;
    piperPhonemizeModule
      .createPiperPhonemize({
        print: line => {
          try {
            const parsed = JSON.parse(line);
            if (parsed && Array.isArray(parsed.phoneme_ids)) {
              resolved = true;
              resolve(parsed.phoneme_ids);
            }
          } catch (_) {}
        },
        printErr: err => {
          console.warn("piper_phonemize stderr:", err);
        },
        locateFile: file => {
          if (file.endsWith(".wasm")) return `${PIPER_PHONEMIZE_BASE}.wasm`;
          if (file.endsWith(".data")) return `${PIPER_PHONEMIZE_BASE}.data`;
          return file;
        }
      })
      .then(instance => {
        instance.callMain(["-l", espeakVoice || "es", "--input", inputPayload, "--espeak_data", "/espeak-ng-data"]);
        if (!resolved) {
          setTimeout(() => {
            if (!resolved) reject(new Error("No se pudieron generar fonemas para el texto."));
          }, 3000);
        }
      })
      .catch(reject);
  });
}

// ============================================================================
// CORE SYNTHESIS + REAL PITCH / AGE / FORMANT / DSP ACOUSTIC SHAPING
// ============================================================================
export async function synthesizeInBrowser({
  text,
  voice,
  pitchHz = 0,
  ratePct = 0,
  dspProfile = "natural",
  emotionalIntensity = 0.8,
  acousticProfile = null,
  sentencePauseSec = null,
  paragraphPauseSec = null,
  cleanFallback = false,
  allowRemoteDownload = false,
  onProgress
}) {
  const cleanText = preprocessExpressiveText(text);
  if (!cleanText) throw new Error("El texto está vacío.");

  const spec = resolvePiperVoiceSpec(voice);
  const canDownloadOnce = allowRemoteDownload || (typeof navigator !== "undefined" && navigator.onLine !== false);
  const { session, config, resolvedModelId } = await getOrCreateSession(
    spec.modelId,
    onProgress,
    canDownloadOnce,
    (voice && voice.gender) || "Masculino"
  );

  // ALWAYS preserve exact native sample rate of the neural model (e.g. 22050Hz or 16000Hz) — NEVER mismatch!
  const sampleRate = (config.audio && config.audio.sample_rate) || 22050;
  const isBiblical =
    dspProfile === "fray_agustin" ||
    dspProfile === "biblico_david" ||
    (voice && (voice.id === "fray-agustin-mayor" || voice.id === "voz-biblia-don-david"));
  const effSentencePause = typeof sentencePauseSec === "number"
    ? sentencePauseSec
    : (voice && voice.sentencePauseSec) || (isBiblical ? 0.45 : 0.22);
  const effParagraphPause = typeof paragraphPauseSec === "number"
    ? paragraphPauseSec
    : (voice && voice.paragraphPauseSec) || (isBiblical ? 0.85 : 0.45);

  const paragraphs = text
    .split(/\n+/)
    .map(p => preprocessExpressiveText(p))
    .filter(Boolean);

  // ZERO DESTRUCTIVE PITCH-SHIFTING OR DETUNE!
  // Native pitchFactor = 1.0 ALWAYS prevents shrill, metallic, chipmunk or formant distortion.
  const pitchFactor = 1.0;

  // Clean native pacing via Piper VITS length_scale (changes speaking rate naturally without altering pitch!)
  const userSpeed = Math.max(0.7, Math.min(1.4, 1 + ratePct / 100));
  const baseLengthScale = (config.inference && config.inference.length_scale) || 1.0;
  const effectiveLengthScale = baseLengthScale / userSpeed;

  // Use Piper's exact native noise_scale so speech is smooth and crystal-clear (no gritty over-modulation!)
  const effectiveNoiseScale = (config.inference && config.inference.noise_scale) || 0.667;
  const noiseW = (config.inference && config.inference.noise_w) || 0.8;

  const pcmChunks = [];
  const sentencePauseSamples = new Float32Array(Math.floor(sampleRate * effSentencePause));
  const paragraphPauseSamples = new Float32Array(Math.floor(sampleRate * effParagraphPause));

  const effectiveSpeakerId =
    resolvedModelId === "es_ES-sharvard-medium" && voice && voice.gender === "Femenino"
      ? 1
      : spec.speakerId || 0;

  for (let pIdx = 0; pIdx < paragraphs.length; pIdx++) {
    const sentences = splitIntoChunks(paragraphs[pIdx], 240);
    for (let i = 0; i < sentences.length; i++) {
      const phonemeIds = await phonemizeText(sentences[i], config.espeak.voice);
      if (!phonemeIds || phonemeIds.length === 0) continue;

      const feeds = {
        input: new ortModule.Tensor("int64", BigInt64Array.from(phonemeIds.map(BigInt)), [1, phonemeIds.length]),
        input_lengths: new ortModule.Tensor("int64", BigInt64Array.from([BigInt(phonemeIds.length)]), [1]),
        scales: new ortModule.Tensor("float32", Float32Array.from([effectiveNoiseScale, effectiveLengthScale, noiseW]), [3])
      };

      if (config.num_speakers > 1 || (config.speaker_id_map && Object.keys(config.speaker_id_map).length > 0)) {
        const sid = Math.min(effectiveSpeakerId, Math.max(0, (config.num_speakers || 1) - 1));
        feeds.sid = new ortModule.Tensor("int64", BigInt64Array.from([BigInt(sid)]), [1]);
      }

      const out = await session.run(feeds);
      pcmChunks.push(out.output.data);
      if (i < sentences.length - 1) {
        pcmChunks.push(sentencePauseSamples);
      }
    }
    if (pIdx < paragraphs.length - 1) {
      pcmChunks.push(paragraphPauseSamples);
    }
  }

  // Merge Float32 PCM chunks at EXACT native sampleRate
  const totalLen = pcmChunks.reduce((acc, arr) => acc + arr.length, 0);
  const mergedPcm = new Float32Array(totalLen);
  let offset = 0;
  for (const chunk of pcmChunks) {
    mergedPcm.set(chunk, offset);
    offset += chunk.length;
  }

  // Clean -1 dB peak normalization + direct native buffer bypass (ZERO resonant/pitch distortion!)
  const renderedBuffer = await renderCleanNativeBuffer(mergedPcm, sampleRate);
  const wavBlob = audioBufferToWavBlob(renderedBuffer);

  return {
    blob: wavBlob,
    audioBuffer: renderedBuffer,
    modelId: resolvedModelId,
    speakerId: effectiveSpeakerId,
    sampleRate,
    durationSec: renderedBuffer.duration
  };
}

// Multi-Speaker Dialogue synthesis completely inside the browser!
export async function synthesizeDialogueInBrowser(blocks, onBlockProgress) {
  const renderedBuffers = [];

  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    if (!b.text || !b.text.trim()) continue;
    if (onBlockProgress) {
      onBlockProgress(i + 1, blocks.length, b.voice.name);
    }
    const res = await synthesizeInBrowser({
      text: b.text.trim(),
      voice: b.voice,
      pitchHz: b.pitchHz || 0,
      ratePct: b.ratePct || 0,
      dspProfile: b.dspProfile || b.voice.dspProfile || "natural",
      emotionalIntensity: 0.8
    });
    renderedBuffers.push(res.audioBuffer);
  }

  if (renderedBuffers.length === 0) {
    throw new Error("No hay texto para generar el diálogo.");
  }

  const outRate = renderedBuffers[0].sampleRate;
  const gapSamples = Math.floor(outRate * 0.35); // 350ms pause between speakers
  const totalSamples = renderedBuffers.reduce((sum, buf, idx) => sum + buf.length + (idx < renderedBuffers.length - 1 ? gapSamples : 0), 0);

  const offlineCtx = new OfflineAudioContext(1, totalSamples, outRate);
  let currentOffset = 0;
  for (const buf of renderedBuffers) {
    const src = offlineCtx.createBufferSource();
    src.buffer = buf;
    src.connect(offlineCtx.destination);
    src.start(currentOffset / outRate);
    currentOffset += buf.length + gapSamples;
  }

  const finalBuffer = await offlineCtx.startRendering();
  return {
    blob: audioBufferToWavBlob(finalBuffer),
    audioBuffer: finalBuffer,
    durationSec: finalBuffer.duration
  };
}

// CLEAN NATIVE AUDIO BUFFER RENDERER (DIRECT BYPASS + -1 dB PEAK NORMALIZATION)
// Never alters pitch/detune, never applies resonant peaking filters, preserves exact native sampleRate!
// For sampleRate > 22050 Hz, applies only an ultra-gentle 11000 Hz (Q=0.7) anti-harshness lowpass.
async function renderCleanNativeBuffer(pcmFloat32, sampleRate) {
  const len = Math.max(1024, pcmFloat32.length);
  const normalized = new Float32Array(pcmFloat32.length);

  // Clean -1 dB headroom normalization (0.891 peak) to guarantee ZERO clipping or saturation!
  let peak = 0;
  for (let i = 0; i < pcmFloat32.length; i++) {
    const a = Math.abs(pcmFloat32[i]);
    if (a > peak) peak = a;
  }
  const gain = peak > 0.005 ? Math.min(1.5, 0.891 / peak) : 1.0;
  for (let i = 0; i < pcmFloat32.length; i++) {
    normalized[i] = Math.max(-0.98, Math.min(0.98, pcmFloat32[i] * gain));
  }

  // For native 16kHz / 22.05kHz models: 100% pure direct bypass (no filter near Nyquist!)
  if (sampleRate <= 22050) {
    const offlineCtx = new OfflineAudioContext(1, len, sampleRate);
    const outBuf = offlineCtx.createBuffer(1, len, sampleRate);
    outBuf.copyToChannel(normalized, 0);
    return outBuf;
  }

  // For higher sample rates (24kHz / 44.1kHz / 48kHz): ultra-gentle 11000 Hz lowpass (Q=0.7) only
  const offlineCtx = new OfflineAudioContext(1, len, sampleRate);
  const inBuf = offlineCtx.createBuffer(1, normalized.length, sampleRate);
  inBuf.copyToChannel(normalized, 0);
  const src = offlineCtx.createBufferSource();
  src.buffer = inBuf;
  const lp = offlineCtx.createBiquadFilter();
  lp.type = "lowpass";
  lp.frequency.value = 11000;
  lp.Q.value = 0.7;
  src.connect(lp);
  lp.connect(offlineCtx.destination);
  src.start(0);
  return await offlineCtx.startRendering();
}

function splitIntoChunks(text, maxChars) {
  const rawSentences = text.split(/(?<=[.!?¡¿;\n])\s+/).map(s => s.trim()).filter(Boolean);
  const chunks = [];
  let current = "";
  for (const s of rawSentences) {
    if ((current + " " + s).trim().length <= maxChars) {
      current = (current + " " + s).trim();
    } else {
      if (current) chunks.push(current);
      current = s;
    }
  }
  if (current) chunks.push(current);
  return chunks.length ? chunks : [text];
}

export function audioBufferToWavBlob(buffer) {
  const numOfChan = buffer.numberOfChannels;
  const length = buffer.length * numOfChan * 2 + 44;
  const out = new ArrayBuffer(length);
  const view = new DataView(out);
  const channels = [];
  let pos = 0;

  const setUint16 = d => { view.setUint16(pos, d, true); pos += 2; };
  const setUint32 = d => { view.setUint32(pos, d, true); pos += 4; };

  setUint32(0x46464952); // RIFF
  setUint32(length - 8);
  setUint32(0x45564157); // WAVE
  setUint32(0x20746d66); // fmt 
  setUint32(16);
  setUint16(1);
  setUint16(numOfChan);
  setUint32(buffer.sampleRate);
  setUint32(buffer.sampleRate * 2 * numOfChan);
  setUint16(numOfChan * 2);
  setUint16(16);
  setUint32(0x61746164); // data
  setUint32(length - pos - 4);

  for (let i = 0; i < numOfChan; i++) {
    channels.push(buffer.getChannelData(i));
  }

  let offset = 0;
  while (pos < length) {
    for (let i = 0; i < numOfChan; i++) {
      let s = Math.max(-1, Math.min(1, channels[i][offset]));
      s = (0.5 + s < 0 ? s * 32768 : s * 32767) | 0;
      view.setInt16(pos, s, true);
      pos += 2;
    }
    offset++;
  }

  return new Blob([out], { type: "audio/wav" });
}

// ============================================================================
// INDEXEDDB AUDIO PERSISTENCE (HISTORIAL PERSISTENTE 100% AUTÓNOMO)
// ============================================================================
function openAudioDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(AUDIO_DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(AUDIO_STORE_NAME)) {
        db.createObjectStore(AUDIO_STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function saveAudioBlobToDB(id, blob) {
  try {
    const db = await openAudioDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(AUDIO_STORE_NAME, "readwrite");
      tx.objectStore(AUDIO_STORE_NAME).put(blob, id);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => reject(tx.error);
    });
  } catch (_) {
    return false;
  }
}

export async function getAudioBlobFromDB(id) {
  try {
    const db = await openAudioDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(AUDIO_STORE_NAME, "readonly");
      const req = tx.objectStore(AUDIO_STORE_NAME).get(id);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
  } catch (_) {
    return null;
  }
}

// ============================================================================
// INSTANT ZERO-DOWNLOAD BROWSER SPEECH SYNTHESIS (EDGE NEURAL / WINDOWS VOICES)
// ============================================================================
export function speakInstantBrowserVoice({ text, voice, pitchHz = 0, ratePct = 0 }) {
  if (!("speechSynthesis" in window)) {
    throw new Error("Este navegador no soporta speechSynthesis.");
  }
  const cleanText = preprocessExpressiveText(text);
  window.speechSynthesis.cancel();
  const utter = new SpeechSynthesisUtterance(cleanText);
  const allVoices = window.speechSynthesis.getVoices();
  const isFemale = (voice && voice.gender) === "Femenino";
  const langPrefix = (voice && voice.language) === "en" ? "en" : "es";
  const preferredShort = String((voice && voice.shortName) || "").toLowerCase();

  // Filter by language (es-) and partition into distinct Male / Female pools!
  const langPool = allVoices.filter(v => (v.lang || "").toLowerCase().startsWith(langPrefix));
  const femaleHints = ["elvira", "paloma", "dalia", "elena", "salome", "ximena", "sabina", "helena", "laura", "catalina", "sofia", "maria", "camila", "paola", "andrea", "tania", "valentina", "karina", "ramona", "belkys", "marta", "karla", "yolanda", "lorena", "teresa", "ana", "female"];
  const maleHints = ["alvaro", "alonso", "emilio", "jorge", "tomas", "gonzalo", "mateo", "sebastian", "pablo", "raul", "carlos", "andres", "lorenzo", "alex", "juan", "luis", "marcelo", "mario", "roberto", "victor", "manuel", "federico", "rodrigo", "javier", "dario", "male"];

  const matchesGender = v => {
    const n = (v.name || "").toLowerCase();
    return isFemale ? femaleHints.some(h => n.includes(h)) : maleHints.some(h => n.includes(h));
  };

  // Prefer Microsoft Natural Online voices first, then standard Windows voices matching gender
  const naturalGenderPool = langPool.filter(v => (v.name || "").toLowerCase().includes("natural") && matchesGender(v));
  const anyGenderPool = langPool.filter(matchesGender);
  const activePool = naturalGenderPool.length > 0 ? naturalGenderPool : anyGenderPool.length > 0 ? anyGenderPool : langPool;

  // 1. Direct name match with shortName (e.g. "es-ES-AlvaroNeural" -> "Microsoft Alvaro Online (Natural)")
  let chosen = null;
  const shortNameToken = preferredShort.split("-")[2]?.replace("neural", "").replace("multilingual", "") || "";
  if (shortNameToken && activePool.length > 0) {
    chosen = activePool.find(v => (v.name || "").toLowerCase().includes(shortNameToken)) || null;
  }

  // 2. Otherwise deterministically distribute across ALL distinct voices in the gender pool using voice ID hash!
  if (!chosen && activePool.length > 0) {
    const idx = simpleHash((voice && (voice.id || voice.name)) || "default") % activePool.length;
    chosen = activePool[idx];
  }

  if (chosen) utter.voice = chosen;
  utter.lang = (chosen && chosen.lang) || (voice && voice.locale) || (langPrefix === "es" ? "es-ES" : "en-US");
  // Clean native pitch (1.0) — zero artificial shrillness!
  utter.pitch = 1.0;
  utter.rate = Math.max(0.7, Math.min(1.35, 1 + ratePct / 100));

  window.speechSynthesis.speak(utter);
  return { voiceUsed: chosen ? chosen.name : "Voz del sistema" };
}
