import test from "node:test";
import assert from "node:assert/strict";
import { openApp, probeOutput, serveShell } from "./helpers/app-probe.js";

const WORKSPACES = [
  { id: "ws-alpha", name: "alpha", path: "/tmp/alpha", createdAt: 1, order: 0 },
  { id: "ws-beta", name: "beta", path: "/tmp/beta", createdAt: 2, order: 1 },
  { id: "ws-gamma", name: "gamma", path: "/tmp/gamma", createdAt: 3, order: 2 }
];

const DRAG_SCRIPT = `<script>
window.addEventListener("load", async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const out = {};
  try {
    const origFetch = window.fetch.bind(window);
    out.fetchLog = [];
    window.fetch = async (...args) => { const r = await origFetch(...args); out.fetchLog.push(String(args[0]) + " -> " + r.status); return r; };
    let grip = null;
    for (let i = 0; i < 30 && !grip; i++) {
      await sleep(50);
      grip = document.querySelector('button[aria-label^="Reordenar workspace"]');
    }
    out.gripFound = !!grip;
    // Let the boot/rail entrance animations fully settle (fill retained).
    await sleep(150);
    const cards = [...document.querySelectorAll(".workspace-row")];
    out.cardCount = cards.length;
    const first = cards[0];
    const third = cards[2];
    const gripRect = grip.getBoundingClientRect();
    const thirdRect = third.getBoundingClientRect();
    const startY = gripRect.top + gripRect.height / 2;
    const targetY = thirdRect.bottom - 4;
    grip.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerId: 7, clientX: gripRect.left + 4, clientY: startY }));
    await sleep(60);
    window.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, pointerId: 7, clientX: gripRect.left + 4, clientY: targetY }));
    await sleep(80);
    const dragged = [...document.querySelectorAll(".workspace-row")].find((c) => c.style.position === "fixed");
    const draggedRect = dragged?.getBoundingClientRect();
    out.midDrag = draggedRect
      ? { cardCenterY: Math.round((draggedRect.top + draggedRect.bottom) / 2), targetY: Math.round(targetY), delta: Math.round(Math.abs((draggedRect.top + draggedRect.bottom) / 2 - targetY)) }
      : null;
    if (dragged) {
      const chain = [];
      let node = dragged;
      while (node && node !== document.body) {
        const cs = getComputedStyle(node);
        chain.push({
          tag: node.tagName + "." + String(node.className).slice(0, 40),
          transform: cs.transform,
          filter: cs.filter,
          willChange: cs.willChange,
          contain: cs.contain,
          pos: cs.position
        });
        node = node.parentElement;
      }
      out.ancestors = chain;
      out.draggedStyle = { position: dragged.style.position, top: dragged.style.top, left: dragged.style.left };
      out.viewport = { w: window.innerWidth, h: window.innerHeight };
    }
    window.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, pointerId: 7, clientX: gripRect.left + 4, clientY: targetY }));
    for (let i = 0; i < 30; i++) {
      await sleep(100);
      const texts = [...document.querySelectorAll(".workspace-row")].map((c) => c.textContent.replace(/\\s+/g, " ").trim().slice(0, 32));
      if (texts[2] && texts[2].includes("alpha")) break;
    }
    out.finalOrder = [...document.querySelectorAll(".workspace-row")].map((c) => c.textContent.replace(/\\s+/g, " ").trim().slice(0, 32));
    try { const rr = await fetch("/workspaces"); const jj = await rr.json(); out.stubOrder = (jj.workspaces || []).map((w) => w.id); } catch (e) { out.stubOrderError = String(e); }
  } catch (error) {
    out.error = String((error && error.stack) || error);
  }
  const pre = document.createElement("pre");
  pre.id = "probe-output";
  pre.textContent = JSON.stringify(out);
  document.body.appendChild(pre);
});
</script>`;

test("real drag: the dragged workspace card tracks the pointer and lands last", async () => {
  let posted = false;
  const REORDERED = [WORKSPACES[1], WORKSPACES[2], WORKSPACES[0]].map((w, index) => ({ ...w, order: index }));
  const harness = await serveShell((path) => {
    if (path === "/sessions") {
      return { status: 200, body: { sessions: [], daemonHost: "probe", subagents: 0 } };
    }
    if (path === "/workspaces/reorder") {
      posted = true;
      return { status: 200, body: { workspaces: REORDERED } };
    }
    if (path === "/workspaces") {
      return { status: 200, body: { workspaces: posted ? REORDERED : WORKSPACES } };
    }
    return null;
  }, DRAG_SCRIPT);

  try {
    const dom = await openApp({ base: harness.base, timeoutMs: 90000 });
    const result = probeOutput<{
      gripFound: boolean;
      cardCount: number;
      midDrag: { cardCenterY: number; targetY: number; delta: number } | null;
      finalOrder: string[];
      error?: string;
    }>(dom);
    assert.equal(result.error, undefined, `probe sin errores: ${result.error ?? ""}`);
    assert.equal(result.gripFound, true, "el grip existe en la app real");
    assert.equal(result.cardCount, 3);
    assert.ok(result.midDrag, "durante el arrastre hay una tarjeta en fixed");
    assert.ok(
      (result.midDrag?.delta ?? Infinity) < 40,
      `la tarjeta sigue al puntero (delta=${result.midDrag?.delta}px, centro=${result.midDrag?.cardCenterY}, puntero=${result.midDrag?.targetY})`
    );
    assert.match(result.finalOrder[2] ?? "", /alpha/, `alpha aterriza último tras el arrastre; probe=${JSON.stringify(result)}`);
  } finally {
    await harness.close();
  }
});
