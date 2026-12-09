import { initializeApp } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  onAuthStateChanged,
  signOut
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import {
  getFirestore,
  doc,
  setDoc,
  getDoc
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";

import {
  PIPER_MODELS,
  resolvePiperVoiceSpec,
  synthesizeInBrowser,
  synthesizeDialogueInBrowser,
  speakInstantBrowserVoice,
  prefetchModel,
  getCachedModelIds,
  saveAudioBlobToDB,
  getAudioBlobFromDB,
  audioBufferToWavBlob
} from "./browser_tts_engine.js";

// ============================================================================
// 1. FIREBASE INITIALIZATION (dbaeztts / project-526674425669)
// ============================================================================
const firebaseConfig = {
  apiKey: "AIzaSyBswt-wFNnRyUEtPb98BMd4MgZBRdrnw5Y",
  authDomain: "dbaeztts.firebaseapp.com",
  projectId: "dbaeztts",
  storageBucket: "dbaeztts.firebasestorage.app",
  messagingSenderId: "526674425669",
  appId: "1:526674425669:web:8bc4b7c7e4f0439e46702c"
};

let firebaseApp = null;
let auth = null;
let db = null;
let currentUser = null;

try {
  firebaseApp = initializeApp(firebaseConfig);
  auth = getAuth(firebaseApp);
  db = getFirestore(firebaseApp);
} catch (err) {
  console.warn("Firebase init warning:", err);
}

// ============================================================================
// 2. APPLICATION STATE & LOCALSTORAGE PERSISTENCE (100% AUTONOMOUS)
// ============================================================================
const STORAGE_KEY = "noiz_studio_userdata_v2";

function loadLocalUserData() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) return JSON.parse(raw);
  } catch (_) {}
  return {
    favorites: [
      "noiz-c0750aac",
      "noiz-b0a1531a",
      "noiz-217fe9eb",
      "noiz-212d0ec6",
      "noiz-5449d91f",
      "noiz-95a123f0"
    ],
    customVoices: [],
    history: [],
    noizApiKey: ""
  };
}

function saveLocalUserData() {
  try {
    const payload = {
      favorites: Array.from(state.favorites),
      customVoices: state.customVoices,
      history: state.history.slice(0, 40).map(h => ({
        id: h.id,
        text: h.text,
        voiceId: h.voiceId,
        voiceName: h.voiceName,
        filename: h.filename,
        usedEngine: h.usedEngine,
        sizeKB: h.sizeKB,
        createdAt: h.createdAt,
        hasBlobInDB: Boolean(h.hasBlobInDB)
      })),
      noizApiKey: state.noizApiKey || ""
    };
    localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
  } catch (e) {
    console.warn("localStorage save warning:", e.message);
  }
}

const state = {
  voices: [],
  cachedModelIds: new Set(),
  modelDownloadProgress: {},
  favorites: new Set(),
  customVoices: [],
  history: [],
  blobUrlMap: new Map(), // id -> ObjectURL
  noizApiKey: "",
  selectedVoice: null,
  activeModelId: "v3",
  activeEmotionJson: "",
  activeEmotionPitchMod: 0,
  activeEmotionRateMod: 0,
  outputFormat: "wav",
  activeModalTab: "explore",
  targetDialogueBlockIndex: null,
  dialogueBlocks: [],
  quickAgeCursor: {},
  filters: {
    search: "",
    language: "es",
    gender: "all",
    age: "all",
    style: null
  },
  currentlyPlayingVoiceId: null,
  previewAudio: new Audio(),
  lastGeneratedResult: null
};

// ============================================================================
// 3. UI HELPERS & PROGRESS BAR
// ============================================================================
function showToast(message) {
  const container = document.getElementById("toastContainer");
  if (!container) return;
  const el = document.createElement("div");
  el.className = "toast";
  el.textContent = message;
  container.appendChild(el);
  setTimeout(() => {
    el.remove();
  }, 4200);
}

function setEngineProgress(visible, title = "", percent = 0) {
  const card = document.getElementById("engineProgressCard");
  if (!card) return;
  if (!visible) {
    card.classList.add("hidden");
    return;
  }
  card.classList.remove("hidden");
  document.getElementById("engineProgressTitle").textContent = title;
  document.getElementById("engineProgressPct").textContent = `${percent}%`;
  document.getElementById("engineProgressFill").style.width = `${percent}%`;
}

function parseHz(pitchStr) {
  if (!pitchStr) return 0;
  const m = String(pitchStr).match(/([+-]?\d+)/);
  return m ? parseInt(m[1], 10) : 0;
}

function parsePct(rateStr) {
  if (!rateStr) return 0;
  const m = String(rateStr).match(/([+-]?\d+)/);
  return m ? parseInt(m[1], 10) : 0;
}

function triggerBlobDownload(blobOrUrl, filename) {
  const url = blobOrUrl instanceof Blob ? URL.createObjectURL(blobOrUrl) : blobOrUrl;
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
}

// ============================================================================
// 4. FIREBASE AUTH & FIRESTORE SYNC
// ============================================================================
async function syncToFirestore() {
  saveLocalUserData();
  if (!currentUser || !db) return;
  try {
    await setDoc(
      doc(db, "users", currentUser.uid),
      {
        email: currentUser.email || "",
        displayName: currentUser.displayName || "",
        favorites: Array.from(state.favorites),
        customVoices: state.customVoices,
        updatedAt: new Date().toISOString()
      },
      { merge: true }
    );
  } catch (e) {
    console.warn("Firestore sync info:", e.message);
  }
}

async function loadFromFirestore(uid) {
  if (!db) return;
  try {
    const snap = await getDoc(doc(db, "users", uid));
    if (snap.exists()) {
      const data = snap.data();
      if (Array.isArray(data.favorites)) {
        data.favorites.forEach(id => state.favorites.add(id));
      }
      if (Array.isArray(data.customVoices) && data.customVoices.length > 0) {
        const existingIds = new Set(state.voices.map(v => v.id));
        data.customVoices.forEach(cv => {
          if (!existingIds.has(cv.id)) {
            state.voices.unshift(cv);
            state.customVoices.push(cv);
          }
        });
      }
      saveLocalUserData();
      renderVoiceModal();
    }
  } catch (e) {
    console.warn("Firestore read info:", e.message);
  }
}

function setupFirebaseAuth() {
  const btnLogin = document.getElementById("btnGoogleLogin");
  const profileChip = document.getElementById("userProfileChip");
  const avatarImg = document.getElementById("userAvatarImg");
  const nameLabel = document.getElementById("userNameLabel");
  const btnLogout = document.getElementById("btnLogout");

  if (!auth) return;

  onAuthStateChanged(auth, user => {
    currentUser = user;
    if (user) {
      btnLogin.classList.add("hidden");
      profileChip.classList.remove("hidden");
      avatarImg.src = user.photoURL || "https://noiz.ai/resource/img/tts/final_es_podcast_open.webp";
      nameLabel.textContent = user.displayName || user.email || "Usuario";
      loadFromFirestore(user.uid);
    } else {
      btnLogin.classList.remove("hidden");
      profileChip.classList.add("hidden");
    }
  });

  btnLogin.addEventListener("click", async () => {
    try {
      const provider = new GoogleAuthProvider();
      const result = await signInWithPopup(auth, provider);
      showToast(`¡Bienvenido ${result.user.displayName || result.user.email}! Conectado a dbaeztts.`);
      await syncToFirestore();
    } catch (err) {
      console.error("Google Auth error:", err);
      showToast("Recuerda autorizar tts.laantillana.com en Firebase Console > Authentication > Settings > Dominios autorizados.");
    }
  });

  btnLogout.addEventListener("click", async () => {
    await signOut(auth);
    showToast("Sesión cerrada. Tus datos siguen guardados en tu navegador.");
  });
}

// ============================================================================
// 5. LOAD STATIC CATALOG.JSON DIRECTLY FROM IIS (ZERO BACKEND REQUIRED)
// ============================================================================
async function initCatalog() {
  try {
    const res = await fetch("./catalog.json");
    if (!res.ok) throw new Error(`HTTP ${res.status} al cargar catalog.json`);
    const data = await res.json();

    const localUD = loadLocalUserData();
    state.favorites = new Set(localUD.favorites || []);
    state.customVoices = localUD.customVoices || [];
    state.history = localUD.history || [];
    state.noizApiKey = localUD.noizApiKey || "";
    updateApiKeyBadge();

    state.voices = [...state.customVoices, ...(data.voices || [])];
    document.getElementById("navTotalVoicesCount").textContent = state.voices.length;

    // Check which Piper ONNX models are already cached offline in browser
    await refreshCachedModelsStatus();

    // Select default voice ("Coco" c0750aac)
    const defaultVoice =
      state.voices.find(v => v.noizVoiceId === "c0750aac") ||
      state.voices.find(v => v.noizVoiceId === "b0a1531a") ||
      state.voices[0];

    if (defaultVoice) {
      selectActiveVoice(defaultVoice, false);
    }

    // Pre-warm speechSynthesis voices list in browser
    if ("speechSynthesis" in window) {
      window.speechSynthesis.getVoices();
    }

    populateDesignerBaseVoices();
    renderVoiceModal();
    renderHistory();
    renderDownloadableModels();
  } catch (err) {
    console.error("Failed to load catalog.json:", err);
    showToast("Error cargando catalog.json: " + err.message);
  }
}

async function refreshCachedModelsStatus() {
  const cached = await getCachedModelIds();
  state.cachedModelIds = new Set(cached);
  const summaryEl = document.getElementById("cachedModelsSummary");
  if (summaryEl) {
    summaryEl.textContent =
      cached.length > 0
        ? `${cached.length} modelos guardados offline (${cached.join(", ")})`
        : "Ninguno precargado aún (se descargan automáticamente la primera vez que pulses Speak It).";
  }
}

