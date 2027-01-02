import test from "node:test";
import assert from "node:assert/strict";
import { openApp, probeOutput, serveShell } from "./helpers/app-probe.js";

// Regresión: la conversación del agente libre muerta por un reinicio del
// daemon debe seguir apareciendo en Inicio como conversación reciente
// (desde /home-agent persistido), y tocarla debe reanudarla vía
// POST /home-agent/start {resumeSessionId} y abrir el chat.

const SESSION_ID = "home-offline-1";
const LIVE_SESSION = {
  app: "pi-session-sync",
  sessionId: SESSION_ID,
  name: "Charla anterior importante",
  cwd: "/home/loonbac",
  provider: "probe",
  model: "probe",
  activity: "idle",
  startedAt: 1_700_000_000,
  approvals: [],
  source: "published",
  reachable: true
};

test("Inicio lista la conversacion offline persistida y al tocarla la reanuda y abre el chat", async () => {
  let started = false;
  const harness = await serveShell(
    (path) => {
      if (path === "/sessions")
        return {
          status: 200,
          body: { sessions: started ? [LIVE_SESSION] : [], subagents: 0, daemonHost: "probe" }
        };
      if (path === "/workspaces") return { status: 200, body: { workspaces: [] } };
      if (path === "/home-agent")
        return {
          status: 200,
          body: {
            sessionId: SESSION_ID,
            live: started,
            conversations: [
              { sessionId: SESSION_ID, live: started, name: "Charla anterior importante", updatedAt: 1_700_000_000_000 }
            ]
          }
        };
      if (path === "/home-agent/start") {
        started = true;
        return { status: 200, body: { sessionId: SESSION_ID, workspaceId: "home", mode: "resume" } };
      }
      if (path === "/thread") return { status: 200, body: { entries: [], todos: [] } };
      if (path === "/quota" || path === "/plugins/status") return { status: 200, body: {} };
      if (path === "/client-errors") return { status: 201, body: { id: "err-home", receivedAt: new Date().toISOString() } };
      return null;
    },
    `<script>
(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const visible = (el) => !!el && el.getBoundingClientRect().width > 0 && el.getBoundingClientRect().height > 0;
  const waitFor = async (fn, label) => {
    for (let i = 0; i < 120; i++) { const v = fn(); if (v) return v; await sleep(100); }
    throw new Error("timeout esperando: " + label);
  };
  const out = {};
  try {
    const inicioBtn = await waitFor(
      () => [...document.querySelectorAll("button")].find((b) => (b.textContent || "").trim().startsWith("Inicio")),
      "boton Inicio en la lista movil"
    );
    inicioBtn.click();
    const section = await waitFor(() => {
      const el = document.querySelector('section[aria-label="Conversaciones anteriores"]');
      return visible(el) ? el : null;
    }, "seccion Conversaciones anteriores");
    out.sectionVisible = !!section;
    const row = await waitFor(
      () => [...document.querySelectorAll("button")].find((b) => (b.textContent || "").includes("Charla anterior importante")),
      "fila de conversacion offline"
    );
    out.rowVisible = visible(row);
    const rowLi = row.closest("li");
    const persBtn = [...document.querySelectorAll("button")].find((b) => (b.textContent || "").trim() === "Persistente");
    if (rowLi && persBtn) {
      const liRect = rowLi.getBoundingClientRect();
      const persRect = persBtn.getBoundingClientRect();
      const rowRect = row.getBoundingClientRect();
      out.chipsInsideRow = persRect.right <= liRect.right + 1 && persRect.left >= liRect.left - 1;
      out.sameLineGap = Math.abs(rowRect.top - persRect.top) < 4 ? Math.round(persRect.left - rowRect.right) : -1;
      // Hover coverage (regresion del usuario): el fondo hover vive en el li
      // contenedor completo y NO en el boton interior; en reposo su fondo es
      // transparente para que el :hover pinte toda la fila de una vez.
      out.liHasHover = rowLi.className.includes("hover:bg-hover");
      out.buttonHasHover = row.className.includes("hover:bg-hover");
      out.liBgRest = getComputedStyle(rowLi).backgroundColor;
      // Sin btn-spring en el boton interior: su :hover scale(1.06) lo
      // desbordaba a la izquierda (la "V" fuera del fondo) y a la derecha
      // invadiendo el chip Persistente.
      out.buttonHasSpring = row.className.includes("btn-spring");
    }
    row.click();
    await waitFor(
      () => document.body.innerText.includes("Charla anterior importante") && !!document.querySelector('button[aria-label="Volver a sesiones"]'),
      "chat tras reanudar"
    );
    out.resumedToChat = true;
    out.startCalled = true;
  } catch (e) {
    out.flowError = String((e && e.message) || e);
  }
  out.boundaryShown = document.body.innerText.includes("Ocurrió un error en la aplicación");
  const pre = document.createElement("pre");
  pre.id = "probe-output";
  pre.textContent = JSON.stringify(out);
  document.body.appendChild(pre);
})();
</script>`
  );
  try {
    const dom = await openApp({ base: harness.base, query: "?token=token-home", windowSize: { width: 390, height: 844 }, virtualTimeBudgetMs: 20000, timeoutMs: 60_000 });
    const out = probeOutput<{
      sectionVisible?: boolean;
      rowVisible?: boolean;
      chipsInsideRow?: boolean;
      sameLineGap?: number;
      liHasHover?: boolean;
      buttonHasHover?: boolean;
      liBgRest?: string;
      buttonHasSpring?: boolean;
      resumedToChat?: boolean;
      flowError?: string;
      boundaryShown?: boolean;
    }>(dom);
    assert.equal(out.flowError, undefined, JSON.stringify(out));
    assert.equal(out.sectionVisible, true, "Conversaciones anteriores se muestra aunque la sesion no este viva");
    assert.equal(out.rowVisible, true, "la conversacion offline tiene fila visible");
    assert.equal(out.chipsInsideRow, true, "los chips de modo quedan dentro del rectangulo de la fila (hover completo)");
    assert.ok((out.sameLineGap ?? -1) === -1 || out.sameLineGap >= 4, "gap limpio entre la fecha y el chip Persistente en la misma linea");
    assert.equal(out.liHasHover, true, "el hover esta en el li contenedor de toda la fila");
    assert.equal(out.buttonHasHover, false, "el boton interior NO tiene hover propio (no recorta el fondo)");
    assert.equal(out.liBgRest, "rgba(0, 0, 0, 0)", "en reposo el fondo de la fila es transparente y el :hover lo pinta completo");
    assert.equal(out.buttonHasSpring, false, "sin btn-spring: su scale(1.06) al hover desborda el titulo y la fecha sobre los chips");
    assert.equal(out.resumedToChat, true, "tocarla la reanuda y abre el chat");
    assert.equal(out.boundaryShown, false, "sin pantalla de error");
    assert.equal(started, true, "el servidor recibio POST /home-agent/start");
  } finally {
    await harness.close();
  }
});

