// ============================================================================
// NOIZ AI STUDIO V3 PRO — 100% LOCAL / OFFLINE ARCHITECTURE (v3.7)
// Zero external CDN / API / Firebase calls by default when Modo Offline is ON!
// Firebase SDK is loaded lazily ONLY if the user explicitly activates Sync.
// ============================================================================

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
} from "./browser_tts_engine.js?v=3.7";

import {
  DEFAULT_LOCAL_PYTHON_URL,
  checkLocalOfflineEngineHealth,
  synthesizeWithLocalPythonServer,
  saveVoiceToLocalDisk,
  listVoicesFromLocalDisk,
  deleteVoiceFromLocalDisk,
  saveReferenceAudioToVault,
  getReferenceAudioFromVault,
  deleteReferenceAudioFromVault,
  listVaultVoiceIds,
  blobToBase64,
  base64ToBlob,
  normalizeAudioToCleanWav,
  analyzeVoiceReferenceAudio,
  LiveVoiceRecorder,
  cloneVoiceOnNoizApi,
  synthesizeWithNoizApi,
  synthesizeWithZeroShotCloudSpaces,
  synthesizeWithCustomZeroShotEndpoint
} from "./voice_cloning_engine.js?v=3.7";

import {
  EXPORT_PRESETS,
  estimateExportSize,
  formatBytesLabel,
  convertBlobToPreset,
  stitchBookChunksToSingleAudio,
  smartChunkBookText,
  saveBookMeta,
  loadBookMeta,
  saveBookChunkBlob,
  loadAllBookChunks,
  clearBookCheckpoint
} from "./book_and_mp3_engine.js?v=3.7";

import {
  SAMPLE_VOICE_PROFILE_V1,
  parseAndValidateVoiceProfileJson,
  serializeVoiceToSchemaV1,
  buildVoiceExportFilename
} from "./voice_profile_io.js?v=3.7";

// ============================================================================
// 1. OPTIONAL LAZY FIREBASE SYNC (0 NETWORK CALLS IN DEFAULT OFFLINE MODE!)
// ============================================================================
const firebaseConfig = {
  apiKey: "AIzaSyBswt-wFNnRyUEtPb98BMd4MgZBRdrnw5Y",
  authDomain: "dbaeztts.firebaseapp.com",
  projectId: "dbaeztts",
  storageBucket: "dbaeztts.firebasestorage.app",
  messagingSenderId: "526674425669",
  appId: "1:526674425669:web:8bc4b7c7e4f0439e46702c"
};

let fbSdk = null;
let firebaseApp = null;
let auth = null;
let db = null;
let currentUser = null;

async function ensureFirebaseLoadedIfEnabled() {
  if (!state.firebaseSyncEnabled) return false;
  if (fbSdk && auth && db) return true;
  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    showToast("Sin conexión a internet: Firebase permanecerá en pausa (tus datos están a salvo localmente).");
    return false;
  }
  try {
    const [appMod, authMod, fsMod] = await Promise.all([
      import("https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js"),
      import("https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js"),
      import("https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js")
    ]);
    fbSdk = { ...appMod, ...authMod, ...fsMod };
    firebaseApp = fbSdk.initializeApp(firebaseConfig);
    auth = fbSdk.getAuth(firebaseApp);
    db = fbSdk.getFirestore(firebaseApp);
    bindFirebaseAuthObserver();
    return true;
  } catch (err) {
    console.info("[Firebase opcional] No se pudo cargar (modo offline):", err.message);
    return false;
  }
}

// ============================================================================
// 1B. OFFLINE-SAFE LOCAL SVG AVATAR GENERATOR (ZERO REMOTE IMAGE CALLS!)
// ============================================================================
const DEFAULT_LOCAL_SVG_AVATAR =
  "data:image/svg+xml," +
  encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#4f46e5"/><stop offset="100%" stop-color="#0ea5e9"/></linearGradient></defs><rect width="64" height="64" rx="16" fill="url(#g)"/><text x="32" y="42" font-size="28" text-anchor="middle">🎙️</text></svg>`
  );

function getOfflineSafeAvatar(voice) {
  if (!voice) return DEFAULT_LOCAL_SVG_AVATAR;
  if (!state.strictOfflineMode && voice.avatar && !voice.avatar.startsWith("data:")) {
    return voice.avatar;
  }
  if (voice.avatar && (voice.avatar.startsWith("data:") || voice.avatar.startsWith("./"))) {
    return voice.avatar;
  }
  const palette = {
    Mayor: ["#1e3a5f", "#0f766e"],
    Adulto: ["#312e81", "#6d28d9"],
    Joven: ["#701a75", "#db2777"],
    Adolescente: ["#0c4a6e", "#2563eb"],
    Niño: ["#9a3412", "#d97706"]
  };
  const [c1, c2] = palette[voice.age] || ["#312e81", "#0ea5e9"];
  const rawName = String(voice.displayNameClean || voice.name || "V").trim();
  const initials = rawName
    .split(/\s+/)
    .slice(0, 2)
    .map(w => w[0] || "")
    .join("")
    .toUpperCase() || "V";
  return (
    "data:image/svg+xml," +
    encodeURIComponent(
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 80 80"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="${c1}"/><stop offset="100%" stop-color="${c2}"/></linearGradient></defs><rect width="80" height="80" rx="18" fill="url(#g)"/><text x="40" y="50" font-family="Segoe UI,system-ui,sans-serif" font-size="28" font-weight="700" fill="#ffffff" text-anchor="middle">${initials}</text></svg>`
    )
  );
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
      "fray-agustin-mayor",
      "voz-biblia-don-david",
      "noiz-c0750aac",
      "don-rafael-mayor",
      "noiz-b0a1531a",
      "noiz-217fe9eb",
      "noiz-212d0ec6"
    ],
    customVoices: [],
    voiceOverrides: {}, // voiceId -> { hasReferenceAudio, cloned_voice_id, refText, acousticProfile, pitch, rate, dspProfile }
    history: [],
    noizApiKey: "",
    hfToken: "",
    customCloneEndpoint: "",
    exportPreset: "mp3-64",
    strictOfflineMode: true,
    firebaseSyncEnabled: false
  };
}

function saveLocalUserData() {
  try {
    const payload = {
      favorites: Array.from(state.favorites),
      customVoices: state.customVoices,
      voiceOverrides: state.voiceOverrides || {},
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
      noizApiKey: state.noizApiKey || "",
      hfToken: state.hfToken || "",
      customCloneEndpoint: state.customCloneEndpoint || "",
      exportPreset: state.exportPreset || "mp3-64",
      strictOfflineMode: Boolean(state.strictOfflineMode),
      firebaseSyncEnabled: Boolean(state.firebaseSyncEnabled)
    };
    localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
  } catch (e) {
    console.warn("localStorage save warning:", e.message);
  }
}

const state = {
  voices: [],
  cachedModelIds: new Set(),
  vaultVoiceIds: new Set(),
  modelDownloadProgress: {},
  favorites: new Set(),
  customVoices: [],
  voiceOverrides: {},
  history: [],
  blobUrlMap: new Map(),
  noizApiKey: "",
  hfToken: "",
  customCloneEndpoint: "",
  localPythonUrl: DEFAULT_LOCAL_PYTHON_URL,
  localEngineHealth: { online: false, clone_ready: false, device: "cpu", engine_label: "" },
  strictOfflineMode: true,
  firebaseSyncEnabled: false,
  selectedVoice: null,
  activeModelId: "v3",
  activeEmotionJson: "",
  activeEmotionPitchMod: 0,
  activeEmotionRateMod: 0,
  outputFormat: "mp3",
  exportPreset: "mp3-64",
  bookModeActive: false,
  bookQueue: {
    running: false,
    paused: false,
    cancelled: false
  },
  activeModalTab: "explore",
  targetDialogueBlockIndex: null,
  dialogueBlocks: [],
  quickAgeCursor: {},
  designerMode: "clone", // "clone" (Modo A) | "design" (Modo B)
  editingCustomVoiceId: null,
  pendingClone: null, // { wavBlob, filename, durationSec, acousticProfile, clonedVoiceId, refUrl }
  attachTargetVoiceId: null,
  liveRecorder: null,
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
// 3. UI HELPERS, STATUS BADGES & PROGRESS BAR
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
  }, 4400);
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

function updateCloneStatusBadge(badgeEl, mode, customLabel = "") {
  if (!badgeEl) return;
  badgeEl.classList.remove("mode-offline", "mode-active", "mode-cloning");
  if (mode === "cloning") {
    badgeEl.classList.add("mode-cloning");
    badgeEl.textContent = customLabel || "⏳ Clonando timbre desde audio...";
  } else if (mode === "active") {
    badgeEl.classList.add("mode-active");
    badgeEl.textContent = customLabel || "🟢 Usando clon neuronal activo";
  } else {
    badgeEl.classList.add("mode-offline");
    badgeEl.textContent = customLabel || "🟣 Modo Offline DSP";
  }
}

function voiceHasLocalReferenceAudio(voice) {
  if (!voice) return false;
  return Boolean(
    voice.hasReferenceAudio ||
      voice._disk_has_wav ||
      state.vaultVoiceIds.has(voice.id) ||
      (voice.realAudioUrl && (voice.realAudioUrl.startsWith("./") || voice.realAudioUrl.startsWith("/")))
  );
}

function computeVoiceCloneMode(voice) {
  const engineMode = document.getElementById("engineModeSelect")?.value || "local-offline";
  const hasRealRef = voiceHasLocalReferenceAudio(voice);
  const localOnline = Boolean(state.localEngineHealth && state.localEngineHealth.online);
  const hasCustomUrl = Boolean(state.customCloneEndpoint && state.customCloneEndpoint.trim());
  const hasNoizKey = Boolean(state.noizApiKey && state.noizApiKey.trim());

  if (localOnline && hasRealRef && (engineMode === "local-offline" || engineMode === "auto-clone")) {
    return "active";
  }
  if (state.strictOfflineMode || engineMode === "local-offline" || engineMode === "browser-onnx" || engineMode === "browser-instant") {
    return "offline";
  }
  if ((engineMode === "auto-clone" || engineMode === "zeroshot-cloud") && hasRealRef) {
    return "active";
  }
  if ((hasCustomUrl && hasRealRef) || (hasNoizKey && (voice?.cloned_voice_id || voice?.noizVoiceId || hasRealRef))) {
    return "active";
  }
  return "offline";
}

function refreshActiveVoiceCloneBadge() {
  const studioBadge = document.getElementById("activeCloneStatusBadge");
  const clonerBadge = document.getElementById("clonerModeStatusBadge");
  const localOnline = Boolean(state.localEngineHealth && state.localEngineHealth.online);
  const hasRealRef = voiceHasLocalReferenceAudio(state.selectedVoice);
  const studioMode = computeVoiceCloneMode(state.selectedVoice);

  let studioLabel = "🔵 Modo 100% Offline Local (Piper ONNX en tu PC)";
  if (localOnline && hasRealRef) {
    studioLabel = `🟢 Motor Local Offline Conectado (100% en tu PC · ${String(state.localEngineHealth.device || "CPU").toUpperCase()})`;
  } else if (studioMode === "active") {
    studioLabel = state.customCloneEndpoint
      ? "🟢 Clon Real Activo (Motor Propio)"
      : "🟢 Clon Real Activo (Modo Híbrido)";
  } else if (state.strictOfflineMode) {
    studioLabel = "🔒 100% Offline Local (Piper ONNX · Sin Internet)";
  }

  updateCloneStatusBadge(studioBadge, studioMode, studioLabel);

  updateCloneStatusBadge(
    clonerBadge,
    localOnline ? "active" : "offline",
    localOnline
      ? "🟢 Motor Local Offline Conectado (100% en tu PC)"
      : "🔒 100% Offline Local (Guarda en IndexedDB / Disco)"
  );
}

async function refreshLocalOfflineEngineStatus(loadDiskVoices = false) {
  const dotEl = document.getElementById("localEngineStatusDot");
  const titleEl = document.getElementById("localEngineStatusTitle");
  const subEl = document.getElementById("localEngineStatusSub");
  const health = await checkLocalOfflineEngineHealth(state.localPythonUrl);
  state.localEngineHealth = health;

  if (health && health.online) {
    if (dotEl) {
      dotEl.classList.add("online");
      dotEl.style.background = "#22c55e";
    }
    if (titleEl) titleEl.textContent = "🟢 Motor Local Offline Conectado (100% en tu PC)";
    if (subEl) {
      const hw = health.gpu_name ? `GPU ${health.gpu_name}` : `CPU (${health.device || "cpu"})`;
      const cloneStatus = health.clone_ready ? "F5-TTS/XTTS listo" : "Pendiente descargar modelos";
      subEl.textContent = `${cloneStatus} · ${hw} · ${health.saved_voices_count || 0} voces en ./voces_guardadas/`;
    }
    if (loadDiskVoices) {
      await syncVoicesFromLocalDisk();
    }
  } else {
    if (dotEl) {
      dotEl.classList.remove("online");
      dotEl.style.background = "#38bdf8";
    }
    if (titleEl) titleEl.textContent = "🔒 Modo 100% Offline Local";
    if (subEl) {
      subEl.textContent =
        "Navegador Offline (Piper ONNX ./modelos_locales/) · Ejecuta iniciar_estudio_offline.bat para activar F5-TTS en 127.0.0.1:7860";
    }
  }

  refreshActiveVoiceCloneBadge();
  refreshTextMetricsAndEstimates();
}

async function syncVoicesFromLocalDisk() {
  const diskProfiles = await listVoicesFromLocalDisk(state.localPythonUrl);
  if (!Array.isArray(diskProfiles) || diskProfiles.length === 0) return;

  let addedOrUpdated = 0;
  for (const rawProf of diskProfiles) {
    try {
      const { entries } = parseAndValidateVoiceProfileJson(rawProf);
      for (const { voice } of entries) {
        if (rawProf._disk_has_wav) {
          voice._disk_has_wav = true;
          voice._disk_audio_url = rawProf._disk_audio_url || `${state.localPythonUrl}/voice_audio_disk/${voice.id}`;
          voice.hasReferenceAudio = true;
        }
        const cIdx = state.customVoices.findIndex(v => v.id === voice.id);
        if (cIdx >= 0) state.customVoices[cIdx] = { ...state.customVoices[cIdx], ...voice };
        else state.customVoices.unshift(voice);

        const aIdx = state.voices.findIndex(v => v.id === voice.id);
        if (aIdx >= 0) state.voices[aIdx] = { ...state.voices[aIdx], ...voice };
        else state.voices.unshift(voice);
        addedOrUpdated++;
      }
    } catch (_) {}
  }

  if (addedOrUpdated > 0) {
    saveLocalUserData();
    const totalEl = document.getElementById("navTotalVoicesCount");
    if (totalEl) totalEl.textContent = state.voices.length;
    renderVoiceModal();
  }
}