function updateApiKeyBadge() {
  const badge = document.getElementById("apiKeyStatusBadge");
  if (!badge) return;
  if (state.noizApiKey) {
    badge.textContent = "Guardada ✓";
    badge.style.background = "rgba(34, 197, 94, 0.2)";
    badge.style.color = "#86efac";
  } else {
    badge.textContent = "10k Gratis";
  }
}

// ============================================================================
// 6. SELECT ACTIVE VOICE & UPDATE STUDIO / DIALOGUE BLOCKS
// ============================================================================
function selectActiveVoice(voice, closeAfter = true) {
  if (state.targetDialogueBlockIndex !== null && state.dialogueBlocks[state.targetDialogueBlockIndex]) {
    state.dialogueBlocks[state.targetDialogueBlockIndex].voice = voice;
    state.targetDialogueBlockIndex = null;
    renderDialogueBlocks();
    if (closeAfter) {
      document.getElementById("voiceSelectorModal").classList.add("hidden");
      showToast(`Voz asignada al bloque de diálogo: ${voice.name}`);
    }
    return;
  }

  state.selectedVoice = voice;
  const spec = resolvePiperVoiceSpec(voice);
  const piperMeta = PIPER_MODELS[spec.modelId];

  document.getElementById("currentVoiceAvatar").src = voice.avatar;
  document.getElementById("currentVoiceName").textContent = voice.name;
  document.getElementById("currentVoiceIdBadge").textContent = `ID: ${voice.noizVoiceId || voice.shortName}`;
  document.getElementById("currentVoiceAgeBadge").textContent = voice.age || "Adulto";
  document.getElementById("currentVoiceGenderBadge").textContent = voice.gender || "Femenino";
  document.getElementById("currentVoiceSubtitle").textContent = voice.subtitle || `${voice.age} · ${voice.gender}`;

  document.getElementById("inspectorVoiceImg").src = voice.avatar;
  document.getElementById("inspectorVoiceName").textContent = voice.name;
  document.getElementById("inspectorVoiceTags").textContent = `${voice.age} · ${voice.gender} · ${(voice.styles || []).join(", ")}`;

  document.getElementById("activeSpeakerEngineLabel").textContent =
    `🧠 Motor Autónomo: ${piperMeta ? piperMeta.name : spec.modelId}${spec.speakerId ? " (F)" : ""}`;

  const hz = parseHz(voice.pitch);
  const pct = parsePct(voice.rate);
  const pitchRange = document.getElementById("pitchRange");
  const rateRange = document.getElementById("rateRange");
  pitchRange.value = hz;
  rateRange.value = pct;
  document.getElementById("pitchValueLabel").textContent = `${hz >= 0 ? "+" : ""}${hz}Hz`;
  const speedMult = (1 + pct / 100).toFixed(2);
  document.getElementById("rateValueLabel").textContent = `${speedMult}x (${pct >= 0 ? "+" : ""}${pct}%)`;

  const dspSelect = document.getElementById("dspProfileSelect");
  if (voice.dspProfile && Array.from(dspSelect.options).some(o => o.value === voice.dspProfile)) {
    dspSelect.value = voice.dspProfile;
  } else {
    dspSelect.value = "natural";
  }

  if (closeAfter) {
    document.getElementById("voiceSelectorModal").classList.add("hidden");
    showToast(`Voz activa: ${voice.name} (${voice.age} · ${voice.gender})`);
  }
}

// ============================================================================
// 7. RENDER NOIZ AI VOICE SELECTOR MODAL ("SELECCIONAR VOZ")
// ============================================================================
function getFilteredVoices() {
  return state.voices.filter(v => {
    if (state.activeModalTab === "my-voices" && !v.isCustom) return false;
    if (state.activeModalTab === "favorites" && !state.favorites.has(v.id)) return false;

    if (state.filters.language !== "all") {
      if (state.filters.language === "es") {
        if (v.language !== "es" && v.language !== "multi") return false;
      } else if (v.language !== state.filters.language) {
        return false;
      }
    }

    if (state.filters.gender !== "all" && v.gender !== state.filters.gender) {
      return false;
    }

    if (state.filters.age !== "all" && v.age !== state.filters.age) {
      return false;
    }

    if (state.filters.style) {
      if (!Array.isArray(v.styles) || !v.styles.includes(state.filters.style)) {
        return false;
      }
    }

    if (state.filters.search.trim()) {
      const q = state.filters.search.toLowerCase();
      const haystack = `${v.name} ${v.subtitle} ${v.country} ${v.age} ${v.gender} ${(v.styles || []).join(" ")} ${(v.labels || []).join(" ")} ${v.noizVoiceId || ""} ${v.shortName}`.toLowerCase();
      if (!haystack.includes(q)) return false;
    }

    return true;
  });
}

function renderVoiceModal() {
  const myCount = state.voices.filter(v => v.isCustom).length;
  document.getElementById("myVoicesCountBadge").textContent = myCount;
  document.getElementById("favVoicesCountBadge").textContent = state.favorites.size;

  const featuredSection = document.getElementById("featuredSection");
  const featuredRow = document.getElementById("featuredCardsRow");
  const featuredVoices = state.voices.filter(v => v.category === "featured").slice(0, 5);

  if (state.activeModalTab === "explore" && !state.filters.search && state.filters.age === "all" && state.filters.gender === "all") {
    featuredSection.classList.remove("hidden");
    featuredRow.innerHTML = featuredVoices
      .map(
        v => `
      <div class="noiz-featured-card" data-voice-id="${v.id}">
        <img src="${v.featuredImage || v.avatar}" alt="${v.name}" loading="lazy" onerror="this.src='https://noiz.ai/resource/img/tts/voice_clone_poster_1.jpg'" />
        <div class="noiz-featured-overlay">
          <button class="featured-use-btn" data-action="use" data-voice-id="${v.id}">Usar voz</button>
          <button class="featured-play-btn" data-action="preview" data-voice-id="${v.id}" title="Escuchar muestra">
            ${state.currentlyPlayingVoiceId === v.id ? "⏹" : "▶"}
          </button>
          <div class="featured-title">${v.displayNameClean || v.name}</div>
          <div class="featured-tags">
            <span class="featured-lang-pill">ES Español</span>
            <span class="featured-lang-pill">${v.age}</span>
          </div>
        </div>
      </div>
    `
      )
      .join("");
  } else {
    featuredSection.classList.add("hidden");
  }

  const filtered = getFilteredVoices();
  document.getElementById("filteredVoicesCount").textContent = filtered.length;

  const gridContainer = document.getElementById("voicesGridContainer");
  if (filtered.length === 0) {
    gridContainer.innerHTML = `
      <div style="grid-column: 1 / -1; text-align: center; padding: 36px; color: #9ea3b5;">
        No se encontraron voces con esos filtros. Pulsa "⚙️ Filtrar" para restablecer la búsqueda.
      </div>
    `;
  } else {
    gridContainer.innerHTML = filtered.slice(0, 120).map(v => renderVoiceCardHTML(v)).join("");
  }

  const recentSection = document.getElementById("recentSection");
  const recentGrid = document.getElementById("recentVoicesGrid");
  const recentVoices = state.voices.filter(v => v.category === "recent");

  if (state.activeModalTab === "explore" && !state.filters.search && state.filters.age === "all") {
    recentSection.classList.remove("hidden");
    recentGrid.innerHTML = recentVoices.map(v => renderVoiceCardHTML(v)).join("");
  } else {
    recentSection.classList.add("hidden");
  }
}

function renderVoiceCardHTML(v) {
  const isFav = state.favorites.has(v.id);
  const isPlaying = state.currentlyPlayingVoiceId === v.id;
  const hasRealAudio = Boolean(v.realAudioUrl || v.fallbackAudioUrl);

  return `
    <div class="noiz-voice-card" data-voice-id="${v.id}">
      <div class="voice-card-left">
        <div class="voice-avatar-box ${isPlaying ? "playing" : ""}" data-action="preview" data-voice-id="${v.id}" title="Escuchar muestra de voz">
          <img src="${v.avatar}" alt="${v.name}" loading="lazy" onerror="this.src='https://noiz.ai/resource/img/tts/voice_clone_poster_2.jpg'" />
          <div class="voice-play-overlay">${isPlaying ? "⏹" : "▶"}</div>
        </div>
        <div class="voice-meta">
          <div class="voice-name" title="${v.name}">${v.name}</div>
          <div class="voice-badges-row">
            ${hasRealAudio ? `<span class="voice-mini-tag real-noiz">✓ Noiz</span>` : `<span class="voice-mini-tag">${v.flag || "🇪🇸"} ES</span>`}
            <span class="voice-mini-tag age-${v.age}">${v.age}</span>
            <span class="voice-mini-tag">${v.gender === "Femenino" ? "♀ Fem" : "♂ Masc"}</span>
          </div>
          <div class="voice-stats-row">
            <span>ılı ${v.plays || "1.4k"}</span>
            <button class="btn-fav-heart ${isFav ? "favorited" : ""}" data-action="fav" data-voice-id="${v.id}" title="Guardar en Favoritos">
              ${isFav ? "♥" : "♡"} ${(v.likes || 5) + (isFav ? 1 : 0)}
            </button>
          </div>
        </div>
      </div>
      <div class="voice-card-actions">
        <button class="btn-usar-voice" data-action="use" data-voice-id="${v.id}">Usar</button>
        <button class="btn-dl-voice-icon" data-action="download-voice" data-voice-id="${v.id}" title="Descargar muestra de esta voz en tu PC">⬇</button>
      </div>
    </div>
  `;
}

