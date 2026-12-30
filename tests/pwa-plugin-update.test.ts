import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  describePluginUpdatePhase,
  readPluginUpdateState,
  type PluginUpdateState
} from "../client/src/components/PluginUpdateBanner.tsx";

const here = dirname(fileURLToPath(import.meta.url));
const source = (rel: string) => readFileSync(join(here, "..", rel), "utf8");

const npmUpdate = {
  name: "gentle-pi",
  kind: "npm",
  currentVersion: "5.4.0",
  latestVersion: "5.5.0"
};
const gitUpdate = {
  name: "pi-local-plugin",
  kind: "git",
  currentVersion: "abc1234",
  latestVersion: "def5678"
};
const piUpdate = {
  name: "pi",
  kind: "pi",
  currentVersion: "1.11.0",
  latestVersion: "1.12.0"
};

test("readPluginUpdateState acepta los cinco estados explícitos", () => {
  const states: PluginUpdateState[] = [
    { kind: "idle", lastCheckedAt: null, lastUpdatedAt: null },
    { kind: "checking", lastCheckedAt: 100, lastUpdatedAt: null },
    { kind: "available", checkedAt: 200, lastUpdatedAt: null, updates: [npmUpdate, piUpdate] },
    {
      kind: "updating",
      startedAt: 300,
      updates: [npmUpdate, gitUpdate],
      phase: "stopping_sessions",
      sessionCount: 2
    },
    {
      kind: "error",
      attemptedAt: 400,
      lastCheckedAt: null,
      lastUpdatedAt: null,
      error: "npm install falló",
      updates: [gitUpdate]
    }
  ];
  for (const state of states) {
    assert.deepEqual(readPluginUpdateState(state), state, `acepta ${state.kind}`);
  }
});

test("readPluginUpdateState rechaza entradas inválidas y campos incompletos", () => {
  const invalid: unknown[] = [
    null,
    undefined,
    "idle",
    42,
    [],
    {},
    { kind: "desconocido" },
    { kind: "idle" },
    { kind: "idle", lastCheckedAt: "ayer", lastUpdatedAt: null },
    { kind: "checking", lastCheckedAt: null, lastUpdatedAt: "ayer" },
    { kind: "available", checkedAt: 200, lastUpdatedAt: null },
    { kind: "available", checkedAt: 200, lastUpdatedAt: null, updates: "x" },
    {
      kind: "available",
      checkedAt: 200,
      lastUpdatedAt: null,
      updates: [{ ...npmUpdate, kind: "pip" }]
    },
    {
      kind: "available",
      checkedAt: 200,
      lastUpdatedAt: null,
      updates: [{ ...npmUpdate, currentVersion: 1 }]
    },
    {
      kind: "available",
      checkedAt: 200,
      lastUpdatedAt: null,
      updates: [{ name: "x", kind: "npm", currentVersion: "1" }]
    },
    {
      kind: "updating",
      startedAt: 300,
      updates: [npmUpdate],
      phase: "unknown",
      sessionCount: 1
    },
    {
      kind: "updating",
      startedAt: 300,
      updates: [npmUpdate],
      phase: "installing",
      sessionCount: "1"
    },
    {
      kind: "error",
      attemptedAt: 400,
      lastCheckedAt: null,
      lastUpdatedAt: null,
      error: 123,
      updates: []
    },
    {
      kind: "error",
      attemptedAt: 400,
      lastCheckedAt: null,
      lastUpdatedAt: null,
      error: "boom",
      updates: [null]
    }
  ];
  for (const raw of invalid) {
    assert.equal(readPluginUpdateState(raw), null, `rechaza ${JSON.stringify(raw)}`);
  }
});

test("describePluginUpdatePhase describe las tres fases de actualización", () => {
  assert.equal(describePluginUpdatePhase("stopping_sessions"), "Cerrando sesiones…");
  assert.equal(describePluginUpdatePhase("installing"), "Instalando actualizaciones…");
  assert.equal(describePluginUpdatePhase("reopening_sessions"), "Reabriendo sesiones…");
});

