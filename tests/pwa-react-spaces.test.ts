import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const clientDir = join(dirname(fileURLToPath(import.meta.url)), "..", "client", "src");

function source(name: string): string {
  const path = join(clientDir, name);
  assert.ok(existsSync(path), `${name} existe en la app React`);
  return readFileSync(path, "utf8");
}

test("the React app reads the live aggregate, not demo data", () => {
  const main = source("main.tsx");
  const auth = source("lib/auth-headers.ts");
  assert.match(main, /\/sessions/, "pide el agregado al daemon");
  assert.match(main, /authHeaders\(token\)/, "envía cabecera de autenticación cuando hay token");
  assert.match(auth, /Authorization:\s*`Bearer \$\{token\}`/, "authHeaders construye Bearer token cuando existe");
});

test("an empty aggregate guides instead of going mute", () => {
  const main = source("main.tsx");
  assert.match(main, /reinicia tus sesiones/i, "dice qué hacer cuando no publica nadie");
});

test("a wrong token re-asks instead of sulking", () => {
  const main = source("main.tsx");
  assert.match(main, /401/, "el 401 se distingue del resto");
  assert.match(main, /removeItem/, "el token malo se olvida");
  assert.match(main, /tokensave/, "y se puede pegar otro sin recargar");
});

test("a rejected token says so instead of looking like nothing happened", () => {
  const main = source("main.tsx");
  assert.match(
    main,
    /setAuthState\(\{\s*kind:\s*"token-required",\s*error:\s*"el servidor rechazó ese token/,
    "el rechazo queda como estado explícito en AuthState, no se traga"
  );
  assert.match(main, /role="alert"/, "y la pantalla del token lo anuncia");
});

test("a pasted token is remembered and the URL token still wins", () => {
  const main = source("main.tsx");
  assert.match(main, /get\("token"\)/, "el ?token= se lee");
  assert.match(main, /localStorage/, "y queda guardado en el teléfono");
});

test("reduced motion is respected without losing any state", () => {
  const cssPath = join(clientDir, "motion.css");
  assert.ok(existsSync(cssPath), "motion.css existe en la app React");
  const css = readFileSync(cssPath, "utf8");
  assert.match(css, /prefers-reduced-motion/, "respeta el ajuste del teléfono");
  assert.match(source("main.tsx"), /motion\.css/, "y la app lo carga");
});

test("the list root matches the visible height too", () => {
  const main = source("main.tsx");
  assert.match(main, /useVisualHeight|visual-height/, "la lista tampoco supone el viewport");
});

test("the list starts below the Dynamic Island too", () => {
  const main = source("main.tsx");
  assert.match(main, /safe-area-inset-top/, "la lista tampoco nace detrás de la isla");
});

test("the app never bounces outside its edges", () => {
  const cssPath = join(clientDir, "scroll.css");
  assert.ok(existsSync(cssPath), "scroll.css existe en la app React");
  const css = readFileSync(cssPath, "utf8");
  assert.match(css, /overscroll-behavior:\s*none/, "sin goma en los bordes");
  assert.match(css, /overflow:\s*hidden/, "el body no hace scroll");
  assert.ok(!/body\s*{[^}]*position:\s*fixed/.test(css), "el body no es fijo: Safari lo resuelve mal con su barra");
  assert.match(css, /--canvas|#0d0d12|#111/i, "el fondo es el del lienzo, no blanco");
  const main = source("main.tsx");
  assert.match(main, /scroll\.css/, "y la app lo carga");
  assert.match(main, /overflow-y-auto/, "la lista hace scroll adentro, no en el body");
});

test("the app looks for updates and offers one-tap reload", () => {
  const main = source("main.tsx");
  assert.match(main, /registration\.update|\.update\(\)/, "busca worker nuevo al volver y cada tanto");
  assert.match(main, /controllerchange/, "detecta cuando toma control otro worker");
  assert.match(main, /Actualizar|reload/, "y actualizar es un toque, no un ritual");
});

test("the sidebar footer holds only the theme toggle", () => {
  const main = source("main.tsx");
  const footer = main.slice(main.indexOf('<footer className="roam-foot">'), main.indexOf("</footer>"));
  assert.match(footer, /ThemeToggle/, "el pie del rail solo lleva el botón de tema");
  assert.doesNotMatch(footer, /APP_VERSION|roam-foot-version|roam-foot-mark/, "sin marca ni versión en el pie");
});

test("live sessions render as Task Rows grouped by project", () => {
  const main = source("main.tsx");
  assert.match(main, /TaskRows/, "las sesiones se pintan con Task Rows");
  assert.match(main, /groupByProject|joinSpacesWithSessions/, "agrupadas por proyecto como hoy");
});