test("Inicio lista la conversacion offline tambien con auth por cookie (sin token en la URL)", async () => {
  const harness = await serveShell(
    (path) => {
      if (path === "/sessions") return { status: 200, body: { sessions: [], subagents: 0, daemonHost: "probe" } };
      if (path === "/workspaces") return { status: 200, body: { workspaces: [] } };
      if (path === "/home-agent")
        return {
          status: 200,
          body: {
            sessionId: SESSION_ID,
            live: false,
            conversations: [
              { sessionId: SESSION_ID, live: false, name: "Charla anterior importante", updatedAt: 1_700_000_000_000 }
            ]
          }
        };
      if (path === "/thread") return { status: 200, body: { entries: [], todos: [] } };
      if (path === "/quota" || path === "/plugins/status") return { status: 200, body: {} };
      if (path === "/client-errors") return { status: 201, body: { id: "err-home2", receivedAt: new Date().toISOString() } };
      return null;
    },
    `<script>
(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const out = {};
  try {
    for (let i = 0; i < 120; i++) {
      const el = document.querySelector('section[aria-label="Conversaciones anteriores"]');
      if (el && el.getBoundingClientRect().width > 0) { out.sectionVisible = true; break; }
      await sleep(100);
    }
    if (!out.sectionVisible) throw new Error("sin seccion de conversaciones (auth cookie?)");
  } catch (e) { out.flowError = String((e && e.message) || e); }
  const pre = document.createElement("pre"); pre.id = "probe-output"; pre.textContent = JSON.stringify(out); document.body.appendChild(pre);
})();
</script>`
  );
  try {
    const dom = await openApp({ base: harness.base, query: "", virtualTimeBudgetMs: 20000, timeoutMs: 60_000 });
    const out = probeOutput<{ sectionVisible?: boolean; flowError?: string }>(dom);
    assert.equal(out.flowError, undefined, JSON.stringify(out));
    assert.equal(out.sectionVisible, true, "con Access (sin token) Inicio pide /home-agent y lista la offline");
  } finally {
    await harness.close();
  }
});
