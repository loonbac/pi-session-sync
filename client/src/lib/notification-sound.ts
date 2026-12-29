/**
 * Synthesized notification chimes (WhatsApp-Web style) with zero external audio
 * files. Generates an in-memory PCM WAV data URI played via HTMLAudioElement so
 * background browser tabs play reliably even when AudioContext is suspended,
 * with Web Audio API as fallback.
 */

import type { NotificationKind } from "./notifications";

export interface NotificationTone {
  frequencyHz: number;
  offsetSec: number;
  durationSec: number;
  gain: number;
}

const SAMPLE_RATE = 22050;
const SOUND_COOLDOWN_MS = 400;
const wavCache = new Map<NotificationKind, string>();
let sharedAudioContext: AudioContext | null = null;
let audioUnlocked = false;
let lastPlayedAtMs = 0;

/**
 * Pure two-tone chime recipe per notification kind. Exhaustive on purpose so
 * adding a new NotificationKind forces choosing its sound explicitly.
 */
export function tonesForNotificationKind(kind: NotificationKind): readonly NotificationTone[] {
  switch (kind) {
    case "done":
      return [
        { frequencyHz: 659.25, offsetSec: 0, durationSec: 0.1, gain: 0.24 },
        { frequencyHz: 880, offsetSec: 0.09, durationSec: 0.16, gain: 0.26 }
      ];
    case "approval":
      return [
        { frequencyHz: 783.99, offsetSec: 0, durationSec: 0.1, gain: 0.25 },
        { frequencyHz: 1046.5, offsetSec: 0.095, durationSec: 0.18, gain: 0.28 }
      ];
    case "error":
      return [
        { frequencyHz: 523.25, offsetSec: 0, durationSec: 0.11, gain: 0.24 },
        { frequencyHz: 392, offsetSec: 0.1, durationSec: 0.18, gain: 0.24 }
      ];
  }
}

function encodeBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

/**
 * Renders the two-tone chime into a self-contained 16-bit mono PCM WAV data URI.
 */
export function buildNotificationWavDataUri(kind: NotificationKind): string {
  const cached = wavCache.get(kind);
  if (cached) return cached;

  const tones = tonesForNotificationKind(kind);
  const totalSec = Math.max(...tones.map((t) => t.offsetSec + t.durationSec)) + 0.03;
  const numSamples = Math.ceil(totalSec * SAMPLE_RATE);
  const dataSize = numSamples * 2;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  const writeAscii = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i += 1) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeAscii(0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  writeAscii(8, "WAVE");
  writeAscii(12, "fmt ");
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, SAMPLE_RATE, true);
  view.setUint32(28, SAMPLE_RATE * 2, true); // byte rate
  view.setUint16(32, 2, true); // block align
  view.setUint16(34, 16, true); // bits per sample
  writeAscii(36, "data");
  view.setUint32(40, dataSize, true);

  for (let i = 0; i < numSamples; i += 1) {
    const t = i / SAMPLE_RATE;
    let sample = 0;
    for (const tone of tones) {
      const local = t - tone.offsetSec;
      if (local < 0 || local > tone.durationSec) continue;
      const attack = Math.min(1, local / 0.01);
      const decay = Math.exp((-4.5 * local) / tone.durationSec);
      sample += Math.sin(2 * Math.PI * tone.frequencyHz * local) * tone.gain * attack * decay;
    }
    const clamped = Math.max(-1, Math.min(1, sample));
    view.setInt16(44 + i * 2, Math.round(clamped * 32767), true);
  }

  const uri = `data:audio/wav;base64,${encodeBase64(new Uint8Array(buffer))}`;
  wavCache.set(kind, uri);
  return uri;
}

function getAudioContextConstructor(): (new () => AudioContext) | null {
  if (typeof window === "undefined") return null;
  const win = window as Window & {
    AudioContext?: new () => AudioContext;
    webkitAudioContext?: new () => AudioContext;
  };
  return win.AudioContext ?? win.webkitAudioContext ?? null;
}

function ensureAudioContext(): AudioContext | null {
  if (sharedAudioContext && sharedAudioContext.state !== "closed") {
    return sharedAudioContext;
  }
  const Ctor = getAudioContextConstructor();
  if (!Ctor) return null;
  try {
    sharedAudioContext = new Ctor();
    return sharedAudioContext;
  } catch {
    return null;
  }
}

function playViaWebAudio(kind: NotificationKind): void {
  const ctx = ensureAudioContext();
  if (!ctx) return;

  const schedule = () => {
    const start = ctx.currentTime + 0.01;
    for (const tone of tonesForNotificationKind(kind)) {
      const osc = ctx.createOscillator();
      const gainNode = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(tone.frequencyHz, start + tone.offsetSec);

      const t0 = start + tone.offsetSec;
      const tEnd = t0 + tone.durationSec;
      gainNode.gain.setValueAtTime(0.0001, t0);
      gainNode.gain.linearRampToValueAtTime(tone.gain, t0 + 0.01);
      gainNode.gain.exponentialRampToValueAtTime(0.0001, tEnd);

      osc.connect(gainNode);
      gainNode.connect(ctx.destination);
      osc.start(t0);
      osc.stop(tEnd + 0.01);
    }
  };

  try {
    if (ctx.state === "suspended") {
      void ctx.resume().then(schedule).catch(() => {});
    } else if (ctx.state === "running") {
      schedule();
    }
  } catch {
    // Ignore when audio device is unavailable.
  }
}

/**
 * Unlocks both HTMLAudioElement and Web Audio on the first user gesture so
 * background notification chimes can play without autoplay rejection.
 */
export function unlockNotificationSound(): () => void {
  if (typeof window === "undefined") return () => {};
  const unlock = () => {
    const ctx = ensureAudioContext();
    if (ctx && ctx.state === "suspended") {
      void ctx.resume().catch(() => {});
    }
    if (!audioUnlocked && typeof Audio !== "undefined") {
      try {
        const primer = new Audio(buildNotificationWavDataUri("done"));
        primer.muted = true;
        primer.volume = 0;
        void primer
          .play()
          .then(() => {
            primer.pause();
            audioUnlocked = true;
            window.removeEventListener("pointerdown", unlock);
            window.removeEventListener("keydown", unlock);
          })
          .catch(() => {});
      } catch {
        // Keep listeners attached until a valid gesture succeeds.
      }
    } else if (ctx && ctx.state === "running") {
      window.removeEventListener("pointerdown", unlock);
      window.removeEventListener("keydown", unlock);
    }
  };
  window.addEventListener("pointerdown", unlock, { passive: true });
  window.addEventListener("keydown", unlock, { passive: true });
  return () => {
    window.removeEventListener("pointerdown", unlock);
    window.removeEventListener("keydown", unlock);
  };
}

/**
 * Plays a gentle two-tone chime for the given notification kind. Coalesces
 * simultaneous notifications (e.g. SSE + Web Push) within SOUND_COOLDOWN_MS.
 */
export function playNotificationSound(kind: NotificationKind): void {
  const nowMs = Date.now();
  if (nowMs - lastPlayedAtMs < SOUND_COOLDOWN_MS) return;
  lastPlayedAtMs = nowMs;

  if (typeof Audio !== "undefined") {
    try {
      const audio = new Audio(buildNotificationWavDataUri(kind));
      audio.volume = 1;
      const promise = audio.play();
      if (promise && typeof promise.catch === "function") {
        void promise.catch(() => {
          playViaWebAudio(kind);
        });
      }
      return;
    } catch {
      // Fall through to Web Audio.
    }
  }

  playViaWebAudio(kind);
}
