import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";
import { renderMarkdown } from "../client/src/lib/markdown.ts";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

describe("renderMarkdown GFM tables", () => {
  it("renders standard GFM pipe tables with inline bold/code formatting and surrounding prose", () => {
    const md = [
      "Medido en tu PC (`Winter Miku.mp4`):",
      "",
      "| Proceso | CPU (% de 1 core) | RSS | GPU |",
      "|---|---|---|---|",
      "| mpvpaper HDMI-A-2 (tuyo) | 31.9% | 517 MiB | 129 MiB |",
      "| **mpvpaper total (2 salidas)** | **38.3%** | **~997 MiB** | 262 MiB |",
      "| Hyperemia en reposo (imagen fija) | **0.1%** | 579 MiB | 126 MiB |",
      "",
      "**La diferencia, en limpio:**"
    ].join("\n");

    const html = renderMarkdown(md);
    assert.match(html, /<div class="md-table-wrap" role="region" aria-label="Tabla" tabindex="0"><table class="md-table">/);
    assert.match(html, /<thead><tr><th>Proceso<\/th><th>CPU \(% de 1 core\)<\/th><th>RSS<\/th><th>GPU<\/th><\/tr><\/thead>/);
    assert.match(html, /<td><strong>mpvpaper total \(2 salidas\)<\/strong><\/td><td><strong>38\.3%<\/strong><\/td>/);
    assert.doesNotMatch(html, /\|---\|---\|/);
    assert.match(html, /<p><strong>La diferencia, en limpio:<\/strong><\/p>/);
  });

  it("supports left, center, and right column alignments and escapes HTML inside cells", () => {
    const md = [
      "| Name | Count | Notes |",
      "| :--- | :---: | ---: |",
      "| `<script>x</script>` | 42 | <b>raw</b> |"
    ].join("\n");

    const html = renderMarkdown(md);
    assert.match(html, /<th class="md-align-center">Count<\/th><th class="md-align-right">Notes<\/th>/);
    assert.match(html, /<td><code>&lt;script&gt;x&lt;\/script&gt;<\/code><\/td>/);
    assert.match(html, /<td class="md-align-right">&lt;b&gt;raw&lt;\/b&gt;<\/td>/);
    assert.doesNotMatch(html, /<script>/);
    assert.doesNotMatch(html, /<b>raw<\/b>/);
  });

  it("leaves plain pipe lines without a separator row as ordinary text", () => {
    const html = renderMarkdown("a | b | c\nd | e | f");
    assert.doesNotMatch(html, /<table/);
    assert.match(html, /a \| b \| c/);
  });

  it("roam.css defines FilterTable-styled .md-table-wrap and .md-table classes", () => {
    const css = readFileSync(join(repoRoot, "client", "src", "roam.css"), "utf8");
    assert.match(css, /\.md-table-wrap\s*\{/);
    assert.match(css, /--grid-line/);
    assert.match(css, /tabular-nums/);
    assert.match(css, /\.md-table th,\s*\.md-table td \{[^}]*overflow-wrap:\s*normal/, "las celdas no heredan overflow-wrap:anywhere del chat (no partir palabras)");
    assert.match(css, /\.md-table th \{[^}]*white-space:\s*nowrap/, "el encabezado no se parte a mitad de palabra");
  });
});