test("PluginUpdateBanner usa switch exhaustivo y cubre los cinco estados", () => {
  const banner = source("client/src/components/PluginUpdateBanner.tsx");
  assert.match(banner, /switch\s*\(state\.kind\)/, "decide la vista por el discriminante explícito");
  assert.match(banner, /case "idle":/, "estado idle");
  assert.match(banner, /case "checking":/, "estado checking");
  assert.match(banner, /case "available":/, "estado available");
  assert.match(banner, /case "updating":/, "estado updating");
  assert.match(banner, /case "error":/, "estado error");
  const component = banner.slice(banner.indexOf("export default function PluginUpdateBanner"));
  assert.ok(component.length > 0, "exporta el componente por defecto");
  assert.doesNotMatch(component, /\bdefault\s*:/, "sin rama default: el switch es exhaustivo");

  assert.match(banner, /className="roam-plugin-banner/, "usa la tarjeta roam-plugin-banner");
  assert.match(banner, /role="status"/, "progreso anunciado como status");
  assert.match(banner, /role="alert"/, "error anunciado como alert");
  assert.match(banner, /Actualizar/, "botón Actualizar");
  assert.match(banner, /Reintentar/, "botón Reintentar");
  assert.match(banner, /btn-spring/, "los botones usan la animación del lenguaje Roam");
  assert.match(banner, /Actualizando plugins/, "título de progreso");
  assert.match(banner, /describePluginUpdatePhase\(state\.phase\)/, "muestra la fase en curso");
  assert.match(banner, /state\.updates\.length/, "muestra el número de actualizaciones pendientes");
  assert.match(banner, /currentVersion[\s\S]*latestVersion/, "lista versión actual y nueva por plugin");
  assert.match(banner, /state\.error/, "muestra el error del intento fallido");
  assert.match(banner, /onUpdate/, "conecta los botones con el callback recibido");
});

test("WorkspacesSection bloquea nuevas sesiones y reanudar mientras se actualizan plugins", () => {
  const section = source("client/src/components/WorkspacesSection.tsx");
  assert.match(section, /pluginsUpdating\s*=\s*false/, "acepta pluginsUpdating con valor por defecto");
  assert.match(section, /if\s*\(pluginsUpdating\)\s*return;/, "startSession sale temprano si se está actualizando");
  assert.match(
    section,
    /disabled=\{busyKey !== "" \|\| pluginsUpdating\}/,
    "deshabilita Nueva sesión y Reanudar durante la actualización"
  );
  assert.match(
    section,
    /disabled=\{busyKey !== "" \|\| pluginsUpdating \|\| alreadyOpen\}/,
    "deshabilita las sesiones previas durante la actualización"
  );
  assert.match(section, /Actualizando plugins…/, "actualiza el title cuando se está actualizando");
});

test("main.tsx consulta estado, escucha SSE plugins y monta el banner sobre WorkspacesSection", () => {
  const main = source("client/src/main.tsx");
  assert.match(main, /from "\.\/components\/PluginUpdateBanner"/, "importa el banner");
  assert.match(main, /useState<PluginUpdateState>/, "declara el estado de plugins");
  assert.match(main, /kind:\s*"idle"/, "arranca en idle");
  assert.match(main, /fetch\("\.\/plugins\/status"/, "consulta GET ./plugins/status");
  assert.match(main, /fetch\("\.\/plugins\/update"/, "aplica vía POST ./plugins/update");
  assert.match(main, /method:\s*"POST"/, "el apply usa POST");
  assert.match(main, /response\.status === 202/, "trata la respuesta 202 como actualización en curso");
  assert.match(main, /events\?quota=1&plugins=1/, "se suscribe al SSE de plugins");
  assert.match(main, /eventName === "plugins"/, "distingue el evento SSE plugins");
  assert.match(main, /readPluginUpdateState/, "valida los frames SSE y las respuestas antes de aplicarlos");
  assert.match(
    main,
    /startFallback[\s\S]*?fetchPluginUpdate\(\)/,
    "refresca el estado de plugins al entrar en modo fallback"
  );
  assert.match(
    main,
    /setInterval\(\(\) => \{ void refresh\(\); void fetchPluginUpdate\(\); \}, 5000\)/,
    "el polling de fallback refresca también el estado de plugins"
  );
  assert.match(
    main,
    /<PluginUpdateBanner[\s\S]{0,200}state=\{pluginUpdate\}[\s\S]{0,200}onUpdate=\{\(\) => void handleApplyPluginUpdates\(\)\}/,
    "monta el banner conectado al estado y al apply"
  );
  assert.match(
    main,
    /<PluginUpdateBanner[\s\S]*?<WorkspacesSection/,
    "el banner aparece antes de WorkspacesSection en roam-rail-scroll"
  );
  assert.match(
    main,
    /pluginsUpdating=\{pluginUpdate\.kind === "updating"\}/,
    "pasa el bloqueo de plugins a WorkspacesSection"
  );
});

test("roam.css define la tarjeta .roam-plugin-banner con tokens semánticos", () => {
  const css = source("client/src/roam.css");
  assert.match(css, /\.roam-plugin-banner\s*\{/, "define la tarjeta del banner");
  assert.match(css, /\.roam-plugin-banner[\s\S]*?var\(--surface\)/, "usa el token de superficie");
  assert.match(css, /\.roam-plugin-banner[\s\S]*?var\(--line\)/, "usa el token de borde");
  assert.match(css, /\.roam-plugin-banner[\s\S]*?var\(--ink/, "usa los tokens de tinta");
  assert.match(css, /\.roam-plugin-banner[\s\S]*?var\(--accent\)/, "usa el acento para la acción");
});
