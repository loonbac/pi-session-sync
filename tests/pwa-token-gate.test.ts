import test from "node:test";
import assert from "node:assert/strict";
import { alertText, openApp, serveShell } from "./helpers/app-probe.js";

// La puerta del token, medida en la app REAL que se sirve: el shell
// desplegado en pwa/ con un /sessions que responde lo que decidamos.
//
// El defecto que cubre: al guardar un token rechazado la app volvía a pedir
// el token en silencio, así que el botón «Guardar» parecía no hacer nada.
// Un pin estructural no lo ve: hace falta mirar lo que el usuario ve.

const SESSION = {  app: "pi-session-sync",
  sessionId: "token-probe-session",
  name: "sesion de prueba",
  cwd: "/tmp",
  provider: "probe",
  model: "probe",
  activity: "idle",
  startedAt: 1,
  approvals: [],
  source: "published",
  reachable: true
};

test("un token rechazado se dice en pantalla, no se traga en silencio", async () => {
  // Solo /sessions y /thread son API: el resto de rutas tienen que caer en el
  // shell desplegado, o Chromium recibiría JSON en vez de la app.
  const harness = await serveShell((path) =>
    path === "/sessions"
      ? { status: 401, body: { error: "unauthorized" } }
      : path === "/thread"
      ? { status: 200, body: { entries: [] } }
      : null
  );
  try {
    const dom = await openApp({ base: harness.base, query: "?token=token-rechazado" });
    assert.match(dom, /id="tokenbox"/, "vuelve a pedir el token: el malo no se guarda");
    const message = alertText(dom);
    assert.ok(message !== null, "hay un aviso visible (role=alert) cuando el servidor rechaza el token");
    assert.ok((message ?? "").length > 0, "y el aviso dice algo, no es un hueco vacío");
  } finally {
    await harness.close();
  }
});

test("un token aceptado entra al listado y no muestra ningún aviso", async () => {
  const harness = await serveShell((path) =>
    path === "/sessions"
      ? { status: 200, body: { sessions: [SESSION], subagents: 0 } }
      : path === "/workspaces"
      ? { status: 200, body: { workspaces: [] } }
      : path === "/thread"
      ? { status: 200, body: { entries: [] } }
      : null
  );
  try {
    const dom = await openApp({ base: harness.base, query: "?token=token-bueno" });
    assert.ok(!dom.includes('id="tokenbox"'), "con el token bueno la puerta queda atrás");
    assert.match(dom, /sesion de prueba/, "y se ve la sesión que publica el daemon");
    assert.equal(alertText(dom), null, "sin aviso cuando no hay rechazo");
  } finally {
    await harness.close();
  }
});

test("sin token pero con sesión aceptada por Cloudflare Access entra directo sin pedir token", async () => {
  const harness = await serveShell((path) =>
    path === "/sessions"
      ? { status: 200, body: { sessions: [SESSION], subagents: 0 } }
      : path === "/workspaces"
      ? { status: 200, body: { workspaces: [] } }
      : path === "/thread"
      ? { status: 200, body: { entries: [] } }
      : null
  );
  try {
    const dom = await openApp({ base: harness.base });
    assert.ok(!dom.includes('id="tokenbox"'), "sin token en URL ni localStorage, no muestra la puerta si el edge ya autenticó");
    assert.match(dom, /sesion de prueba/, "y muestra las sesiones directamente");
    assert.equal(alertText(dom), null, "sin aviso de rechazo");
  } finally {
    await harness.close();
  }
});

test("sin token y con 401 del servidor muestra la puerta del token sin falso aviso de rechazo", async () => {
  const harness = await serveShell((path) =>
    path === "/sessions"
      ? { status: 401, body: { error: "unauthorized" } }
      : path === "/thread"
      ? { status: 200, body: { entries: [] } }
      : null
  );
  try {
    const dom = await openApp({ base: harness.base });
    assert.match(dom, /id="tokenbox"/, "sin sesión en el edge, pide el token normalmente");
    assert.equal(alertText(dom), null, "sin mostrar error antes de que el usuario intente un token");
  } finally {
    await harness.close();
  }
});