// ============================================================================
// 8. PREVIEW & 100% INDEPENDENT SYNTHESIS (BROWSER PIPER ONNX + INSTANT SPEECH)
// ============================================================================
async function previewVoice(voice, forceSynthesize = false) {
  if (!voice) return;

  if (state.currentlyPlayingVoiceId === voice.id) {
    state.previewAudio.pause();
    if ("speechSynthesis" in window) window.speechSynthesis.cancel();
    state.currentlyPlayingVoiceId = null;
    renderVoiceModal();
    return;
  }

  state.currentlyPlayingVoiceId = voice.id;
  renderVoiceModal();

  // 1. Try playing local / original sample MP3/WAV if not forcing fresh synthesis
  const candidateUrls = [voice.realAudioUrl, voice.fallbackAudioUrl].filter(Boolean);
  if (!forceSynthesize && candidateUrls.length > 0) {
    showToast(`🔊 Reproduciendo muestra de "${voice.name}"...`);
    let played = false;
    for (const url of candidateUrls) {
      try {
        await playAudioUrlOnce(url);
        played = true;
        break;
      } catch (_) {}
    }
    if (played) return;
  }

  // 2. If forcing synthesis (e.g. "▶ Probar Síntesis" or designer test) -> use our 100% Autonomous Browser Piper Neural Engine!
  const sampleText =
    voice.sampleText ||
    `Hola, soy ${voice.displayNameClean || voice.name}, una voz ${voice.age.toLowerCase()} lista para tus proyectos.`;

  const engineMode = document.getElementById("engineModeSelect")?.value || "browser-onnx";

  if (engineMode === "browser-instant" || (!forceSynthesize && !state.cachedModelIds.has(resolvePiperVoiceSpec(voice).modelId))) {
    // Instant zero-wait preview when browsing modal cards whose remote URL expired
    try {
      const info = speakInstantBrowserVoice({
        text: sampleText,
        voice,
        pitchHz: parseHz(voice.pitch),
        ratePct: parsePct(voice.rate)
      });
      showToast(`🗣️ Vista previa instantánea (${info.voiceUsed}) · Pulsa "Speak It" para generar audio neuronal WAV.`);
    } catch (e) {
      showToast("Pulsa 'Usar' y luego 'Speak It' para generar el audio neuronal.");
    }
    state.currentlyPlayingVoiceId = null;
    renderVoiceModal();
    return;
  }

  // Synthesize via Browser Piper ONNX
  try {
    const spec = resolvePiperVoiceSpec(voice);
    const meta = PIPER_MODELS[spec.modelId];
    const result = await synthesizeInBrowser({
      text: sampleText,
      voice,
      pitchHz: parseHz(voice.pitch),
      ratePct: parsePct(voice.rate),
      dspProfile: voice.dspProfile || "natural",
      onProgress: prog => {
        if (!prog.cached) {
          setEngineProgress(
            true,
            `🧠 Descargando modelo neuronal ${meta ? meta.name : spec.modelId} (${prog.loadedMB} / ${prog.totalMB} MB)...`,
            prog.percent
          );
        }
      }
    });
    setEngineProgress(false);
    await refreshCachedModelsStatus();
    renderDownloadableModels();

    const objUrl = URL.createObjectURL(result.blob);
    state.previewAudio.src = objUrl;
    state.previewAudio.onended = () => {
      state.currentlyPlayingVoiceId = null;
      renderVoiceModal();
    };
    await state.previewAudio.play();
  } catch (err) {
    setEngineProgress(false);
    state.currentlyPlayingVoiceId = null;
    renderVoiceModal();
    showToast(`Aviso en vista previa: ${err.message}`);
  }
}

function playAudioUrlOnce(url) {
  return new Promise((resolve, reject) => {
    state.previewAudio.src = url;
    state.previewAudio.onended = () => {
      state.currentlyPlayingVoiceId = null;
      renderVoiceModal();
    };
    state.previewAudio.onerror = () => reject(new Error("Audio load failed"));
    state.previewAudio.play().then(resolve).catch(reject);
  });
}

async function synthesizeMainText() {
  const text = document.getElementById("ttsTextInput").value.trim();
  if (!text) {
    showToast("Por favor escribe algún texto en el editor para convertir a voz.");
    return;
  }

  const voice = state.selectedVoice || state.voices[0];
  const baseHz = parseInt(document.getElementById("pitchRange").value, 10) || 0;
  const basePct = parseInt(document.getElementById("rateRange").value, 10) || 0;
  const finalHz = Math.max(-45, Math.min(55, baseHz + state.activeEmotionPitchMod));
  const finalPct = Math.max(-40, Math.min(50, basePct + state.activeEmotionRateMod));
  const dspProfile = document.getElementById("dspProfileSelect").value;
  const engineMode = document.getElementById("engineModeSelect").value;
  const emoIntensity = (parseInt(document.getElementById("emoIntensityRange").value, 10) || 80) / 100;

  // Mode 1: Instant Browser Speech (Zero download)
  if (engineMode === "browser-instant") {
    try {
      const info = speakInstantBrowserVoice({ text, voice, pitchHz: finalHz, ratePct: finalPct });
      showToast(`🗣️ Reproduciendo con voz instantánea: ${info.voiceUsed}. (Cambia a "Neuronal Autónomo" para descargar el WAV).`);
    } catch (err) {
      showToast(`Error: ${err.message}`);
    }
    return;
  }

  const btn = document.getElementById("btnSynthesizeMain");
  const btnText = document.getElementById("btnSynthesizeText");
  btn.disabled = true;
  btnText.textContent = "Sintetizando voz neuronal...";

  try {
    // Optional Mode 3: Only if user explicitly picked "Servidor Node Local Opcional"
    if (engineMode === "local-proxy") {
      try {
        const res = await fetch("http://localhost:3000/api/tts/synthesize", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            text,
            voiceId: voice.id,
            noizVoiceId: voice.noizVoiceId,
            voiceName: voice.name,
            shortName: voice.shortName,
            pitch: `${finalHz >= 0 ? "+" : ""}${finalHz}Hz`,
            rate: `${finalPct >= 0 ? "+" : ""}${finalPct}%`,
            speed: Number((1 + finalPct / 100).toFixed(2)),
            modelId: state.activeModelId,
            emo: state.activeEmotionJson,
            dspProfile,
            apiKey: state.noizApiKey || ""
          })
        });
        const data = await res.json();
        if (res.ok && data.audioUrl) {
          const fullUrl = data.audioUrl.startsWith("http") ? data.audioUrl : `http://localhost:3000${data.audioUrl}`;
          const audioResp = await fetch(fullUrl);
          const blob = await audioResp.blob();
          await finalizeGeneratedBlob(blob, text, voice, "local-server-3000", "mp3");
          return;
        }
      } catch (_) {
        showToast("Servidor local (puerto 3000) apagado → cambiando automáticamente a Motor Neuronal Autónomo en Navegador...");
      }
    }

    // Default Mode: 100% Autonomous Browser Piper ONNX Engine (Zero server!)
    const spec = resolvePiperVoiceSpec(voice);
    const meta = PIPER_MODELS[spec.modelId];

    const result = await synthesizeInBrowser({
      text,
      voice,
      pitchHz: finalHz,
      ratePct: finalPct,
      dspProfile,
      emotionalIntensity: emoIntensity,
      onProgress: prog => {
        if (!prog.cached) {
          setEngineProgress(
            true,
            `🧠 Descargando modelo neuronal ${meta ? meta.name : spec.modelId} (${prog.loadedMB} / ${prog.totalMB} MB)...`,
            prog.percent
          );
        }
      }
    });

    setEngineProgress(false);
    await refreshCachedModelsStatus();
    renderDownloadableModels();

    await finalizeGeneratedBlob(
      result.blob,
      text,
      voice,
      `Neuronal Autónomo (${spec.modelId})`,
      "wav"
    );
  } catch (err) {
    setEngineProgress(false);
    console.error("Synthesis error:", err);
    showToast(`Error generando voz: ${err.message}`);
  } finally {
    btn.disabled = false;
    btnText.textContent = "Speak It · Generar Voz";
  }
}

async function finalizeGeneratedBlob(blob, text, voice, engineLabel, ext = "wav") {
  const id = `gen-${Date.now()}`;
  const safeName = (voice.displayNameClean || voice.name || "voz")
    .replace(/[^a-zA-Z0-9_-]/g, "_")
    .replace(/_+/g, "_")
    .slice(0, 32);
  const timestamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const filename = `tts_${safeName}_${timestamp}.${ext}`;

  await saveAudioBlobToDB(id, blob);
  const objectUrl = URL.createObjectURL(blob);
  state.blobUrlMap.set(id, objectUrl);

  const entry = {
    id,
    text: text.slice(0, 400),
    voiceId: voice.id,
    voiceName: `${voice.name} (${voice.age} · ${voice.gender})`,
    filename,
    usedEngine: engineLabel,
    audioUrl: objectUrl,
    blob,
    sizeKB: Math.round((blob.size / 1024) * 10) / 10,
    createdAt: new Date().toISOString(),
    hasBlobInDB: true
  };

  state.lastGeneratedResult = entry;
  state.history.unshift(entry);
  saveLocalUserData();
  renderHistory();

  // Show master player
  const card = document.getElementById("audioResultCard");
  card.classList.remove("hidden");
  document.getElementById("resultSourceBadge").textContent = `✓ ${engineLabel}`;
  document.getElementById("resultVoiceTitle").textContent = entry.voiceName;
  document.getElementById("resultFilePathLabel").textContent = `${filename} · ${entry.sizeKB} KB · Guardado en tu navegador`;

  const dlBtn = document.getElementById("btnDownloadMp3");
  dlBtn.href = objectUrl;
  dlBtn.download = filename;
  dlBtn.textContent = `⬇ Descargar ${ext.toUpperCase()} (${entry.sizeKB} KB)`;

  const mainAudio = document.getElementById("mainAudioElement");
  mainAudio.src = objectUrl;
  mainAudio.play().catch(() => {});
  drawWaveformAnimation(mainAudio);

  showToast(`✓ Audio neuronal listo (${entry.sizeKB} KB). Pulsa "⬇ Descargar ${ext.toUpperCase()}" para guardarlo en tu PC.`);
}

