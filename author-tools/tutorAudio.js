const fs = require("fs");
const os = require("os");
const path = require("path");

// Build-time narration for availaTutor lessons (see html.js's
// injectTutorLessons). Each lesson step's `say` line becomes one MP3 at
// /audio/<slug>/<id>.mp3, made with edge-tts and uploaded the same way
// narration.js does it. Ids are content hashes, so a rebuild only voices new
// or reworded lines.
//
// The clip's length is worked out from its size rather than decoded: edge-tts
// writes constant-bitrate 24 kHz / 48 kbps mono MP3, so
// milliseconds = bytes * 8 / 48. That puts every step's duration in the page
// at build time, which is what lets the lesson's timeline show before any
// audio has loaded.

const DEFAULT_TUTOR_VOICE = "en-US-AndrewMultilingualNeural";
const DEFAULT_RATE = "+0%";
const EDGE_TTS_BITS_PER_MS = 48;

/**
 * Length of an edge-tts MP3 from its byte size.
 * @param {number} bytes
 */
function mp3DurationMs(bytes) {
  return (bytes * 8) / EDGE_TTS_BITS_PER_MS;
}

/**
 * The voice and rate lessons are narrated with, from config.json's
 * "narration" block.
 * @param {object} config - Parsed config.json.
 */
function tutorVoiceSettings(config) {
  const narration = (config && config.narration) || {};
  return { voice: narration.tutorVoice || DEFAULT_TUTOR_VOICE, rate: narration.rate || DEFAULT_RATE };
}

/**
 * The voice for an act's own `say` line. It is the chapter's body voice, so
 * the extra line sounds like the narration already playing.
 * @param {object} config - Parsed config.json.
 */
function actVoiceSettings(config) {
  const narration = (config && config.narration) || {};
  const voice = narration.bodyVoice || narration.tutorVoice || DEFAULT_TUTOR_VOICE;
  return { voice, rate: narration.rate || DEFAULT_RATE };
}

/**
 * The real edge-tts, HEAD and upload steps. Required lazily because
 * narration.js pulls in authClient, which needs the `vscode` module — tests
 * pass their own deps instead.
 */
function defaultDeps() {
  const narration = require("./narration");
  const authClient = require("./authClient");
  return {
    prepare: () => narration.resolveEdgeTts(),
    async headClip(slug, id) {
      const response = await fetch(narration.clipUrl(slug, id), { method: "HEAD" });
      if (!response.ok) {
        return { exists: false, bytes: 0 };
      }
      let bytes = Number(response.headers.get("content-length"));
      if (!bytes) {
        const full = await fetch(narration.clipUrl(slug, id));
        bytes = (await full.arrayBuffer()).byteLength;
      }
      return { exists: true, bytes };
    },
    async synthesize(text, options, log) {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "availabooks-tutor-"));
      try {
        return await narration.synthesize(text, options, path.join(dir, "clip.mp3"), log);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
    upload: (slug, id, audio, log) => authClient.uploadAudioClip(slug, id, audio, log),
  };
}

/**
 * Makes sure every lesson clip exists on the audio endpoint, and reports how
 * long each is. Clips that already exist are only measured. Anything that
 * can't be made (edge-tts missing, not signed in, a failed clip) gets a null
 * duration, one warning is logged for that cause, and the build carries on —
 * those steps just run silently on their estimated time.
 * @param {string} audioSlug - The book's folder name.
 * @param {{ id: string, text: string }[]} clips
 * @param {{ voice: string, rate: string }} settings
 * @param {(text: string) => void} log
 * @param {object} [deps] - Replaces edge-tts/HEAD/upload (for tests).
 * @returns {Promise<Map<string, number | null>>} clip id -> duration in ms, or null.
 */
async function ensureTutorClips(audioSlug, clips, settings, log, deps = defaultDeps()) {
  const durations = new Map();
  const unique = [...new Map(clips.map((clip) => [clip.id, clip])).values()];
  let ttsReady = null;
  let uploadsBlocked = false;
  const warned = new Set();
  const warnOnce = (key, message) => {
    if (!warned.has(key)) {
      warned.add(key);
      log(`  Tutor audio: ${message}`);
    }
  };

  for (const clip of unique) {
    let existing;
    try {
      existing = await deps.headClip(audioSlug, clip.id);
    } catch (error) {
      warnOnce("head", `could not reach the audio server (${error.message}); lessons will play silently.`);
      durations.set(clip.id, null);
      continue;
    }
    if (existing.exists) {
      durations.set(clip.id, mp3DurationMs(existing.bytes));
      continue;
    }

    if (ttsReady === null) {
      try {
        await deps.prepare();
        ttsReady = true;
      } catch (error) {
        ttsReady = false;
        warnOnce("tts", `${String(error.message).split("\n")[0]} New lesson lines will play silently until it is installed.`);
      }
    }
    if (!ttsReady || uploadsBlocked) {
      durations.set(clip.id, null);
      continue;
    }

    try {
      const audio = await deps.synthesize(clip.text, settings, log);
      await deps.upload(audioSlug, clip.id, audio, log);
      durations.set(clip.id, mp3DurationMs(audio.length));
      log(`  Tutor audio: ${clip.id} (${settings.voice}) uploaded ${Math.round(audio.length / 1024)} KB.`);
    } catch (error) {
      durations.set(clip.id, null);
      if (/publish access|sign-in/i.test(String(error.message))) {
        uploadsBlocked = true;
        warnOnce("auth", `${error.message} New lesson lines will play silently until you sign in.`);
      } else {
        log(`  Tutor audio: ${clip.id} failed — ${error.message || error}`);
      }
    }
  }
  return durations;
}

module.exports = { DEFAULT_TUTOR_VOICE, mp3DurationMs, tutorVoiceSettings, actVoiceSettings, ensureTutorClips };
