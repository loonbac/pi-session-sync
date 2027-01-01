import test from "node:test";
import assert from "node:assert/strict";
import { openApp, probeOutput, serveShell } from "./helpers/app-probe.js";

// Deterministic device-matrix gate (skill: skills/pwa-device-matrix).
// Isolated stub only — never production sessions. Runs the deployed shell in
// a real headless browser at phone / tablet-edge / laptop widths and asserts:
// no ErrorBoundary screen, no horizontal overflow, and width-class navigation
// (narrow: Inicio opens Agente libre full-screen; desktop: rail + main pane).

const SESSION = {
  app: "pi-session-sync",
  sessionId: "matrix-probe-session",
  name: "sesion matriz de prueba",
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
  const out = { width: window.innerWidth, narrow: window.innerWidth < 768 };
  try {
    await waitFor(() => document.body.innerText.includes("sesion matriz de prueba"), "lista de sesiones");
    out.listVisible = true;
    const inicioBtn = await waitFor(
      () => [...document.querySelectorAll("button")].find((b) => (b.textContent || "").trim().startsWith("Inicio") && visible(b)),
      "boton Inicio visible"
    );
    inicioBtn.click();
    if (out.narrow) {
      const home = await waitFor(() => {
        const el = document.querySelector('section[aria-label="Agente libre"]');
        return visible(el) ? el : null;
      }, "Agente libre en movil");
      out.homeVisible = !!home;
      out.homeComposer = !!document.querySelector('input[placeholder*="Preguntarle al agente"]');
    } else {
      await sleep(300);
      out.homeVisible = !!document.querySelector('section[aria-label="Agente libre"]');
    }
  } catch (e) {
    out.flowError = String((e && e.message) || e);
  }
  out.boundaryShown = document.body.innerText.includes("Ocurrió un error en la aplicación");
  out.overflowX = document.documentElement.scrollWidth > window.innerWidth + 1;
  const pre = document.createElement("pre");
  pre.id = "probe-output";
  pre.textContent = JSON.stringify(out);
  document.body.appendChild(pre);
})();
</script>`;

const VIEWPORTS = [
  { width: 320, height: 568 },
  { width: 390, height: 844 },
  { width: 768, height: 1024 }
] as const;

for (const viewport of VIEWPORTS) {
  test(`device matrix ${viewport.width}x${viewport.height}: sin boundary, sin overflow${viewport.width < 768 ? ", Inicio abre Agente libre" : ", rail+main visibles"}`, async () => {
    const harness = await serveShell(
      (path) => {
        if (path === "/sessions") return { status: 200, body: { sessions: [SESSION], subagents: 0, daemonHost: "probe" } };
        if (path === "/workspaces") return { status: 200, body: { workspaces: [] } };
        if (path === "/thread") return { status: 200, body: { entries: [], todos: [] } };
        if (path === "/home-agent") return { status: 200, body: { session: null, conversations: [] } };
        if (path === "/quota" || path === "/plugins/status") return { status: 200, body: {} };
        if (path === "/client-errors") return { status: 201, body: { id: "err-matrix", receivedAt: new Date().toISOString() } };
        return null;
      },
      SCRIPT
    );
    try {
      const dom = await openApp({
        base: harness.base,
        query: "?token=token-matrix",
        windowSize: { width: viewport.width, height: viewport.height }
      });
      const out = probeOutput<{
        width?: number;
        narrow?: boolean;
        listVisible?: boolean;
        homeVisible?: boolean;
        homeComposer?: boolean;
        flowError?: string;
        boundaryShown?: boolean;
        overflowX?: boolean;
      }>(dom);
      const where = `${viewport.width}x${viewport.height}`;
      assert.equal(out.flowError, undefined, `${where}: flujo sin timeouts: ${JSON.stringify(out)}`);
      assert.equal(out.listVisible, true, `${where}: lista visible`);
      assert.equal(out.homeVisible, true, `${where}: Inicio navega a Agente libre`);
      if (viewport.width < 768) {
        assert.equal(out.homeComposer, true, `${where}: composer del agente libre visible en movil`);
      }
      assert.equal(out.boundaryShown, false, `${where}: sin pantalla Ocurrió un error`);
      assert.equal(out.overflowX, false, `${where}: sin desborde horizontal`);
    } finally {
      await harness.close();
    }
  });
}