// ============================================================================
// 9. MULTI-SPEAKER DIALOGUE BLOCKS & 100% BROWSER STITCHING
// ============================================================================
function addDialogueBlock(customVoice = null, initialText = "") {
  const ageRotation = ["Niño", "Mayor", "Adolescente", "Adulto", "Joven"];
  const targetAge = ageRotation[state.dialogueBlocks.length % ageRotation.length];
  const fallbackVoice =
    customVoice ||
    state.voices.find(v => v.age === targetAge && v.id !== (state.selectedVoice && state.selectedVoice.id)) ||
    state.voices[(state.dialogueBlocks.length + 1) % state.voices.length];

  state.dialogueBlocks.push({
    id: `blk-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    voice: fallbackVoice,
    text: initialText || `Hola, soy ${fallbackVoice.displayNameClean || fallbackVoice.name} y esta es mi intervención en el diálogo.`
  });

  renderDialogueBlocks();
}

function renderDialogueBlocks() {
  const container = document.getElementById("dialogueBlocksList");
  const btnGenDlg = document.getElementById("btnSynthesizeDialogue");

  if (state.dialogueBlocks.length === 0) {
    container.innerHTML = "";
    btnGenDlg.classList.add("hidden");
    return;
  }

  btnGenDlg.classList.remove("hidden");
  container.innerHTML = state.dialogueBlocks
    .map(
      (b, idx) => `
    <div class="dialogue-item-card" data-dlg-idx="${idx}">
      <div class="dialogue-item-header">
        <div class="dialogue-item-voice" data-change-dlg-voice="${idx}" title="Cambiar la voz de este interlocutor">
          <img src="${b.voice.avatar}" alt="${b.voice.name}" onerror="this.src='https://noiz.ai/resource/img/tts/voice_clone_poster_3.jpg'" />
          <div>
            <strong style="font-size:0.86rem;">Párrafo #${idx + 2}: ${b.voice.name}</strong>
            <div style="font-size:0.72rem; color:#9ea3b5;">${b.voice.age} · ${b.voice.gender} ▾</div>
          </div>
        </div>
        <div style="display:flex; gap:6px;">
          <button class="btn-ghost-sm" data-preview-dlg="${idx}">▶ Probar este párrafo</button>
          <button class="btn-ghost-sm" data-remove-dlg="${idx}" style="color:#fca5a5;">✕ Quitar</button>
        </div>
      </div>
      <textarea class="dialogue-textarea" rows="3" data-dlg-textarea="${idx}">${b.text}</textarea>
    </div>
  `
    )
    .join("");
}

async function synthesizeFullDialogue() {
  const mainVoice = state.selectedVoice || state.voices[0];
  const mainText = document.getElementById("ttsTextInput").value.trim();

  const blocks = [];
  if (mainText) {
    blocks.push({
      voice: mainVoice,
      pitchHz: parseInt(document.getElementById("pitchRange").value, 10) || parseHz(mainVoice.pitch),
      ratePct: parseInt(document.getElementById("rateRange").value, 10) || parsePct(mainVoice.rate),
      dspProfile: document.getElementById("dspProfileSelect").value,
      text: mainText
    });
  }

  state.dialogueBlocks.forEach(b => {
    if (b.text && b.text.trim()) {
      blocks.push({
        voice: b.voice,
        pitchHz: parseHz(b.voice.pitch),
        ratePct: parsePct(b.voice.rate),
        dspProfile: b.voice.dspProfile || "natural",
        text: b.text.trim()
      });
    }
  });

  if (blocks.length === 0) {
    showToast("Escribe texto en al menos un bloque para generar el diálogo.");
    return;
  }

  const btn = document.getElementById("btnSynthesizeDialogue");
  btn.disabled = true;
  btn.textContent = "⏳ Generando diálogo multi-voz en navegador...";

  try {
    const result = await synthesizeDialogueInBrowser(blocks, (curr, total, vName) => {
      setEngineProgress(true, `🎬 Sintetizando locutor ${curr}/${total}: ${vName}...`, Math.round((curr / total) * 90));
    });
    setEngineProgress(false);

    const names = [...new Set(blocks.map(b => b.voice.displayNameClean || b.voice.name))].slice(0, 3).join(", ");
    const combinedText = blocks.map(b => `[${b.voice.displayNameClean || b.voice.name}]: ${b.text}`).join(" | ");

    await finalizeGeneratedBlob(
      result.blob,
      combinedText,
      { id: "multi-speaker", name: `Diálogo (${names})`, displayNameClean: "dialogo_multivoz", age: "Multi", gender: "H/M" },
      "Diálogo Multi-Locutor Autónomo",
      "wav"
    );
  } catch (err) {
    setEngineProgress(false);
    showToast(`Error en diálogo: ${err.message}`);
  } finally {
    btn.disabled = false;
    btn.textContent = "🎬 Generar Diálogo Multi-Voz Completo";
  }
}

// ============================================================================
// 10. WAVEFORM ANIMATION & CLIENT-SIDE DSP WAV RE-EXPORT
// ============================================================================
function drawWaveformAnimation(audioEl) {
  const canvas = document.getElementById("waveformCanvas");
  const ctx = canvas.getContext("2d");
  const playBtn = document.getElementById("btnPlayPauseResult");
  const timeLabel = document.getElementById("audioTimeLabel");

  let animId = null;
  const bars = 68;

  function renderFrame() {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const progress = audioEl.duration ? audioEl.currentTime / audioEl.duration : 0;

    for (let i = 0; i < bars; i++) {
      const x = (i / bars) * canvas.width;
      const barWidth = canvas.width / bars - 3;
      const isPlayed = i / bars <= progress;
      const pulse = !audioEl.paused
        ? Math.abs(Math.sin(Date.now() * 0.009 + i * 0.45)) * 0.72 + 0.22
        : 0.32 + Math.abs(Math.sin(i * 0.5)) * 0.45;
      const barHeight = Math.max(6, pulse * (canvas.height - 10));
      const y = (canvas.height - barHeight) / 2;

      ctx.fillStyle = isPlayed ? "#7c5cfc" : "rgba(255,255,255,0.22)";
      ctx.beginPath();
      ctx.roundRect(x + 2, y, barWidth, barHeight, 4);
      ctx.fill();
    }

    const sec = Math.floor(audioEl.currentTime || 0);
    const mins = String(Math.floor(sec / 60)).padStart(2, "0");
    const secs = String(sec % 60).padStart(2, "0");
    timeLabel.textContent = `${mins}:${secs}`;

    if (!audioEl.paused) {
      playBtn.textContent = "⏸";
      animId = requestAnimationFrame(renderFrame);
    } else {
      playBtn.textContent = "▶";
    }
  }

  audioEl.onplay = () => {
    cancelAnimationFrame(animId);
    renderFrame();
  };
  audioEl.onpause = () => {
    cancelAnimationFrame(animId);
    renderFrame();
  };
  audioEl.onended = () => {
    cancelAnimationFrame(animId);
    renderFrame();
  };

  renderFrame();
}

async function exportDspWavFile() {
  if (!state.lastGeneratedResult || !state.lastGeneratedResult.audioUrl) {
    showToast("Primero genera un audio para exportarlo con efecto DSP.");
    return;
  }

  const dspProfile = document.getElementById("dspProfileSelect").value;
  showToast(`Aplicando filtro DSP "${dspProfile}" y descargando WAV...`);

  try {
    const response = await fetch(state.lastGeneratedResult.audioUrl);
    const arrayBuffer = await response.arrayBuffer();
    const audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    const decoded = await audioCtx.decodeAudioData(arrayBuffer);

    const offlineCtx = new OfflineAudioContext(
      decoded.numberOfChannels,
      decoded.length,
      decoded.sampleRate
    );

    const source = offlineCtx.createBufferSource();
    source.buffer = decoded;

    const filter = offlineCtx.createBiquadFilter();
    if (dspProfile === "child") {
      filter.type = "peaking";
      filter.frequency.value = 2600;
      filter.gain.value = 6.5;
    } else if (dspProfile === "teen") {
      filter.type = "highshelf";
      filter.frequency.value = 3200;
      filter.gain.value = 4.5;
    } else if (dspProfile === "elder") {
      filter.type = "lowshelf";
      filter.frequency.value = 240;
      filter.gain.value = 5.5;
    } else if (dspProfile === "horror") {
      filter.type = "lowpass";
      filter.frequency.value = 1750;
    } else if (dspProfile === "telephone") {
      filter.type = "bandpass";
      filter.frequency.value = 1200;
      filter.Q.value = 2.0;
    } else if (dspProfile === "warm" || dspProfile === "broadcast") {
      filter.type = "lowshelf";
      filter.frequency.value = 180;
      filter.gain.value = 4.5;
    } else {
      filter.type = "allpass";
    }

    source.connect(filter);
    filter.connect(offlineCtx.destination);
    source.start(0);

    const renderedBuffer = await offlineCtx.startRendering();
    const wavBlob = audioBufferToWavBlob(renderedBuffer);
    const safeName = (state.lastGeneratedResult.voiceName || "voz").replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 30);
    triggerBlobDownload(wavBlob, `tts_dsp_${dspProfile}_${safeName}.wav`);
    showToast("✓ WAV procesado con filtro DSP descargado en tu PC.");
  } catch (err) {
    showToast(`Error exportando WAV: ${err.message}`);
  }
}

// ============================================================================
// 11. DOWNLOAD SINGLE VOICE, BATCH PACKS & OFFLINE ONNX MODELS (100% BROWSER)
// ============================================================================
async function downloadSingleVoicePack(voice) {
  // If it's a local audio file hosted on IIS (like Coco!), download directly!
  if (voice.realAudioUrl && voice.realAudioUrl.startsWith("/")) {
    triggerBlobDownload(voice.realAudioUrl, `${voice.displayNameClean || voice.name}_original.mp3`);
    showToast(`✓ Descargando audio original de "${voice.name}"...`);
    return;
  }

  // Otherwise synthesize a high-quality WAV sample directly in the browser and download it!
  showToast(`🧠 Generando muestra WAV de "${voice.name}" para descargar...`);
  try {
    const res = await synthesizeInBrowser({
      text: voice.sampleText || `Hola, soy ${voice.displayNameClean || voice.name}, una voz lista para tus proyectos.`,
      voice,
      pitchHz: parseHz(voice.pitch),
      ratePct: parsePct(voice.rate),
      dspProfile: voice.dspProfile || "natural",
      onProgress: prog => {
        if (!prog.cached) {
          setEngineProgress(true, `Descargando modelo neuronal (${prog.loadedMB} / ${prog.totalMB} MB)...`, prog.percent);
        }
      }
    });
    setEngineProgress(false);
    const safeName = (voice.displayNameClean || voice.name).replace(/[^a-zA-Z0-9_-]/g, "_");
    triggerBlobDownload(res.blob, `${safeName}_muestra.wav`);
    showToast(`✓ Muestra WAV de "${voice.name}" descargada en tu PC.`);
  } catch (err) {
    setEngineProgress(false);
    showToast(`Error descargando voz: ${err.message}`);
  }
}

function downloadBatchVoicesByAge(ageGroup) {
  const voicesInGroup = state.voices.filter(v => v.age === ageGroup && v.language === "es");
  const jsonBlob = new Blob([JSON.stringify(voicesInGroup, null, 2)], { type: "application/json" });
  triggerBlobDownload(jsonBlob, `pack_voces_${ageGroup.toLowerCase()}_${voicesInGroup.length}_voces.json`);
  showToast(`✓ Pack de ${voicesInGroup.length} voces (${ageGroup}) descargado en formato JSON.`);
}

function renderDownloadableModels() {
  const grid = document.getElementById("onnxModelsGrid");
  if (!grid) return;

  const modelsList = Object.values(PIPER_MODELS);
  grid.innerHTML = modelsList
    .map(m => {
      const isCached = state.cachedModelIds.has(m.id);
      const prog = state.modelDownloadProgress[m.id];
      const isDownloading = prog && prog.status === "downloading";
      const pct = isCached ? 100 : isDownloading ? prog.percent || 10 : 0;
      const directHfUrl = `https://huggingface.co/rhasspy/piper-voices/resolve/main/${m.path}?download=true`;

      return `
      <div class="model-card">
        <div class="model-card-header">
          <h4>${m.name}</h4>
          <span class="model-size-badge">~${m.sizeMB} MB</span>
        </div>
        <div class="voice-badges-row">
          <span class="voice-mini-tag">Piper ONNX WASM</span>
          <span class="voice-mini-tag">${m.lang.toUpperCase()}</span>
          ${isCached ? `<span class="voice-mini-tag real-noiz">✓ Listo Offline en Navegador</span>` : `<span class="voice-mini-tag">Bajo demanda</span>`}
        </div>
        <div class="model-progress-bar">
          <div class="model-progress-fill" style="width: ${pct}%"></div>
        </div>
        <div style="font-size: 0.72rem; color: #9ea3b5; font-family: monospace;">
          ${
            isCached
              ? "✓ Guardado permanentemente en tu navegador (funciona sin internet ni servidor)"
              : isDownloading
              ? `⏳ Descargando a caché offline... ${pct}% (${prog.loadedMB || 0} / ${prog.totalMB || m.sizeMB} MB)`
              : "Pulsa precargar para tener esta voz neuronal instantánea y 100% offline."
          }
        </div>
        <div class="model-actions">
          <button class="btn-usar-voice" data-model-dl="${m.id}" ${isDownloading ? "disabled" : ""}>
            ${isCached ? "✓ Ya en Caché Offline" : isDownloading ? "Descargando..." : "⬇ Precargar en Navegador (Offline)"}
          </button>
          <a href="${directHfUrl}" target="_blank" rel="noopener" class="btn-ghost-sm" style="text-decoration:none; display:inline-flex; align-items:center;">
            Archivo .onnx ↗
          </a>
        </div>
      </div>
    `;
    })
    .join("");
}

