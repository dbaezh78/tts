// ============================================================================
// BOOK MODE (LONG-TEXT SMART CHUNKING + RESUMABLE QUEUE + LAMEJS MP3 ENCODER)
// 100% Client-Side for GitHub Pages & IIS — handles 80,000+ chars (Proverbios!)
// ============================================================================

import { audioBufferToWavBlob } from "./browser_tts_engine.js?v=3.8";

const BOOK_DB_NAME = "NoizBookQueueDB";
const BOOK_META_STORE = "meta";
const BOOK_CHUNK_STORE = "chunks";

export const EXPORT_PRESETS = {
  "mp3-64": {
    id: "mp3-64",
    label: "🎙️ Voz Estándar Ligera (Libros / YouTube)",
    detail: "MP3 · 64 kbps · Mono · 24 kHz (~28 MB/h)",
    ext: "mp3",
    mime: "audio/mpeg",
    kbps: 64,
    sampleRate: 24000,
    channels: 1,
    bytesPerSec: 8000 // 64 kbps = 8 KB/s
  },
  "mp3-128": {
    id: "mp3-128",
    label: "🎧 Alta Calidad Estándar",
    detail: "MP3 · 128 kbps · Mono · 44.1 kHz (~57 MB/h)",
    ext: "mp3",
    mime: "audio/mpeg",
    kbps: 128,
    sampleRate: 44100,
    channels: 1,
    bytesPerSec: 16000 // 128 kbps = 16 KB/s
  },
  "wav-pcm": {
    id: "wav-pcm",
    label: "🎚️ Sin Compresión (WAV PCM)",
    detail: "WAV · 16-bit PCM (ideal para audios cortos)",
    ext: "wav",
    mime: "audio/wav",
    kbps: 384,
    sampleRate: 24000,
    channels: 1,
    bytesPerSec: 48000 // 24kHz * 2 bytes/sample
  }
};

// ============================================================================
// 1. ESTIMATE DURATION & FILE SIZE BEFORE GENERATING
// ============================================================================
export function estimateExportSize(charCount, presetId = "mp3-64", speed = 1.0) {
  const preset = EXPORT_PRESETS[presetId] || EXPORT_PRESETS["mp3-64"];
  // Spanish natural narration averages ~14.2 chars/sec at 1.0x
  const charsPerSec = 14.2 * Math.max(0.5, Math.min(2.0, Number(speed) || 1.0));
  const estSeconds = Math.max(1, Math.round(charCount / charsPerSec));
  const estBytes = estSeconds * preset.bytesPerSec;

  const mins = Math.floor(estSeconds / 60);
  const secs = estSeconds % 60;
  const durationLabel = mins >= 60
    ? `${Math.floor(mins / 60)}h ${mins % 60}m`
    : mins > 0
    ? `${mins}m ${secs}s`
    : `${secs}s`;

  const sizeLabel = estBytes >= 1024 * 1024
    ? `~${(estBytes / (1024 * 1024)).toFixed(1)} MB`
    : `~${Math.max(1, Math.round(estBytes / 1024))} KB`;

  return {
    estSeconds,
    estBytes,
    durationLabel,
    sizeLabel,
    preset
  };
}

