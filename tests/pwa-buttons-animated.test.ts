import test from "node:test";
import assert from "node:assert/strict";
import { openApp, probeOutput, serveShell } from "./helpers/app-probe.js";

// Ninguna acción queda sin animación: se abre la app real en Chromium y se
// mide el estilo computado de TODOS los botones del listado, del selector de
// workspace y de la card armada para eliminar.

const SESSION = {
  app: "pi-session-sync",
  sessionId: "s1",
  name: "sesion de prueba",
  cwd: "/home/loonbac/Proyectos/port",
  provider: "opencode-go",
  model: "deepseek",
  activity: "idle",
  startedAt: 1_700_000_000,
  approvals: [],
  source: "published"
};

const WORKSPACE = {
  id: "w1",
  name: "port",
  path: "/home/loonbac/Proyectos/port",
  createdAt: 1_700_000_000
};

const INJECT = `
<script>
(async () => {
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const isAnimated = (el) => {
    const cs = getComputedStyle(el);
    const transition = cs.transitionDuration.split(",").some((part) => parseFloat(part) > 0);
    const animation =
      cs.animationName && cs.animationName !== "none" && parseFloat(cs.animationDuration) > 0;
    return transition || animation;
  };
  const buttons = () =>
    Array.from(document.querySelectorAll("button")).map((b) => ({
      label: (b.getAttribute("aria-label") || b.textContent || "").trim().slice(0, 40),
      animated: isAnimated(b)
    }));

  await wait(700);
  const list = buttons();

  const nuevo = Array.from(document.querySelectorAll("button")).find((b) =>
    (b.textContent || "").includes("Nuevo workspace")
  );
  if (nuevo) nuevo.click();
  await wait(500);
  const picker = buttons();

  const cerrar = Array.from(document.querySelectorAll("button")).find((b) =>
    (b.getAttribute("aria-label") || "").toLowerCase().includes("cerrar")
  );
  if (cerrar) cerrar.click();
  await wait(200);

  const row = Array.from(document.querySelectorAll("li")).find((li) =>
    (li.textContent || "").includes("port")
  );
  let progress = null;
  if (row) {
    row.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerType: "touch", clientX: 5, clientY: 5 }));
    await wait(750);
    const bar = document.querySelector(".workspace-delete-progress");
    if (bar) {
      const cs = getComputedStyle(bar);
      progress = {
        present: true,
        animation: cs.animationName,
        duration: parseFloat(cs.animationDuration),
        origin: cs.transformOrigin
      };
    } else {
      progress = { present: false, animation: "", duration: 0, origin: "" };
    }
    row.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, pointerType: "touch", clientX: 5, clientY: 5 }));
  }

  const out = document.createElement("pre");
  out.id = "probe-output";
  out.textContent = JSON.stringify({ list, picker, progress });
  document.body ? document.body.appendChild(out) : null;
})();
</script>`;

interface ButtonReport {
  label: string;
  animated: boolean;
}

interface Probe {
  list: ButtonReport[];
  picker: ButtonReport[];
  progress: { present: boolean; animation: string; duration: number; origin: string } | null;
}

let harness: Awaited<ReturnType<typeof serveShell>> | null = null;
let cached: Probe | null = null;

async function measure(): Promise<Probe> {
  if (cached) return cached;
  harness = await serveShell(
    (path) =>
      path === "/sessions"
        ? { status: 200, body: { sessions: [SESSION], subagents: 0 } }
        : path === "/workspaces"
        ? { status: 200, body: { workspaces: [WORKSPACE] } }
        : path === "/folders"
        ? {
            status: 200,
            body: {
              path: "/home/loonbac/Proyectos",
              parent: "/home/loonbac",
              entries: [{ name: "port", path: "/home/loonbac/Proyectos/port", isGit: true }]
            }
          }
        : path === "/thread"
        ? { status: 200, body: { entries: [] } }
        : null,
    INJECT
  );
  const dom = await openApp({ base: harness.base, query: "" });
  cached = probeOutput<Probe>(dom);
  return cached;
}

test.after(async () => {
  await harness?.close();
});

test("every button rendered in the list view is animated", async () => {
  const probe = await measure();
  assert.ok(probe.list.length > 0, "la vista renderiza botones");
  const still = probe.list.filter((button) => !button.animated);
  assert.deepEqual(still, [], `botones sin animación: ${JSON.stringify(still)}`);
});

test("every button of the workspace picker is animated", async () => {
  const probe = await measure();
  const still = probe.picker.filter((button) => !button.animated);
  assert.deepEqual(still, [], `botones sin animación en el selector: ${JSON.stringify(still)}`);
});

test("holding a workspace shows the left-to-right delete progress line", async () => {
  const probe = await measure();
  assert.ok(probe.progress, "el workspace port está en la lista");
  assert.equal(probe.progress.present, true, "la línea de carga aparece al mantener presionado");
  assert.equal(probe.progress.animation, "workspace-delete-fill", "anima el llenado");
  assert.ok(probe.progress.duration >= 1, "dura el tiempo de mantener presionado");
  assert.match(probe.progress.origin, /^0(px|%)/, "crece desde la izquierda");
});