async function startBrowserModelPrefetch(modelId) {
  if (state.modelDownloadProgress[modelId]?.status === "downloading") return;
  state.modelDownloadProgress[modelId] = { status: "downloading", percent: 5 };
  renderDownloadableModels();

  try {
    await prefetchModel(modelId, prog => {
      state.modelDownloadProgress[modelId] = {
        status: "downloading",
        percent: prog.percent,
        loadedMB: prog.loadedMB,
        totalMB: prog.totalMB
      };
      renderDownloadableModels();
    });
    state.modelDownloadProgress[modelId] = { status: "completed", percent: 100 };
    await refreshCachedModelsStatus();
    renderDownloadableModels();
    showToast(`✓ Modelo ${PIPER_MODELS[modelId].name} guardado offline en tu navegador.`);
  } catch (err) {
    state.modelDownloadProgress[modelId] = { status: "error" };
    renderDownloadableModels();
    showToast(`Error precargando modelo: ${err.message}`);
  }
}

// ============================================================================
// 12. RENDER HISTORY & DESIGNER BASE VOICES
// ============================================================================
function renderHistory() {
  const list = document.getElementById("historyList");
  const badge = document.getElementById("historyCountBadge");
  badge.textContent = state.history.length;

  if (state.history.length === 0) {
    list.innerHTML = `<p class="empty-hint" style="font-size:0.78rem; color:#6c7286;">Tus audios generados aparecerán aquí con reproducción y descarga directa.</p>`;
    return;
  }

  list.innerHTML = state.history
    .slice(0, 25)
    .map(
      item => `
    <div class="history-item">
      <div class="history-item-top">
        <span>${item.voiceName}</span>
        <span style="font-size:0.68rem; color:#86efac;">${item.sizeKB || 0} KB</span>
      </div>
      <div class="history-item-text">"${item.text}"</div>
      <div class="history-item-actions">
        <button data-play-history-id="${item.id}">▶ Reproducir</button>
        <button data-dl-history-id="${item.id}">⬇ Descargar</button>
      </div>
    </div>
  `
    )
    .join("");
}

function populateDesignerBaseVoices() {
  const select = document.getElementById("designBaseVoiceSelect");
  const models = Object.values(PIPER_MODELS);
  select.innerHTML = models
    .map(m => `<option value="${m.id}">${m.name}</option>`)
    .join("");
}

// ============================================================================
// 13. CLIENT-SIDE AUTO-EMOTIONS ENHANCER (100% INDEPENDENT)
// ============================================================================
function enhanceEmotionsLocally(text) {
  const sentences = text.trim().split(/(?<=[.!?¡¿])\s+/);
  return sentences
    .map((s, idx) => {
      const lower = s.toLowerCase();
      if (lower.includes("ja, ja") || lower.includes("jaja") || lower.includes("divertid") || lower.includes("increíble") || lower.includes("feliz")) {
        return `[Chuckles] ${s}`;
      }
      if (lower.includes("secreto") || lower.includes("silencio") || lower.includes("oscuridad") || lower.includes("noche") || lower.includes("miedo")) {
        return `[Whisper] ${s} [Sigh]`;
      }
      if (lower.includes("triste") || lower.includes("recuerdo") || lower.includes("años") || lower.includes("jamás") || lower.includes("misericordia")) {
        return `[Sigh] ${s}`;
      }
      if (s.includes("¡") || s.includes("!")) {
        return `[Emphasis] ${s}`;
      }
      if (idx === 0) {
        return `[Clear_throat] ${s}`;
      }
      return s;
    })
    .join(" ");
}

