import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { execFileSync, spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

// Geometría real del pin del scroll, medida en Chromium.
// Lecciones comprobadas en geometría de layout real:
//  1) Un ResizeObserver sobre un centinela de altura 0 o sobre un nodo flex
//     interno no dispara cuando nuevos mensajes crecen por encima, porque
//     la caja del centinela mide 0 antes y después del append.
//  2) Por eso el fondo se reafirma por frame mientras la respuesta llega o el
//     indicador trabaja, condicionado a que el usuario esté al fondo (pinned).
//  3) Si el usuario scrollea hacia arriba, el pin se suelta inmediatamente y
//     el crecimiento posterior NO debe forzar el scroll hacia abajo. Al volver
//     al fondo dentro del umbral (32px), el pin se reengancha.
const chromium = spawnSync("sh", ["-c", "command -v chromium || command -v chromium-browser"])
  .stdout.toString()
  .trim();

const here = dirname(fileURLToPath(import.meta.url));

interface ProbeReport {
  stage1_pinned: { dist: number; isPinned: boolean };
  stage2_scrollAway: { scrollBefore: number; scrollAfter: number; dist: number; isPinned: boolean };
  stage3_return: { dist: number; isPinned: boolean };
  stage4_noFollow: { distBefore: number; distAfter: number };
}

let cachedReport: ProbeReport | null = null;

function runProbe(): ProbeReport {
  if (cachedReport) return cachedReport;
  const dir = mkdtempSync(join(tmpdir(), "pin-probe-"));
  const file = join(dir, "p.html");
  const html = `<!doctype html><html><body style="margin:0">
<div id="port" style="height:200px;overflow-y:auto;display:flex;flex-direction:column;gap:8px">
  <div id="content" style="display:flex;flex-direction:column;gap:8px"></div>
</div>
<script>
const port = document.getElementById("port");
const content = document.getElementById("content");

function isPinnedToBottom(metrics, threshold = 32) {
  if (metrics.scrollHeight <= metrics.clientHeight) return true;
  return (metrics.scrollHeight - (metrics.scrollTop + metrics.clientHeight)) <= threshold;
}

let isPinned = true;
function updatePinned() { isPinned = isPinnedToBottom(port); }
port.addEventListener("scroll", updatePinned, { passive: true });

function appendChunk(height = 40, follow = true) {
  const d = document.createElement("div");
  d.style.height = height + "px";
  content.appendChild(d);
  if (follow && isPinned) {
    port.scrollTop = port.scrollHeight;
  }
}

// 0. Initial content to overflow the port
for (let i = 0; i < 6; i++) appendChunk(40, true);
port.scrollTop = port.scrollHeight;
updatePinned();

// 1. Pinned follow while at bottom (streaming words keep expanding content)
for (let i = 0; i < 4; i++) appendChunk(40, true);
const stage1_pinned = {
  dist: Math.round(port.scrollHeight - (port.scrollTop + port.clientHeight)),
  isPinned
};

// 2. User scrolls away (upwards to read history)
port.scrollTop = 0;
updatePinned();
const scrollBefore = port.scrollTop;
for (let i = 0; i < 4; i++) appendChunk(40, true);
const stage2_scrollAway = {
  scrollBefore,
  scrollAfter: port.scrollTop,
  dist: Math.round(port.scrollHeight - (port.scrollTop + port.clientHeight)),
  isPinned
};

// 3. User returns to bottom
port.scrollTop = port.scrollHeight;
updatePinned();
for (let i = 0; i < 4; i++) appendChunk(40, true);
const stage3_return = {
  dist: Math.round(port.scrollHeight - (port.scrollTop + port.clientHeight)),
  isPinned
};

// 4. Control without follow (the historical bug where scroll only fired per poll)
const distBeforeNoFollow = Math.round(port.scrollHeight - (port.scrollTop + port.clientHeight));
for (let i = 0; i < 4; i++) appendChunk(40, false);
const stage4_noFollow = {
  distBefore: distBeforeNoFollow,
  distAfter: Math.round(port.scrollHeight - (port.scrollTop + port.clientHeight))
};

document.title = "RESULT:" + JSON.stringify({ stage1_pinned, stage2_scrollAway, stage3_return, stage4_noFollow });
</script></body></html>`;
  writeFileSync(file, html);
  try {
    const dom = execFileSync(
      chromium,
      ["--headless=new", "--disable-gpu", "--no-sandbox", "--window-size=390,800", "--virtual-time-budget=2000", "--dump-dom", `file://${file}`],
      { timeout: 30000 }
    ).toString();
    const match = dom.match(/RESULT:(\{.*\})/);
    assert.ok(match, "el probe generó un resultado en document.title");
    cachedReport = JSON.parse(match[1]) as ProbeReport;
    return cachedReport;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test(
  "content that keeps growing after initial scroll stays pinned to bottom when user is at bottom",
  { skip: chromium ? false : "chromium not available" },
  () => {
    const report = runProbe();
    assert.ok(
      report.stage1_pinned.dist <= 1,
      `con pin la distancia al fondo es ${report.stage1_pinned.dist}px (<=1 esperado)`
    );
    assert.equal(report.stage1_pinned.isPinned, true, "sigue marcado como pinned");
    assert.ok(
      report.stage4_noFollow.distAfter > 100,
      `sin follow la distancia al fondo crece a ${report.stage4_noFollow.distAfter}px (bug histórico)`
    );
  }
);

test(
  "content that keeps growing is NOT forced down once the user scrolls away",
  { skip: chromium ? false : "chromium not available" },
  () => {
    const report = runProbe();
    assert.equal(report.stage2_scrollAway.scrollBefore, 0, "el usuario se scrolleó arriba");
    assert.equal(
      report.stage2_scrollAway.scrollAfter,
      0,
      "el scroll no fue forzado al fondo mientras crecía el contenido"
    );
    assert.equal(report.stage2_scrollAway.isPinned, false, "está desanclado");
    assert.ok(
      report.stage2_scrollAway.dist > 100,
      `la distancia al fondo creció a ${report.stage2_scrollAway.dist}px preservando la posición del usuario`
    );
  }
);

test(
  "re-engages pinning when user scrolls back to bottom",
  { skip: chromium ? false : "chromium not available" },
  () => {
    const report = runProbe();
    assert.ok(
      report.stage3_return.dist <= 1,
      `al volver al fondo reengancha y la distancia es ${report.stage3_return.dist}px`
    );
    assert.equal(report.stage3_return.isPinned, true, "vuelve a estar marcado como pinned");
  }
);

test("chat.tsx reafirma el fondo por frame mientras la respuesta llega, nunca con un observador inerte", () => {
  const chat = readFileSync(join(here, "..", "client", "src", "chat.tsx"), "utf8");
  assert.match(chat, /requestAnimationFrame/, "usa un frame loop para seguir el crecimiento");
  assert.match(
    chat,
    /pinnedRef\.current[\s\S]{0,120}scrollTop\s*=\s*\w+\.scrollHeight/,
    "solo reafirma el fondo si el usuario está al fondo"
  );
  assert.doesNotMatch(chat, /sentinelRef|attachPinnedScrollObserver/, "sin observadores que no ven el crecimiento");
});
