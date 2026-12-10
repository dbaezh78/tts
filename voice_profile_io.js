// ============================================================================
// VOICE PROFILE IMPORT / EXPORT MODULE — SCHEMA: dbaeztts-voice-v1 (v3.6)
// Supports single voice JSON object OR array of multiple voices!
// Validates & maps engine_config, dsp_eq, cloning_reference (Base64), tags, etc.
// ============================================================================

import { blobToBase64, base64ToBlob } from "./voice_cloning_engine.js?v=3.8";

export const VOICE_PROFILE_SCHEMA_VERSION = "dbaeztts-voice-v1";

export const SAMPLE_VOICE_PROFILE_V1 = {
  schema_version: "dbaeztts-voice-v1",
  id: "custom_fray_agustin_01",
  name: "Fray Agustín · Voz Serena y Templada",
  category: "Mayor / Anciano",
  gender: "Masculino",
  accent: "es-ES",
  description: "Voz masculina madura y serena con temple, dicción pausada y resonancia cálida.",
  tags: ["Calmado", "Sereno", "Con temple", "Narrativo", "Bíblico"],
  engine_config: {
    preferred_engine: "auto",
    base_neural_voice: "es-ES-AlvaroNeural",
    piper_model_id: "es_ES-davefx-medium",
    noiz_voice_id: "",
    speed: 0.91,
    pitch_hz: 0,
    emotion: "Serena",
    emotion_intensity: 0.55,
    pause_period_sec: 0.45,
    pause_paragraph_sec: 0.85
  },
  dsp_eq: {
    preset_name: "Cabina Cálida Estudio",
    low_shelf_hz: 180,
    low_shelf_db: 2.5,
    presence_hz: 2800,
    presence_db: 1.5,
    lowpass_hz: 8500
  },
  cloning_reference: {
    ref_text: "",
    ref_audio_base64: "",
    ref_audio_mime: "audio/wav"
  },
  sample_text: "La sabiduría clama en las calles, alza su voz en las plazas; escucha con calma y hallarás paz para tu alma."
};

// Map flexible category strings ("Mayor / Anciano", "Niño / Infantil", etc.) to studio age groups
function normalizeAgeCategory(rawCategory = "") {
  const c = String(rawCategory || "").toLowerCase();
  if (c.includes("niñ") || c.includes("infantil") || c.includes("kid") || c.includes("child")) return "Niño";
  if (c.includes("adolesc") || c.includes("teen")) return "Adolescente";
  if (c.includes("joven") || c.includes("young")) return "Joven";
  if (c.includes("mayor") || c.includes("ancian") || c.includes("abuel") || c.includes("senior") || c.includes("elder")) return "Mayor";
  return "Adulto";
}

function normalizeGender(rawGender = "") {
  const g = String(rawGender || "").toLowerCase();
  if (g.startsWith("f") || g.includes("mujer") || g.includes("niña") || g.includes("female")) return "Femenino";
  return "Masculino";
}

function normalizeLanguageFromAccent(accent = "es-ES") {
  const a = String(accent || "es-ES").toLowerCase();
  if (a.startsWith("en")) return "en";
  if (a.startsWith("pt")) return "pt";
  if (a.startsWith("fr")) return "fr";
  if (a.startsWith("ja")) return "ja";
  if (a.startsWith("ko")) return "ko";
  if (a.includes("multi")) return "multi";
  return "es";
}

function clampNum(val, min, max, fallback) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function parseHzSafe(val) {
  if (typeof val === "number" && Number.isFinite(val)) return Math.round(val);
  const m = String(val || "0").match(/([+-]?\d+)/);
  return m ? parseInt(m[1], 10) : 0;
}

function parsePctSafe(val) {
  if (typeof val === "number" && Number.isFinite(val)) return Math.round(val);
  const m = String(val || "0").match(/([+-]?\d+)/);
  return m ? parseInt(m[1], 10) : 0;
}

export function buildVoiceExportFilename(voiceName) {
  const slug = String(voiceName || "personalizada")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 40) || "personalizada";
  return `voz_${slug}.json`;
}