// ============================================================================
// 14. EVENT LISTENERS
// ============================================================================
document.addEventListener("DOMContentLoaded", () => {
  setupFirebaseAuth();
  initCatalog();

  // Left Sidebar View Switching
  document.querySelectorAll(".sidebar-nav-item[data-view]").forEach(btn => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".sidebar-nav-item").forEach(b => b.classList.remove("active"));
      btn.classList.add("active");
      const viewName = btn.getAttribute("data-view");
      document.querySelectorAll(".view-section").forEach(s => s.classList.remove("active"));
      document.getElementById(`view-${viewName}`).classList.add("active");
    });
  });

  // Go to Models View button
  const btnGoToModels = document.getElementById("btnGoToModelsView");
  if (btnGoToModels) {
    btnGoToModels.addEventListener("click", () => {
      document.querySelectorAll(".sidebar-nav-item").forEach(b => b.classList.remove("active"));
      document.querySelector('.sidebar-nav-item[data-view="downloads"]')?.classList.add("active");
      document.querySelectorAll(".view-section").forEach(s => s.classList.remove("active"));
      document.getElementById("view-downloads").classList.add("active");
    });
  }

  // Prefetch Top Spanish Models button
  const btnPrefetchAll = document.getElementById("btnPrefetchTopSpanishModels");
  if (btnPrefetchAll) {
    btnPrefetchAll.addEventListener("click", async () => {
      showToast("⚡ Precargando los 3 modelos principales de Español (España, México F y México M)...");
      for (const mId of ["es_ES-sharvard-medium", "es_MX-claude-high", "es_MX-ald-medium"]) {
        if (!state.cachedModelIds.has(mId)) {
          await startBrowserModelPrefetch(mId);
        }
      }
      showToast("✓ ¡Listo! Todos los modelos principales de Español quedaron guardados offline.");
    });
  }

  // Right Inspector Tabs (Settings / History)
  document.querySelectorAll(".inspector-tab").forEach(tab => {
    tab.addEventListener("click", () => {
      document.querySelectorAll(".inspector-tab").forEach(t => t.classList.remove("active"));
      tab.classList.add("active");
      const target = tab.getAttribute("data-inspector-tab");
      document.querySelectorAll(".inspector-tab-content").forEach(c => c.classList.remove("active"));
      document.getElementById(`inspector-${target}`).classList.add("active");
    });
  });

  // Model Selector Cards (v3, v2, v1)
  document.querySelectorAll(".model-option-card").forEach(card => {
    card.addEventListener("click", () => {
      document.querySelectorAll(".model-option-card").forEach(c => c.classList.remove("active"));
      card.classList.add("active");
      state.activeModelId = card.getAttribute("data-model-id");
      const emoGroup = document.getElementById("emotionalIntensityGroup");
      if (state.activeModelId === "v1") emoGroup.classList.add("hidden");
      else emoGroup.classList.remove("hidden");
      showToast(`Perfil de modelo activo: ${card.querySelector("strong").textContent}`);
    });
  });

  // Output format pills
  document.querySelectorAll(".format-pill").forEach(pill => {
    pill.addEventListener("click", () => {
      document.querySelectorAll(".format-pill").forEach(p => p.classList.remove("active"));
      pill.classList.add("active");
      state.outputFormat = pill.getAttribute("data-format");
    });
  });

  // V2 Emotion Chips
  document.querySelectorAll(".emo-chip").forEach(chip => {
    chip.addEventListener("click", () => {
      document.querySelectorAll(".emo-chip").forEach(c => c.classList.remove("active"));
      chip.classList.add("active");
      state.activeEmotionJson = chip.getAttribute("data-emo") || "";
      state.activeEmotionPitchMod = parseInt(chip.getAttribute("data-pitch-mod") || "0", 10);
      state.activeEmotionRateMod = parseInt(chip.getAttribute("data-rate-mod") || "0", 10);
      showToast(`Emoción aplicada: ${chip.textContent}`);
    });
  });

  // V3 Expressive Tag Chips
  document.querySelectorAll(".v3-tag-chip").forEach(chip => {
    chip.addEventListener("click", () => {
      const tag = chip.getAttribute("data-insert-tag");
      const textarea = document.getElementById("ttsTextInput");
      const start = textarea.selectionStart || textarea.value.length;
      const end = textarea.selectionEnd || textarea.value.length;
      textarea.value = `${textarea.value.slice(0, start)} ${tag} ${textarea.value.slice(end)}`.replace(/\s+/g, " ");
      document.getElementById("charCount").textContent = textarea.value.length;
      textarea.focus();
    });
  });

  // Auto-Emotion Enhance Button (100% Client-Side)
  ["btnEmotionEnhance", "btnEmotionEnhanceTop"].forEach(id => {
    const el = document.getElementById(id);
    if (el) {
      el.addEventListener("click", () => {
        const textarea = document.getElementById("ttsTextInput");
        if (!textarea.value.trim()) return;
        textarea.value = enhanceEmotionsLocally(textarea.value);
        document.getElementById("charCount").textContent = textarea.value.length;
        showToast("✓ Etiquetas expresivas V3 añadidas automáticamente.");
      });
    }
  });

  // Quick Age & Gender Selector Bar
  document.querySelectorAll(".quick-age-btn").forEach(btn => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".quick-age-btn").forEach(b => b.classList.remove("active"));
      btn.classList.add("active");
      const age = btn.getAttribute("data-quick-age");
      const gender = btn.getAttribute("data-quick-gender");
      const key = `${age}-${gender}`;

      const pool = state.voices.filter(v => v.language === "es" && v.age === age && v.gender === gender);
      if (pool.length > 0) {
        const idx = state.quickAgeCursor[key] || 0;
        const chosen = pool[idx % pool.length];
        state.quickAgeCursor[key] = idx + 1;
        selectActiveVoice(chosen, false);
        showToast(`Seleccionada voz ${age} (${gender}): ${chosen.name}`);
      }
    });
  });

  // Professional Script Templates
  document.querySelectorAll(".template-chip").forEach(chip => {
    chip.addEventListener("click", () => {
      const type = chip.getAttribute("data-template");
      const input = document.getElementById("ttsTextInput");

      if (type === "coco") {
        const v = state.voices.find(x => x.noizVoiceId === "c0750aac") || state.voices[0];
        if (v) selectActiveVoice(v, false);
        input.value = "María madre de gracias, madre de piedad y misericordia, en la vida y en la muerte ampáranos gran señora. Amén. Oh Jesús mío, perdona nuestras culpas y pecados, líbranos del fuego del infierno, lleva al cielo a todas las almas.";
      } else if (type === "podcast") {
        const v = state.voices.find(x => x.noizVoiceId === "b0a1531a") || state.voices[0];
        if (v) selectActiveVoice(v, false);
        input.value = "[Clear_throat] Bienvenidos a un nuevo episodio. [Chuckles] Hoy tenemos una conversación muy especial que llevo semanas preparando. Así que ponte cómodo, porque esto va a ser increíble.";
      } else if (type === "kids") {
        const v = state.voices.find(x => x.noizVoiceId === "95a123f0") || state.voices.find(x => x.age === "Niño");
        if (v) selectActiveVoice(v, false);
        input.value = "[Giggle] ¡Mira mamá! Había una vez en un bosque mágico un pequeño dragón que en lugar de lanzar fuego, lanzaba burbujas de colores brillantes.";
      } else if (type === "teen") {
        const v = state.voices.find(x => x.age === "Adolescente") || state.voices[3];
        if (v) selectActiveVoice(v, false);
        input.value = "[Laugh] ¡Qué pasa gente! No se vayan a perder este reto épico que estamos probando hoy en directo, quédense hasta el final del video.";
      } else if (type === "elder") {
        const v = state.voices.find(x => x.noizVoiceId === "4439e68a") || state.voices.find(x => x.age === "Mayor");
        if (v) selectActiveVoice(v, false);
        input.value = "[Sigh] Siéntate a mi lado, hijo. A lo largo de ochenta inviernos he aprendido que los recuerdos más valiosos se guardan en el corazón.";
      } else if (type === "horror") {
        const v = state.voices.find(x => x.noizVoiceId === "9ecc8449") || state.voices.find(x => x.name.includes("Terror"));
        if (v) selectActiveVoice(v, false);
        input.value = "[Whisper] No mires detrás de la puerta a medianoche... [Pause 1.0s] porque lo que habita en la oscuridad ya conoce tu nombre. [Sigh]";
      } else if (type === "dialogue") {
        const isabela = state.voices.find(x => x.noizVoiceId === "b0a1531a") || state.voices[0];
        const kid = state.voices.find(x => x.age === "Niño" && x.gender === "Femenino") || state.voices[10];
        const elder = state.voices.find(x => x.age === "Mayor" && x.gender === "Masculino") || state.voices[20];
        if (isabela) selectActiveVoice(isabela, false);
        input.value = "Esta tarde, en la vieja biblioteca del pueblo, la pequeña Sofía encontró un libro cubierto de polvo dorado.";
        state.dialogueBlocks = [
          { id: "d1", voice: kid, text: "[Giggle] ¡Abuelo, mira este libro! ¡Las páginas brillan cuando las toco!" },
          { id: "d2", voice: elder, text: "[Chuckles] Con cuidado, pequeña. Ese libro guarda los secretos de nuestros antepasados." }
        ];
        renderDialogueBlocks();
        showToast("🎬 Modo Diálogo Multi-Voz cargado con 3 locutores distintos.");
      }

      document.getElementById("charCount").textContent = input.value.length;
    });
  });

  // Use voice's original prompt
  document.getElementById("btnUseVoicePrompt").addEventListener("click", () => {
    if (state.selectedVoice && state.selectedVoice.sampleText) {
      const input = document.getElementById("ttsTextInput");
      input.value = state.selectedVoice.sampleText;
      document.getElementById("charCount").textContent = input.value.length;
    }
  });

  // Preview Original Sample vs Synthesize Preview
  document.getElementById("btnPreviewOriginalNoiz").addEventListener("click", () => {
    if (state.selectedVoice) previewVoice(state.selectedVoice, false);
  });

  document.getElementById("btnPreviewCurrentVoice").addEventListener("click", () => {
    if (state.selectedVoice) previewVoice(state.selectedVoice, true);
  });

  // Speech-to-Text Dictation Mic
  document.getElementById("btnDictateMic").addEventListener("click", () => {
    const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRec) {
      showToast("Tu navegador no soporta dictado por voz directo.");
      return;
    }
    const rec = new SpeechRec();
    rec.lang = "es-ES";
    showToast("🎤 Escuchando... habla ahora por tu micrófono.");
    rec.onresult = ev => {
      const transcript = ev.results[0][0].transcript;
      const input = document.getElementById("ttsTextInput");
      input.value = `${input.value} ${transcript}`.trim();
      document.getElementById("charCount").textContent = input.value.length;
      showToast("✓ Texto dictado añadido.");
    };
    rec.start();
  });

  // Add Dialogue Speaker Block
  ["btnAddSpeakerBlock", "btnAddAnotherSpeaker", "btnAddDialogueMode"].forEach(id => {
    const el = document.getElementById(id);
    if (el) {
      el.addEventListener("click", () => {
        addDialogueBlock();
        showToast("➕ Añadido nuevo bloque de locutor al diálogo.");
      });
    }
  });

  // Delegated events on Dialogue Blocks List
  document.getElementById("dialogueBlocksList").addEventListener("click", e => {
    const changeBtn = e.target.closest("[data-change-dlg-voice]");
    if (changeBtn) {
      state.targetDialogueBlockIndex = parseInt(changeBtn.getAttribute("data-change-dlg-voice"), 10);
      document.getElementById("voiceSelectorModal").classList.remove("hidden");
      renderVoiceModal();
      return;
    }
    const prevBtn = e.target.closest("[data-preview-dlg]");
    if (prevBtn) {
      const idx = parseInt(prevBtn.getAttribute("data-preview-dlg"), 10);
      const blk = state.dialogueBlocks[idx];
      if (blk) previewVoice({ ...blk.voice, sampleText: blk.text }, true);
      return;
    }
    const remBtn = e.target.closest("[data-remove-dlg]");
    if (remBtn) {
      const idx = parseInt(remBtn.getAttribute("data-remove-dlg"), 10);
      state.dialogueBlocks.splice(idx, 1);
      renderDialogueBlocks();
    }
  });

  document.getElementById("dialogueBlocksList").addEventListener("input", e => {
    const ta = e.target.closest("[data-dlg-textarea]");
    if (ta) {
      const idx = parseInt(ta.getAttribute("data-dlg-textarea"), 10);
      if (state.dialogueBlocks[idx]) state.dialogueBlocks[idx].text = ta.value;
    }
  });

  document.getElementById("btnSynthesizeDialogue").addEventListener("click", synthesizeFullDialogue);

  // Open Voice Selector Modal
  const voiceModal = document.getElementById("voiceSelectorModal");
  ["btnOpenVoiceSelectorNav", "btnChangeVoiceCard", "btnOpenModalMain", "btnOpenVoiceModalTop", "btnOpenModalHeader"].forEach(id => {
    const el = document.getElementById(id);
    if (el) {
      el.addEventListener("click", () => {
        state.targetDialogueBlockIndex = null;
        voiceModal.classList.remove("hidden");
        renderVoiceModal();
      });
    }
  });

  document.getElementById("btnCloseVoiceModal").addEventListener("click", () => {
    voiceModal.classList.add("hidden");
    state.previewAudio.pause();
    if ("speechSynthesis" in window) window.speechSynthesis.cancel();
    state.currentlyPlayingVoiceId = null;
  });

  // Textarea counter & clear
  const ttsInput = document.getElementById("ttsTextInput");
  ttsInput.addEventListener("input", () => {
    document.getElementById("charCount").textContent = ttsInput.value.length;
  });
  document.getElementById("btnClearText").addEventListener("click", () => {
    ttsInput.value = "";
    state.dialogueBlocks = [];
    renderDialogueBlocks();
    document.getElementById("charCount").textContent = "0";
  });

  // Sliders in Right Inspector
  const emoRange = document.getElementById("emoIntensityRange");
  emoRange.addEventListener("input", () => {
    const val = (parseInt(emoRange.value, 10) / 100).toFixed(2);
    document.getElementById("emoIntensityLabel").textContent = `${val >= 0.7 ? "Alta" : val >= 0.4 ? "Media" : "Baja"} (${val})`;
  });

  const pitchRange = document.getElementById("pitchRange");
  pitchRange.addEventListener("input", () => {
    const v = parseInt(pitchRange.value, 10);
    document.getElementById("pitchValueLabel").textContent = `${v >= 0 ? "+" : ""}${v}Hz`;
  });

  const rateRange = document.getElementById("rateRange");
  rateRange.addEventListener("input", () => {
    const v = parseInt(rateRange.value, 10);
    const mult = (1 + v / 100).toFixed(2);
    document.getElementById("rateValueLabel").textContent = `${mult}x (${v >= 0 ? "+" : ""}${v}%)`;
  });

  // Synthesize Main Button
  document.getElementById("btnSynthesizeMain").addEventListener("click", synthesizeMainText);

  // Play/Pause result button
  document.getElementById("btnPlayPauseResult").addEventListener("click", () => {
    const audioEl = document.getElementById("mainAudioElement");
    if (audioEl.paused) audioEl.play();
    else audioEl.pause();
  });

  // Export WAV DSP button
  document.getElementById("btnDownloadWavDsp").addEventListener("click", exportDspWavFile);

  // History list clicks (Loads audio from IndexedDB!)
  document.getElementById("historyList").addEventListener("click", async e => {
    const playBtn = e.target.closest("[data-play-history-id]");
    const dlBtn = e.target.closest("[data-dl-history-id]");
    const targetId = playBtn?.getAttribute("data-play-history-id") || dlBtn?.getAttribute("data-dl-history-id");
    if (!targetId) return;

    const item = state.history.find(h => h.id === targetId);
    let url = state.blobUrlMap.get(targetId);
    if (!url) {
      const blob = await getAudioBlobFromDB(targetId);
      if (!blob) {
        showToast("Este audio fue generado en una sesión anterior sin caché en navegador. Pulsa 'Speak It' para generarlo de nuevo.");
        return;
      }
      url = URL.createObjectURL(blob);
      state.blobUrlMap.set(targetId, url);
    }

    if (playBtn) {
      const mainAudio = document.getElementById("mainAudioElement");
      document.getElementById("audioResultCard").classList.remove("hidden");
      document.getElementById("resultVoiceTitle").textContent = item ? item.voiceName : "Audio del historial";
      mainAudio.src = url;
      mainAudio.play();
      drawWaveformAnimation(mainAudio);
    } else if (dlBtn) {
      triggerBlobDownload(url, item ? item.filename : "audio_tts.wav");
    }
  });

  // Modal Tabs
  document.querySelectorAll(".noiz-tab").forEach(tab => {
    tab.addEventListener("click", () => {
      document.querySelectorAll(".noiz-tab").forEach(t => t.classList.remove("active"));
      tab.classList.add("active");
      state.activeModalTab = tab.getAttribute("data-modal-tab");
      renderVoiceModal();
    });
  });

  // Modal Search
  const searchInput = document.getElementById("voiceSearchInput");
  const clearSearchBtn = document.getElementById("btnClearSearch");
  searchInput.addEventListener("input", () => {
    state.filters.search = searchInput.value;
    clearSearchBtn.classList.toggle("hidden", !searchInput.value);
    renderVoiceModal();
  });
  clearSearchBtn.addEventListener("click", () => {
    searchInput.value = "";
    state.filters.search = "";
    clearSearchBtn.classList.add("hidden");
    renderVoiceModal();
  });

  // Local instant search button (works 100% standalone across all 608 voices)
  ["btnSearchLiveNoiz", "btnLoadMoreLiveNoiz", "btnSeeAllVoices"].forEach(id => {
    const el = document.getElementById(id);
    if (el) {
      el.addEventListener("click", () => {
        state.filters.language = "all";
        document.getElementById("filterLanguage").value = "all";
        renderVoiceModal();
        showToast(`Mostrando todas las ${getFilteredVoices().length} voces disponibles en el catálogo autónomo.`);
      });
    }
  });

  // Modal Dropdown Filters
  document.getElementById("filterLanguage").addEventListener("change", e => {
    state.filters.language = e.target.value;
    renderVoiceModal();
  });

  document.getElementById("filterGender").addEventListener("change", e => {
    state.filters.gender = e.target.value;
    renderVoiceModal();
  });

  document.getElementById("filterAge").addEventListener("change", e => {
    state.filters.age = e.target.value;
    document.querySelectorAll(".age-pill").forEach(p => {
      p.classList.toggle("active", p.getAttribute("data-age-pill") === state.filters.age);
    });
    renderVoiceModal();
  });

  document.querySelectorAll(".age-pill").forEach(pill => {
    pill.addEventListener("click", () => {
      document.querySelectorAll(".age-pill").forEach(p => p.classList.remove("active"));
      pill.classList.add("active");
      const ageVal = pill.getAttribute("data-age-pill");
      state.filters.age = ageVal;
      document.getElementById("filterAge").value = ageVal;
      renderVoiceModal();
    });
  });

  document.querySelectorAll(".noiz-style-chip").forEach(chip => {
    chip.addEventListener("click", () => {
      const style = chip.getAttribute("data-style");
      if (state.filters.style === style) {
        state.filters.style = null;
        chip.classList.remove("active");
      } else {
        document.querySelectorAll(".noiz-style-chip").forEach(c => c.classList.remove("active"));
        state.filters.style = style;
        chip.classList.add("active");
      }
      renderVoiceModal();
    });
  });

  document.getElementById("btnResetFilters").addEventListener("click", () => {
    state.filters = { search: "", language: "es", gender: "all", age: "all", style: null };
    searchInput.value = "";
    document.getElementById("filterLanguage").value = "es";
    document.getElementById("filterGender").value = "all";
    document.getElementById("filterAge").value = "all";
    document.querySelectorAll(".noiz-style-chip").forEach(c => c.classList.remove("active"));
    document.querySelectorAll(".age-pill").forEach(p => {
      p.classList.toggle("active", p.getAttribute("data-age-pill") === "all");
    });
    renderVoiceModal();
    showToast("Filtros restablecidos.");
  });

  document.getElementById("btnDownloadVisibleVoices").addEventListener("click", () => {
    const visible = getFilteredVoices();
    const jsonBlob = new Blob([JSON.stringify(visible, null, 2)], { type: "application/json" });
    triggerBlobDownload(jsonBlob, `voces_filtradas_${visible.length}.json`);
    showToast(`✓ Catálogo de ${visible.length} voces exportado en JSON.`);
  });

  // Delegated clicks inside Voice Selector Modal
  voiceModal.addEventListener("click", async e => {
    const actionEl = e.target.closest("[data-action]");
    if (!actionEl) return;

    const action = actionEl.getAttribute("data-action");
    const voiceId = actionEl.getAttribute("data-voice-id");
    const voice = state.voices.find(v => v.id === voiceId);
    if (!voice) return;

    if (action === "preview") {
      e.stopPropagation();
      previewVoice(voice, false);
    } else if (action === "use") {
      e.stopPropagation();
      selectActiveVoice(voice, true);
    } else if (action === "fav") {
      e.stopPropagation();
      if (state.favorites.has(voiceId)) state.favorites.delete(voiceId);
      else state.favorites.add(voiceId);
      renderVoiceModal();
      syncToFirestore();
    } else if (action === "download-voice") {
      e.stopPropagation();
      downloadSingleVoicePack(voice);
    }
  });

  // Download Center Batch Pack Buttons
  document.querySelectorAll("[data-pack-age]").forEach(btn => {
    btn.addEventListener("click", () => {
      downloadBatchVoicesByAge(btn.getAttribute("data-pack-age"));
    });
  });

  // Download Center ONNX Model Buttons (Prefetch directly into Browser Offline Cache)
  document.getElementById("onnxModelsGrid").addEventListener("click", e => {
    const dlBtn = e.target.closest("[data-model-dl]");
    if (dlBtn) {
      startBrowserModelPrefetch(dlBtn.getAttribute("data-model-dl"));
    }
  });

  // Import Script Modal
  const importModal = document.getElementById("importScriptModal");
  ["btnOpenImportScript", "btnOpenImportScriptSidebar"].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.addEventListener("click", () => importModal.classList.remove("hidden"));
  });
  document.getElementById("btnCloseImportModal").addEventListener("click", () => {
    importModal.classList.add("hidden");
  });
  document.getElementById("btnProcessImportedScript").addEventListener("click", () => {
    const raw = document.getElementById("importScriptTextarea").value.trim();
    if (!raw) return;
    const lines = raw.split(/\n+/).map(l => l.trim()).filter(Boolean);
    state.dialogueBlocks = [];

    lines.forEach((line, idx) => {
      const parts = line.split(":");
      const speakerHint = parts.length > 1 ? parts[0].trim().toLowerCase() : "";
      const content = parts.length > 1 ? parts.slice(1).join(":").trim() : line;

      let matchedVoice = state.voices.find(v => v.name.toLowerCase().includes(speakerHint));
      if (!matchedVoice) {
        if (speakerHint.includes("niño") || speakerHint.includes("niña")) {
          matchedVoice = state.voices.find(v => v.age === "Niño");
        } else if (speakerHint.includes("abuel") || speakerHint.includes("mayor")) {
          matchedVoice = state.voices.find(v => v.age === "Mayor");
        } else if (speakerHint.includes("adolesc") || speakerHint.includes("joven")) {
          matchedVoice = state.voices.find(v => v.age === "Adolescente");
        } else {
          matchedVoice = state.voices[(idx * 5) % state.voices.length];
        }
      }

      if (idx === 0) {
        if (matchedVoice) selectActiveVoice(matchedVoice, false);
        document.getElementById("ttsTextInput").value = content;
        document.getElementById("charCount").textContent = content.length;
      } else {
        addDialogueBlock(matchedVoice, content);
      }
    });

    importModal.classList.add("hidden");
    showToast(`✓ Guion importado con ${lines.length} bloques de locutor.`);
  });

  // API Key Modal (Saved in localStorage)
  const apiKeyModal = document.getElementById("apiKeyModal");
  document.getElementById("btnOpenApiKeyModal").addEventListener("click", () => {
    document.getElementById("noizApiKeyInput").value = state.noizApiKey || "";
    apiKeyModal.classList.remove("hidden");
  });
  document.getElementById("btnCloseApiKeyModal").addEventListener("click", () => {
    apiKeyModal.classList.add("hidden");
  });
  document.getElementById("btnSaveApiKey").addEventListener("click", () => {
    state.noizApiKey = document.getElementById("noizApiKeyInput").value.trim();
    saveLocalUserData();
    updateApiKeyBadge();
    apiKeyModal.classList.add("hidden");
    showToast(state.noizApiKey ? "✓ API Key guardada en tu navegador." : "API Key eliminada.");
  });

  // Voice Designer Modal (100% Autonomous LocalStorage + Firebase)
  const designerModal = document.getElementById("voiceDesignerModal");
  ["btnOpenVoiceDesigner", "btnOpenDesignerTop", "btnShortcutClone", "btnShortcutDesign"].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.addEventListener("click", () => designerModal.classList.remove("hidden"));
  });
  document.getElementById("btnCloseDesignerModal").addEventListener("click", () => {
    designerModal.classList.add("hidden");
  });

  document.getElementById("designVoiceAge").addEventListener("change", e => {
    const age = e.target.value;
    const pSlider = document.getElementById("designPitchRange");
    const rSlider = document.getElementById("designRateRange");
    const dspSel = document.getElementById("designDspProfile");

    if (age === "Niño") {
      pSlider.value = 34;
      rSlider.value = 6;
      dspSel.value = "child";
    } else if (age === "Adolescente") {
      pSlider.value = 16;
      rSlider.value = 5;
      dspSel.value = "teen";
    } else if (age === "Mayor") {
      pSlider.value = -20;
      rSlider.value = -10;
      dspSel.value = "elder";
    } else {
      pSlider.value = 0;
      rSlider.value = 0;
      dspSel.value = "natural";
    }
    document.getElementById("designPitchLabel").textContent = `${pSlider.value >= 0 ? "+" : ""}${pSlider.value}Hz`;
    document.getElementById("designRateLabel").textContent = `${rSlider.value >= 0 ? "+" : ""}${rSlider.value}%`;
  });

  document.getElementById("designPitchRange").addEventListener("input", e => {
    const v = parseInt(e.target.value, 10);
    document.getElementById("designPitchLabel").textContent = `${v >= 0 ? "+" : ""}${v}Hz`;
  });

  document.getElementById("designRateRange").addEventListener("input", e => {
    const v = parseInt(e.target.value, 10);
    document.getElementById("designRateLabel").textContent = `${v >= 0 ? "+" : ""}${v}%`;
  });

  document.getElementById("btnTestDesignedVoice").addEventListener("click", () => {
    const p = parseInt(document.getElementById("designPitchRange").value, 10);
    const r = parseInt(document.getElementById("designRateRange").value, 10);
    previewVoice(
      {
        id: "temp-design",
        name: document.getElementById("designVoiceName").value || "Voz Diseñada",
        gender: document.getElementById("designVoiceGender").value,
        age: document.getElementById("designVoiceAge").value,
        language: "es",
        locale: "es-ES",
        pitch: `${p >= 0 ? "+" : ""}${p}Hz`,
        rate: `${r >= 0 ? "+" : ""}${r}%`,
        dspProfile: document.getElementById("designDspProfile").value,
        sampleText: document.getElementById("designSampleText").value
      },
      true
    );
  });

  document.getElementById("btnSaveDesignedVoice").addEventListener("click", async () => {
    const name = document.getElementById("designVoiceName").value.trim() || "Mi Voz Personalizada";
    const subtitle = document.getElementById("designVoiceSubtitle").value.trim();
    const gender = document.getElementById("designVoiceGender").value;
    const age = document.getElementById("designVoiceAge").value;
    const dspProfile = document.getElementById("designDspProfile").value;
    const p = parseInt(document.getElementById("designPitchRange").value, 10);
    const r = parseInt(document.getElementById("designRateRange").value, 10);
    const sampleText = document.getElementById("designSampleText").value.trim();

    const newVoice = {
      id: `custom-${Date.now()}`,
      noizVoiceId: null,
      name,
      displayNameClean: name,
      subtitle: subtitle || `Voz personalizada · ${age} · ${gender}`,
      shortName: document.getElementById("designBaseVoiceSelect").value || "es_ES-sharvard-medium",
      language: "es",
      locale: "es-ES",
      country: "Personalizada",
      flag: "✨",
      gender,
      age,
      styles: ["Cálido"],
      category: "custom",
      avatar: "https://noiz.ai/resource/img/tts/voice_clone_poster_1.jpg",
      realAudioUrl: null,
      pitch: `${p >= 0 ? "+" : ""}${p}Hz`,
      rate: `${r >= 0 ? "+" : ""}${r}%`,
      dspProfile,
      plays: "1",
      likes: 1,
      isCustom: true,
      sampleText: sampleText || `Hola, soy ${name}, tu nueva voz personalizada.`
    };

    state.voices.unshift(newVoice);
    state.customVoices.unshift(newVoice);
    await syncToFirestore();
    designerModal.classList.add("hidden");
    selectActiveVoice(newVoice, false);
    renderVoiceModal();
    showToast(`¡Voz "${newVoice.name}" guardada en "Mi voz" (Navegador + Firebase)!`);
  });
});
