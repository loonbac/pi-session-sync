import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { openApp, probeOutput, serveShell, settledInject } from "./helpers/app-probe.js";

// Step 2 of the AGENTS.md §7 (Lauren Tan) correction tree: the recurrent
// defect was presenting screenshots taken mid-entrance-animation (blurred /
// faded anim-* elements) as visual evidence. Step 1 (redesign) lives in
// `settledInject` in tests/helpers/app-probe.ts; this test is the check that
// fails if a probe captures an unsettled frame again.

const SESSION = {
  app: "pi-session-sync",
  sessionId: "settled-probe-session",
  name: "sesion settled prueba",
  cwd: "/tmp",
  provider: "probe",
  model: "probe",
  activity: "idle",
  startedAt: 1,
  approvals: [],
  source: "published",
  reachable: true
};

test("probe settled: con settledInject la animacion de entrada termina instantanea (opacity 1, sin blur)", async () => {
  const harness = await serveShell(
    (path) => {
      if (path === "/sessions") return { status: 200, body: { sessions: [SESSION], subagents: 0, daemonHost: "probe" } };
      if (path === "/workspaces") return { status: 200, body: { workspaces: [] } };
      if (path === "/thread") return { status: 200, body: { entries: [], todos: [] } };
      if (path === "/home-agent") return { status: 200, body: { session: null, conversations: [] } };
      if (path === "/quota" || path === "/plugins/status") return { status: 200, body: {} };
      if (path === "/client-errors") return { status: 201, body: { id: "err-settled", receivedAt: new Date().toISOString() } };
      return null;
    },
    settledInject(`
<script>
(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const out = {};
  for (let i = 0; i < 80; i++) {
    if (document.body.innerText.includes("sesion settled prueba")) break;
    await sleep(100);
  }
  // Elemento centinela con la clase de entrada real del producto: con el
  // estilo settled inyectado su animacion debe completar al instante
  // (opacity 1, sin blur), no quedar a mitad de vuelo.
  const sentinel = document.createElement("div");
  sentinel.className = "anim-panel-enter";
  sentinel.textContent = "settled sentinel";
  document.body.appendChild(sentinel);
  await sleep(300);
  const cs = getComputedStyle(sentinel);
  out.animationDuration = cs.animationDuration;
  out.opacity = cs.opacity;
  out.filter = cs.filter;
  out.className = sentinel.className;
  out.boundaryShown = document.body.innerText.includes("Ocurrió un error en la aplicación");
  const pre = document.createElement("pre");
  pre.id = "probe-output";
  pre.textContent = JSON.stringify(out);
  document.body.appendChild(pre);
})();
</script>`)
  );
  try {
    const dom = await openApp({ base: harness.base, query: "?token=token-settled", virtualTimeBudgetMs: 20000, timeoutMs: 60_000 });
    const out = probeOutput<{
      animationDuration?: string;
      opacity?: string;
      filter?: string;
      className?: string;
      boundaryShown?: boolean;
    }>(dom);
    assert.equal(out.boundaryShown, false, "sin pantalla de error");
    assert.ok(out.className, "hay un elemento con anim-* medido");
    const seconds = Number.parseFloat(out.animationDuration ?? "999");
    assert.ok(seconds <= 0.001, `la animacion de entrada esta congelada (duration=${out.animationDuration}), no a medio vuelo`);
    assert.equal(out.opacity, "1", "opacidad final, no el frame intermedio de la animacion");
    assert.ok((out.filter ?? "").startsWith("none"), `sin blur residual (filter=${out.filter})`);
  } finally {
    await harness.close();
  }
});

test("el harness exporta settledInject y la skill lo exige", () => {
  const probe = readFileSync(resolve(process.cwd(), "tests/helpers/app-probe.ts"), "utf8");
  assert.match(probe, /export function settledInject/, "app-probe rediseñado: captura settled por defecto");
  const skill = readFileSync(resolve(process.cwd(), "skills/pwa-device-matrix/SKILL.md"), "utf8");
  assert.match(skill, /settledInject/, "la skill de matriz exige capturas settled");
});
