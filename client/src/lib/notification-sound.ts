/**
 * Synthesized Web Audio notification chimes (WhatsApp-Web style) with zero
 * external audio files. Unlocks cleanly on the first user gesture and never
 * throws when AudioContext is unavailable or blocked by autoplay policy.
 */

import type { NotificationKind } from "./notifications";

export interface NotificationTone {
  frequencyHz: number;
  offsetSec: number;
  durationSec: number;
  gain: number;
}

const SOUND_COOLDOWN_MS = 400;
let sharedAudioContext: AudioContext | null = null;
let lastPlayedAtMs = 0;

/**
 * Pure two-tone chime recipe per notification kind. Exhaustive on purpose so
 * adding a new NotificationKind forces choosing its sound explicitly.
 */
export function tonesForNotificationKind(kind: NotificationKind): readonly NotificationTone[] {
  switch (kind) {
    case "done":
      return [
        { frequencyHz: 659.25, offsetSec: 0, durationSec: 0.09, gain: 0.11 },
        { frequencyHz: 880, offsetSec: 0.085, durationSec: 0.14, gain: 0.12 }
      ];
    case "approval":
      return [
        { frequencyHz: 783.99, offsetSec: 0, durationSec: 0.09, gain: 0.12 },
        { frequencyHz: 1046.5, offsetSec: 0.09, durationSec: 0.16, gain: 0.13 }
      ];
    case "error":
      return [
        { frequencyHz: 523.25, offsetSec: 0, durationSec: 0.1, gain: 0.11 },
        { frequencyHz: 392, offsetSec: 0.095, durationSec: 0.16, gain: 0.11 }
      ];
  }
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

/**
 * Registers one-shot gesture listeners to unlock Web Audio so background
 * notification chimes can play without hitting browser autoplay blocks.
 */
export function unlockNotificationSound(): () => void {
  if (typeof window === "undefined") return () => {};
  const unlock = () => {
    const ctx = ensureAudioContext();
    if (ctx && ctx.state === "suspended") {
      void ctx.resume().catch(() => {});
    }
    window.removeEventListener("pointerdown", unlock);
    window.removeEventListener("keydown", unlock);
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
 * simultaneous notifications within SOUND_COOLDOWN_MS into a single chime.
 */
export function playNotificationSound(kind: NotificationKind): void {
  const nowMs = Date.now();
  if (nowMs - lastPlayedAtMs < SOUND_COOLDOWN_MS) return;

  const ctx = ensureAudioContext();
  if (!ctx) return;

  const schedule = () => {
    lastPlayedAtMs = Date.now();
    const start = ctx.currentTime + 0.01;
    for (const tone of tonesForNotificationKind(kind)) {
      const osc = ctx.createOscillator();
      const gainNode = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(tone.frequencyHz, start + tone.offsetSec);

      const t0 = start + tone.offsetSec;
      const tEnd = t0 + tone.durationSec;
      gainNode.gain.setValueAtTime(0.0001, t0);
      gainNode.gain.linearRampToValueAtTime(tone.gain, t0 + 0.012);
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
    // Autoplay or audio device unavailable; ignore silently.
  }
}
