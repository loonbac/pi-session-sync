import test from "node:test";
import assert from "node:assert/strict";
import { openApp, probeOutput, serveShell } from "./helpers/app-probe.js";

// La pantalla del token contra la skill de Apple (`.agents/skills/apple-liquid-glass`):
// arquetipo Form/settings — etiqueta de sección arriba, un panel blanco único con
// filas separadas por hairlines, radios y sombras de los tiers con nombre, targets
// de 44px, títulos con tracking negativo y ground #f5f5f7.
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
      panelShadowLayers: panel ? (surface(panel).boxShadow.match(/rgba?\\(/g) || []).length : 0,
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

test("el ground es el gris frío de Apple, no un crema", async () => {
  const m = await measure();
  assert.equal(m.ground, "rgb(245, 245, 247)", "ground #f5f5f7 (cool; el crema/beige está prohibido)");
});

test("la pantalla es un panel de sección: etiqueta arriba y filas con hairline", async () => {
  const m = await measure();
  assert.ok(m.panelExists, "hay un panel de la pantalla (data-probe=panel)");
  assert.ok(m.sectionLabelOutsidePanel, "la etiqueta de sección va ARRIBA y FUERA del panel, no dentro como un label de formulario");
  assert.ok(m.rowCount >= 2, `el panel agrupa filas (se midieron ${m.rowCount})`);
  assert.equal(m.hairlineWidth, 1, "las filas se separan con una hairline de 1px, no con bordes por fila");
  assert.equal(m.hairlineColor, "rgba(0, 0, 0, 0.07)", "y esa hairline es la del sistema");
});

test("radio, sombra y ancho salen de los tiers con nombre", async () => {
  const m = await measure();
  assert.ok(
    m.panelRadius !== null && [18, 22, 26].includes(m.panelRadius),
    `el radio del panel es un tier (card 18 / panel 22 / hero 26), se midió ${m.panelRadius}`
  );
  assert.ok(m.panelShadowLayers >= 2, "la sombra es de dos capas, nunca una sola sombra dura");
  assert.ok((m.containerWidth ?? 0) <= 720, `la columna de lectura no pasa de 720px (se midió ${m.containerWidth})`);
});

test("los títulos llevan tracking negativo y tamaño de H2, y el campo no dispara el zoom de iOS", async () => {
  const m = await measure();
  assert.ok((m.titleSize ?? 0) >= 20, `el título mide al menos 20px (se midió ${m.titleSize})`);
  assert.match(String(m.titleTracking), /^-/, `tracking negativo en el título (se midió ${m.titleTracking})`);
  assert.ok((m.inputFontSize ?? 0) >= 16, "el campo a 16px: iOS no hace zoom al enfocar");
  assert.ok((m.ledeLineHeight ?? 0) >= 1.5, "la línea de resumen respira (line-height ≥ 1.5)");
});

test("el control principal cumple el target de 44px", async () => {
  const m = await measure();
  assert.ok((m.saveHeight ?? 0) >= 44, `el botón mide al menos 44px de alto (se midió ${m.saveHeight})`);
  assert.ok(Number(m.saveWeight) >= 600, `y pesa 600 o más, como el botón primario de la skill (se midió ${m.saveWeight})`);
});
