import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildNotificationWavDataUri,
  playNotificationSound,
  tonesForNotificationKind
} from "../client/src/lib/notification-sound.ts";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

test("tonesForNotificationKind returns gentle two-tone chimes per notification kind", () => {
  const done = tonesForNotificationKind("done");
  const approval = tonesForNotificationKind("approval");
  const error = tonesForNotificationKind("error");

  assert.equal(done.length, 2, "done uses a two-tone WhatsApp-style chime");
  assert.ok(done[1].frequencyHz > done[0].frequencyHz, "done chime ascends");

  assert.equal(approval.length, 2, "approval uses a two-tone attention chime");
  assert.ok(approval[1].frequencyHz > approval[0].frequencyHz, "approval chime ascends");

  assert.equal(error.length, 2, "error uses a two-tone descending chime");
  assert.ok(error[1].frequencyHz < error[0].frequencyHz, "error chime descends");

  for (const tone of [...done, ...approval, ...error]) {
    assert.ok(tone.frequencyHz > 100 && tone.frequencyHz < 4000);
    assert.ok(tone.durationSec > 0 && tone.durationSec <= 0.3);
    assert.ok(tone.gain > 0 && tone.gain <= 0.35);
  }
});

test("buildNotificationWavDataUri builds a valid PCM WAV data URI for each kind", () => {
  for (const kind of ["done", "approval", "error"] as const) {
    const uri = buildNotificationWavDataUri(kind);
    assert.ok(uri.startsWith("data:audio/wav;base64,"), `${kind} devuelve data:audio/wav;base64`);
    const bytes = Buffer.from(uri.slice("data:audio/wav;base64,".length), "base64");
    assert.equal(bytes.subarray(0, 4).toString("ascii"), "RIFF");
    assert.equal(bytes.subarray(8, 12).toString("ascii"), "WAVE");
    assert.equal(bytes.subarray(12, 16).toString("ascii"), "fmt ");
    assert.ok(bytes.length > 1000, `${kind} contiene muestras PCM reales`);
  }
});

test("playNotificationSound is safe when AudioContext is unavailable", () => {
  assert.doesNotThrow(() => {
    playNotificationSound("done");
    playNotificationSound("approval");
    playNotificationSound("error");
  });
});

test("notifications, service worker push, and main wire sound playback and gesture unlock", () => {
  const notifications = readFileSync(join(repoRoot, "client", "src", "lib", "notifications.ts"), "utf8");
  const main = readFileSync(join(repoRoot, "client", "src", "main.tsx"), "utf8");
  const deploy = readFileSync(join(repoRoot, "client", "scripts", "deploy.mjs"), "utf8");
  assert.match(notifications, /playNotificationSound\(event\.kind\)/, "showSessionNotification plays the chime");
  assert.match(main, /unlockNotificationSound\(\)/, "main unlocks audio on first user gesture");
  assert.match(deploy, /pi-sync-play-sound/, "sw push notifies open windows to play the chime");
  assert.match(main, /pi-sync-play-sound/, "main plays the chime when notified by sw push");
});