async function persistVoiceToDiskIfOnline(voice, refBlob = null) {
  if (!state.localEngineHealth || !state.localEngineHealth.online || !voice) return;
  try {
    let blobToSave = refBlob;
    if (!blobToSave) {
      const rec = await getReferenceAudioFromVault(voice.id);
      if (rec && rec.blob) blobToSave = rec.blob;
    }
    const schemaObj = await serializeVoiceToSchemaV1(voice, null, false);
    const res = await saveVoiceToLocalDisk({
      baseUrl: state.localPythonUrl,
      profile: schemaObj,
      refAudioBlob: blobToSave
    });
    if (res && res.has_disk_wav) {
      voice._disk_has_wav = true;
      voice._disk_audio_url = `${state.localPythonUrl}/voice_audio_disk/${voice.id}`;
    }
  } catch (err) {
    console.info("[Disco local] Aviso guardando voz en ./voces_guardadas/:", err.message);
  }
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
// 4. FIREBASE AUTH & FIRESTORE SYNC (users/{uid} + users/{uid}/voices/{id})
// ============================================================================
async function syncToFirestore(updatedVoice = null) {
  saveLocalUserData();
  if (updatedVoice && updatedVoice.isCustom) {
    persistVoiceToDiskIfOnline(updatedVoice).catch(() => {});
  }
  if (!state.firebaseSyncEnabled || !currentUser || !db || !fbSdk) return;
  try {
    await fbSdk.setDoc(
      fbSdk.doc(db, "users", currentUser.uid),
      {
        email: currentUser.email || "",
        displayName: currentUser.displayName || "",
        favorites: Array.from(state.favorites),
        customVoices: state.customVoices,
        voiceOverrides: state.voiceOverrides || {},
        customCloneEndpoint: state.customCloneEndpoint || "",
        updatedAt: new Date().toISOString()
      },
      { merge: true }
    );

    if (updatedVoice && updatedVoice.id) {
      await fbSdk.setDoc(
        fbSdk.doc(db, "users", currentUser.uid, "voices", updatedVoice.id),
        {
          id: updatedVoice.id,
          name: updatedVoice.name,
          subtitle: updatedVoice.subtitle || "",
          gender: updatedVoice.gender || "Femenino",
          age: updatedVoice.age || "Adulto",
          cloned_voice_id: updatedVoice.cloned_voice_id || null,
          noizVoiceId: updatedVoice.noizVoiceId || null,
          hasReferenceAudio: Boolean(updatedVoice.hasReferenceAudio),
          refText: updatedVoice.refText || "",
          acousticProfile: updatedVoice.acousticProfile || null,
          pitch: updatedVoice.pitch || "+0Hz",
          rate: updatedVoice.rate || "+0%",
          dspProfile: updatedVoice.dspProfile || "natural",
          dspEq: updatedVoice.dspEq || null,
          emotionalIntensity: typeof updatedVoice.emotionalIntensity === "number" ? updatedVoice.emotionalIntensity : 0.55,
          sentencePauseSec: typeof updatedVoice.sentencePauseSec === "number" ? updatedVoice.sentencePauseSec : 0.45,
          paragraphPauseSec: typeof updatedVoice.paragraphPauseSec === "number" ? updatedVoice.paragraphPauseSec : 0.85,
          piperModelId: updatedVoice.piperModelId || null,
          updatedAt: new Date().toISOString()
        },
        { merge: true }
      );
    }
  } catch (e) {
    console.info("Firestore sync info:", e.message);
  }
}

async function deleteVoiceFromFirestore(voiceId) {
  if (state.localEngineHealth && state.localEngineHealth.online) {
    deleteVoiceFromLocalDisk(state.localPythonUrl, voiceId).catch(() => {});
  }
  if (!state.firebaseSyncEnabled || !currentUser || !db || !fbSdk) return;
  try {
    await fbSdk.deleteDoc(fbSdk.doc(db, "users", currentUser.uid, "voices", voiceId));
  } catch (_) {}
}

async function loadFromFirestore(uid) {
  if (!state.firebaseSyncEnabled || !db || !fbSdk) return;
  try {
    const snap = await fbSdk.getDoc(fbSdk.doc(db, "users", uid));
    if (snap.exists()) {
      const data = snap.data();
      if (Array.isArray(data.favorites)) {
        data.favorites.forEach(id => state.favorites.add(id));
      }
      if (data.customCloneEndpoint && !state.customCloneEndpoint) {
        state.customCloneEndpoint = data.customCloneEndpoint;
        updateCustomEndpointUI();
      }
      if (data.voiceOverrides && typeof data.voiceOverrides === "object") {
        state.voiceOverrides = { ...data.voiceOverrides, ...state.voiceOverrides };
        applyVoiceOverridesToCatalog();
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
    }

    try {
      const voicesSnap = await fbSdk.getDocs(fbSdk.collection(db, "users", uid, "voices"));
      const existingMap = new Map(state.voices.map(v => [v.id, v]));
      voicesSnap.forEach(vDoc => {
        const vd = vDoc.data();
        if (existingMap.has(vd.id)) {
          Object.assign(existingMap.get(vd.id), {
            cloned_voice_id: vd.cloned_voice_id || existingMap.get(vd.id).cloned_voice_id,
            refText: vd.refText || existingMap.get(vd.id).refText,
            acousticProfile: vd.acousticProfile || existingMap.get(vd.id).acousticProfile
          });
        }
      });
    } catch (_) {}

    saveLocalUserData();
    renderVoiceModal();
    refreshActiveVoiceCloneBadge();
  } catch (e) {
    console.info("Firestore read info:", e.message);
  }
}

let firebaseObserverBound = false;
function bindFirebaseAuthObserver() {
  if (firebaseObserverBound || !auth || !fbSdk) return;
  firebaseObserverBound = true;
  const btnLogin = document.getElementById("btnGoogleLogin");
  const profileChip = document.getElementById("userProfileChip");
  const avatarImg = document.getElementById("userAvatarImg");
  const nameLabel = document.getElementById("userNameLabel");

  fbSdk.onAuthStateChanged(auth, user => {
    currentUser = user;
    if (user) {
      btnLogin.classList.add("hidden");
      profileChip.classList.remove("hidden");
      avatarImg.src = (!state.strictOfflineMode && user.photoURL) ? user.photoURL : DEFAULT_LOCAL_SVG_AVATAR;
      nameLabel.textContent = user.displayName || user.email || "Usuario";
      loadFromFirestore(user.uid);
    } else {
      btnLogin.classList.remove("hidden");
      profileChip.classList.add("hidden");
    }
  });
}

function setupFirebaseAuth() {
  const btnLogin = document.getElementById("btnGoogleLogin");
  const btnLogout = document.getElementById("btnLogout");
  const authContainer = document.getElementById("authContainer");
  if (authContainer) {
    authContainer.classList.toggle("hidden", !state.firebaseSyncEnabled);
  }

  btnLogin?.addEventListener("click", async () => {
    const ok = await ensureFirebaseLoadedIfEnabled();
    if (!ok || !auth || !fbSdk) {
      showToast("Activa primero 'Sync Firebase (Opcional · Internet)' y verifica tu conexión.");
      return;
    }
    try {
      const provider = new fbSdk.GoogleAuthProvider();
      const result = await fbSdk.signInWithPopup(auth, provider);
      showToast(`¡Bienvenido ${result.user.displayName || result.user.email}! Conectado a dbaeztts.`);
      await syncToFirestore();
    } catch (err) {
      showToast("Autoriza tu dominio en Firebase Console > Authentication > Settings.");
    }
  });

  btnLogout?.addEventListener("click", async () => {
    if (auth && fbSdk) await fbSdk.signOut(auth);
    showToast("Sesión cerrada. Tus voces locales siguen guardadas en IndexedDB y ./voces_guardadas/.");
  });
}

// ============================================================================
// 5. LOAD STATIC CATALOG.JSON + VAULT + OVERRIDES (GITHUB PAGES & IIS READY)
// ============================================================================
function applyVoiceOverridesToCatalog() {
  state.voices.forEach(v => {
    const ov = state.voiceOverrides[v.id];
    if (ov) {
      Object.assign(v, ov);
    }
    if (state.vaultVoiceIds.has(v.id)) {
      v.hasReferenceAudio = true;
    }
  });
}

async function initCatalog() {
  try {
    const res = await fetch("./catalog.json?v=3.7", { cache: "no-store" });
    if (!res.ok) throw new Error(`HTTP ${res.status} al cargar catalog.json`);
    const data = await res.json();

    const localUD = loadLocalUserData();
    state.favorites = new Set(localUD.favorites || []);
    state.customVoices = localUD.customVoices || [];
    state.voiceOverrides = localUD.voiceOverrides || {};
    state.history = localUD.history || [];
    state.noizApiKey = localUD.noizApiKey || "";
    state.hfToken = localUD.hfToken || "";
    state.customCloneEndpoint = localUD.customCloneEndpoint || "";
    state.exportPreset = localUD.exportPreset || "mp3-64";
    state.strictOfflineMode = localUD.strictOfflineMode !== undefined ? Boolean(localUD.strictOfflineMode) : true;
    state.firebaseSyncEnabled = Boolean(localUD.firebaseSyncEnabled);
    state.outputFormat = (EXPORT_PRESETS[state.exportPreset] || EXPORT_PRESETS["mp3-64"]).ext;

    const chkOffline = document.getElementById("chkStrictOfflineMode");
    const chkFb = document.getElementById("chkEnableFirebaseSync");
    const authCont = document.getElementById("authContainer");
    if (chkOffline) chkOffline.checked = state.strictOfflineMode;
    if (chkFb) chkFb.checked = state.firebaseSyncEnabled;
    if (authCont) authCont.classList.toggle("hidden", !state.firebaseSyncEnabled);
    if (state.firebaseSyncEnabled) {
      ensureFirebaseLoadedIfEnabled();
    }

    const exportSelect = document.getElementById("exportQualitySelect");
    if (exportSelect) exportSelect.value = state.exportPreset;

    const vaultIds = await listVaultVoiceIds();
    state.vaultVoiceIds = new Set(vaultIds);

    updateApiKeyBadge();
    updateHfTokenUI();
    updateCustomEndpointUI();

    const catalogVoices = data.voices || [];
    const customIds = new Set(state.customVoices.map(v => v.id));
    state.voices = [...state.customVoices, ...catalogVoices.filter(v => !customIds.has(v.id))];
    applyVoiceOverridesToCatalog();

    document.getElementById("navTotalVoicesCount").textContent = state.voices.length;
    await refreshCachedModelsStatus();

    const defaultVoice =
      state.voices.find(v => v.id === "fray-agustin-mayor") ||
      state.voices.find(v => v.id === "voz-biblia-don-david") ||
      state.voices.find(v => v.noizVoiceId === "c0750aac") ||
      state.voices[0];

    if (defaultVoice) {
      selectActiveVoice(defaultVoice, false);
    }

    if ("speechSynthesis" in window) {
      window.speechSynthesis.getVoices();
    }

    populateDesignerBaseVoices();
    renderVoiceModal();
    renderHistory();
    renderDownloadableModels();
    refreshActiveVoiceCloneBadge();
    refreshTextMetricsAndEstimates();
    await checkSavedBookCheckpoint();
    await refreshLocalOfflineEngineStatus(true);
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
    badge.textContent = "Conectada ✓";
    badge.style.background = "rgba(34, 197, 94, 0.2)";
    badge.style.color = "#86efac";
  } else {
    badge.textContent = "10k Gratis";
  }
}

function updateHfTokenUI() {
  const input = document.getElementById("hfTokenInput");
  const badge = document.getElementById("hfTokenBadge");
  if (input) input.value = state.hfToken || "";
  if (badge) {
    if (state.hfToken && state.hfToken.trim()) {
      badge.textContent = "Conectado ✓";
      badge.classList.add("connected");
    } else {
      badge.textContent = "Opcional";
      badge.classList.remove("connected");
    }
  }
}

function updateCustomEndpointUI() {
  const input = document.getElementById("customCloneEndpointInput");
  const badge = document.getElementById("customEndpointBadge");
  if (input) input.value = state.customCloneEndpoint || "";
  if (badge) {
    if (state.customCloneEndpoint && state.customCloneEndpoint.trim()) {
      badge.textContent = "Activo ✓";
      badge.classList.add("connected");
    } else {
      badge.textContent = "Opcional";
      badge.classList.remove("connected");
    }
  }
  refreshActiveVoiceCloneBadge();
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

  const safeAvatar = getOfflineSafeAvatar(voice);
  document.getElementById("currentVoiceAvatar").src = safeAvatar;
  document.getElementById("currentVoiceName").textContent = voice.name;
  document.getElementById("currentVoiceIdBadge").textContent = voice.cloned_voice_id
    ? `CLON: ${voice.cloned_voice_id}`
    : `ID: ${voice.noizVoiceId || voice.shortName}`;
  document.getElementById("currentVoiceAgeBadge").textContent = voice.age || "Adulto";
  document.getElementById("currentVoiceGenderBadge").textContent = voice.gender || "Femenino";
  document.getElementById("currentVoiceSubtitle").textContent = voice.subtitle || `${voice.age} · ${voice.gender}`;

  document.getElementById("inspectorVoiceImg").src = safeAvatar;
  document.getElementById("inspectorVoiceName").textContent = voice.name;
  document.getElementById("inspectorVoiceTags").textContent = `${voice.age} · ${voice.gender} · ${(voice.styles || []).join(", ")}`;

  const hasRef = voiceHasLocalReferenceAudio(voice);
  const localOnline = Boolean(state.localEngineHealth && state.localEngineHealth.online);
  document.getElementById("activeSpeakerEngineLabel").textContent =
    localOnline && hasRef
      ? `🟢 Motor Local Offline Conectado (127.0.0.1:7860 · Clonación 100% en tu PC)`
      : hasRef
      ? `🔒 Modo Local Offline (Referencia lista · Piper ./modelos_locales/)`
      : `🧠 Motor Local Piper: ${piperMeta ? piperMeta.name : spec.modelId}${spec.speakerId ? " (F)" : ""}`;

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

  // Apply voice-specific emotional intensity (e.g. 0.55 Serena for Voz para Biblia Don David)
  const emoSlider = document.getElementById("emoIntensityRange");
  const emoLabel = document.getElementById("emoIntensityLabel");
  if (emoSlider && emoLabel) {
    const targetEmo = typeof voice.emotionalIntensity === "number" ? Math.round(voice.emotionalIntensity * 100) : 80;
    emoSlider.value = targetEmo;
    const val = (targetEmo / 100).toFixed(2);
    emoLabel.textContent = `${val >= 0.7 ? "Alta" : val >= 0.45 ? "Media / Serena" : "Baja"} (${val})`;
  }

  refreshActiveVoiceCloneBadge();
  refreshTextMetricsAndEstimates();

  if (closeAfter) {
    document.getElementById("voiceSelectorModal").classList.add("hidden");
    showToast(`Voz activa: ${voice.name} (${voice.age} · ${voice.gender})`);
  }
}

// ============================================================================
// 7. RENDER NOIZ AI VOICE SELECTOR MODAL ("SELECCIONAR VOZ" & "MI VOZ")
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
      const haystack = `${v.name} ${v.subtitle} ${v.country} ${v.age} ${v.gender} ${(v.styles || []).join(" ")} ${(v.labels || []).join(" ")} ${v.noizVoiceId || ""} ${v.cloned_voice_id || ""} ${v.shortName}`.toLowerCase();
      if (!haystack.includes(q)) return false;
    }

    return true;
  });
}

