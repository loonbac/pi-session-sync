import test from "node:test";
import assert from "node:assert/strict";
import { renderMarkdown } from "../client/src/lib/markdown.ts";

test("markdown renders the common session symbols", () => {
  const html = renderMarkdown("**hola** y `cod`");
  assert.match(html, /<strong>hola<\/strong>/, "negrita legible");
  assert.match(html, /<code>cod<\/code>/, "código inline legible");
  assert.doesNotMatch(html, /\*\*hola\*\*/, "sin asteriscos crudos");
});

test("markdown never lets session text become markup", () => {
  const html = renderMarkdown('<script>alert("x")</script> **y** [t](https://a.b)');
  assert.doesNotMatch(html, /<script>/, "el script ajeno no pasa");
  assert.match(html, /&lt;script&gt;/, "el script ajeno se ve como texto");
  assert.match(html, /<a href="https:\/\/a\.b" rel="noopener">t<\/a>/, "los enlaces sí abren");
});

test("markdown keeps lists and long tokens inside the bubble", () => {
  const html = renderMarkdown("- uno\n- dos\n\n/tmp/5B1D0767-ACC0-42DF-B7A8-2C4EF5E2B118.jpeg");
  assert.match(html, /<ul>/, "listas con viñetas");
  assert.match(html, /5B1D0767/, "tokens largos se conservan íntegros");
});
