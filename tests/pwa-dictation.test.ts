import test from "node:test";
import assert from "node:assert/strict";
import { appendTranscript, finalTranscript, pickSpeechRecognition } from "../client/src/lib/dictation.ts";

// Dictado real (T2 de odd/tasks/pi-control-surface.md): el helper puro decide
// si hay SpeechRecognition utilizable y cómo cae la transcripción final en
// el borrador. El botón en chat.tsx solo se monta si hay soporte: sin API,
// dictar no existe en la pantalla (nada de botones muertos).

test("sin SpeechRecognition ni prefijo webkit no hay dictado", () => {
  assert.equal(pickSpeechRecognition({}), null);
  assert.equal(pickSpeechRecognition({ SpeechRecognition: undefined }), null);
});

test("con SpeechRecognition estándar o webkit hay dictado", () => {
  const std = function SpeechRecognition() {};
  const webkit = function webkitSpeechRecognition() {};
  assert.equal(pickSpeechRecognition({ SpeechRecognition: std }), std);
  assert.equal(pickSpeechRecognition({ webkitSpeechRecognition: webkit }), webkit);
  assert.equal(
    pickSpeechRecognition({ SpeechRecognition: std, webkitSpeechRecognition: webkit }),
    std,
    "el estándar manda sobre el prefijo"
  );
});

test("la transcripción final se anexa al borrador con un solo espacio", () => {
  assert.equal(appendTranscript("", "hola"), "hola");
  assert.equal(appendTranscript("hola", " mundo "), "hola mundo", "sin duplicar el espacio");
  assert.equal(appendTranscript("hola ", "mundo"), "hola mundo", "el borrador ya trae el espacio");
  assert.equal(appendTranscript("hola\n", "mundo"), "hola\nmundo", "tras un salto no va espacio");
  assert.equal(appendTranscript("hola", "   "), "hola", "texto vacío no toca el borrador");
});

test("solo pasan los resultados finales, unidos en orden", () => {
  const result = (transcript: string, isFinal: boolean) =>
    Object.assign([{ transcript }], { isFinal });
  assert.equal(
    finalTranscript([result("hola", false), result("mundo", true), result("luna", true)]),
    "mundo luna"
  );
  assert.equal(finalTranscript([result("hola", false)]), "", "nada final, nada que anexar");
  assert.equal(finalTranscript([]), "");
});
