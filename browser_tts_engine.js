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

// Map any catalog voice (Coco, Isabela, Niño, Adolescente, Adulto, Mayor, etc.) to the best Piper model + speakerId
export function resolvePiperVoiceSpec(voice) {
  if (!voice) {
    return { modelId: "es_ES-sharvard-medium", speakerId: 1 };
  }

  // Explicit Piper model override (e.g. custom cloned/designed voices or Don Rafael)
  if (voice.piperModelId && PIPER_MODELS[voice.piperModelId]) {
    return {
      modelId: voice.piperModelId,
      speakerId: typeof voice.piperSpeakerId === "number" ? voice.piperSpeakerId : 0
    };
  }
  if (voice.shortName && PIPER_MODELS[voice.shortName]) {
    const isFem = (voice.gender || "Femenino") === "Femenino";
    return {
      modelId: voice.shortName,
      speakerId: voice.shortName === "es_ES-sharvard-medium" && isFem ? 1 : 0
    };
  }

  const lang = (voice.language || "es").toLowerCase();
  const isFemale = (voice.gender || "Femenino") === "Femenino";
  const locale = (voice.locale || voice.shortName || "es-ES").toLowerCase();
  const name = (voice.name || "").toLowerCase();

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

  // Specific iconic voices mapping for maximum variety & accuracy
  if (
    voice.id === "fray-agustin-mayor" ||
    name.includes("fray agust") ||
    voice.id === "voz-biblia-don-david" ||
    name.includes("don david")
  ) {
    return { modelId: "es_ES-davefx-medium", speakerId: 0 }; // Clean mature Spanish baritone
  }
  if (voice.id === "don-rafael-mayor" || name.includes("don rafael")) {
    return { modelId: "es_ES-davefx-medium", speakerId: 0 }; // Rich warm senior male timbre
  }
  if (voice.noizVoiceId === "c0750aac" || name === "coco") {
    return { modelId: "es_ES-sharvard-medium", speakerId: 1 }; // Warm Spanish Female
  }
  if (voice.noizVoiceId === "b0a1531a" || name.includes("isabela")) {
    return { modelId: "es_MX-claude-high", speakerId: 0 }; // Clear LatAm Female HD
  }
  if (voice.noizVoiceId === "217fe9eb" || name.includes("inma")) {
    return { modelId: "es_ES-sharvard-medium", speakerId: 1 }; // Expressive Spain Female
  }
  if (voice.noizVoiceId === "212d0ec6" || name.includes("mateo")) {
    return { modelId: "es_MX-ald-medium", speakerId: 0 };
  }

  // Regional & gender distribution across all 8 distinct Spanish neural voices
  if (isFemale) {
    if (locale.includes("es-ar") || locale.includes("es-uy") || name.includes("abuela") || name.includes("elena")) {
      return { modelId: "es_AR-daniela-high", speakerId: 0 };
    }
    if (locale.includes("es-es") || locale.includes("spain") || name.includes("spain") || name.includes("itarte")) {
      return { modelId: "es_ES-sharvard-medium", speakerId: 1 };
    }
    // Alternate between Claude (MX HD), Daniela (AR HD), and Sharvard-F (ES) based on hash
    const hash = simpleHash(voice.id || voice.name || "f");
    const femaleChoices = [
      { modelId: "es_MX-claude-high", speakerId: 0 },
      { modelId: "es_ES-sharvard-medium", speakerId: 1 },
      { modelId: "es_AR-daniela-high", speakerId: 0 }
    ];
    return femaleChoices[hash % femaleChoices.length];
  } else {
    if (locale.includes("es-mx") || locale.includes("latam") || name.includes("homero") || name.includes("sebastián")) {
      return { modelId: "es_MX-ald-medium", speakerId: 0 };
    }
    if (locale.includes("es-es") || name.includes("miguel") || name.includes("gato")) {
      return { modelId: "es_ES-davefx-medium", speakerId: 0 };
    }
    const hash = simpleHash(voice.id || voice.name || "m");
    const maleChoices = [
      { modelId: "es_ES-davefx-medium", speakerId: 0 },
      { modelId: "es_MX-ald-medium", speakerId: 0 },
      { modelId: "es_ES-sharvard-medium", speakerId: 0 },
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

async function getOrCreateSession(modelId, onProgress, allowRemote = false) {
  if (loadedSessions.has(modelId)) {
    return loadedSessions.get(modelId);
  }

  await ensureRuntimeLoaded();
  const meta = PIPER_MODELS[modelId] || PIPER_MODELS["es_ES-davefx-medium"];

  const [configBuf, onnxBuf] = await Promise.all([
    fetchModelAssetOfflineFirst(meta.id, ".onnx.json", meta.path, { allowRemote }),
    fetchModelAssetOfflineFirst(meta.id, ".onnx", meta.path, { allowRemote, onProgress })
  ]);

  const config = JSON.parse(new TextDecoder().decode(configBuf));
  const session = await ortModule.InferenceSession.create(onnxBuf, {
    executionProviders: ["wasm"]
  });

  const bundle = { session, config };
  loadedSessions.set(modelId, bundle);
  return bundle;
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
  const { session, config } = await getOrCreateSession(spec.modelId, onProgress, allowRemoteDownload);

  const sampleRate = config.audio.sample_rate || 22050;
  const isBiblical =
    dspProfile === "fray_agustin" ||
    dspProfile === "biblico_david" ||
    (voice && (voice.id === "fray-agustin-mayor" || voice.id === "voz-biblia-don-david"));
  const effSentencePause = typeof sentencePauseSec === "number"
    ? sentencePauseSec
    : (voice && voice.sentencePauseSec) || (isBiblical ? 0.45 : 0.18);
  const effParagraphPause = typeof paragraphPauseSec === "number"
    ? paragraphPauseSec
    : (voice && voice.paragraphPauseSec) || (isBiblical ? 0.85 : 0.40);

  // Preserve paragraph breaks (\n) so we insert 0.85s pauses on paragraph breaks and 0.45s on inline sentences!
  const paragraphs = text
    .split(/\n+/)
    .map(p => preprocessExpressiveText(p))
    .filter(Boolean);

  // NO AGGRESSIVE PITCH-SHIFTING OR FORMANT DISTORTION ON CLEAN FALLBACK / BIBLICAL VOICES!
  // Native 0Hz (1.0) or at most subtle -5% (0.95) prevents metallic/robotic tape-slowdown distortion.
  let pitchFactor = 1.0;
  if (cleanFallback) {
    // Pure crystal-clear native pitch (0Hz) — zero formant distortion!
    pitchFactor = 1.0;
  } else if (isBiblical || dspProfile === "warm_elder") {
    const gentleSemitones = Math.max(-0.85, Math.min(0.85, pitchHz / 22));
    pitchFactor = Math.max(0.95, Math.min(1.05, Math.pow(2, gentleSemitones / 12)));
  } else {
    const semitones = Math.max(-5, Math.min(6, pitchHz / 8.5));
    pitchFactor = Math.pow(2, semitones / 12);
  }

  // User speed multiplier (clean native pacing via Piper length_scale — 0.91x default for serene biblical narration!)
  const effectiveRatePct = cleanFallback && ratePct === 0 ? -9 : ratePct;
  const userSpeed = Math.max(0.65, Math.min(1.5, 1 + effectiveRatePct / 100));
  const baseLengthScale = config.inference.length_scale || 1.0;
  const effectiveLengthScale = (baseLengthScale / userSpeed) * pitchFactor;

  const baseNoiseScale = config.inference.noise_scale || 0.667;
  const clampedEmo = cleanFallback || isBiblical ? Math.min(0.65, emotionalIntensity) : emotionalIntensity;
  const effectiveNoiseScale = baseNoiseScale * (0.78 + clampedEmo * 0.35);
  const noiseW = config.inference.noise_w || 0.8;

  const pcmChunks = [];
  // Scale silence samples by pitchFactor so after WebAudio resampling at playbackRate=pitchFactor, the real pause duration matches effSentencePause / effParagraphPause exactly!
  const sentencePauseSamples = new Float32Array(Math.floor(sampleRate * effSentencePause * pitchFactor));
  const paragraphPauseSamples = new Float32Array(Math.floor(sampleRate * effParagraphPause * pitchFactor));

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
        const sid = Math.min(spec.speakerId || 0, Math.max(0, (config.num_speakers || 1) - 1));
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

  // Merge Float32 PCM chunks
  const totalLen = pcmChunks.reduce((acc, arr) => acc + arr.length, 0);
  const mergedPcm = new Float32Array(totalLen);
  let offset = 0;
  for (const chunk of pcmChunks) {
    mergedPcm.set(chunk, offset);
    offset += chunk.length;
  }

  // Process through Web Audio OfflineAudioContext with clean mastering EQ (no distortion!)
  const customDspEq = voice && voice.dspEq ? voice.dspEq : null;
  const renderedBuffer = await applyAcousticDsp(
    mergedPcm,
    sampleRate,
    pitchFactor,
    cleanFallback ? "clean_fallback" : dspProfile,
    cleanFallback ? null : (acousticProfile || (voice && voice.acousticProfile) || null),
    customDspEq
  );
  const wavBlob = audioBufferToWavBlob(renderedBuffer);

  return {
    blob: wavBlob,
    audioBuffer: renderedBuffer,
    modelId: spec.modelId,
    speakerId: spec.speakerId,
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

async function applyAcousticDsp(pcmFloat32, sampleRate, pitchFactor, dspProfile, acousticProfile = null, customDspEq = null) {
  const outLength = Math.max(1024, Math.ceil(pcmFloat32.length / pitchFactor) + (dspProfile === "horror" ? Math.floor(sampleRate * 0.6) : 0));
  const offlineCtx = new OfflineAudioContext(1, outLength, sampleRate);

  const inputBuffer = offlineCtx.createBuffer(1, pcmFloat32.length, sampleRate);
  inputBuffer.copyToChannel(pcmFloat32, 0);

  const source = offlineCtx.createBufferSource();
  source.buffer = inputBuffer;
  source.playbackRate.value = pitchFactor;

  // Gentle studio mastering compressor to keep voice smooth, broadcast-ready & distortion-free
  const compressor = offlineCtx.createDynamicsCompressor();
  compressor.threshold.value = -18;
  compressor.knee.value = 20;
  compressor.ratio.value = 2.6;
  compressor.attack.value = 0.008;
  compressor.release.value = 0.18;

  let lastNode = source;

  // Custom JSON Profile `dsp_eq` chain (low_shelf + presence peaking + smooth lowpass)
  if ((dspProfile === "custom_eq" || dspProfile === "clean_fallback") && customDspEq && typeof customDspEq === "object") {
    const lowShelf = offlineCtx.createBiquadFilter();
    lowShelf.type = "lowshelf";
    lowShelf.frequency.value = Number(customDspEq.low_shelf_hz) || 180;
    lowShelf.gain.value = Math.max(-10, Math.min(10, Number(customDspEq.low_shelf_db) || 0));

    const presence = offlineCtx.createBiquadFilter();
    presence.type = "peaking";
    presence.frequency.value = Number(customDspEq.presence_hz) || 2800;
    presence.Q.value = 1.0;
    presence.gain.value = Math.max(-10, Math.min(10, Number(customDspEq.presence_db) || 0));

    const smoothHigh = offlineCtx.createBiquadFilter();
    smoothHigh.type = "lowpass";
    smoothHigh.frequency.value = Math.max(2500, Math.min(18000, Number(customDspEq.lowpass_hz) || 8500));
    smoothHigh.Q.value = 0.707;

    lastNode.connect(lowShelf);
    lowShelf.connect(presence);
    presence.connect(smoothHigh);
    lastNode = smoothHigh;
  } else if (dspProfile === "clean_fallback" || dspProfile === "fray_agustin" || dspProfile === "biblico_david") {
    const warmBody = offlineCtx.createBiquadFilter();
    warmBody.type = "peaking";
    warmBody.frequency.value = 180;
    warmBody.Q.value = 0.85;
    warmBody.gain.value = 2.0;

    const smoothHigh = offlineCtx.createBiquadFilter();
    smoothHigh.type = "lowpass";
    smoothHigh.frequency.value = 8500;
    smoothHigh.Q.value = 0.707;

    lastNode.connect(warmBody);
    warmBody.connect(smoothHigh);
    lastNode = smoothHigh;
  } else if (dspProfile === "warm_elder") {
    const chestResonance = offlineCtx.createBiquadFilter();
    chestResonance.type = "peaking";
    chestResonance.frequency.value = 180;
    chestResonance.Q.value = 0.9;
    chestResonance.gain.value = 2.5;

    const silkyWarmth = offlineCtx.createBiquadFilter();
    silkyWarmth.type = "lowpass";
    silkyWarmth.frequency.value = 8200;

    lastNode.connect(chestResonance);
    chestResonance.connect(silkyWarmth);
    lastNode = silkyWarmth;
  } else {
    const eq = offlineCtx.createBiquadFilter();
    if (dspProfile === "child") {
      eq.type = "peaking";
      eq.frequency.value = 2600;
      eq.Q.value = 1.2;
      eq.gain.value = 5.5;
    } else if (dspProfile === "teen") {
      eq.type = "highshelf";
      eq.frequency.value = 3000;
      eq.gain.value = 4.0;
    } else if (dspProfile === "elder") {
      eq.type = "lowshelf";
      eq.frequency.value = 230;
      eq.gain.value = 4.5;
    } else if (dspProfile === "warm") {
      eq.type = "lowshelf";
      eq.frequency.value = 200;
      eq.gain.value = 3.5;
    } else if (dspProfile === "broadcast") {
      eq.type = "lowshelf";
      eq.frequency.value = 160;
      eq.gain.value = 6.0;
    } else if (dspProfile === "telephone") {
      eq.type = "bandpass";
      eq.frequency.value = 1250;
      eq.Q.value = 2.2;
    } else if (dspProfile === "horror") {
      eq.type = "lowpass";
      eq.frequency.value = 1900;
    } else {
      eq.type = "allpass";
    }
    lastNode.connect(eq);
    lastNode = eq;
  }

  // Only apply subtle acoustic profile EQ on non-clean-fallback / non-biblical profiles to avoid filter stacking
  if (
    acousticProfile &&
    typeof acousticProfile.formantWarmthGain === "number" &&
    dspProfile !== "clean_fallback" &&
    dspProfile !== "fray_agustin" &&
    dspProfile !== "biblico_david"
  ) {
    const profileLow = offlineCtx.createBiquadFilter();
    profileLow.type = "lowshelf";
    profileLow.frequency.value = 210;
    profileLow.gain.value = Math.max(-4, Math.min(6, acousticProfile.formantWarmthGain));

    const profileHigh = offlineCtx.createBiquadFilter();
    profileHigh.type = "peaking";
    profileHigh.frequency.value = 2500;
    profileHigh.Q.value = 1.0;
    profileHigh.gain.value = Math.max(-3, Math.min(5, acousticProfile.presenceGain || 1.5));

    lastNode.connect(profileLow);
    profileLow.connect(profileHigh);
    lastNode = profileHigh;
  }

  if (dspProfile === "horror") {
    const delay = offlineCtx.createDelay();
    delay.delayTime.value = 0.14;
    const feedback = offlineCtx.createGain();
    feedback.gain.value = 0.35;
    lastNode.connect(compressor);
    lastNode.connect(delay);
    delay.connect(feedback);
    feedback.connect(delay);
    delay.connect(compressor);
  } else {
    lastNode.connect(compressor);
  }

  compressor.connect(offlineCtx.destination);
  source.start(0);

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

  // Prefer Microsoft Online Natural Neural voices (built into Edge!) or best Spanish voice matching gender
  const candidates = allVoices.filter(v => v.lang.toLowerCase().startsWith(langPrefix));
  const femaleHints = ["elvira", "helena", "laura", "sabina", "dalia", "salome", "elena", "ximena", "paloma", "catalina", "sofia", "maria", "natural"];
  const maleHints = ["alvaro", "pablo", "raul", "jorge", "tomas", "gonzalo", "mateo", "sebastian", "alonso", "carlos", "andres"];

  let chosen = candidates.find(v => {
    const n = v.name.toLowerCase();
    const matchGender = isFemale ? femaleHints.some(h => n.includes(h)) : maleHints.some(h => n.includes(h));
    return n.includes("natural") && matchGender;
  });
  if (!chosen) {
    chosen = candidates.find(v => {
      const n = v.name.toLowerCase();
      return isFemale ? femaleHints.some(h => n.includes(h)) : maleHints.some(h => n.includes(h));
    });
  }
  if (!chosen && candidates.length > 0) chosen = candidates[0];
  if (chosen) utter.voice = chosen;

  utter.lang = (voice && voice.locale) || (langPrefix === "es" ? "es-ES" : "en-US");
  utter.pitch = Math.max(0.3, Math.min(2.0, 1 + pitchHz / 45));
  utter.rate = Math.max(0.5, Math.min(1.8, 1 + ratePct / 100));

  window.speechSynthesis.speak(utter);
  return { voiceUsed: chosen ? chosen.name : "Voz del sistema" };
}
