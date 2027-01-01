import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { toggleAnswer, type ApprovalQuestion } from "../client/src/components/primitives/ApprovalCard.tsx";

const srcDir = join(dirname(fileURLToPath(import.meta.url)), "..", "client", "src");

function source(name: string): string {
  const path = join(srcDir, name);
  assert.ok(existsSync(path), `${name} existe en la app React`);
  return readFileSync(path, "utf8");
}

// ---------------------------------------------------------------------------
// Unit tests for toggleAnswer
// ---------------------------------------------------------------------------

test("toggleAnswer: radio replaces the selection", () => {
  assert.deepEqual(toggleAnswer([0], 2, "radio"), [2]);
  assert.deepEqual(toggleAnswer([2], 1, "radio"), [1]);
  assert.deepEqual(toggleAnswer([1], 1, "radio"), [1]);
});

test("toggleAnswer: check adds and removes keeping order", () => {
  // Adding options keeps ascending option order
  assert.deepEqual(toggleAnswer([0], 2, "check"), [0, 2]);
  assert.deepEqual(toggleAnswer([0, 2], 1, "check"), [0, 1, 2]);
  assert.deepEqual(toggleAnswer([1, 2], 0, "check"), [0, 1, 2]);

  // Removing options keeps remaining order
  assert.deepEqual(toggleAnswer([0, 1, 2], 1, "check"), [0, 2]);
  assert.deepEqual(toggleAnswer([0, 2], 0, "check"), [2]);
  assert.deepEqual(toggleAnswer([2], 2, "check"), []);
});

test("toggleAnswer: a fresh list from empty", () => {
  assert.deepEqual(toggleAnswer([], 0, "radio"), [0]);
  assert.deepEqual(toggleAnswer([], 2, "check"), [2]);
});

// ---------------------------------------------------------------------------
// Structural markers: S8 ApprovalCard adaptation requirements
// ---------------------------------------------------------------------------

test("ApprovalCard structural: demo questions and demo QUESTIONS constant are eliminated", () => {
  const src = source("components/primitives/ApprovalCard.tsx");
  assert.doesNotMatch(src, /const\s+QUESTIONS/, "QUESTIONS demo array must not exist");
  assert.doesNotMatch(src, /How many flavors should we launch/, "demo question 1 removed");
  assert.doesNotMatch(src, /Which mix-ins should we stock/, "demo question 2 removed");
  assert.doesNotMatch(src, /Which market do we enter first/, "demo question 3 removed");
});

