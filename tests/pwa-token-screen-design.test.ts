import test from "node:test";
import assert from "node:assert/strict";
import { openApp, probeOutput, serveShell } from "./helpers/app-probe.js";

// La pantalla del token contra el lenguaje visual de Pi Roam (Elanor):
// etiqueta de sección arriba, un panel plano con filas separadas por hairlines,
// radio de 12px, sombra única suave, targets de 44px, tipografía normal y ground #fcfcfc.
//
// Se mide geometría real sobre la app desplegada, no se grepean clases: una clase
// puede estar escrita y no llegar nunca al CSS.

const INJECT = `
<script>
(() => {
  const until = (selector, deadline, then) => {
    const found = document.querySelector(selector);
    if (found) return then(found);
    if (Date.now() > deadline) return then(null);
    setTimeout(() => until(selector, deadline, then), 50);
  };
  until("#tokensave", Date.now() + 4000, () => {
    const number = (value) => {
      const parsed = parseFloat(String(value));
      return Number.isFinite(parsed) ? parsed : null;
    };
    const panel = document.querySelector('[data-probe="panel"]');
    const label = document.querySelector('[data-probe="section-label"]');
    const rows = Array.from(document.querySelectorAll('[data-probe="row"]'));
    const title = document.querySelector('[data-probe="title"]');
    const lede = document.querySelector('[data-probe="lede"]');
    const save = document.querySelector("#tokensave");
    const box = document.querySelector("#tokenbox");
    const surface = (element) => element && getComputedStyle(element);
    const hairline = rows
      .map((row) => surface(row))
      .filter(Boolean)
      .find((style) => style.borderTopWidth !== "0px" && style.borderTopStyle !== "none");
    const main = document.querySelector("main");
    const report = {
      panelExists: Boolean(panel),
      ground: getComputedStyle(document.body).backgroundColor,
      panelRadius: panel ? number(surface(panel).borderTopLeftRadius) : null,
      panelShadowLayers: panel ? (surface(panel).boxShadow.match(/rgba?\\([^)]*\\)/g) || []).filter((c) => { const a = c.match(/rgba\\([^)]*,\\s*([0-9.]+)\\)/); return !a || Number(a[1]) > 0; }).length : 0,
      panelBorderTop: panel ? number(surface(panel).borderTopWidth) : null,
      sectionLabelOutsidePanel:
        Boolean(label && panel) && !panel.contains(label) &&
        label.getBoundingClientRect().bottom <= panel.getBoundingClientRect().top + 1,
      rowCount: rows.length,
      hairlineColor: hairline ? hairline.borderTopColor : null,
      hairlineWidth: hairline ? number(hairline.borderTopWidth) : null,
      saveHeight: save ? Math.round(save.getBoundingClientRect().height) : null,
      saveWeight: save ? surface(save).fontWeight : null,
      inputFontSize: box ? number(surface(box).fontSize) : null,
      titleSize: title ? number(surface(title).fontSize) : null,
      titleTracking: title ? surface(title).letterSpacing : null,
      ledeLineHeight: lede ? number(surface(lede).lineHeight) / number(surface(lede).fontSize) : null,
      containerWidth: main ? Math.round(main.getBoundingClientRect().width) : null
    };
    const out = document.createElement("pre");
    out.id = "probe-output";
    out.textContent = JSON.stringify(report);
    document.body.appendChild(out);
  });
})();
</script>`;

interface Measurements {
  panelExists: boolean;
  ground: string;
  panelRadius: number | null;
  panelShadowLayers: number;
  panelBorderTop: number | null;
  sectionLabelOutsidePanel: boolean;
  rowCount: number;
  hairlineColor: string | null;
  hairlineWidth: number | null;
  saveHeight: number | null;
  saveWeight: string | null;
  inputFontSize: number | null;
  titleSize: number | null;
  titleTracking: string | null;
  ledeLineHeight: number | null;
  containerWidth: number | null;
}

let cached: Measurements | null = null;
let harness: Awaited<ReturnType<typeof serveShell>> | null = null;

async function measure(): Promise<Measurements> {
  if (cached) return cached;
  harness = await serveShell(() => null, INJECT);
  const dom = await openApp({ base: harness.base, query: "" });
  cached = probeOutput<Measurements>(dom);
  return cached;
}

test.after(async () => {
  await harness?.close();
});

test("el ground es el canvas de Roam (graphite-10), no un crema", async () => {
  const m = await measure();
  assert.equal(m.ground, "rgb(252, 252, 252)", "ground #fcfcfc (Elanor graphite-10; el crema/beige está prohibido)");
});

test("la pantalla es un panel de sección: etiqueta arriba y filas con hairline", async () => {
  const m = await measure();
  assert.ok(m.panelExists, "hay un panel de la pantalla (data-probe=panel)");
  assert.ok(m.sectionLabelOutsidePanel, "la etiqueta de sección va ARRIBA y FUERA del panel, no dentro como un label de formulario");
  assert.ok(m.rowCount >= 2, `el panel agrupa filas (se midieron ${m.rowCount})`);
  assert.equal(m.hairlineWidth, 1, "las filas se separan con una hairline de 1px, no con bordes por fila");
  assert.equal(m.hairlineColor, "rgb(227, 227, 227)", "y esa hairline es border-secondary de Elanor");
});

test("radio, sombra y ancho salen de la escala de Elanor", async () => {
  const m = await measure();
  assert.equal(m.panelRadius, 12, `el radio del panel es el tier large de Elanor (se midió ${m.panelRadius})`);
  assert.ok(m.panelShadowLayers <= 1, `la sombra es una sola capa visible, no la pila Apple; capas visibles medidas: ${m.panelShadowLayers}`);
  assert.ok((m.containerWidth ?? 0) <= 832, `la columna de lectura no pasa de 832px (se midió ${m.containerWidth})`);
});

test("los títulos usan la tipografía de Roam sin tracking negativo y el campo no dispara el zoom de iOS", async () => {
  const m = await measure();
  assert.ok((m.titleSize ?? 0) >= 20, `el título mide al menos 20px (se midió ${m.titleSize})`);
  assert.doesNotMatch(String(m.titleTracking), /^-/, `sin tracking negativo de Apple (se midió ${m.titleTracking})`);
  assert.ok((m.inputFontSize ?? 0) >= 16, "el campo a 16px: iOS no hace zoom al enfocar");
  assert.ok((m.ledeLineHeight ?? 0) >= 1.5, "la línea de resumen respira (line-height ≥ 1.5)");
});

test("el control principal cumple el target de 44px", async () => {
  const m = await measure();
  assert.ok((m.saveHeight ?? 0) >= 44, `el botón mide al menos 44px de alto (se midió ${m.saveHeight})`);
  assert.ok(Number(m.saveWeight) >= 600, `y pesa 600 o más, como el botón primario de la skill (se midió ${m.saveWeight})`);
});