// ============================================================================
// VALIDATE & NORMALIZE IMPORTED JSON (SINGLE OBJECT OR ARRAY OF VOICES)
// ============================================================================
export function parseAndValidateVoiceProfileJson(rawInput) {
  let parsed;
  if (typeof rawInput === "string") {
    const trimmed = rawInput.trim();
    if (!trimmed) {
      throw new Error("El JSON está vacío. Pega un perfil válido o sube un archivo .json.");
    }
    try {
      parsed = JSON.parse(trimmed);
    } catch (syntaxErr) {
      throw new Error(`JSON inválido (error de sintaxis): ${syntaxErr.message}`);
    }
  } else if (rawInput && typeof rawInput === "object") {
    parsed = rawInput;
  } else {
    throw new Error("Formato de entrada no reconocido.");
  }

  // Support:
  // 1) Array of voice objects: [ { schema_version: "dbaeztts-voice-v1", ... }, ... ]
  // 2) Wrapper object with `voices: [...]`
  // 3) Legacy wrapper `{ format: "noiz-studio-voice-profile-...", voice: {...}, refAudioBase64 }`
  // 4) Single `dbaeztts-voice-v1` object
  let rawItems = [];
  if (Array.isArray(parsed)) {
    rawItems = parsed;
  } else if (Array.isArray(parsed.voices)) {
    rawItems = parsed.voices;
  } else if (parsed.voice && typeof parsed.voice === "object") {
    rawItems = [{ ...parsed.voice, _legacyRefAudioBase64: parsed.refAudioBase64 || "" }];
  } else if (parsed && typeof parsed === "object") {
    rawItems = [parsed];
  }

  if (rawItems.length === 0) {
    throw new Error("El JSON no contiene ningún perfil de voz para importar.");
  }

  const normalizedEntries = [];
  const warnings = [];

  rawItems.forEach((item, idx) => {
    if (!item || typeof item !== "object") {
      throw new Error(`El elemento #${idx + 1} del array no es un objeto JSON válido.`);
    }

    const name = String(item.name || item.displayNameClean || "").trim();
    if (!name) {
      throw new Error(`El perfil #${idx + 1} no tiene el campo obligatorio "name".`);
    }

    if (item.schema_version && item.schema_version !== VOICE_PROFILE_SCHEMA_VERSION) {
      warnings.push(`Perfil "${name}": schema_version "${item.schema_version}" adaptado a ${VOICE_PROFILE_SCHEMA_VERSION}.`);
    }

    const eng = item.engine_config && typeof item.engine_config === "object" ? item.engine_config : {};
    const eq = item.dsp_eq && typeof item.dsp_eq === "object" ? item.dsp_eq : null;
    const ref = item.cloning_reference && typeof item.cloning_reference === "object" ? item.cloning_reference : {};

    const age = normalizeAgeCategory(item.category || item.age || "Adulto");
    const gender = normalizeGender(item.gender || "Masculino");
    const accent = String(item.accent || item.locale || "es-ES").trim() || "es-ES";
    const language = normalizeLanguageFromAccent(accent);

    // Speed (e.g. 0.91 -> "-9%") and Pitch (Hz)
    let ratePct;
    if (typeof eng.speed === "number" && Number.isFinite(eng.speed)) {
      ratePct = Math.round((clampNum(eng.speed, 0.5, 2.0, 1.0) - 1) * 100);
    } else if (item.rate !== undefined) {
      ratePct = clampNum(parsePctSafe(item.rate), -40, 50, 0);
    } else {
      ratePct = 0;
    }

    const pitchHz = clampNum(
      eng.pitch_hz !== undefined ? parseHzSafe(eng.pitch_hz) : parseHzSafe(item.pitch),
      -45,
      55,
      0
    );

    const emoIntensity = clampNum(
      eng.emotion_intensity !== undefined ? eng.emotion_intensity : item.emotionalIntensity,
      0.1,
      1.0,
      0.55
    );
    const pausePeriodSec = clampNum(
      eng.pause_period_sec !== undefined ? eng.pause_period_sec : item.sentencePauseSec,
      0.05,
      3.0,
      0.45
    );
    const pauseParagraphSec = clampNum(
      eng.pause_paragraph_sec !== undefined ? eng.pause_paragraph_sec : item.paragraphPauseSec,
      0.1,
      4.0,
      0.85
    );

    const piperModelId =
      String(eng.piper_model_id || item.piperModelId || "").trim() ||
      (gender === "Femenino" ? "es_ES-sharvard-medium" : "es_ES-davefx-medium");
    const piperSpeakerId =
      typeof item.piperSpeakerId === "number"
        ? item.piperSpeakerId
        : piperModelId === "es_ES-sharvard-medium" && gender === "Femenino"
        ? 1
        : 0;

    const baseNeuralVoice =
      String(eng.base_neural_voice || item.shortName || "").trim() ||
      (gender === "Femenino" ? "es-ES-ElviraNeural" : "es-ES-AlvaroNeural");

    const noizVoiceId = String(eng.noiz_voice_id || item.cloned_voice_id || item.noizVoiceId || "").trim() || null;
    const preferredEngine = String(eng.preferred_engine || "auto").trim().toLowerCase();

    // Custom DSP EQ object from `dsp_eq`
    const dspEq = eq
      ? {
          preset_name: String(eq.preset_name || "EQ Personalizado"),
          low_shelf_hz: clampNum(eq.low_shelf_hz, 40, 800, 180),
          low_shelf_db: clampNum(eq.low_shelf_db, -12, 12, 2.0),
          presence_hz: clampNum(eq.presence_hz, 800, 7000, 2800),
          presence_db: clampNum(eq.presence_db, -12, 12, 1.5),
          lowpass_hz: clampNum(eq.lowpass_hz, 2500, 18000, 8500)
        }
      : null;

    // Reference audio Base64 & transcript
    const refText = String(ref.ref_text || item.refText || "").trim();
    const refAudioBase64 = String(ref.ref_audio_base64 || item._legacyRefAudioBase64 || "").trim();
    const refAudioMime = String(ref.ref_audio_mime || "audio/wav").trim() || "audio/wav";

    let refBlob = null;
    if (refAudioBase64) {
      try {
        refBlob = base64ToBlob(refAudioBase64, refAudioMime);
      } catch (b64Err) {
        warnings.push(`Perfil "${name}": ref_audio_base64 no pudo decodificarse (${b64Err.message}).`);
      }
    }

    const tags = Array.isArray(item.tags)
      ? item.tags.map(t => String(t).trim()).filter(Boolean)
      : Array.isArray(item.styles)
      ? item.styles
      : ["Sereno", "Cálido"];

    // Map tags to studio style filter chips where possible
    const knownStyles = ["Suave", "Profundo", "Cálido", "Tranquilo", "Enérgico"];
    const styles = tags.filter(t => knownStyles.includes(t));
    if (styles.length === 0) {
      if (tags.some(t => /calm|seren|templ|paus/i.test(t))) styles.push("Tranquilo", "Cálido");
      else styles.push("Cálido");
    }

    const rawId = String(item.id || "").trim().replace(/[^a-zA-Z0-9_-]/g, "_");
    const voiceId = rawId || `custom_json_${Date.now()}_${idx}`;

    const voiceObj = {
      id: voiceId,
      schemaVersion: VOICE_PROFILE_SCHEMA_VERSION,
      noizVoiceId,
      cloned_voice_id: noizVoiceId,
      name,
      displayNameClean: name.split("·")[0].trim() || name,
      subtitle:
        String(item.description || item.subtitle || "").trim() ||
        `Perfil importado (${age} · ${gender} · ${accent})`,
      shortName: baseNeuralVoice,
      piperModelId,
      piperSpeakerId,
      preferredEngine,
      language,
      locale: accent,
      country: accent,
      flag: age === "Mayor" ? "🕊️" : "🧬",
      gender,
      age,
      categoryRaw: String(item.category || `${age}`),
      styles,
      labels: [...new Set([accent, age, gender, ...tags])],
      tags,
      category: "custom",
      avatar:
        item.avatar ||
        (age === "Mayor" && gender === "Masculino"
          ? "https://images.unsplash.com/photo-1507003211169-0a1dd7228f2d?w=240&auto=format&fit=crop&q=80"
          : "https://noiz.ai/resource/img/tts/voice_clone_poster_1.jpg"),
      realAudioUrl: item.realAudioUrl || null,
      hasReferenceAudio: Boolean(refBlob || item.hasReferenceAudio),
      refText,
      emotionLabel: String(eng.emotion || "Serena"),
      emotionalIntensity: emoIntensity,
      sentencePauseSec: pausePeriodSec,
      paragraphPauseSec: pauseParagraphSec,
      pitch: `${pitchHz >= 0 ? "+" : ""}${pitchHz}Hz`,
      rate: `${ratePct >= 0 ? "+" : ""}${ratePct}%`,
      dspProfile: dspEq ? "custom_eq" : item.dspProfile || (age === "Mayor" ? "fray_agustin" : "natural"),
      dspEq,
      plays: item.plays || "1",
      likes: typeof item.likes === "number" ? item.likes : 1,
      isCustom: true,
      isImportedJson: true,
      sampleText:
        String(item.sample_text || item.sampleText || "").trim() ||
        `Hola, soy ${name}, voz configurada mediante perfil JSON en Noiz AI Studio V3 Pro.`
    };

    normalizedEntries.push({
      voice: voiceObj,
      refBlob,
      refAudioMime
    });
  });

  return {
    entries: normalizedEntries,
    warnings
  };
}