export function formatBytesLabel(bytes) {
  if (!bytes || bytes < 1024) return `${bytes || 0} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

// ============================================================================
// 2. LOAD LAMEJS MP3 ENCODER (LOCAL ./vendor/lame.min.js + CDN FALLBACK)
// ============================================================================
let lameLoadedPromise = null;

export function ensureLameJsLoaded(allowRemoteCdn = false) {
  if (typeof window !== "undefined" && window.lamejs && window.lamejs.Mp3Encoder) {
    return Promise.resolve(window.lamejs);
  }
  if (lameLoadedPromise) return lameLoadedPromise;

  lameLoadedPromise = new Promise((resolve, reject) => {
    const loadScript = (src, onFail) => {
      const s = document.createElement("script");
      s.src = src;
      s.async = true;
      s.onload = () => {
        if (window.lamejs && window.lamejs.Mp3Encoder) {
          resolve(window.lamejs);
        } else if (onFail) {
          onFail();
        } else {
          reject(new Error("lamejs cargó pero Mp3Encoder no está disponible."));
        }
      };
      s.onerror = () => {
        if (onFail) onFail();
        else reject(new Error("No se pudo cargar ./vendor/lame.min.js para codificación MP3 local."));
      };
      document.head.appendChild(s);
    };

    // 100% Local bundled ./vendor/lame.min.js (zero CDN calls in offline mode!)
    loadScript("./vendor/lame.min.js?v=3.8", () => {
      if (!allowRemoteCdn) {
        lameLoadedPromise = null;
        reject(new Error("Falta el archivo local ./vendor/lame.min.js."));
        return;
      }
      loadScript("https://cdn.jsdelivr.net/npm/lamejs@1.2.1/lame.min.js", () => {
        lameLoadedPromise = null;
        reject(new Error("No se pudo cargar lamejs desde local ni CDN."));
      });
    });
  });

  return lameLoadedPromise;
}

// ============================================================================
// 3. RESAMPLE & ENCODE SINGLE OR MULTIPLE AUDIO BLOBS TO MP3 / WAV
// ============================================================================
async function decodeBlobToResampledMonoPcm(blob, targetSampleRate) {
  const arrBuf = await blob.arrayBuffer();
  const audioCtx = new (window.AudioContext || window.webkitAudioContext)();
  const decoded = await audioCtx.decodeAudioData(arrBuf);
  try { await audioCtx.close(); } catch (_) {}

  if (decoded.sampleRate === targetSampleRate && decoded.numberOfChannels === 1) {
    return decoded.getChannelData(0);
  }

  const outLen = Math.max(256, Math.ceil(decoded.duration * targetSampleRate));
  const offline = new OfflineAudioContext(1, outLen, targetSampleRate);
  const src = offline.createBufferSource();
  src.buffer = decoded;
  src.connect(offline.destination);
  src.start(0);
  const rendered = await offline.startRendering();
  return rendered.getChannelData(0);
}

function float32ToInt16(float32Arr) {
  const out = new Int16Array(float32Arr.length);
  for (let i = 0; i < float32Arr.length; i++) {
    const s = Math.max(-1, Math.min(1, float32Arr[i]));
    out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
  }
  return out;
}

// Direct native 16-bit PCM WAV reader — preserves EXACT native sampleRate (22050/24000/16000/44100 Hz)
// WITHOUT double-resampling through 48kHz AudioContext (prevents pitch shift & metallic aliasing!)
function tryReadNativePcm16Wav(arrayBuffer) {
  try {
    if (arrayBuffer.byteLength < 44) return null;
    const view = new DataView(arrayBuffer);
    // "RIFF" and "WAVE"
    if (view.getUint32(0, false) !== 0x52494646 || view.getUint32(8, false) !== 0x57415645) return null;

    let offset = 12;
    let audioFormat = 0;
    let numChannels = 0;
    let sampleRate = 0;
    let bitsPerSample = 0;
    let dataOffset = -1;
    let dataSize = 0;

    while (offset + 8 <= arrayBuffer.byteLength) {
      const chunkId = view.getUint32(offset, false);
      const chunkSize = view.getUint32(offset + 4, true);
      if (chunkId === 0x666d7420) { // "fmt "
        audioFormat = view.getUint16(offset + 8, true);
        numChannels = view.getUint16(offset + 10, true);
        sampleRate = view.getUint32(offset + 12, true);
        bitsPerSample = view.getUint16(offset + 22, true);
      } else if (chunkId === 0x64617461) { // "data"
        dataOffset = offset + 8;
        dataSize = Math.min(chunkSize, arrayBuffer.byteLength - dataOffset);
        break;
      }
      offset += 8 + chunkSize + (chunkSize % 2);
    }

    if (audioFormat !== 1 || bitsPerSample !== 16 || dataOffset < 0 || !sampleRate) return null;
    const totalFrames = Math.floor(dataSize / (2 * numChannels));
    const monoPcm16 = new Int16Array(totalFrames);
    for (let i = 0; i < totalFrames; i++) {
      if (numChannels === 1) {
        monoPcm16[i] = view.getInt16(dataOffset + i * 2, true);
      } else {
        let sum = 0;
        for (let c = 0; c < numChannels; c++) {
          sum += view.getInt16(dataOffset + (i * numChannels + c) * 2, true);
        }
        monoPcm16[i] = Math.round(sum / numChannels);
      }
    }
    return { pcm16: monoPcm16, sampleRate };
  } catch (_) {
    return null;
  }
}

// Convert a single WAV/MP3 Blob into the chosen export preset while PRESERVING NATIVE sampleRate!
export async function convertBlobToPreset(inputBlob, presetId = "mp3-64") {
  const preset = EXPORT_PRESETS[presetId] || EXPORT_PRESETS["mp3-64"];
  if (preset.ext === "wav") {
    return {
      blob: inputBlob,
      ext: "wav",
      preset
    };
  }

  const lame = await ensureLameJsLoaded();
  const arrBuf = await inputBlob.arrayBuffer();

  // Prefer ZERO-RESAMPLE direct WAV PCM extraction (exact native sampleRate: 22050, 24000, 16000, 44100 Hz!)
  let encodeRate;
  let pcm16;
  const nativeWav = tryReadNativePcm16Wav(arrBuf);
  if (nativeWav && [16000, 22050, 24000, 32000, 44100, 48000].includes(nativeWav.sampleRate)) {
    encodeRate = nativeWav.sampleRate;
    pcm16 = nativeWav.pcm16;
  } else {
    encodeRate = preset.sampleRate;
    const pcmFloat = await decodeBlobToResampledMonoPcm(inputBlob, encodeRate);
    pcm16 = float32ToInt16(pcmFloat);
  }

  const encoder = new lame.Mp3Encoder(1, encodeRate, preset.kbps);
  const mp3Chunks = [];
  const blockSize = 1152;

  for (let i = 0; i < pcm16.length; i += blockSize) {
    const slice = pcm16.subarray(i, i + blockSize);
    const mp3Buf = encoder.encodeBuffer(slice);
    if (mp3Buf && mp3Buf.length > 0) {
      mp3Chunks.push(new Uint8Array(mp3Buf));
    }
  }
  const flushed = encoder.flush();
  if (flushed && flushed.length > 0) {
    mp3Chunks.push(new Uint8Array(flushed));
  }

  return {
    blob: new Blob(mp3Chunks, { type: "audio/mpeg" }),
    ext: "mp3",
    preset
  };
}

// Memory-efficient streaming stitcher for FULL BOOKS (60+ chunks / 1.5–2 hours of audio!)
// Encodes chunk-by-chunk directly into MP3 (or merges into WAV) with chapter & verse pauses
export async function stitchBookChunksToSingleAudio(chunkRecords, presetId = "mp3-64", onStitchProgress = null) {
  const preset = EXPORT_PRESETS[presetId] || EXPORT_PRESETS["mp3-64"];
  const sr = preset.sampleRate;

  if (preset.ext === "mp3") {
    const lame = await ensureLameJsLoaded();
    const encoder = new lame.Mp3Encoder(1, sr, preset.kbps);
    const mp3Parts = [];
    const blockSize = 1152;

    const encodePcm16 = pcm16 => {
      for (let i = 0; i < pcm16.length; i += blockSize) {
        const slice = pcm16.subarray(i, i + blockSize);
        const enc = encoder.encodeBuffer(slice);
        if (enc && enc.length > 0) mp3Parts.push(new Uint8Array(enc));
      }
    };

    for (let i = 0; i < chunkRecords.length; i++) {
      const rec = chunkRecords[i];
      if (!rec || !rec.blob) continue;

      if (onStitchProgress) {
        onStitchProgress(i + 1, chunkRecords.length, "Codificando MP3 continuo...");
      }

      const pcmFloat = await decodeBlobToResampledMonoPcm(rec.blob, sr);
      encodePcm16(float32ToInt16(pcmFloat));

      // Append silence gap after chunk (0.85s for chapter/section break, 0.35s-0.45s between verses/paragraphs)
      if (i < chunkRecords.length - 1) {
        const gapSec = rec.pauseAfterSec || 0.38;
        const silenceSamples = new Int16Array(Math.floor(sr * gapSec));
        encodePcm16(silenceSamples);
      }
    }

    const endBuf = encoder.flush();
    if (endBuf && endBuf.length > 0) {
      mp3Parts.push(new Uint8Array(endBuf));
    }

    return {
      blob: new Blob(mp3Parts, { type: "audio/mpeg" }),
      ext: "mp3",
      preset
    };
  }

  // WAV stitching (for shorter texts when user explicitly chooses WAV PCM)
  const floatSegments = [];
  let totalSamples = 0;

  for (let i = 0; i < chunkRecords.length; i++) {
    const rec = chunkRecords[i];
    if (!rec || !rec.blob) continue;
    if (onStitchProgress) {
      onStitchProgress(i + 1, chunkRecords.length, "Uniendo audio WAV...");
    }
    const pcmFloat = await decodeBlobToResampledMonoPcm(rec.blob, sr);
    floatSegments.push(pcmFloat);
    totalSamples += pcmFloat.length;

    if (i < chunkRecords.length - 1) {
      const gapSec = rec.pauseAfterSec || 0.38;
      const gapArr = new Float32Array(Math.floor(sr * gapSec));
      floatSegments.push(gapArr);
      totalSamples += gapArr.length;
    }
  }

  const offline = new OfflineAudioContext(1, Math.max(1024, totalSamples), sr);
  const outBuf = offline.createBuffer(1, Math.max(1024, totalSamples), sr);
  const outCh = outBuf.getChannelData(0);
  let offset = 0;
  for (const seg of floatSegments) {
    outCh.set(seg, offset);
    offset += seg.length;
  }

  return {
    blob: audioBufferToWavBlob(outBuf),
    ext: "wav",
    preset
  };
}

// ============================================================================
// 4. SMART BOOK CHUNKING (RESPECTS CHAPTERS, PARAGRAPHS & SENTENCES — NEVER CUTS WORDS)
// ============================================================================
const CHAPTER_HEADING_REGEX = /^(?:#{1,3}\s*|cap[íi]tulo\s+\w+|proverbios\s+\d+|salmo\s+\d+|libro\s+\w+|parte\s+\w+|g[ée]nesis\s+\d+|evangelio\s+|ep[íi]stola\s+|secci[óo]n\s+\w+)/i;

export function smartChunkBookText(fullText, {
  targetChunkChars = 1100,
  maxChunkChars = 1450,
  chapterPauseSec = 0.85,
  paragraphPauseSec = 0.40
} = {}) {
  const normalized = String(fullText || "").replace(/\r\n/g, "\n").trim();
  if (!normalized) return [];

  const rawParagraphs = normalized
    .split(/\n{1,}/)
    .map(p => p.trim())
    .filter(Boolean);

  const chunks = [];
  let currentChapter = "Inicio";
  let buffer = "";
  let bufferChapter = currentChapter;
  let bufferIsChapterStart = false;

  const flushBuffer = (pauseAfterSec) => {
    const clean = buffer.trim();
    if (!clean) return;
    chunks.push({
      index: chunks.length,
      chapterTitle: bufferChapter,
      text: clean,
      isChapterStart: bufferIsChapterStart,
      pauseAfterSec
    });
    buffer = "";
    bufferIsChapterStart = false;
  };

  for (let i = 0; i < rawParagraphs.length; i++) {
    const para = rawParagraphs[i];
    const isHeading = CHAPTER_HEADING_REGEX.test(para) && para.length <= 120;

    if (isHeading) {
      // Flush previous chapter cleanly with a longer chapter pause (0.85s)
      if (buffer.trim()) {
        flushBuffer(chapterPauseSec);
      }
      currentChapter = para.replace(/^#+\s*/, "").slice(0, 64);
      bufferChapter = currentChapter;
      bufferIsChapterStart = true;
      buffer = para;
      continue;
    }

    // If a single paragraph is larger than maxChunkChars, split safely by sentences
    if (para.length > maxChunkChars) {
      if (buffer.trim()) {
        flushBuffer(paragraphPauseSec);
      }
      const sentences = para.split(/(?<=[.!?¡¿;:])\s+/).filter(Boolean);
      let subBuf = "";
      for (const s of sentences) {
        if ((subBuf + " " + s).trim().length <= targetChunkChars) {
          subBuf = (subBuf + " " + s).trim();
        } else {
          if (subBuf) {
            bufferChapter = currentChapter;
            buffer = subBuf;
            flushBuffer(paragraphPauseSec);
          }
          // Even if a single sentence has no punctuation and is huge, split on nearest space
          if (s.length > maxChunkChars) {
            const words = s.split(/\s+/);
            let wBuf = "";
            for (const w of words) {
              if ((wBuf + " " + w).trim().length <= targetChunkChars) {
                wBuf = (wBuf + " " + w).trim();
              } else {
                bufferChapter = currentChapter;
                buffer = wBuf;
                flushBuffer(paragraphPauseSec);
                wBuf = w;
              }
            }
            subBuf = wBuf;
          } else {
            subBuf = s;
          }
        }
      }
      if (subBuf) {
        bufferChapter = currentChapter;
        buffer = subBuf;
      }
      continue;
    }

    // Otherwise accumulate paragraphs into ~800-1,350 char chunks
    const candidate = buffer ? `${buffer}\n${para}` : para;
    if (candidate.length <= targetChunkChars || (buffer.length < 450 && candidate.length <= maxChunkChars)) {
      bufferChapter = buffer ? bufferChapter : currentChapter;
      buffer = candidate;
    } else {
      flushBuffer(paragraphPauseSec);
      bufferChapter = currentChapter;
      buffer = para;
    }
  }

  if (buffer.trim()) {
    flushBuffer(chapterPauseSec);
  }

  return chunks;
}

// ============================================================================
// 5. INDEXEDDB BOOK CHECKPOINT PERSISTENCE (RELOAD RECOVERY)
// ============================================================================
function openBookDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(BOOK_DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(BOOK_META_STORE)) {
        db.createObjectStore(BOOK_META_STORE);
      }
      if (!db.objectStoreNames.contains(BOOK_CHUNK_STORE)) {
        db.createObjectStore(BOOK_CHUNK_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function saveBookMeta(meta) {
  try {
    const db = await openBookDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(BOOK_META_STORE, "readwrite");
      tx.objectStore(BOOK_META_STORE).put(meta, "active_book");
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => reject(tx.error);
    });
  } catch (_) {
    return false;
  }
}

export async function loadBookMeta() {
  try {
    const db = await openBookDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(BOOK_META_STORE, "readonly");
      const req = tx.objectStore(BOOK_META_STORE).get("active_book");
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
  } catch (_) {
    return null;
  }
}

export async function saveBookChunkBlob(index, chunkRecord) {
  try {
    const db = await openBookDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(BOOK_CHUNK_STORE, "readwrite");
      tx.objectStore(BOOK_CHUNK_STORE).put(chunkRecord, `chunk_${index}`);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => reject(tx.error);
    });
  } catch (_) {
    return false;
  }
}

export async function loadAllBookChunks(totalChunks) {
  try {
    const db = await openBookDB();
    const results = [];
    for (let i = 0; i < totalChunks; i++) {
      const rec = await new Promise((resolve, reject) => {
        const tx = db.transaction(BOOK_CHUNK_STORE, "readonly");
        const req = tx.objectStore(BOOK_CHUNK_STORE).get(`chunk_${i}`);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => reject(req.error);
      });
      if (rec) results.push(rec);
    }
    return results;
  } catch (_) {
    return [];
  }
}

export async function clearBookCheckpoint() {
  try {
    const db = await openBookDB();
    await new Promise((resolve, reject) => {
      const tx = db.transaction([BOOK_META_STORE, BOOK_CHUNK_STORE], "readwrite");
      tx.objectStore(BOOK_META_STORE).clear();
      tx.objectStore(BOOK_CHUNK_STORE).clear();
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => reject(tx.error);
    });
    return true;
  } catch (_) {
    return false;
  }
}
