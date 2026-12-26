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
  const railHead = document.querySelector(".roam-rail-head");
  const mainTopbar = document.querySelector(".roam-main-topbar");
  const topbarAlign =
    railHead && mainTopbar
      ? {
          railBottom: Math.round(railHead.getBoundingClientRect().bottom * 100) / 100,
          mainBottom: Math.round(mainTopbar.getBoundingClientRect().bottom * 100) / 100
        }
      : null;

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

  const hold = document.querySelector('button[aria-label="Workspace port"]');
  let early = null;
  let progress = null;
  if (hold) {
    hold.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerType: "touch", button: 0, pointerId: 1, clientX: 5, clientY: 5 }));
    await wait(300);
    const earlyFill = hold.querySelector(':scope > span[aria-hidden]');
    early = {
      state: hold.getAttribute("data-state") || "",
      width: earlyFill ? earlyFill.getBoundingClientRect().width : 0,
      label: (hold.textContent || "").trim().slice(0, 60)
    };
    await wait(650);
    const fill = hold.querySelector(':scope > span[aria-hidden]');
    progress = {
      present: hold.getAttribute("data-state") === "holding",
      animation: fill ? getComputedStyle(fill).backgroundColor : "",
      duration: fill ? fill.getBoundingClientRect().width : 0,
      origin: hold.getAttribute("data-state") || "",
      label: (hold.textContent || "").trim().slice(0, 60),
      hasFill: Boolean(fill)
    };
    hold.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, pointerType: "touch", button: 0, pointerId: 1 }));
  }

  const out = document.createElement("pre");
  out.id = "probe-output";
  out.textContent = JSON.stringify({ list, topbarAlign, picker, early, progress });
  document.body ? document.body.appendChild(out) : null;
})();
</script>`;

interface ButtonReport {
  label: string;
  animated: boolean;
}

interface Probe {
  list: ButtonReport[];
  topbarAlign: {
    railBottom: number;
    mainBottom: number;
  } | null;
  picker: ButtonReport[];
  early: {
    state: string;
    width: number;
    label: string;
  } | null;
  progress: {
    present: boolean;
    animation: string;
    duration: number;
    origin: string;
    label: string;
    hasFill: boolean;
  } | null;
}

let cached: Probe | null = null;

async function measure(): Promise<Probe> {
  if (cached) return cached;
  const harness = await serveShell(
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
  try {
    const dom = await openApp({ base: harness.base, query: "" });
    cached = probeOutput<Probe>(dom);
    return cached;
  } finally {
    await harness.close();
  }
}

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

test("holding a workspace waits for the hold delay before starting the HoldButton fill", async () => {
  const probe = await measure();
  assert.ok(probe.early, "el workspace port está en la lista");
  assert.notEqual(
    probe.early.state,
    "holding",
    "un toque breve (300 ms) todavía no entra en estado holding ni intenta borrar"
  );
  assert.equal(probe.early.width, 0, "el relleno rojo no arranca durante la espera mínima");
  assert.ok(probe.progress, "el workspace port sigue montado tras pasar el umbral");
  assert.equal(probe.progress.present, true, "el botón entra en estado holding tras mantener el mínimo");
  assert.equal(probe.progress.origin, "holding");
  assert.match(probe.progress.animation, /oklch\(0\.4815 0\.1571 25\)|rgb\(220, 38, 38\)/, "el relleno es rojo");
  assert.equal(probe.progress.hasFill, true, "el relleno knockout está montado");
  assert.match(probe.progress.label, /Mantén presionado…/, "muestra la etiqueta de mantener presionado");
});

test("the sidebar title hairline and the right main topbar hairline align to the exact pixel", async () => {
  const probe = await measure();
  assert.ok(probe.topbarAlign, "ambas cabeceras (.roam-rail-head y .roam-main-topbar) están visibles en escritorio");
  assert.equal(
    probe.topbarAlign.railBottom,
    probe.topbarAlign.mainBottom,
    "la línea inferior del título lateral y la barra derecha deben coincidir al píxel"
  );
});