// ============================================================================
// SERIALIZE ANY STUDIO VOICE INTO THE EXACT dbaeztts-voice-v1 JSON SCHEMA
// ============================================================================
export async function serializeVoiceToSchemaV1(voice, refBlob = null, includeAudioBase64 = true) {
  const ratePct = parsePctSafe(voice.rate);
  const speed = Number((1 + ratePct / 100).toFixed(2));
  const pitchHz = parseHzSafe(voice.pitch);

  const ageToCategory = {
    Niño: "Niño / Infantil",
    Adolescente: "Adolescente",
    Joven: "Joven",
    Adulto: "Adulto",
    Mayor: "Mayor / Anciano"
  };

  // Build dsp_eq block (use voice.dspEq if present, otherwise derive exact curve from voice.dspProfile)
  let dspEq;
  if (voice.dspEq && typeof voice.dspEq === "object") {
    dspEq = {
      preset_name: voice.dspEq.preset_name || "Cabina Cálida Estudio",
      low_shelf_hz: voice.dspEq.low_shelf_hz ?? 180,
      low_shelf_db: voice.dspEq.low_shelf_db ?? 2.0,
      presence_hz: voice.dspEq.presence_hz ?? 2800,
      presence_db: voice.dspEq.presence_db ?? 1.5,
      lowpass_hz: voice.dspEq.lowpass_hz ?? 8500
    };
  } else if (voice.dspProfile === "fray_agustin" || voice.dspProfile === "biblico_david") {
    dspEq = {
      preset_name: "Cabina Cálida Estudio",
      low_shelf_hz: 180,
      low_shelf_db: 2.5,
      presence_hz: 2800,
      presence_db: 1.5,
      lowpass_hz: 8500
    };
  } else if (voice.dspProfile === "warm_elder" || voice.dspProfile === "warm") {
    dspEq = {
      preset_name: "Cálido Natural",
      low_shelf_hz: 180,
      low_shelf_db: 2.5,
      presence_hz: 2400,
      presence_db: 1.2,
      lowpass_hz: 8200
    };
  } else {
    dspEq = {
      preset_name: voice.dspProfile || "Studio Natural",
      low_shelf_hz: 180,
      low_shelf_db: 0,
      presence_hz: 2800,
      presence_db: 0,
      lowpass_hz: 11000
    };
  }

  let refAudioBase64 = "";
  let refAudioMime = "audio/wav";
  if (includeAudioBase64 && refBlob) {
    try {
      refAudioBase64 = await blobToBase64(refBlob);
      refAudioMime = refBlob.type || "audio/wav";
    } catch (_) {}
  }

  return {
    schema_version: VOICE_PROFILE_SCHEMA_VERSION,
    id: voice.id || `custom_${Date.now()}`,
    name: voice.name || "Voz Personalizada",
    category: voice.categoryRaw || ageToCategory[voice.age] || voice.age || "Adulto",
    gender: voice.gender || "Masculino",
    accent: voice.locale || "es-ES",
    description: voice.subtitle || "",
    tags: Array.isArray(voice.tags) && voice.tags.length > 0
      ? voice.tags
      : Array.isArray(voice.styles)
      ? voice.styles
      : ["Natural"],
    engine_config: {
      preferred_engine: voice.preferredEngine || "auto",
      base_neural_voice: voice.shortName || (voice.gender === "Femenino" ? "es-ES-ElviraNeural" : "es-ES-AlvaroNeural"),
      piper_model_id: voice.piperModelId || (voice.gender === "Femenino" ? "es_ES-sharvard-medium" : "es_ES-davefx-medium"),
      noiz_voice_id: voice.cloned_voice_id || voice.noizVoiceId || "",
      speed,
      pitch_hz: pitchHz,
      emotion: voice.emotionLabel || "Serena",
      emotion_intensity: typeof voice.emotionalIntensity === "number" ? voice.emotionalIntensity : 0.55,
      pause_period_sec: typeof voice.sentencePauseSec === "number" ? voice.sentencePauseSec : 0.45,
      pause_paragraph_sec: typeof voice.paragraphPauseSec === "number" ? voice.paragraphPauseSec : 0.85
    },
    dsp_eq: dspEq,
    cloning_reference: {
      ref_text: voice.refText || "",
      ref_audio_base64: refAudioBase64,
      ref_audio_mime: refAudioMime
    },
    sample_text: voice.sampleText || `Hola, soy ${voice.name}.`
  };
}