test("ApprovalCard structural: questions is a required prop and ApprovalQuestion is exported", () => {
  const src = source("components/primitives/ApprovalCard.tsx");
  assert.match(src, /export\s+type\s+ApprovalQuestion\s*=\s*\{/, "ApprovalQuestion type is exported");
  assert.doesNotMatch(src, /questions\s*=\s*QUESTIONS/, "questions must not default to demo QUESTIONS");
  assert.match(src, /questions:\s*ApprovalQuestion\[\]/, "questions must be a required prop");

  // Compile-time verification of ApprovalQuestion shape
  const sample: ApprovalQuestion = {
    q: "¿Confirmar?",
    type: "radio",
    options: ["Sí", "No"],
  };
  assert.equal(sample.type, "radio");
});

test("ApprovalCard structural: default labels and UI copy are in Spanish", () => {
  const src = source("components/primitives/ApprovalCard.tsx");

  // Default labels object
  assert.match(src, /skip:\s*["']Saltar["']/, "default label skip is Saltar");
  assert.match(src, /continue:\s*["']Continuar["']/, "default label continue is Continuar");
  assert.match(src, /send:\s*["']Enviar["']/, "default label send is Enviar");
  assert.match(src, /customPlaceholder:\s*["']Otra respuesta…["']/, "default placeholder is Otra respuesta…");
  assert.match(src, /sentMessage:\s*["']Respuestas enviadas["']/, "default sentMessage is Respuestas enviadas");

  // Visible UI buttons and accessibility labels
  assert.match(src, /Abrir la pregunta/, "Open approval button translated to Abrir la pregunta");
  assert.match(src, /Empezar de nuevo/, "Start over button translated to Empezar de nuevo");
  assert.match(src, /aria-label=["']Cerrar["']/, "Dismiss aria-label translated to Cerrar");
  assert.match(src, /aria-label=["']Respuesta propia["']/, "Custom answer aria-label translated to Respuesta propia");
  assert.match(src, /aria-label=["']Pregunta anterior["']/, "Previous question aria-label translated to Pregunta anterior");
  assert.match(src, /aria-label=["']Siguiente pregunta["']/, "Next question aria-label translated to Siguiente pregunta");

  // English strings are gone
  assert.doesNotMatch(src, /Open approval/, "English Open approval removed");
  assert.doesNotMatch(src, /Start over/, "English Start over removed");
  assert.doesNotMatch(src, /aria-label=["']Dismiss["']/, "English Dismiss removed");
  assert.doesNotMatch(src, /aria-label=["']Custom answer["']/, "English Custom answer removed");
  assert.doesNotMatch(src, /aria-label=["']Previous question["']/, "English Previous question removed");
  assert.doesNotMatch(src, /aria-label=["']Next question["']/, "English Next question removed");
});

test("ApprovalCard structural: submits answers via onSubmitted and emits onAnswerChange", () => {
  const src = source("components/primitives/ApprovalCard.tsx");
  assert.match(src, /onSubmitted\?\.\(answers, custom\)/, "calls onSubmitted with answers and free-text records");
  assert.match(src, /onAnswerChange\?\.\(/, "emits onAnswerChange with current question and answer");
  assert.match(src, /toggleAnswer\(/, "delegates answer toggling to pure toggleAnswer function");
});

test("ApprovalCard is centered cleanly and pending label stays on one line", () => {
  const src = source("components/primitives/ApprovalCard.tsx");
  assert.doesNotMatch(src, /max-w-80/, "no fixed 320px cap left-aligned on mobile");
  assert.match(src, /inline \? "w-full" : "mx-auto w-full max-w-md"/, "main card centers cleanly and fills mobile width (modal default); inline variant goes full-width");
  assert.match(src, /inline \? "flex w-full items-center gap-3" : "mx-auto flex w-full max-w-md items-center justify-center gap-3"/, "sent state centers too (modal default)");
  assert.match(src, /mx-auto block w-fit rounded-control/, "reopen button centers too");

  const chat = source("chat.tsx");
  assert.doesNotMatch(
    chat,
    /shrink-0 whitespace-nowrap font-semibold">\{approvals\.length\} pendiente/,
    "sin encabezado duplicado sobre la tarjeta de la pregunta"
  );
  assert.doesNotMatch(chat, /bg-surface\/95 p-2\.5 shadow-overlay/, "sin marco exterior: solo flota el componente de pregunta");
  assert.match(chat, /max-w-\[48rem\] overflow-y-auto p-2/, "el wrapper scrolleable deja aire para el ring/sombra de la tarjeta");
  assert.match(chat, /max-w-\[480px\] overflow-y-auto p-2/, "el wrapper de confirmación también deja aire");
  assert.doesNotMatch(src, /advanceTimer\.current\s*=\s*setTimeout/, "radio click must not auto-submit before clicking Enviar");
  assert.match(src, /ring-1 ring-line/, "ApprovalCard shares ApprovalConfirm bordered card styling");
  assert.doesNotMatch(src, /bg-green-tint/, "la píldora de envío no usa el tinte translúcido flotando sobre el hilo");
  assert.match(src, /rounded-full bg-surface py-1 pr-2\.5 pl-1[^\"]*shadow-raised ring-1/, "la píldora lleva fondo sólido y sombra mientras vive");
  assert.match(src, /<pre className=/, "multi-line question details render in monospace code block");
  assert.doesNotMatch(chat, /detenido — le pedí a la sesión que pare/, "redundant stopped notice removed");
  assert.doesNotMatch(chat, /respuesta enviada a la sesión/, "redundant answer-sent notice removed");
  const answerBlock = chat.slice(chat.indexOf("const submitApprovalAnswer"), chat.indexOf("const response = await fetch(\"./answer\""));
  assert.doesNotMatch(answerBlock, /setDraft\(text\);\s*\n\s*if\s*\(!isReachable\)/, "must not flash answer in composer before POST ./answer");
});