function renderVoiceModal() {
  const myCount = state.voices.filter(v => v.isCustom).length;
  document.getElementById("myVoicesCountBadge").textContent = myCount;
  document.getElementById("favVoicesCountBadge").textContent = state.favorites.size;

  const myVoicesJsonToolbar = document.getElementById("myVoicesJsonToolbar");
  if (myVoicesJsonToolbar) {
    myVoicesJsonToolbar.classList.toggle("hidden", state.activeModalTab !== "my-voices");
  }

  const featuredSection = document.getElementById("featuredSection");
  const featuredRow = document.getElementById("featuredCardsRow");
  const featuredVoices = state.voices.filter(v => v.category === "featured").slice(0, 5);

  if (state.activeModalTab === "explore" && !state.filters.search && state.filters.age === "all" && state.filters.gender === "all") {
    featuredSection.classList.remove("hidden");
    featuredRow.innerHTML = featuredVoices
      .map(
        v => `
      <div class="noiz-featured-card" data-voice-id="${v.id}">
        <img src="${state.strictOfflineMode ? getOfflineSafeAvatar(v) : (v.featuredImage || v.avatar)}" alt="${v.name}" loading="lazy" />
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
    gridContainer.innerHTML =
      state.activeModalTab === "my-voices"
        ? `<div style="grid-column: 1 / -1; text-align: center; padding: 36px; color: #9ea3b5;">
            Aún no has clonado ninguna voz en <strong>Mi voz</strong>. Pulsa <strong>"🧬 ✨ Clonar o diseñar una voz"</strong> arriba para subir o grabar una voz real.
          </div>`
        : `<div style="grid-column: 1 / -1; text-align: center; padding: 36px; color: #9ea3b5;">
            No se encontraron voces con esos filtros. Pulsa "⚙️ Filtrar" para restablecer la búsqueda.
          </div>`;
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
  const hasVaultRef = Boolean(v.hasReferenceAudio || state.vaultVoiceIds.has(v.id));
  const hasClonedId = Boolean(v.cloned_voice_id);
  const hasRealAudio = Boolean(hasVaultRef || v.realAudioUrl || v.fallbackAudioUrl);

  return `
    <div class="noiz-voice-card" data-voice-id="${v.id}">
      <div class="voice-card-left">
        <div class="voice-avatar-box ${isPlaying ? "playing" : ""}" data-action="preview" data-voice-id="${v.id}" title="Escuchar muestra original / referencia">
          <img src="${getOfflineSafeAvatar(v)}" alt="${v.name}" loading="lazy" />
          <div class="voice-play-overlay">${isPlaying ? "⏹" : "▶"}</div>
        </div>
        <div class="voice-meta">
          <div class="voice-name" title="${v.name}">${v.name}</div>
          <div class="voice-badges-row">
            ${
              hasClonedId
                ? `<span class="voice-mini-tag real-noiz" title="Clonada en Noiz Cloud (${v.cloned_voice_id})">🧬 Clon ID</span>`
                : hasVaultRef
                ? `<span class="voice-mini-tag real-noiz" title="Audio de referencia real guardado en IndexedDB">📎 Ref Real</span>`
                : hasRealAudio
                ? `<span class="voice-mini-tag real-noiz">✓ Muestra Real</span>`
                : `<span class="voice-mini-tag">${v.flag || "🇪🇸"} ES</span>`
            }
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
        ${v.isCustom ? `<button class="btn-export-json-card" data-action="export-json" data-voice-id="${v.id}" title="Exportar configuración completa como archivo .JSON (dbaeztts-voice-v1)">📤 Exportar JSON</button>` : ""}
        <button class="btn-attach-ref-icon" data-action="attach-ref" data-voice-id="${v.id}" title="Cargar/Cambiar audio de referencia (.mp3/.wav)">📎</button>
        ${v.isCustom ? `<button class="btn-attach-ref-icon" data-action="reclone" data-voice-id="${v.id}" title="Editar o Re-clonar en Cloner">🧬</button>` : ""}
        <button class="btn-dl-voice-icon" data-action="download-voice" data-voice-id="${v.id}" title="Descargar audio / muestra de esta voz">⬇</button>
        ${v.isCustom ? `<button class="btn-delete-voice-icon" data-action="delete-custom" data-voice-id="${v.id}" title="Eliminar de Mi voz">🗑️</button>` : ""}
      </div>
    </div>
  `;
}

// ============================================================================
// 8. UNIFIED ZERO-SHOT CLONING & SYNTHESIS PIPELINE (NOIZ / F5-TTS / OFFLINE DSP)
// ============================================================================
async function resolveReferenceBlobForVoice(voice, overrideBlob = null) {
  if (overrideBlob) return overrideBlob;
  if (!voice) return null;

  // 1. Check IndexedDB reference audio vault first
  const vaultRec = await getReferenceAudioFromVault(voice.id);
  if (vaultRec && vaultRec.blob) {
    return vaultRec.blob;
  }

  // 2. Check local disk vault (./voces_guardadas/<id>.wav via http://127.0.0.1:7860)
  if (voice._disk_audio_url && state.localEngineHealth && state.localEngineHealth.online) {
    try {
      const dr = await fetch(voice._disk_audio_url, { cache: "no-store" });
      if (dr.ok) return await dr.blob();
    } catch (_) {}
  }

  // 3. Local relative sample (like ./voces_descargadas/voz_biblia_don_david_ref.mp3)
  if (voice.realAudioUrl && (voice.realAudioUrl.startsWith("./") || voice.realAudioUrl.startsWith("/"))) {
    try {
      const r = await fetch(voice.realAudioUrl);
      if (r.ok) return await r.blob();
    } catch (_) {}
  }

  return null;
}

async function synthesizeVoiceAudio({
  text,
  voice,
  pitchHz = 0,
  ratePct = 0,
  dspProfile = "natural",
  emoIntensity = 0.8,
  overrideRefBlob = null,
  overrideRefText = "",
  overrideClonedId = null,
  onStatusUpdate = null
}) {
  const engineMode = document.getElementById("engineModeSelect")?.value || "local-offline";
  const speed = Number((1 + ratePct / 100).toFixed(2));
  const similarityEnh = document.getElementById("chkSimilarityEnh")?.checked ?? true;
  const trimSilence = document.getElementById("chkTrimSilence")?.checked ?? false;
  const refBlob = await resolveReferenceBlobForVoice(voice, overrideRefBlob);
  const refText = overrideRefText || (voice && voice.refText) || (voice && voice.sampleText) || "";
  const clonedVoiceId = overrideClonedId || (voice && (voice.cloned_voice_id || voice.noizVoiceId)) || null;

  const noticeEl = document.getElementById("fallbackInfoNotice");
  const noticeTextEl = document.getElementById("fallbackInfoNoticeText");
  const setFallbackNotice = (visible, msg = "") => {
    if (!noticeEl) return;
    noticeEl.classList.toggle("hidden", !visible);
    if (visible && noticeTextEl && msg) noticeTextEl.textContent = msg;
  };
  setFallbackNotice(false);

  // =========================================================================
  // 0. PRIORIDAD ABSOLUTA LOCAL: Servidor Python Zero-Shot en tu PC (http://127.0.0.1:7860)
  // 100% Offline, F5-TTS Español / XTTS-v2, cero internet!
  // =========================================================================
  let localPythonAttempted = false;
  if (
    (engineMode === "local-offline" || engineMode === "auto-clone") &&
    refBlob &&
    state.localEngineHealth &&
    state.localEngineHealth.online &&
    state.localEngineHealth.clone_ready
  ) {
    localPythonAttempted = true;
    try {
      if (onStatusUpdate) onStatusUpdate("cloning", "⏳ Clonando timbre 100% local en tu PC (F5-TTS / XTTS)...");
      const res = await synthesizeWithLocalPythonServer({
        baseUrl: state.localPythonUrl,
        refAudioBlob: refBlob,
        refText,
        targetText: text,
        speed,
        language: (voice && voice.language) || "es",
        pausePeriodSec: (voice && voice.sentencePauseSec) || 0.45,
        pauseParagraphSec: (voice && voice.paragraphPauseSec) || 0.85
      });
      if (onStatusUpdate) onStatusUpdate("active", "🟢 Motor Local Offline Conectado (100% en tu PC)");
      return res;
    } catch (err) {
      console.info("[Motor Local 7860]", err.message);
    }
  }

  // =========================================================================
  // MODO ESTRICTO 100% OFFLINE: Cero llamadas a noiz.ai / huggingface.co / Spaces!
  // =========================================================================
  const allowCloudEngines = !state.strictOfflineMode && engineMode !== "local-offline" && engineMode !== "browser-onnx";
  let externalZeroShotUnavailable = false;

  // 1.ª PRIORIDAD NUBE (solo si el usuario desactivó Modo Offline Estricto): API Key Noiz.ai
  if (allowCloudEngines && (engineMode === "auto-clone" || engineMode === "noiz-cloud") && state.noizApiKey && (clonedVoiceId || refBlob)) {
    try {
      let activeClonedId = voice?.cloned_voice_id || (overrideRefBlob ? null : clonedVoiceId);
      if (!activeClonedId && refBlob) {
        if (onStatusUpdate) onStatusUpdate("cloning", "⏳ Subiendo referencia (15s WAV 24kHz) a Noiz.ai v3...");
        const up = await cloneVoiceOnNoizApi({
          apiKey: state.noizApiKey,
          wavBlob: refBlob,
          displayName: (voice && voice.name) || "Voz Clonada",
          language: (voice && voice.language) || "es",
          denoise: true
        });
        activeClonedId = up.clonedVoiceId;
        if (voice && voice.id) {
          voice.cloned_voice_id = activeClonedId;
          voice.noizVoiceId = activeClonedId;
          state.voiceOverrides[voice.id] = {
            ...(state.voiceOverrides[voice.id] || {}),
            cloned_voice_id: activeClonedId,
            noizVoiceId: activeClonedId
          };
          syncToFirestore(voice).catch(() => {});
        }
      }

      if (onStatusUpdate) onStatusUpdate("cloning", "⏳ Sintetizando clon real en Noiz.ai Natural Fidelity-v3...");
      const noizModelName = state.activeModelId === "v3" ? "Natural Fidelity-v3" : state.activeModelId || "Natural Fidelity-v3";
      const res = await synthesizeWithNoizApi({
        apiKey: state.noizApiKey,
        text,
        voiceId: activeClonedId,
        referenceBlob: !activeClonedId ? refBlob : null,
        modelId: noizModelName,
        speed,
        outputFormat: state.outputFormat || "wav",
        emo: state.activeEmotionJson,
        similarityEnh: true,
        trimSilence
      });
      if (onStatusUpdate) onStatusUpdate("active", "🟢 Clon Real Activo (Noiz Natural Fidelity-v3)");
      return { blob: res.blob, ext: res.ext, engineLabel: res.engineLabel, mode: "active" };
    } catch (err) {
      console.info("[Noiz API] No disponible directamente en navegador:", err.message);
      if (engineMode === "noiz-cloud" && !refBlob) {
        throw err;
      }
    }
  }

  // 2.ª PRIORIDAD: Motor Zero-Shot propio configurado (localhost / LAN permitido incluso en offline!)
  const isCustomLocalUrl =
    state.customCloneEndpoint &&
    /^https?:\/\/(127\.0\.0\.1|localhost|192\.168\.|10\.)/i.test(state.customCloneEndpoint.trim());
  if ((allowCloudEngines || isCustomLocalUrl) && (engineMode === "auto-clone" || engineMode === "custom-zeroshot") && state.customCloneEndpoint && refBlob) {
    try {
      if (onStatusUpdate) onStatusUpdate("cloning", "⏳ Clonando timbre vía Motor Propio (15s WAV 24kHz)...");
      const res = await synthesizeWithCustomZeroShotEndpoint({
        endpointUrl: state.customCloneEndpoint,
        refAudioBlob: refBlob,
        refText,
        targetText: text,
        speed,
        language: (voice && voice.language) || "es",
        hfToken: state.hfToken || ""
      });
      if (onStatusUpdate) onStatusUpdate("active", "🟢 Clon Real Activo (Motor Propio)");
      return { blob: res.blob, ext: res.ext, engineLabel: res.engineLabel, mode: "active" };
    } catch (err) {
      console.info("[Zero-Shot Propio]", err.message);
      if (engineMode === "custom-zeroshot") {
        throw err;
      }
      externalZeroShotUnavailable = true;
    }
  }

  // Spaces remotos SOLO si el usuario desactivó Modo Offline Estricto y eligió modo híbrido con nube
  if (allowCloudEngines && (engineMode === "auto-clone" || engineMode === "noiz-cloud") && refBlob) {
    try {
      const res = await synthesizeWithZeroShotCloudSpaces({
        refAudioBlob: refBlob,
        voiceId: (voice && voice.id) || "cloned_voice",
        targetText: text,
        language: (voice && voice.language) || "es",
        emotionalIntensity: emoIntensity,
        ratePct,
        paragraphPauseSec: (voice && voice.paragraphPauseSec) || 0.45,
        hfToken: state.hfToken || "",
        onStatusUpdate
      });
      return res;
    } catch (err) {
      const cleanMsg = err && err.message ? err.message : "Space externo saturado o en reposo";
      console.info("[Zero-Shot Cloud]", cleanMsg);
      externalZeroShotUnavailable = true;
    }
  }

  // =========================================================================
  // RESPALDO LOCAL INMEDIATO: Piper ONNX desde ./modelos_locales/piper/ (SIN INTERNET)
  // =========================================================================
  const discreteMsg = state.strictOfflineMode
    ? localPythonAttempted
      ? "ℹ️ Motor Python 7860 ocupado; usando voz neuronal local Piper calibrada (alta claridad · 100% offline)"
      : "ℹ️ Modo 100% Offline Local: usando voz neuronal local Piper calibrada (ejecuta iniciar_estudio_offline.bat para clonación F5-TTS en tu PC)"
    : "ℹ️ Motor Zero-Shot externo no disponible; usando voz neuronal local calibrada (alta claridad)";

  if (externalZeroShotUnavailable || (refBlob && (!state.localEngineHealth || !state.localEngineHealth.online || !state.localEngineHealth.clone_ready))) {
    setFallbackNotice(true, discreteMsg);
  }
  if (onStatusUpdate) {
    onStatusUpdate("offline", "🔒 Voz Neuronal Local Calibrada (Piper ONNX · 100% Offline)");
  }

  const spec = resolvePiperVoiceSpec(voice);
  const meta = PIPER_MODELS[spec.modelId];

  const result = await synthesizeInBrowser({
    text,
    voice,
    pitchHz: 0,
    ratePct: ratePct === 0 ? -9 : ratePct,
    dspProfile: voice && voice.dspEq ? "custom_eq" : dspProfile === "natural" ? "clean_fallback" : dspProfile,
    emotionalIntensity: Math.min(0.6, emoIntensity),
    acousticProfile: null,
    cleanFallback: !(voice && voice.dspEq),
    allowRemoteDownload: !state.strictOfflineMode,
    onProgress: prog => {
      if (!prog.cached) {
        setEngineProgress(
          true,
          `🧠 Cargando modelo neuronal local ${meta ? meta.name : spec.modelId} (${prog.loadedMB} / ${prog.totalMB} MB)...`,
          prog.percent
        );
      }
    }
  });
  setEngineProgress(false);
  await refreshCachedModelsStatus();
  renderDownloadableModels();

  return {
    blob: result.blob,
    ext: "wav",
    engineLabel: `Voz Neuronal Local Calibrada · 100% Offline (${spec.modelId})`,
    mode: "offline"
  };
}

// ============================================================================
// 9. PREVIEW & MAIN STUDIO SYNTHESIS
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

  // 1. If NOT forcing fresh synthesis, play saved IndexedDB reference audio OR hosted sample audio first!
  if (!forceSynthesize) {
    const vaultRec = await getReferenceAudioFromVault(voice.id);
    if (vaultRec && vaultRec.blob) {
      showToast(`🔊 Reproduciendo audio de referencia guardado de "${voice.name}"...`);
      const objUrl = URL.createObjectURL(vaultRec.blob);
      try {
        await playAudioUrlOnce(objUrl);
        return;
      } catch (_) {}
    }

    const candidateUrls = [voice._disk_audio_url, voice.realAudioUrl, voice.fallbackAudioUrl]
      .filter(Boolean)
      .filter(u => !state.strictOfflineMode || u.startsWith("./") || u.startsWith("/") || u.startsWith("http://127.0.0.1") || u.startsWith("http://localhost"));
    if (candidateUrls.length > 0) {
      showToast(`🔊 Reproduciendo muestra original de "${voice.name}"...`);
      for (const url of candidateUrls) {
        try {
          await playAudioUrlOnce(url);
          return;
        } catch (_) {}
      }
    }
  }

  // 2. Synthesize preview using our unified pipeline
  const sampleText =
    voice.sampleText ||
    `Hola, soy ${voice.displayNameClean || voice.name}, una voz ${voice.age.toLowerCase()} lista para tus proyectos.`;

  const engineMode = document.getElementById("engineModeSelect")?.value || "auto-clone";
  const hasRealRef = voiceHasLocalReferenceAudio(voice);
  if (
    engineMode === "browser-instant" ||
    (!forceSynthesize && !hasRealRef && !state.cachedModelIds.has(resolvePiperVoiceSpec(voice).modelId) && !state.customCloneEndpoint)
  ) {
    try {
      const info = speakInstantBrowserVoice({
        text: sampleText,
        voice,
        pitchHz: parseHz(voice.pitch),
        ratePct: parsePct(voice.rate)
      });
      showToast(`🗣️ Vista previa instantánea (${info.voiceUsed}) · Pulsa "Speak It" para síntesis neuronal WAV.`);
    } catch (_) {
      showToast("Pulsa 'Usar' y luego 'Speak It' para generar el audio neuronal.");
    }
    state.currentlyPlayingVoiceId = null;
    renderVoiceModal();
    return;
  }

  try {
    const res = await synthesizeVoiceAudio({
      text: sampleText,
      voice,
      pitchHz: parseHz(voice.pitch),
      ratePct: parsePct(voice.rate),
      dspProfile: voice.dspProfile || "natural"
    });
    const objUrl = URL.createObjectURL(res.blob);
    state.previewAudio.src = objUrl;
    state.previewAudio.onended = () => {
      state.currentlyPlayingVoiceId = null;
      renderVoiceModal();
    };
    await state.previewAudio.play();
  } catch (err) {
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

  if (engineMode === "browser-instant") {
    try {
      const info = speakInstantBrowserVoice({ text, voice, pitchHz: finalHz, ratePct: finalPct });
      showToast(`🗣️ Reproduciendo con voz instantánea: ${info.voiceUsed}.`);
    } catch (err) {
      showToast(`Error: ${err.message}`);
    }
    return;
  }

  // Automatically route long texts or active Book Mode through the Resumable Book Queue + MP3 Stitcher!
  const chunkOpts = getSmartChunkOptionsForVoice(voice);
  const chunksPreview = smartChunkBookText(text, chunkOpts);
  const isZeroShotActive = computeVoiceCloneMode(voice) === "active";
  const bookThreshold = isZeroShotActive ? 1100 : 2200;
  if (text.length > bookThreshold || (state.bookModeActive && chunksPreview.length > 1)) {
    await runBookSynthesisQueue({
      fullText: text,
      chunks: chunksPreview,
      voice,
      pitchHz: finalHz,
      ratePct: finalPct,
      dspProfile,
      emoIntensity,
      startIndex: 0
    });
    return;
  }

  const btn = document.getElementById("btnSynthesizeMain");
  const btnText = document.getElementById("btnSynthesizeText");
  const studioBadge = document.getElementById("activeCloneStatusBadge");
  btn.disabled = true;
  btnText.textContent = "Generando voz...";

  try {
    const res = await synthesizeVoiceAudio({
      text,
      voice,
      pitchHz: finalHz,
      ratePct: finalPct,
      dspProfile,
      emoIntensity,
      onStatusUpdate: (mode, label) => {
        updateCloneStatusBadge(studioBadge, mode, label);
        if (mode === "cloning") btnText.textContent = label.replace(/^⏳\s*/, "").slice(0, 42);
      }
    });

    // Encode to user's selected Export Quality Preset (MP3 64kbps / MP3 128kbps / WAV PCM)
    let finalBlob = res.blob;
    let finalExt = res.ext;
    let finalEngineLabel = res.engineLabel;
    const preset = EXPORT_PRESETS[state.exportPreset] || EXPORT_PRESETS["mp3-64"];

    if (preset.ext === "mp3" && res.ext !== "mp3") {
      btnText.textContent = `Codificando MP3 (${preset.kbps} kbps)...`;
      const encoded = await convertBlobToPreset(res.blob, state.exportPreset);
      finalBlob = encoded.blob;
      finalExt = "mp3";
      finalEngineLabel = `${res.engineLabel} · MP3 ${preset.kbps}kbps`;
    }

    await finalizeGeneratedBlob(finalBlob, text, voice, finalEngineLabel, finalExt);
  } catch (err) {
    setEngineProgress(false);
    console.error("Synthesis error:", err);
    showToast(`Error generando voz: ${err.message}`);
  } finally {
    btn.disabled = false;
    btnText.textContent = "Speak It · Generar Voz";
  }
}

async function finalizeGeneratedBlob(blob, text, voice, engineLabel, ext = "mp3") {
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

  const prettySize = formatBytesLabel(blob.size);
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
    sizeLabel: prettySize,
    createdAt: new Date().toISOString(),
    hasBlobInDB: true
  };

  state.lastGeneratedResult = entry;
  state.history.unshift(entry);
  saveLocalUserData();
  renderHistory();

  const card = document.getElementById("audioResultCard");
  card.classList.remove("hidden");
  document.getElementById("resultSourceBadge").textContent = `✓ ${engineLabel}`;
  document.getElementById("resultVoiceTitle").textContent = entry.voiceName;
  document.getElementById("resultFilePathLabel").textContent = `${filename} · ${prettySize} · Guardado en IndexedDB`;

  const dlBtn = document.getElementById("btnDownloadMp3");
  dlBtn.href = objectUrl;
  dlBtn.download = filename;
  dlBtn.textContent = `⬇ Descargar ${ext.toUpperCase()} (${prettySize})`;

  const mainAudio = document.getElementById("mainAudioElement");
  mainAudio.src = objectUrl;
  mainAudio.play().catch(() => {});
  drawWaveformAnimation(mainAudio);

  showToast(`✓ Audio listo (${prettySize} · ${ext.toUpperCase()}) · ${engineLabel}`);
}

// ============================================================================
// 9B. MODO LIBRO / TEXTO LARGO (SMART CHUNKING + RESUMABLE QUEUE + MP3 STITCHING)
// ============================================================================
const PROVERBIOS_SAMPLE_TEXT = `Proverbios 1
Los proverbios de Salomón, hijo de David, rey de Israel:
Para entender sabiduría y doctrina, para conocer razones prudentes, para recibir el consejo de prudencia, justicia, juicio y equidad; para dar sagacidad a los simples, y a los jóvenes inteligencia y cordura.
Oirá el sabio, y aumentará el saber, y el entendido adquirirá consejo, para entender proverbio y declaración, palabras de sabios, y sus dichos profundos.
El principio de la sabiduría es el temor del Señor; los insensatos desprecian la sabiduría y la enseñanza.
Oye, hijo mío, la instrucción de tu padre, y no desprecies la dirección de tu madre; porque adorno de gracia serán a tu cabeza, y collares a tu cuello.

Proverbios 2
Hijo mío, si recibieres mis palabras, y mis mandamientos guardares dentro de ti, haciendo estar atento tu oído a la sabiduría; si inclinares tu corazón a la prudencia, si clamares a la inteligencia, y a la prudencia dieres tu voz; si como a la plata la buscares, y la escudriñares como a tesoros, entonces entenderás el temor del Señor, y hallarás el conocimiento de Dios.
Porque el Señor da la sabiduría, y de su boca viene el conocimiento y la inteligencia. Él provee de sana sabiduría a los rectos; es escudo a los que caminan rectamente.

Proverbios 3
Hijo mío, no te olvides de mi ley, y tu corazón guarde mis mandamientos; porque largura de días y años de vida y paz te aumentarán.
Nunca se aparten de ti la misericordia y la verdad; átalas a tu cuello, escríbelas en la tabla de tu corazón; y hallarás gracia y buena opinión ante los ojos de Dios y de los hombres.
Fíate del Señor de todo tu corazón, y no te apoyes en tu propia prudencia. Reconócelo en todos tus caminos, y él enderezará tus veredas.
Bienaventurado el hombre que halla la sabiduría, y que obtiene la inteligencia; porque su ganancia es mejor que la ganancia de la plata, y sus frutos más que el oro fino.`;

function getSmartChunkOptionsForVoice(voice) {
  const localOnline = Boolean(state.localEngineHealth && state.localEngineHealth.online && state.localEngineHealth.clone_ready);
  const isCloudZeroShot = !state.strictOfflineMode && !localOnline && computeVoiceCloneMode(voice || state.selectedVoice) === "active";
  return {
    targetChunkChars: localOnline ? 420 : isCloudZeroShot ? 235 : 1000,
    maxChunkChars: localOnline ? 520 : isCloudZeroShot ? 260 : 1250,
    chapterPauseSec: 0.85,
    paragraphPauseSec: (voice && voice.paragraphPauseSec) || 0.42
  };
}

function refreshTextMetricsAndEstimates() {
  const input = document.getElementById("ttsTextInput");
  if (!input) return;
  const text = input.value || "";
  const len = text.length;
  const charCountEl = document.getElementById("charCount");
  if (charCountEl) charCountEl.textContent = len.toLocaleString("es-ES");

  const ratePct = parseInt(document.getElementById("rateRange")?.value || "0", 10) || 0;
  const speed = 1 + ratePct / 100;
  const est = estimateExportSize(Math.max(1, len), state.exportPreset, speed);

  const inlineEst = document.getElementById("inlineEstSizeBadge");
  if (inlineEst) {
    inlineEst.textContent = `Est: ${est.durationLabel} (${est.sizeLabel} ${est.preset.ext.toUpperCase()} ${est.preset.kbps}k)`;
  }
  const settingsEst = document.getElementById("settingsEstimatedSizeLabel");
  if (settingsEst) {
    settingsEst.textContent = `${est.sizeLabel} (${est.durationLabel})`;
  }

  // Auto-activate Book Mode when text > 4,500 chars
  if (len > 4500 && !state.bookModeActive) {
    setBookModeVisible(true);
  }

  const charModeTag = document.getElementById("charModeTag");
  if (charModeTag) {
    charModeTag.textContent = len > 4500 ? "📖 Modo Libro Activo (Sin límite)" : "Sin límite · Libro Ready";
  }

  // Update Book Mode panel chunk & chapter stats (adapts automatically to Zero-Shot vs Offline chunk size)
  const chunks = smartChunkBookText(text, getSmartChunkOptionsForVoice(state.selectedVoice));
  const chapters = new Set(chunks.map(c => c.chapterTitle)).size;
  const chunkEl = document.getElementById("bookChunkCountLabel");
  const chapEl = document.getElementById("bookChapterCountLabel");
  const sizeEl = document.getElementById("bookEstSizeLabel");
  if (chunkEl) chunkEl.textContent = chunks.length;
  if (chapEl) chapEl.textContent = Math.max(1, chapters);
  if (sizeEl) sizeEl.textContent = `${est.sizeLabel} (${est.preset.ext.toUpperCase()} ${est.preset.kbps}kbps · ${est.durationLabel})`;
}

function setBookModeVisible(visible) {
  state.bookModeActive = Boolean(visible);
  const panel = document.getElementById("bookModePanel");
  if (panel) panel.classList.toggle("hidden", !visible);
  if (visible) {
    refreshTextMetricsAndEstimates();
  }
}

async function checkSavedBookCheckpoint() {
  const meta = await loadBookMeta();
  const banner = document.getElementById("bookResumeBanner");
  if (!banner) return;
  if (meta && meta.totalChunks > 0 && meta.completedCount < meta.totalChunks) {
    banner.classList.remove("hidden");
    document.getElementById("bookResumeTitle").textContent = `♻️ Libro en pausa detectado (${meta.voiceName})`;
    document.getElementById("bookResumeSubtitle").textContent =
      `${meta.completedCount} de ${meta.totalChunks} bloques guardados en IndexedDB · Último capítulo: ${meta.lastChapter || "Inicio"}`;
  } else {
    banner.classList.add("hidden");
  }
}

async function runBookSynthesisQueue({
  fullText,
  chunks,
  voice,
  pitchHz,
  ratePct,
  dspProfile,
  emoIntensity,
  startIndex = 0
}) {
  if (state.bookQueue.running) {
    showToast("Ya hay un libro en procesamiento. Pausa o cancela primero.");
    return;
  }

  setBookModeVisible(true);
  state.bookQueue = { running: true, paused: false, cancelled: false };

  const queueCard = document.getElementById("bookQueueCard");
  const statusTitle = document.getElementById("bookQueueStatusTitle");
  const chapterHint = document.getElementById("bookQueueChapterHint");
  const pctBadge = document.getElementById("bookQueuePercentBadge");
  const fillBar = document.getElementById("bookQueueProgressFill");
  const etaLabel = document.getElementById("bookQueueEtaLabel");
  const btnPause = document.getElementById("btnPauseBookQueue");
  const btnResume = document.getElementById("btnResumeBookQueue");
  const mainBtn = document.getElementById("btnSynthesizeMain");
  const mainBtnTxt = document.getElementById("btnSynthesizeText");

  queueCard.classList.remove("hidden");
  btnPause.classList.remove("hidden");
  btnResume.classList.add("hidden");
  mainBtn.disabled = true;
  mainBtnTxt.textContent = "📖 Procesando Libro...";

  if (startIndex === 0) {
    await clearBookCheckpoint();
  }

  await saveBookMeta({
    fullText,
    chunksMeta: chunks.map(c => ({ index: c.index, chapterTitle: c.chapterTitle, pauseAfterSec: c.pauseAfterSec, text: c.text })),
    totalChunks: chunks.length,
    completedCount: startIndex,
    voiceId: voice.id,
    voiceName: voice.name,
    pitchHz,
    ratePct,
    dspProfile,
    emoIntensity,
    exportPreset: state.exportPreset,
    lastChapter: chunks[startIndex]?.chapterTitle || "Inicio"
  });

  const chunkDurationsMs = [];
  const total = chunks.length;

  try {
    for (let i = startIndex; i < total; i++) {
      // Wait cleanly while paused
      while (state.bookQueue.paused && !state.bookQueue.cancelled) {
        statusTitle.textContent = `⏸ Libro pausado en bloque ${i + 1} de ${total} (progreso guardado en IndexedDB)`;
        await new Promise(r => setTimeout(r, 350));
      }

      if (state.bookQueue.cancelled) {
        statusTitle.textContent = "✕ Procesamiento de libro cancelado.";
        showToast("Procesamiento de libro cancelado.");
        await checkSavedBookCheckpoint();
        return;
      }

      const chunk = chunks[i];
      const pct = Math.round((i / total) * 95);
      statusTitle.textContent = `📖 Procesando bloque ${i + 1} de ${total} · ${chunk.chapterTitle}`;
      chapterHint.textContent = `"${chunk.text.slice(0, 95)}..."`;
      pctBadge.textContent = `${pct}%`;
      fillBar.style.width = `${pct}%`;

      const t0 = performance.now();
      const res = await synthesizeVoiceAudio({
        text: chunk.text,
        voice,
        pitchHz,
        ratePct,
        dspProfile,
        emoIntensity
      });
      const elapsed = performance.now() - t0;
      chunkDurationsMs.push(elapsed);

      // Persist chunk immediately to IndexedDB
      await saveBookChunkBlob(i, {
        index: i,
        chapterTitle: chunk.chapterTitle,
        pauseAfterSec: chunk.pauseAfterSec,
        blob: res.blob
      });

      await saveBookMeta({
        fullText,
        chunksMeta: chunks.map(c => ({ index: c.index, chapterTitle: c.chapterTitle, pauseAfterSec: c.pauseAfterSec, text: c.text })),
        totalChunks: total,
        completedCount: i + 1,
        voiceId: voice.id,
        voiceName: voice.name,
        pitchHz,
        ratePct,
        dspProfile,
        emoIntensity,
        exportPreset: state.exportPreset,
        lastChapter: chunk.chapterTitle
      });

      // Rolling ETA calculation
      const avgMs = chunkDurationsMs.reduce((a, b) => a + b, 0) / chunkDurationsMs.length;
      const remainingSec = Math.max(0, Math.round(((total - (i + 1)) * avgMs) / 1000));
      const etaMins = Math.floor(remainingSec / 60);
      const etaSecs = remainingSec % 60;
      etaLabel.textContent = remainingSec > 0 ? `ETA restante: ${etaMins}m ${etaSecs}s` : "Uniendo audio final...";
      const donePct = Math.round(((i + 1) / total) * 95);
      pctBadge.textContent = `${donePct}%`;
      fillBar.style.width = `${donePct}%`;
    }

    // Stitch ALL chunks into ONE continuous lightweight MP3/WAV file!
    statusTitle.textContent = `🎧 Uniendo ${total} bloques y codificando audio continuo...`;
    const allChunkRecords = await loadAllBookChunks(total);
    const stitched = await stitchBookChunksToSingleAudio(
      allChunkRecords,
      state.exportPreset,
      (curr, tot, msg) => {
        statusTitle.textContent = `🎧 ${msg} (${curr}/${tot})`;
        const p = 95 + Math.round((curr / tot) * 5);
        pctBadge.textContent = `${p}%`;
        fillBar.style.width = `${p}%`;
      }
    );

    pctBadge.textContent = "100%";
    fillBar.style.width = "100%";
    statusTitle.textContent = `✓ ¡Libro completo unido! (${formatBytesLabel(stitched.blob.size)} · ${stitched.ext.toUpperCase()} ${stitched.preset.kbps}kbps)`;
    etaLabel.textContent = "Completado ✓";

    await clearBookCheckpoint();
    await checkSavedBookCheckpoint();

    const firstChap = chunks[0]?.chapterTitle || "Libro";
    await finalizeGeneratedBlob(
      stitched.blob,
      `[${firstChap} · ${total} bloques] ${fullText.slice(0, 320)}`,
      voice,
      `Modo Libro (${total} bloques · ${stitched.ext.toUpperCase()} ${stitched.preset.kbps}kbps)`,
      stitched.ext
    );
  } catch (err) {
    console.error("Book queue error:", err);
    statusTitle.textContent = `⚠️ Error en cola: ${err.message}`;
    showToast(`Error en Modo Libro: ${err.message}`);
    await checkSavedBookCheckpoint();
  } finally {
    state.bookQueue.running = false;
    state.bookQueue.paused = false;
    mainBtn.disabled = false;
    mainBtnTxt.textContent = "Speak It · Generar Voz";
  }
}

// ============================================================================
// 10. REAL ZERO-SHOT VOICE CLONER MODAL LOGIC (MODO A + MODO B + MIC + ATTACH)
// ============================================================================
function switchDesignerMode(mode) {
  state.designerMode = mode;
  document.querySelectorAll(".cloner-mode-tab").forEach(t => {
    t.classList.toggle("active", t.getAttribute("data-designer-mode") === mode);
  });
  document.getElementById("clonerPaneReal").classList.toggle("hidden", mode !== "clone");
  document.getElementById("clonerPaneParametric").classList.toggle("hidden", mode !== "design");
  refreshActiveVoiceCloneBadge();
}

async function processCloneReferenceFile(fileOrBlob, displayFilename = "grabacion_voz.wav") {
  const clonerBadge = document.getElementById("clonerModeStatusBadge");
  updateCloneStatusBadge(clonerBadge, "cloning", "⏳ Analizando F0, formantes y cadencia...");

  try {
    const [norm, profile] = await Promise.all([
      normalizeAudioToCleanWav(fileOrBlob, 15),
      analyzeVoiceReferenceAudio(fileOrBlob)
    ]);

    if (state.pendingClone && state.pendingClone.refUrl) {
      URL.revokeObjectURL(state.pendingClone.refUrl);
    }

    const refUrl = URL.createObjectURL(norm.wavBlob);
    state.pendingClone = {
      wavBlob: norm.wavBlob,
      filename: displayFilename,
      durationSec: norm.durationSec,
      acousticProfile: profile,
      clonedVoiceId: null,
      refUrl
    };

    // Show preview player + acoustic readout
    const previewBox = document.getElementById("cloneReferencePreviewBox");
    previewBox.classList.remove("hidden");
    document.getElementById("cloneRefFileLabel").textContent = `✓ Referencia lista: ${displayFilename} (${norm.durationSec}s → WAV 24kHz limpio)`;
    document.getElementById("cloneRefAudioPlayer").src = refUrl;

    const readout = document.getElementById("acousticProfileReadout");
    readout.innerHTML = `
      <span class="acoustic-stat-chip">🎵 F0 Fundamental: ${profile.f0Hz} Hz</span>
      <span class="acoustic-stat-chip">👤 Detectado: ${profile.detectedGender} · ${profile.detectedAge}</span>
      <span class="acoustic-stat-chip">📊 Rango Dinámico: ${profile.dynamicRangeDb} dB</span>
      <span class="acoustic-stat-chip">✨ Brillo Formantes: ${profile.spectralBrightnessHz} Hz</span>
      <span class="acoustic-stat-chip">🎛️ Perfil DSP Auto: ${profile.recommendedDsp} (${profile.recommendedPitchHz >= 0 ? "+" : ""}${profile.recommendedPitchHz}Hz)</span>
    `;

    // Auto-populate parametric fallback controls so offline DSP matches closely
    document.getElementById("designVoiceGender").value = profile.detectedGender;
    document.getElementById("designVoiceAge").value = profile.detectedAge;
    document.getElementById("designDspProfile").value = profile.recommendedDsp;
    document.getElementById("designPitchRange").value = profile.recommendedPitchHz;
    document.getElementById("designRateRange").value = profile.recommendedRatePct;
    document.getElementById("designPitchLabel").textContent = `${profile.recommendedPitchHz >= 0 ? "+" : ""}${profile.recommendedPitchHz}Hz`;
    document.getElementById("designRateLabel").textContent = `${profile.recommendedRatePct >= 0 ? "+" : ""}${profile.recommendedRatePct}%`;

    const baseSelect = document.getElementById("designBaseVoiceSelect");
    if (baseSelect && profile.recommendedBaseModel) {
      baseSelect.value = profile.recommendedBaseModel;
    }

    if (!document.getElementById("designVoiceName").value.trim()) {
      const cleanTitle = displayFilename.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").slice(0, 28);
      document.getElementById("designVoiceName").value = cleanTitle || "Mi Voz Clonada";
    }

    refreshActiveVoiceCloneBadge();
    showToast(`✓ Perfil acústico extraído (F0: ${profile.f0Hz}Hz · ${profile.detectedGender} · ${profile.detectedAge}). ¡Pulsa "▶ Probar voz diseñada / clonada"!`);
  } catch (err) {
    console.error("Audio analysis error:", err);
    refreshActiveVoiceCloneBadge();
    showToast(`Error leyendo el audio: ${err.message}`);
  }
}

function buildDraftVoiceFromModal() {
  const isCloneMode = state.designerMode === "clone";
  const profile = isCloneMode && state.pendingClone ? state.pendingClone.acousticProfile : null;
  const name = document.getElementById("designVoiceName").value.trim() || (isCloneMode ? "Mi Voz Clonada" : "Mi Voz Diseñada");
  const subtitle = document.getElementById("designVoiceSubtitle").value.trim();
  const gender = profile ? profile.detectedGender : document.getElementById("designVoiceGender").value;
  const age = profile ? profile.detectedAge : document.getElementById("designVoiceAge").value;
  const dspProfile = profile ? profile.recommendedDsp : document.getElementById("designDspProfile").value;
  const pitchHz = profile ? profile.recommendedPitchHz : parseInt(document.getElementById("designPitchRange").value, 10) || 0;
  const ratePct = profile ? profile.recommendedRatePct : parseInt(document.getElementById("designRateRange").value, 10) || 0;
  const piperModelId = profile
    ? profile.recommendedBaseModel
    : document.getElementById("designBaseVoiceSelect").value || "es_ES-sharvard-medium";
  const piperSpeakerId = profile
    ? profile.recommendedSpeakerId
    : piperModelId === "es_ES-sharvard-medium" && gender === "Femenino"
    ? 1
    : 0;

  return {
    id: state.editingCustomVoiceId || `custom-${Date.now()}`,
    noizVoiceId: state.pendingClone?.clonedVoiceId || null,
    cloned_voice_id: state.pendingClone?.clonedVoiceId || null,
    name,
    displayNameClean: name,
    subtitle:
      subtitle ||
      (isCloneMode && profile
        ? `Clon Zero-Shot (F0 ${profile.f0Hz}Hz · ${age} · ${gender})`
        : `Voz personalizada · ${age} · ${gender}`),
    shortName: piperModelId,
    piperModelId,
    piperSpeakerId,
    language: "es",
    locale: "es-ES",
    country: isCloneMode ? "Voz Clonada" : "Personalizada",
    flag: isCloneMode ? "🧬" : "✨",
    gender,
    age,
    styles: [dspProfile === "warm_elder" || dspProfile === "warm" ? "Cálido" : "Natural"],
    category: "custom",
    avatar: DEFAULT_LOCAL_SVG_AVATAR,
    realAudioUrl: null,
    hasReferenceAudio: Boolean(isCloneMode && state.pendingClone && state.pendingClone.wavBlob),
    refText: document.getElementById("cloneRefTranscriptInput")?.value.trim() || "",
    acousticProfile: profile || null,
    pitch: `${pitchHz >= 0 ? "+" : ""}${pitchHz}Hz`,
    rate: `${ratePct >= 0 ? "+" : ""}${ratePct}%`,
    dspProfile,
    plays: "1",
    likes: 1,
    isCustom: true,
    sampleText:
      document.getElementById("designSampleText").value.trim() ||
      `Hola, soy ${name}, tu nueva voz clonada en Noiz Studio V3 Pro.`
  };
}

async function testDesignedOrClonedVoiceInModal() {
  const testText = document.getElementById("designSampleText").value.trim();
  if (!testText) {
    showToast("Escribe una frase de prueba antes de generar.");
    return;
  }

  if (state.designerMode === "clone" && !state.pendingClone) {
    showToast("Sube un archivo de audio o graba con tu micrófono en Modo A antes de probar el clon.");
    return;
  }

  const draftVoice = buildDraftVoiceFromModal();
  const btn = document.getElementById("btnTestDesignedVoice");
  const clonerBadge = document.getElementById("clonerModeStatusBadge");
  const testBox = document.getElementById("designerTestOutputBox");
  const testStatus = document.getElementById("designerTestStatusText");
  const testPlayer = document.getElementById("designerTestAudioPlayer");
  const dlLink = document.getElementById("btnDownloadDesignedTestWav");

  btn.disabled = true;
  btn.textContent = "⏳ Generando prueba de voz...";
  updateCloneStatusBadge(clonerBadge, "cloning", "⏳ Clonando timbre desde audio...");

  try {
    // If user enabled Noiz Cloud upload + has API Key + has reference audio not yet uploaded -> upload first to get real cloned voice_id!
    const wantNoizUpload = document.getElementById("chkUploadToNoizCloud")?.checked;
    if (
      state.designerMode === "clone" &&
      wantNoizUpload &&
      state.noizApiKey &&
      state.pendingClone?.wavBlob &&
      !state.pendingClone.clonedVoiceId &&
      !state.customCloneEndpoint
    ) {
      try {
        const uploaded = await cloneVoiceOnNoizApi({
          apiKey: state.noizApiKey,
          wavBlob: state.pendingClone.wavBlob,
          displayName: draftVoice.name,
          language: "es",
          denoise: true
        });
        state.pendingClone.clonedVoiceId = uploaded.clonedVoiceId;
        draftVoice.cloned_voice_id = uploaded.clonedVoiceId;
        draftVoice.noizVoiceId = uploaded.clonedVoiceId;
        showToast(`🧬 Voice ID clonado creado en Noiz.ai: ${uploaded.clonedVoiceId}`);
      } catch (uploadErr) {
        console.warn("Noiz upload skipped/fallback:", uploadErr.message);
      }
    }

    const res = await synthesizeVoiceAudio({
      text: testText,
      voice: draftVoice,
      pitchHz: parseHz(draftVoice.pitch),
      ratePct: parsePct(draftVoice.rate),
      dspProfile: draftVoice.dspProfile,
      overrideRefBlob: state.designerMode === "clone" ? state.pendingClone?.wavBlob : null,
      overrideRefText: draftVoice.refText,
      overrideClonedId: draftVoice.cloned_voice_id,
      onStatusUpdate: (mode, label) => updateCloneStatusBadge(clonerBadge, mode, label)
    });

    const url = URL.createObjectURL(res.blob);
    testBox.classList.remove("hidden");
    testStatus.textContent = `✓ ${res.engineLabel} (${(res.blob.size / 1024).toFixed(1)} KB)`;
    testPlayer.src = url;
    dlLink.href = url;
    dlLink.download = `prueba_${draftVoice.name.replace(/[^a-zA-Z0-9_-]/g, "_")}.${res.ext}`;
    testPlayer.play().catch(() => {});
    showToast(`✓ Prueba generada (${res.engineLabel}). Escúchala y pulsa Guardar en "Mi voz".`);
  } catch (err) {
    refreshActiveVoiceCloneBadge();
    showToast(`Error probando voz: ${err.message}`);
  } finally {
    btn.disabled = false;
    btn.textContent = "▶ Probar voz diseñada / clonada";
  }
}

async function saveDesignedOrClonedVoice() {
  if (state.designerMode === "clone" && !state.pendingClone && !state.editingCustomVoiceId) {
    showToast("Sube un archivo de audio o graba con tu micrófono en Modo A (o cambia a Modo B para diseño paramétrico).");
    return;
  }

  const btn = document.getElementById("btnSaveDesignedVoice");
  const clonerBadge = document.getElementById("clonerModeStatusBadge");
  btn.disabled = true;
  btn.textContent = "⏳ Guardando voz clonada...";

  try {
    const newVoice = buildDraftVoiceFromModal();

    // If Mode A + Noiz API Key + not yet cloned on Noiz Cloud -> attempt real cloud cloning
    const wantNoizUpload = document.getElementById("chkUploadToNoizCloud")?.checked;
    if (
      state.designerMode === "clone" &&
      wantNoizUpload &&
      state.noizApiKey &&
      state.pendingClone?.wavBlob &&
      !state.pendingClone.clonedVoiceId
    ) {
      updateCloneStatusBadge(clonerBadge, "cloning", "⏳ Subiendo audio a Noiz.ai Voice Clone API...");
      try {
        const uploaded = await cloneVoiceOnNoizApi({
          apiKey: state.noizApiKey,
          wavBlob: state.pendingClone.wavBlob,
          displayName: newVoice.name,
          language: "es",
          denoise: true
        });
        newVoice.cloned_voice_id = uploaded.clonedVoiceId;
        newVoice.noizVoiceId = uploaded.clonedVoiceId;
        state.pendingClone.clonedVoiceId = uploaded.clonedVoiceId;
      } catch (e) {
        console.warn("Noiz Cloud clone fallback to local vault:", e.message);
      }
    }

    // Save reference audio Blob into IndexedDB Voice Vault
    if (state.pendingClone && state.pendingClone.wavBlob) {
      await saveReferenceAudioToVault(newVoice.id, {
        blob: state.pendingClone.wavBlob,
        filename: state.pendingClone.filename,
        mimeType: "audio/wav",
        durationSec: state.pendingClone.durationSec,
        refText: newVoice.refText,
        acousticProfile: newVoice.acousticProfile
      });
      state.vaultVoiceIds.add(newVoice.id);
      newVoice.hasReferenceAudio = true;
    }

    // Upsert into state.customVoices and state.voices
    const existingCustomIdx = state.customVoices.findIndex(v => v.id === newVoice.id);
    if (existingCustomIdx >= 0) {
      state.customVoices[existingCustomIdx] = newVoice;
    } else {
      state.customVoices.unshift(newVoice);
    }

    const existingAllIdx = state.voices.findIndex(v => v.id === newVoice.id);
    if (existingAllIdx >= 0) {
      state.voices[existingAllIdx] = newVoice;
    } else {
      state.voices.unshift(newVoice);
    }

    await syncToFirestore(newVoice);
    document.getElementById("navTotalVoicesCount").textContent = state.voices.length;
    document.getElementById("voiceDesignerModal").classList.add("hidden");
    state.editingCustomVoiceId = null;

    selectActiveVoice(newVoice, false);
    renderVoiceModal();
    showToast(
      `✓ ¡Voz "${newVoice.name}" guardada en "Mi voz" (${newVoice.cloned_voice_id ? `Noiz ID: ${newVoice.cloned_voice_id}` : "IndexedDB + Firebase"})!`
    );
  } catch (err) {
    showToast(`Error guardando voz: ${err.message}`);
  } finally {
    btn.disabled = false;
    btn.textContent = '💾 Guardar en "Mi voz" (IndexedDB + Firebase)';
    refreshActiveVoiceCloneBadge();
  }
}

// Attach / Change Reference Audio (.mp3/.wav) on ANY voice (e.g. Don Rafael, Coco, or any voice in library!)
async function attachReferenceAudioToVoice(voiceId, file) {
  const voice = state.voices.find(v => v.id === voiceId);
  if (!voice || !file) return;

  const studioBadge = document.getElementById("activeCloneStatusBadge");
  updateCloneStatusBadge(studioBadge, "cloning", `⏳ Analizando referencia para ${voice.name}...`);
  showToast(`📎 Procesando audio de referencia "${file.name}" para ${voice.name}...`);

  try {
    const [norm, profile] = await Promise.all([
      normalizeAudioToCleanWav(file, 15),
      analyzeVoiceReferenceAudio(file)
    ]);

    let clonedVoiceId = voice.cloned_voice_id || null;
    if (state.noizApiKey) {
      try {
        const up = await cloneVoiceOnNoizApi({
          apiKey: state.noizApiKey,
          wavBlob: norm.wavBlob,
          displayName: voice.name,
          language: voice.language || "es",
          denoise: true
        });
        clonedVoiceId = up.clonedVoiceId;
      } catch (e) {
        console.warn("Noiz API attach upload skipped:", e.message);
      }
    }

    await saveReferenceAudioToVault(voice.id, {
      blob: norm.wavBlob,
      filename: file.name,
      mimeType: "audio/wav",
      durationSec: norm.durationSec,
      refText: voice.refText || voice.sampleText || "",
      acousticProfile: profile
    });
    state.vaultVoiceIds.add(voice.id);

    const isBiblicalMaster =
      voice.id === "fray-agustin-mayor" ||
      voice.id === "voz-biblia-don-david" ||
      voice.id === "don-rafael-mayor";

    const overridePatch = {
      hasReferenceAudio: true,
      cloned_voice_id: clonedVoiceId,
      acousticProfile: profile,
      pitch: isBiblicalMaster ? "+0Hz" : `${profile.recommendedPitchHz >= 0 ? "+" : ""}${profile.recommendedPitchHz}Hz`,
      rate: isBiblicalMaster ? "-9%" : `${profile.recommendedRatePct >= 0 ? "+" : ""}${profile.recommendedRatePct}%`,
      dspProfile:
        voice.id === "fray-agustin-mayor"
          ? "fray_agustin"
          : voice.id === "voz-biblia-don-david"
          ? "biblico_david"
          : voice.id === "don-rafael-mayor"
          ? "warm_elder"
          : profile.recommendedDsp,
      piperModelId: voice.piperModelId || profile.recommendedBaseModel,
      piperSpeakerId: typeof voice.piperSpeakerId === "number" ? voice.piperSpeakerId : profile.recommendedSpeakerId
    };

    Object.assign(voice, overridePatch);
    state.voiceOverrides[voice.id] = { ...(state.voiceOverrides[voice.id] || {}), ...overridePatch };

    await syncToFirestore(voice);
    if (state.selectedVoice && state.selectedVoice.id === voice.id) {
      selectActiveVoice(voice, false);
    }
    renderVoiceModal();
    showToast(`✓ Audio de referencia vinculado a "${voice.name}" (F0: ${profile.f0Hz}Hz · ${norm.durationSec}s). ¡Listo para clonar!`);
  } catch (err) {
    refreshActiveVoiceCloneBadge();
    showToast(`Error cargando audio de referencia: ${err.message}`);
  }
}

// ============================================================================
// 11. MULTI-SPEAKER DIALOGUE BLOCKS & 100% BROWSER STITCHING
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
          <img src="${getOfflineSafeAvatar(b.voice)}" alt="${b.voice.name}" />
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
// 12. WAVEFORM ANIMATION & CLIENT-SIDE DSP WAV RE-EXPORT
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

    let lastNode = source;
    const customEq = state.selectedVoice && state.selectedVoice.dspEq ? state.selectedVoice.dspEq : null;
    if (dspProfile === "custom_eq" && customEq) {
      const lowShelf = offlineCtx.createBiquadFilter();
      lowShelf.type = "lowshelf";
      lowShelf.frequency.value = Number(customEq.low_shelf_hz) || 180;
      lowShelf.gain.value = Number(customEq.low_shelf_db) || 2.0;
      const presence = offlineCtx.createBiquadFilter();
      presence.type = "peaking";
      presence.frequency.value = Number(customEq.presence_hz) || 2800;
      presence.Q.value = 1.0;
      presence.gain.value = Number(customEq.presence_db) || 1.5;
      const smoothHigh = offlineCtx.createBiquadFilter();
      smoothHigh.type = "lowpass";
      smoothHigh.frequency.value = Number(customEq.lowpass_hz) || 8500;
      lastNode.connect(lowShelf);
      lowShelf.connect(presence);
      presence.connect(smoothHigh);
      lastNode = smoothHigh;
    } else if (dspProfile === "fray_agustin" || dspProfile === "biblico_david") {
      const warmBody = offlineCtx.createBiquadFilter();
      warmBody.type = "peaking";
      warmBody.frequency.value = 180;
      warmBody.Q.value = 0.85;
      warmBody.gain.value = 2.0;
      const smoothHigh = offlineCtx.createBiquadFilter();
      smoothHigh.type = "lowpass";
      smoothHigh.frequency.value = 8500;
      lastNode.connect(warmBody);
      warmBody.connect(smoothHigh);
      lastNode = smoothHigh;
    } else if (dspProfile === "warm_elder") {
      const chest = offlineCtx.createBiquadFilter();
      chest.type = "lowshelf";
      chest.frequency.value = 165;
      chest.gain.value = 5.2;
      const presence = offlineCtx.createBiquadFilter();
      presence.type = "peaking";
      presence.frequency.value = 2150;
      presence.gain.value = 2.6;
      lastNode.connect(chest);
      chest.connect(presence);
      lastNode = presence;
    } else {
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
      lastNode.connect(filter);
      lastNode = filter;
    }

    lastNode.connect(offlineCtx.destination);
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
// 13. DOWNLOAD SINGLE VOICE, BATCH PACKS & OFFLINE ONNX MODELS
// ============================================================================
async function downloadSingleVoicePack(voice) {
  const vaultRec = await getReferenceAudioFromVault(voice.id);
  if (vaultRec && vaultRec.blob) {
    const safeName = (voice.displayNameClean || voice.name).replace(/[^a-zA-Z0-9_-]/g, "_");
    triggerBlobDownload(vaultRec.blob, `${safeName}_referencia.wav`);
    showToast(`✓ Audio de referencia de "${voice.name}" descargado.`);
    return;
  }

  if (voice.realAudioUrl && (voice.realAudioUrl.startsWith("./") || voice.realAudioUrl.startsWith("/"))) {
    triggerBlobDownload(voice.realAudioUrl, `${voice.displayNameClean || voice.name}_original.mp3`);
    showToast(`✓ Descargando audio original de "${voice.name}"...`);
    return;
  }

  showToast(`🧠 Generando muestra WAV de "${voice.name}" para descargar...`);
  try {
    const res = await synthesizeVoiceAudio({
      text: voice.sampleText || `Hola, soy ${voice.displayNameClean || voice.name}, una voz lista para tus proyectos.`,
      voice,
      pitchHz: parseHz(voice.pitch),
      ratePct: parsePct(voice.rate),
      dspProfile: voice.dspProfile || "natural"
    });
    const safeName = (voice.displayNameClean || voice.name).replace(/[^a-zA-Z0-9_-]/g, "_");
    triggerBlobDownload(res.blob, `${safeName}_muestra.${res.ext}`);
    showToast(`✓ Muestra de "${voice.name}" descargada en tu PC.`);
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
    }, !state.strictOfflineMode);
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
// 14. RENDER HISTORY, DESIGNER BASE VOICES & LOCAL EMOTION ENHANCER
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
      if (lower.includes("triste") || lower.includes("recuerdo") || lower.includes("años") || lower.includes("sabiduría") || lower.includes("misericordia")) {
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
// 14B. VOICE PROFILE JSON IMPORT / EXPORT (SCHEMA: dbaeztts-voice-v1)
// Supports single object OR array of multiple voices, file upload OR direct paste!
// ============================================================================
async function exportSingleVoiceAsJson(voice, overrideRefBlob = null) {
  if (!voice) {
    showToast("No hay ninguna voz seleccionada para exportar.");
    return;
  }
  try {
    showToast(`📤 Preparando perfil JSON de "${voice.name}"...`);
    let refBlob = overrideRefBlob || null;
    if (!refBlob) {
      const vaultRec = await getReferenceAudioFromVault(voice.id);
      if (vaultRec && vaultRec.blob) {
        refBlob = vaultRec.blob;
      }
    }
    const schemaObj = await serializeVoiceToSchemaV1(voice, refBlob, true);
    const jsonStr = JSON.stringify(schemaObj, null, 2);
    const blob = new Blob([jsonStr], { type: "application/json;charset=utf-8" });
    const filename = buildVoiceExportFilename(voice.displayNameClean || voice.name);
    triggerBlobDownload(blob, filename);
    showToast(`✓ Perfil exportado: ${filename} (${formatBytesLabel(blob.size)})`);
  } catch (err) {
    showToast(`Error exportando JSON: ${err.message}`);
  }
}

async function exportAllMyVoicesAsJson() {
  const myVoices = state.voices.filter(v => v.isCustom);
  if (myVoices.length === 0) {
    showToast('No hay voces personalizadas en "Mi voz" para exportar.');
    return;
  }
  try {
    showToast(`📤 Exportando ${myVoices.length} perfiles de "Mi voz"...`);
    const exportedArr = [];
    for (const v of myVoices) {
      const vaultRec = await getReferenceAudioFromVault(v.id);
      const schemaObj = await serializeVoiceToSchemaV1(v, vaultRec ? vaultRec.blob : null, true);
      exportedArr.push(schemaObj);
    }
    const jsonStr = JSON.stringify(exportedArr, null, 2);
    const blob = new Blob([jsonStr], { type: "application/json;charset=utf-8" });
    const filename = `mis_voces_dbaeztts_${exportedArr.length}.json`;
    triggerBlobDownload(blob, filename);
    showToast(`✓ ${exportedArr.length} perfiles exportados en ${filename} (${formatBytesLabel(blob.size)})`);
  } catch (err) {
    showToast(`Error exportando colección JSON: ${err.message}`);
  }
}

function previewJsonProfileTextarea() {
  const textarea = document.getElementById("jsonProfileTextarea");
  const previewBox = document.getElementById("jsonProfilePreviewBox");
  if (!textarea || !previewBox) return null;

  const raw = textarea.value.trim();
  if (!raw) {
    previewBox.classList.add("hidden");
    previewBox.innerHTML = "";
    return null;
  }

  try {
    const { entries, warnings } = parseAndValidateVoiceProfileJson(raw);
    previewBox.classList.remove("hidden", "invalid");
    const itemsHtml = entries
      .map(({ voice, refBlob }) => {
        const eqText = voice.dspEq
          ? `EQ: ${voice.dspEq.preset_name} (${voice.dspEq.low_shelf_hz}Hz ${voice.dspEq.low_shelf_db >= 0 ? "+" : ""}${voice.dspEq.low_shelf_db}dB · LP ${voice.dspEq.lowpass_hz}Hz)`
          : `DSP: ${voice.dspProfile}`;
        const refTag = refBlob
          ? `🎙️ Audio Ref Base64 (${formatBytesLabel(refBlob.size)})`
          : voice.refText
          ? "📝 Transcripción incluida"
          : "🎛️ Sin audio embebido";
        return `
          <div class="json-preview-item">
            <div>
              <strong>✓ ${voice.name}</strong>
              <span style="color:#93c5fd;"> (${voice.age} · ${voice.gender} · ${voice.locale})</span>
              <div style="font-size:0.72rem; color:#cbd5e1;">
                Speed: ${voice.rate} · Pitch: ${voice.pitch} · Pausas: ${voice.sentencePauseSec}s/${voice.paragraphPauseSec}s · ${eqText}
              </div>
            </div>
            <span style="font-size:0.72rem; color:#a7f3d0;">${refTag}</span>
          </div>
        `;
      })
      .join("");

    const warnHtml =
      warnings.length > 0
        ? `<div style="margin-top:6px; font-size:0.72rem; color:#fde68a;">⚠️ ${warnings.join(" | ")}</div>`
        : "";

    previewBox.innerHTML = `
      <div style="font-weight:700; margin-bottom:4px; color:#86efac;">
        ✅ JSON válido (${entries.length} ${entries.length === 1 ? "perfil de voz listo" : "perfiles de voz listos"} para importar)
      </div>
      ${itemsHtml}
      ${warnHtml}
    `;
    return { entries, warnings };
  } catch (err) {
    previewBox.classList.remove("hidden");
    previewBox.classList.add("invalid");
    previewBox.innerHTML = `<strong>❌ Error de validación JSON:</strong> ${err.message}`;
    return null;
  }
}

async function importVoiceProfilesFromJsonInput(rawJsonStr) {
  const { entries } = parseAndValidateVoiceProfileJson(rawJsonStr);
  const importedVoices = [];

  for (const { voice, refBlob, refAudioMime } of entries) {
    if (refBlob) {
      try {
        const norm = await normalizeAudioToCleanWav(refBlob, 15);
        await saveReferenceAudioToVault(voice.id, {
          blob: norm.wavBlob,
          filename: `${voice.id}_imported_ref.wav`,
          mimeType: "audio/wav",
          durationSec: norm.durationSec,
          refText: voice.refText || "",
          acousticProfile: voice.acousticProfile || null
        });
      } catch (_) {
        await saveReferenceAudioToVault(voice.id, {
          blob: refBlob,
          filename: `${voice.id}_imported_ref`,
          mimeType: refAudioMime || "audio/wav",
          durationSec: 0,
          refText: voice.refText || "",
          acousticProfile: null
        });
      }
      state.vaultVoiceIds.add(voice.id);
      voice.hasReferenceAudio = true;
    }

    const customIdx = state.customVoices.findIndex(v => v.id === voice.id);
    if (customIdx >= 0) state.customVoices[customIdx] = voice;
    else state.customVoices.unshift(voice);

    const allIdx = state.voices.findIndex(v => v.id === voice.id);
    if (allIdx >= 0) state.voices[allIdx] = voice;
    else state.voices.unshift(voice);

    await syncToFirestore(voice);
    importedVoices.push(voice);
  }

  document.getElementById("navTotalVoicesCount").textContent = state.voices.length;
  renderVoiceModal();

  if (importedVoices.length > 0) {
    const first = importedVoices[0];
    selectActiveVoice(first, false);
    if (first.sampleText) {
      const ttsInput = document.getElementById("ttsTextInput");
      if (ttsInput) {
        ttsInput.value = first.sampleText;
        refreshTextMetricsAndEstimates();
      }
    }
  }

  return importedVoices;
}

// ============================================================================
// 15. EVENT LISTENERS
// ============================================================================
document.addEventListener("DOMContentLoaded", () => {
  // Register Service Worker v3.7 so local web server, IIS & GitHub Pages stay fresh offline
  if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost" || location.hostname === "127.0.0.1")) {
    navigator.serviceWorker.register("./sw.js?v=3.7").catch(() => {});
  }

  setupFirebaseAuth();
  initCatalog();

  // Offline / Local Engine & Optional Firebase Sync Controls
  document.getElementById("btnRecheckLocalEngine")?.addEventListener("click", async () => {
    await refreshLocalOfflineEngineStatus(true);
    showToast(
      state.localEngineHealth.online
        ? "🟢 Motor Local Offline Conectado en http://127.0.0.1:7860"
        : "🔵 Motor Python 7860 apagado. Ejecuta iniciar_estudio_offline.bat o usa Piper local."
    );
  });

  document.getElementById("chkStrictOfflineMode")?.addEventListener("change", e => {
    state.strictOfflineMode = Boolean(e.target.checked);
    saveLocalUserData();
    refreshActiveVoiceCloneBadge();
    renderVoiceModal();
    if (state.selectedVoice) selectActiveVoice(state.selectedVoice, false);
    showToast(
      state.strictOfflineMode
        ? "🔒 Modo 100% Offline Local ACTIVADO (cero llamadas externas)."
        : "🌐 Modo Híbrido con Internet habilitado (Noiz API / Spaces / modelos remotos disponibles)."
    );
  });

  document.getElementById("chkEnableFirebaseSync")?.addEventListener("change", async e => {
    state.firebaseSyncEnabled = Boolean(e.target.checked);
    saveLocalUserData();
    const authCont = document.getElementById("authContainer");
    if (authCont) authCont.classList.toggle("hidden", !state.firebaseSyncEnabled);
    if (state.firebaseSyncEnabled) {
      const ok = await ensureFirebaseLoadedIfEnabled();
      if (ok) showToast("☁️ Sincronización Firebase habilitada. Pulsa 'Acceder con Google' si deseas sincronizar.");
    } else {
      showToast("🔒 Sincronización Firebase desactivada (almacenamiento 100% local).");
    }
  });

  document.getElementById("btnDismissFallbackNotice")?.addEventListener("click", () => {
    document.getElementById("fallbackInfoNotice")?.classList.add("hidden");
  });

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

  const btnGoToModels = document.getElementById("btnGoToModelsView");
  if (btnGoToModels) {
    btnGoToModels.addEventListener("click", () => {
      document.querySelectorAll(".sidebar-nav-item").forEach(b => b.classList.remove("active"));
      document.querySelector('.sidebar-nav-item[data-view="downloads"]')?.classList.add("active");
      document.querySelectorAll(".view-section").forEach(s => s.classList.remove("active"));
      document.getElementById("view-downloads").classList.add("active");
    });
  }

  const btnPrefetchAll = document.getElementById("btnPrefetchTopSpanishModels");
  if (btnPrefetchAll) {
    btnPrefetchAll.addEventListener("click", async () => {
      showToast("⚡ Precargando modelos principales de Español (Sharvard, Claude, DaveFX)...");
      for (const mId of ["es_ES-sharvard-medium", "es_MX-claude-high", "es_ES-davefx-medium"]) {
        if (!state.cachedModelIds.has(mId)) {
          await startBrowserModelPrefetch(mId);
        }
      }
      showToast("✓ ¡Modelos principales de Español guardados offline en tu navegador!");
    });
  }

  // Right Inspector Tabs
  document.querySelectorAll(".inspector-tab").forEach(tab => {
    tab.addEventListener("click", () => {
      document.querySelectorAll(".inspector-tab").forEach(t => t.classList.remove("active"));
      tab.classList.add("active");
      const target = tab.getAttribute("data-inspector-tab");
      document.querySelectorAll(".inspector-tab-content").forEach(c => c.classList.remove("active"));
      document.getElementById(`inspector-${target}`).classList.add("active");
    });
  });

  // Engine Mode change updates live clone badge & Book Mode chunk count
  document.getElementById("engineModeSelect")?.addEventListener("change", () => {
    refreshActiveVoiceCloneBadge();
    refreshTextMetricsAndEstimates();
  });

  // Save Optional Free HuggingFace Token (for extended ZeroGPU cloning quota on full books)
  document.getElementById("btnSaveHfToken")?.addEventListener("click", () => {
    state.hfToken = document.getElementById("hfTokenInput").value.trim();
    saveLocalUserData();
    updateHfTokenUI();
    showToast(
      state.hfToken
        ? "✓ Token de HuggingFace guardado localmente (cuota Zero-Shot ampliada para libros largos)."
        : "Token de HuggingFace eliminado (usando cuota gratuita anónima)."
    );
  });

  // Save Custom Zero-Shot Endpoint URL in Settings
  document.getElementById("btnSaveCustomEndpoint").addEventListener("click", async () => {
    state.customCloneEndpoint = document.getElementById("customCloneEndpointInput").value.trim();
    updateCustomEndpointUI();
    await syncToFirestore();
    showToast(
      state.customCloneEndpoint
        ? `✓ Motor Zero-Shot configurado: ${state.customCloneEndpoint}`
        : "URL de motor propio limpiada (usando Modo Offline DSP / Noiz API)."
    );
  });

  // Global Attach Reference Audio Input ("📎 Cargar/Cambiar audio de referencia")
  const attachInput = document.getElementById("attachRefAudioInput");
  document.getElementById("btnAttachRefActiveVoice").addEventListener("click", () => {
    if (!state.selectedVoice) return;
    state.attachTargetVoiceId = state.selectedVoice.id;
    attachInput.value = "";
    attachInput.click();
  });

  attachInput.addEventListener("change", async e => {
    const file = e.target.files && e.target.files[0];
    if (file && state.attachTargetVoiceId) {
      await attachReferenceAudioToVoice(state.attachTargetVoiceId, file);
    }
    state.attachTargetVoiceId = null;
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
      showToast(`Modelo activo: ${card.querySelector("strong").textContent}`);
    });
  });

  // Export Quality & Weight Selector (MP3 64kbps / MP3 128kbps / WAV PCM)
  const exportQualitySel = document.getElementById("exportQualitySelect");
  if (exportQualitySel) {
    exportQualitySel.addEventListener("change", () => {
      state.exportPreset = exportQualitySel.value;
      state.outputFormat = (EXPORT_PRESETS[state.exportPreset] || EXPORT_PRESETS["mp3-64"]).ext;
      saveLocalUserData();
      refreshTextMetricsAndEstimates();
      const preset = EXPORT_PRESETS[state.exportPreset];
      if (preset) showToast(`Calidad de exportación: ${preset.label} (${preset.detail})`);
    });
  }

  // Book Mode / Long Text Panel Controls
  ["btnToggleBookModeSidebar", "btnToggleBookModeTop"].forEach(id => {
    const el = document.getElementById(id);
    if (el) {
      el.addEventListener("click", () => {
        // Ensure studio view is active
        document.querySelectorAll(".view-section").forEach(s => s.classList.remove("active"));
        document.getElementById("view-studio").classList.add("active");
        setBookModeVisible(!state.bookModeActive);
      });
    }
  });

  document.getElementById("btnCloseBookModePanel")?.addEventListener("click", () => {
    setBookModeVisible(false);
  });

  // Upload .txt / .md book file into editor
  const bookTxtInput = document.getElementById("bookTxtFileInput");
  document.getElementById("btnUploadBookTxt")?.addEventListener("click", () => {
    bookTxtInput.value = "";
    bookTxtInput.click();
  });
  bookTxtInput?.addEventListener("change", async e => {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    const textarea = document.getElementById("ttsTextInput");
    textarea.value = text;
    setBookModeVisible(true);
    refreshTextMetricsAndEstimates();
    const chunks = smartChunkBookText(text, getSmartChunkOptionsForVoice(state.selectedVoice));
    showToast(`📖 Libro "${file.name}" cargado (${text.length.toLocaleString("es-ES")} caracteres · ${chunks.length} bloques inteligentes).`);
  });

  // Load Proverbios 1-3 Sample
  document.getElementById("btnLoadProverbiosSample")?.addEventListener("click", () => {
    const textarea = document.getElementById("ttsTextInput");
    textarea.value = PROVERBIOS_SAMPLE_TEXT;
    const fray = state.voices.find(v => v.id === "fray-agustin-mayor") || state.voices.find(v => v.id === "voz-biblia-don-david");
    if (fray) selectActiveVoice(fray, false);
    setBookModeVisible(true);
    refreshTextMetricsAndEstimates();
    showToast("📜 Cargada muestra de Proverbios (Cap. 1–3) con Fray Agustín · Voz Serena y Templada.");
  });

  // Recommended Biblical Voices inside Book Mode
  document.getElementById("btnSelectFrayAgustinForBook")?.addEventListener("click", () => {
    const fray = state.voices.find(v => v.id === "fray-agustin-mayor");
    if (fray) {
      selectActiveVoice(fray, false);
      showToast('🕊️ Activada "Fray Agustín · Voz Serena y Templada" (0.91x · 0Hz limpio · Pausas 0.45s/0.85s).');
    }
  });

  document.getElementById("btnSelectDonDavidForBook")?.addEventListener("click", () => {
    const donDavid = state.voices.find(v => v.id === "voz-biblia-don-david");
    if (donDavid) {
      selectActiveVoice(donDavid, false);
      showToast('📖 Activada "Voz para Biblia Don David" (0.91x · 0Hz limpio · Pausas 0.45s/0.85s).');
    }
  });

  // Book Queue Pause / Resume / Cancel
  document.getElementById("btnPauseBookQueue")?.addEventListener("click", () => {
    state.bookQueue.paused = true;
    document.getElementById("btnPauseBookQueue").classList.add("hidden");
    document.getElementById("btnResumeBookQueue").classList.remove("hidden");
    showToast("⏸ Cola de libro pausada. Tu progreso queda guardado en IndexedDB.");
  });

  document.getElementById("btnResumeBookQueue")?.addEventListener("click", () => {
    state.bookQueue.paused = false;
    document.getElementById("btnResumeBookQueue").classList.add("hidden");
    document.getElementById("btnPauseBookQueue").classList.remove("hidden");
    showToast("▶ Reanudando síntesis del libro...");
  });

  document.getElementById("btnCancelBookQueue")?.addEventListener("click", () => {
    state.bookQueue.cancelled = true;
    state.bookQueue.paused = false;
  });

  // Resume Saved Book Checkpoint after page reload
  document.getElementById("btnResumeSavedBook")?.addEventListener("click", async () => {
    const meta = await loadBookMeta();
    if (!meta || !meta.chunksMeta) return;
    document.getElementById("bookResumeBanner").classList.add("hidden");
    const voice = state.voices.find(v => v.id === meta.voiceId) || state.selectedVoice || state.voices[0];
    if (voice) selectActiveVoice(voice, false);
    document.getElementById("ttsTextInput").value = meta.fullText || "";
    refreshTextMetricsAndEstimates();
    await runBookSynthesisQueue({
      fullText: meta.fullText,
      chunks: meta.chunksMeta,
      voice,
      pitchHz: meta.pitchHz || parseHz(voice.pitch),
      ratePct: meta.ratePct || parsePct(voice.rate),
      dspProfile: meta.dspProfile || voice.dspProfile || "biblico_david",
      emoIntensity: meta.emoIntensity || 0.55,
      startIndex: meta.completedCount || 0
    });
  });

  document.getElementById("btnDiscardSavedBook")?.addEventListener("click", async () => {
    await clearBookCheckpoint();
    await checkSavedBookCheckpoint();
    showToast("🗑️ Progreso de libro anterior descartado.");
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

  // Auto-Emotion Enhance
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

  // Quick Age & Gender Selector Bar (Don Rafael is #1 for Mayor + Masculino!)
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

  // Professional Script Templates (Includes Voz para Biblia Don David, Coco, Don Rafael!)
  document.querySelectorAll(".template-chip").forEach(chip => {
    chip.addEventListener("click", () => {
      const type = chip.getAttribute("data-template");
      const input = document.getElementById("ttsTextInput");

      if (type === "fray-agustin") {
        const v = state.voices.find(x => x.id === "fray-agustin-mayor") || state.voices[0];
        if (v) selectActiveVoice(v, false);
        input.value = "Proverbios, capítulo 1.\nLos proverbios de Salomón, hijo de David, rey de Israel: para aprender sabiduría y doctrina, para conocer razones prudentes, para recibir el consejo de prudencia, justicia, juicio y equidad.\nEl principio de la sabiduría es el temor del Señor; los insensatos desprecian la sabiduría y la enseñanza.";
      } else if (type === "don-david") {
        const v = state.voices.find(x => x.id === "voz-biblia-don-david") || state.voices[0];
        if (v) selectActiveVoice(v, false);
        input.value = "Proverbios, capítulo 1.\nLos proverbios de Salomón, hijo de David, rey de Israel: para aprender sabiduría y doctrina, para conocer razones prudentes, para recibir el consejo de prudencia, justicia, juicio y equidad.\nEl principio de la sabiduría es el temor del Señor; los insensatos desprecian la sabiduría y la enseñanza.";
      } else if (type === "coco") {
        const v = state.voices.find(x => x.noizVoiceId === "c0750aac") || state.voices[0];
        if (v) selectActiveVoice(v, false);
        input.value = "María madre de gracias, madre de piedad y misericordia, en la vida y en la muerte ampáranos gran señora. Amén. Oh Jesús mío, perdona nuestras culpas y pecados, líbranos del fuego del infierno, lleva al cielo a todas las almas.";
      } else if (type === "don-rafael") {
        const v = state.voices.find(x => x.id === "don-rafael-mayor") || state.voices.find(x => x.age === "Mayor" && x.gender === "Masculino");
        if (v) selectActiveVoice(v, false);
        input.value = "Siéntate un momento, hijo mío. Con el paso de los años uno aprende que la verdadera sabiduría no está en correr más rápido, sino en escuchar con el corazón y hablar con serenidad.";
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
      } else if (type === "horror") {
        const v = state.voices.find(x => x.noizVoiceId === "9ecc8449") || state.voices.find(x => x.name.includes("Terror"));
        if (v) selectActiveVoice(v, false);
        input.value = "[Whisper] No mires detrás de la puerta a medianoche... [Pause 1.0s] porque lo que habita en la oscuridad ya conoce tu nombre. [Sigh]";
      } else if (type === "dialogue") {
        const isabela = state.voices.find(x => x.noizVoiceId === "b0a1531a") || state.voices[0];
        const kid = state.voices.find(x => x.age === "Niño" && x.gender === "Femenino") || state.voices[10];
        const donRafael = state.voices.find(x => x.id === "don-rafael-mayor") || state.voices.find(x => x.age === "Mayor" && x.gender === "Masculino");
        if (isabela) selectActiveVoice(isabela, false);
        input.value = "Esta tarde, en la vieja biblioteca del pueblo, la pequeña Sofía encontró un libro cubierto de polvo dorado.";
        state.dialogueBlocks = [
          { id: "d1", voice: kid, text: "[Giggle] ¡Abuelo Rafael, mira este libro! ¡Las páginas brillan cuando las toco!" },
          { id: "d2", voice: donRafael, text: "[Chuckles] Con cuidado, pequeña. Ese libro guarda las historias más hermosas de nuestra familia." }
        ];
        renderDialogueBlocks();
        showToast("🎬 Modo Diálogo Multi-Voz cargado (Narradora + Niña + Don Rafael).");
      }

      refreshTextMetricsAndEstimates();
    });
  });

  // Use voice's original prompt
  document.getElementById("btnUseVoicePrompt").addEventListener("click", () => {
    if (state.selectedVoice && state.selectedVoice.sampleText) {
      const input = document.getElementById("ttsTextInput");
      input.value = state.selectedVoice.sampleText;
      refreshTextMetricsAndEstimates();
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

  // Textarea counter & clear (No character limit + live size estimation + auto Book Mode > 4500 chars)
  const ttsInput = document.getElementById("ttsTextInput");
  ttsInput.addEventListener("input", () => {
    refreshTextMetricsAndEstimates();
  });
  document.getElementById("btnClearText").addEventListener("click", () => {
    ttsInput.value = "";
    state.dialogueBlocks = [];
    renderDialogueBlocks();
    refreshTextMetricsAndEstimates();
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
    refreshTextMetricsAndEstimates();
  });

  // Synthesize Main Button
  document.getElementById("btnSynthesizeMain").addEventListener("click", synthesizeMainText);

  document.getElementById("btnPlayPauseResult").addEventListener("click", () => {
    const audioEl = document.getElementById("mainAudioElement");
    if (audioEl.paused) audioEl.play();
    else audioEl.pause();
  });

  document.getElementById("btnDownloadWavDsp").addEventListener("click", exportDspWavFile);

  // History list clicks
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
        showToast("Este audio fue generado en una sesión anterior sin caché. Pulsa 'Speak It' para regenerarlo.");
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

  ["btnSearchLiveNoiz", "btnLoadMoreLiveNoiz", "btnSeeAllVoices"].forEach(id => {
    const el = document.getElementById(id);
    if (el) {
      el.addEventListener("click", () => {
        state.filters.language = "all";
        document.getElementById("filterLanguage").value = "all";
        renderVoiceModal();
        showToast(`Mostrando todas las ${getFilteredVoices().length} voces disponibles en el catálogo.`);
      });
    }
  });

  // Modal Filters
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

  // Delegated clicks inside Voice Selector Modal (Preview, Usar, Fav, Attach Ref, Re-clone, Download, Delete)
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
    } else if (action === "export-json") {
      e.stopPropagation();
      await exportSingleVoiceAsJson(voice);
    } else if (action === "attach-ref") {
      e.stopPropagation();
      state.attachTargetVoiceId = voice.id;
      attachInput.value = "";
      attachInput.click();
    } else if (action === "reclone") {
      e.stopPropagation();
      voiceModal.classList.add("hidden");
      openVoiceClonerModal(voice.hasReferenceAudio ? "clone" : "design", voice);
    } else if (action === "download-voice") {
      e.stopPropagation();
      downloadSingleVoicePack(voice);
    } else if (action === "delete-custom") {
      e.stopPropagation();
      state.customVoices = state.customVoices.filter(v => v.id !== voiceId);
      state.voices = state.voices.filter(v => v.id !== voiceId);
      state.favorites.delete(voiceId);
      state.vaultVoiceIds.delete(voiceId);
      await deleteReferenceAudioFromVault(voiceId);
      await deleteVoiceFromFirestore(voiceId);
      await syncToFirestore();
      document.getElementById("navTotalVoicesCount").textContent = state.voices.length;
      renderVoiceModal();
      showToast(`🗑️ Voz "${voice.name}" eliminada de Mi voz.`);
    }
  });

  // Download Center Batch Packs & ONNX Models
  document.querySelectorAll("[data-pack-age]").forEach(btn => {
    btn.addEventListener("click", () => downloadBatchVoicesByAge(btn.getAttribute("data-pack-age")));
  });

  document.getElementById("onnxModelsGrid").addEventListener("click", e => {
    const dlBtn = e.target.closest("[data-model-dl]");
    if (dlBtn) startBrowserModelPrefetch(dlBtn.getAttribute("data-model-dl"));
  });

  // Import Script Modal
  const importModal = document.getElementById("importScriptModal");
  ["btnOpenImportScript", "btnOpenImportScriptSidebar"].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.addEventListener("click", () => importModal.classList.remove("hidden"));
  });
  document.getElementById("btnCloseImportModal").addEventListener("click", () => importModal.classList.add("hidden"));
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
        } else if (speakerHint.includes("abuel") || speakerHint.includes("mayor") || speakerHint.includes("rafael")) {
          matchedVoice = state.voices.find(v => v.id === "don-rafael-mayor") || state.voices.find(v => v.age === "Mayor");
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

  // API Key Modal
  const apiKeyModal = document.getElementById("apiKeyModal");
  document.getElementById("btnOpenApiKeyModal").addEventListener("click", () => {
    document.getElementById("noizApiKeyInput").value = state.noizApiKey || "";
    apiKeyModal.classList.remove("hidden");
  });
  document.getElementById("btnCloseApiKeyModal").addEventListener("click", () => apiKeyModal.classList.add("hidden"));
  document.getElementById("btnSaveApiKey").addEventListener("click", () => {
    state.noizApiKey = document.getElementById("noizApiKeyInput").value.trim();
    saveLocalUserData();
    updateApiKeyBadge();
    refreshActiveVoiceCloneBadge();
    apiKeyModal.classList.add("hidden");
    showToast(state.noizApiKey ? "✓ API Key de Noiz.ai guardada (Clonación v3 habilitada)." : "API Key eliminada.");
  });

  // =========================================================================
  // UPGRADED VOICE CLONER & DESIGNER MODAL EVENTS (MODO A + MODO B)
  // =========================================================================
  const designerModal = document.getElementById("voiceDesignerModal");

  async function openVoiceClonerModal(initialMode = "clone", voiceToEdit = null) {
    state.editingCustomVoiceId = voiceToEdit ? voiceToEdit.id : null;
    document.getElementById("designerTestOutputBox").classList.add("hidden");
    switchDesignerMode(initialMode);

    if (voiceToEdit) {
      document.getElementById("designVoiceName").value = voiceToEdit.name || "";
      document.getElementById("designVoiceSubtitle").value = voiceToEdit.subtitle || "";
      document.getElementById("cloneRefTranscriptInput").value = voiceToEdit.refText || "";
      document.getElementById("designSampleText").value = voiceToEdit.sampleText || "";
      document.getElementById("designVoiceGender").value = voiceToEdit.gender || "Femenino";
      document.getElementById("designVoiceAge").value = voiceToEdit.age || "Adulto";
      document.getElementById("designDspProfile").value = voiceToEdit.dspProfile || "natural";
      const hz = parseHz(voiceToEdit.pitch);
      const pct = parsePct(voiceToEdit.rate);
      document.getElementById("designPitchRange").value = hz;
      document.getElementById("designRateRange").value = pct;
      document.getElementById("designPitchLabel").textContent = `${hz >= 0 ? "+" : ""}${hz}Hz`;
      document.getElementById("designRateLabel").textContent = `${pct >= 0 ? "+" : ""}${pct}%`;

      const vaultRec = await getReferenceAudioFromVault(voiceToEdit.id);
      if (vaultRec && vaultRec.blob) {
        const refUrl = URL.createObjectURL(vaultRec.blob);
        state.pendingClone = {
          wavBlob: vaultRec.blob,
          filename: vaultRec.filename,
          durationSec: vaultRec.durationSec,
          acousticProfile: vaultRec.acousticProfile || voiceToEdit.acousticProfile,
          clonedVoiceId: voiceToEdit.cloned_voice_id || null,
          refUrl
        };
        document.getElementById("cloneReferencePreviewBox").classList.remove("hidden");
        document.getElementById("cloneRefFileLabel").textContent = `✓ Referencia guardada: ${vaultRec.filename} (${vaultRec.durationSec}s)`;
        document.getElementById("cloneRefAudioPlayer").src = refUrl;
      }
    } else {
      document.getElementById("designVoiceName").value = "";
      document.getElementById("designVoiceSubtitle").value = "";
      document.getElementById("cloneRefTranscriptInput").value = "";
      state.pendingClone = null;
      document.getElementById("cloneReferencePreviewBox").classList.add("hidden");
    }

    designerModal.classList.remove("hidden");
  }

  document.getElementById("btnOpenVoiceDesigner").addEventListener("click", () => openVoiceClonerModal("clone"));
  document.getElementById("btnOpenDesignerTop").addEventListener("click", () => openVoiceClonerModal("clone"));
  document.getElementById("btnShortcutClone").addEventListener("click", () => openVoiceClonerModal("clone"));
  document.getElementById("btnShortcutDesign").addEventListener("click", () => openVoiceClonerModal("design"));

  document.getElementById("btnCloseDesignerModal").addEventListener("click", async () => {
    if (state.liveRecorder && state.liveRecorder.isRecording) {
      await state.liveRecorder.stop();
    }
    designerModal.classList.add("hidden");
  });

  // Mode A / Mode B tabs
  document.querySelectorAll(".cloner-mode-tab").forEach(tab => {
    tab.addEventListener("click", () => switchDesignerMode(tab.getAttribute("data-designer-mode")));
  });

  // Drag & Drop + File Picker for Mode A
  const dropZone = document.getElementById("cloneDropZone");
  const cloneFileInput = document.getElementById("cloneAudioFileInput");
  document.getElementById("btnPickCloneFile").addEventListener("click", e => {
    e.stopPropagation();
    cloneFileInput.value = "";
    cloneFileInput.click();
  });
  dropZone.addEventListener("click", () => {
    cloneFileInput.value = "";
    cloneFileInput.click();
  });
  dropZone.addEventListener("dragover", e => {
    e.preventDefault();
    dropZone.classList.add("dragover");
  });
  dropZone.addEventListener("dragleave", () => dropZone.classList.remove("dragover"));
  dropZone.addEventListener("drop", async e => {
    e.preventDefault();
    dropZone.classList.remove("dragover");
    const file = e.dataTransfer?.files?.[0];
    if (file) await processCloneReferenceFile(file, file.name);
  });
  cloneFileInput.addEventListener("change", async e => {
    const file = e.target.files?.[0];
    if (file) await processCloneReferenceFile(file, file.name);
  });

  document.getElementById("btnClearCloneAudio").addEventListener("click", () => {
    state.pendingClone = null;
    document.getElementById("cloneReferencePreviewBox").classList.add("hidden");
    document.getElementById("cloneRefAudioPlayer").src = "";
    document.getElementById("acousticProfileReadout").innerHTML = "";
  });

  // Live Microphone Recorder in Mode A
  const btnStartMic = document.getElementById("btnStartMicRecord");
  const btnStopMic = document.getElementById("btnStopMicRecord");
  const micHint = document.getElementById("micStatusHint");

  btnStartMic.addEventListener("click", async () => {
    try {
      state.liveRecorder = new LiveVoiceRecorder(
        document.getElementById("micWaveformCanvas"),
        document.getElementById("micRecordTimer")
      );
      await state.liveRecorder.start();
      btnStartMic.classList.add("hidden");
      btnStopMic.classList.remove("hidden");
      micHint.textContent = "Grabando voz real... habla claro durante 5 a 20 segundos.";
    } catch (err) {
      showToast(`Error de micrófono: ${err.message}`);
    }
  });

  btnStopMic.addEventListener("click", async () => {
    if (!state.liveRecorder) return;
    const rawBlob = await state.liveRecorder.stop();
    btnStopMic.classList.add("hidden");
    btnStartMic.classList.remove("hidden");
    micHint.textContent = "Grabación lista y analizada ✓";
    if (rawBlob) {
      await processCloneReferenceFile(rawBlob, `grabacion_mic_${Date.now()}.webm`);
    }
  });

  // Mode B Parametric Controls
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
      pSlider.value = -10;
      rSlider.value = -9;
      dspSel.value = "warm_elder";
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

  // Working "▶ Probar voz diseñada / clonada", "💾 Guardar en Mi voz", and JSON Import/Export System
  document.getElementById("btnTestDesignedVoice").addEventListener("click", testDesignedOrClonedVoiceInModal);
  document.getElementById("btnSaveDesignedVoice").addEventListener("click", saveDesignedOrClonedVoice);

  const jsonProfileModal = document.getElementById("voiceProfileJsonModal");
  const jsonTextarea = document.getElementById("jsonProfileTextarea");
  const jsonFileInput = document.getElementById("jsonProfileFileInput");
  const jsonDropZone = document.getElementById("jsonProfileDropZone");

  function openJsonProfileModal() {
    if (!jsonProfileModal) return;
    jsonProfileModal.classList.remove("hidden");
    previewJsonProfileTextarea();
  }

  ["btnOpenJsonImportFromLibrary", "btnOpenJsonImportMyVoices", "btnImportVoiceProfile"].forEach(id => {
    document.getElementById(id)?.addEventListener("click", () => {
      openJsonProfileModal();
    });
  });

  document.getElementById("btnCloseJsonProfileModal")?.addEventListener("click", () => {
    jsonProfileModal?.classList.add("hidden");
  });

  document.getElementById("btnExportAllMyVoicesJson")?.addEventListener("click", () => {
    exportAllMyVoicesAsJson();
  });

  document.getElementById("btnExportVoiceProfile")?.addEventListener("click", async () => {
    const draft = buildDraftVoiceFromModal();
    await exportSingleVoiceAsJson(draft, state.pendingClone ? state.pendingClone.wavBlob : null);
  });

  document.getElementById("btnExportActiveVoiceJsonFromModal")?.addEventListener("click", async () => {
    await exportSingleVoiceAsJson(state.selectedVoice || state.voices[0]);
  });

  // Load .json file via Drag & Drop or Picker into the JSON Modal
  async function loadJsonFileIntoModal(file) {
    if (!file) return;
    try {
      const content = await file.text();
      jsonTextarea.value = content;
      document.getElementById("jsonDropZoneTitle").textContent = `✓ Archivo cargado: ${file.name} (${formatBytesLabel(file.size)})`;
      previewJsonProfileTextarea();
    } catch (err) {
      showToast(`Error leyendo archivo JSON: ${err.message}`);
    }
  }

  document.getElementById("btnPickJsonProfileFile")?.addEventListener("click", e => {
    e.stopPropagation();
    jsonFileInput.value = "";
    jsonFileInput.click();
  });
  jsonDropZone?.addEventListener("click", () => {
    jsonFileInput.value = "";
    jsonFileInput.click();
  });
  jsonDropZone?.addEventListener("dragover", e => {
    e.preventDefault();
    jsonDropZone.classList.add("dragover");
  });
  jsonDropZone?.addEventListener("dragleave", () => jsonDropZone.classList.remove("dragover"));
  jsonDropZone?.addEventListener("drop", async e => {
    e.preventDefault();
    jsonDropZone.classList.remove("dragover");
    const file = e.dataTransfer?.files?.[0];
    if (file) await loadJsonFileIntoModal(file);
  });
  jsonFileInput?.addEventListener("change", async e => {
    const file = e.target.files?.[0];
    if (file) await loadJsonFileIntoModal(file);
  });

  jsonTextarea?.addEventListener("input", () => {
    previewJsonProfileTextarea();
  });

  document.getElementById("btnLoadSampleVoiceJson")?.addEventListener("click", () => {
    jsonTextarea.value = JSON.stringify(SAMPLE_VOICE_PROFILE_V1, null, 2);
    previewJsonProfileTextarea();
    showToast("📋 Plantilla estándar dbaeztts-voice-v1 cargada. Puedes editarla o pulsar Validar e Importar.");
  });

  document.getElementById("btnClearJsonProfileText")?.addEventListener("click", () => {
    jsonTextarea.value = "";
    document.getElementById("jsonDropZoneTitle").innerHTML = 'Arrastra un archivo <code>.json</code> aquí o haz clic para seleccionarlo';
    previewJsonProfileTextarea();
  });

  document.getElementById("btnConfirmImportJsonProfile")?.addEventListener("click", async () => {
    const btn = document.getElementById("btnConfirmImportJsonProfile");
    const raw = jsonTextarea.value.trim();
    if (!raw) {
      showToast("Pega un código JSON o selecciona un archivo .json antes de importar.");
      return;
    }

    btn.disabled = true;
    btn.textContent = "⏳ Validando e importando perfiles...";
    try {
      const imported = await importVoiceProfilesFromJsonInput(raw);
      jsonProfileModal.classList.add("hidden");
      document.getElementById("voiceDesignerModal")?.classList.add("hidden");
      // Switch library modal to "Mi voz" if open so user immediately sees their imported voices
      if (!voiceModal.classList.contains("hidden")) {
        document.querySelectorAll(".noiz-tab").forEach(t => {
          t.classList.toggle("active", t.getAttribute("data-modal-tab") === "my-voices");
        });
        state.activeModalTab = "my-voices";
        renderVoiceModal();
      }
      const names = imported.map(v => v.name).slice(0, 3).join(", ");
      showToast(
        `✅ ${imported.length === 1 ? "Perfil importado" : `${imported.length} perfiles importados`} en "Mi voz": ${names}`
      );
    } catch (err) {
      previewJsonProfileTextarea();
      showToast(`❌ Error importando JSON: ${err.message}`);
    } finally {
      btn.disabled = false;
      btn.textContent = '✅ Validar e Importar a "Mi voz" (IndexedDB + Firebase)';
    }
  });
});
