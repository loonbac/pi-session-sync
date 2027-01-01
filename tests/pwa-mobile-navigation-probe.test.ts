import test from "node:test";
import assert from "node:assert/strict";
import { openApp, probeOutput, serveShell } from "./helpers/app-probe.js";

// E2E aislado en viewport móvil (390x844): sirve el shell REAL de pwa/ con un
// stub de API (cero sesiones reales), y recorre: lista -> Inicio -> volver ->
// sesión -> volver. Cubre el defecto "el botón Inicio no manda a ningún lado
// en el celular" (HomeView vivía en .roam-desktop-main, oculto en móvil) y
// verifica que no aparezca la pantalla de ErrorBoundary ni desborde horizontal.

const SESSION = {
  app: "pi-session-sync",
  sessionId: "mobile-probe-session",
  name: "sesion movil de prueba",
  cwd: "/tmp",
  provider: "probe",
  model: "probe",
  activity: "idle",
  startedAt: 1,
  approvals: [],
  source: "published",
  reachable: true
};

const SCRIPT = `
<script>
window.__probeErrors = [];
window.addEventListener("error", (e) => window.__probeErrors.push(String(e.message || "error")));
(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const visible = (el) => !!el && el.getBoundingClientRect().width > 0 && el.getBoundingClientRect().height > 0;
  const waitFor = async (fn, label) => {
    for (let i = 0; i < 40; i++) {
      const v = fn();
      if (v) return v;
      await sleep(100);
    }
    throw new Error("timeout esperando: " + label);
  };
  const byText = (sel, text) => [...document.querySelectorAll(sel)].find((el) => (el.textContent || "").includes(text));
  const out = {};
  try {
    const inicioBtn = await waitFor(() => [...document.querySelectorAll("button")].find((b) => (b.textContent || "").trim().startsWith("Inicio")), "boton Inicio");
    out.listVisible = visible(inicioBtn) && document.body.innerText.includes("sesion movil de prueba");

    inicioBtn.click();
    const homeSection = await waitFor(() => {
      const el = document.querySelector('section[aria-label="Agente libre"]');
      return visible(el) ? el : null;
    }, "HomeView Agente libre");
    out.homeVisible = !!homeSection;
    out.homeComposer = !!document.querySelector('input[placeholder*="Preguntarle al agente"]');

    const backFromHome = await waitFor(() => document.querySelector('button[aria-label="Volver a sesiones"]'), "volver desde Inicio");
    backFromHome.click();
    await waitFor(() => [...document.querySelectorAll("button")].find((b) => (b.textContent || "").trim().startsWith("Inicio") && visible(b)), "lista tras volver de Inicio");
    out.backToList = true;

    const row = await waitFor(() => byText("button, [role=button]", "sesion movil de prueba"), "fila de sesion");
    row.click();
    const chatBack = await waitFor(() => document.querySelector('button[aria-label="Volver a sesiones"]'), "volver desde chat");
    out.chatVisible = visible(chatBack);
    chatBack.click();
    await waitFor(() => [...document.querySelectorAll("button")].find((b) => (b.textContent || "").includes("sesion movil de prueba") && visible(b)), "lista tras volver del chat");
    out.backFromChat = true;
  } catch (e) {
    out.flowError = String(e && e.message || e);
  }
  out.boundaryShown = document.body.innerText.includes("Ocurrió un error en la aplicación");
  out.overflowX = document.documentElement.scrollWidth > window.innerWidth + 1;
  out.errors = window.__probeErrors.slice(0, 5);
  const pre = document.createElement("pre");
  pre.id = "probe-output";
  pre.textContent = JSON.stringify(out);
  document.body.appendChild(pre);
})();
</script>`;

test("movil: Inicio abre el agente libre, volver regresa a la lista y la sesion abre y vuelve sin boundary ni overflow", async () => {
  const harness = await serveShell(
    (path) => {
      if (path === "/sessions") return { status: 200, body: { sessions: [SESSION], subagents: 0, daemonHost: "probe" } };
      if (path === "/workspaces") return { status: 200, body: { workspaces: [] } };
      if (path === "/thread") return { status: 200, body: { entries: [], todos: [] } };
      if (path === "/home-agent") return { status: 200, body: { session: null, conversations: [] } };
      if (path === "/quota" || path === "/plugins/status") return { status: 200, body: {} };
      if (path === "/client-errors") return { status: 201, body: { id: "err-probe", receivedAt: new Date().toISOString() } };
      return null;
    },
    SCRIPT
  );
  try {
    const dom = await openApp({
      base: harness.base,
      query: "?token=token-movil",
      windowSize: { width: 390, height: 844 }
    });
    const out = probeOutput<{
      listVisible?: boolean;
      homeVisible?: boolean;
      homeComposer?: boolean;
      backToList?: boolean;
      chatVisible?: boolean;
      backFromChat?: boolean;
      flowError?: string;
      boundaryShown?: boolean;
      overflowX?: boolean;
      errors?: string[];
    }>(dom);
    assert.equal(out.flowError, undefined, `flujo móvil completo sin timeouts: ${JSON.stringify(out)}`);
    assert.equal(out.listVisible, true, "la lista de sesiones se ve en móvil");
    assert.equal(out.homeVisible, true, "Inicio abre Agente libre en móvil (antes: botón muerto)");
    assert.equal(out.homeComposer, true, "el composer del agente libre está visible");
    assert.equal(out.backToList, true, "volver desde Inicio regresa a la lista");
    assert.equal(out.chatVisible, true, "al tocar la sesión se abre el chat");
    assert.equal(out.backFromChat, true, "volver del chat regresa a la lista");
    assert.equal(out.boundaryShown, false, "no aparece la pantalla Ocurrió un error");
    assert.equal(out.overflowX, false, "sin desborde horizontal a 390px");
  } finally {
    await harness.close();
  }
});
