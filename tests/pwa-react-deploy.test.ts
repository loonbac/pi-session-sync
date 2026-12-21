import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const pwaDir = join(dirname(fileURLToPath(import.meta.url)), "..", "pwa");

function deployed(name: string): string {
  const path = join(pwaDir, name);
  assert.ok(existsSync(path), `${name} desplegado en pwa/`);
  return readFileSync(path, "utf8");
}

test("the viewport lets supporting browsers resize with the keyboard", () => {
  const html = deployed("index.html");
  assert.match(html, /interactive-widget=resizes-content/, "Chromium empuja el contenido sobre el teclado");
});

test("the deployed shell is the React chat app, installable", () => {
  const html = deployed("index.html");
  assert.match(html, /manifest\.webmanifest/, "enlaza el manifiesto");
  assert.match(html, /\/assets\/index-[A-Za-z0-9_-]+\.js/, "carga el bundle con hash");
  assert.match(html, /id=\"root\"/, "monta la app React");
  assert.ok(!html.includes("showTokenBox"), "la shell vainilla se retiró, no convive");
});

test("the deployed worker precaches exactly the built assets, never the API", () => {
  const sw = deployed("sw.js");
  const assets = readdirSync(join(pwaDir, "assets"));
  const js = assets.filter((f) => f.endsWith(".js"));
  const css = assets.filter((f) => f.endsWith(".css"));
  assert.ok(js.length > 0 && css.length > 0, "hay bundle construido");
  for (const file of [...js, ...css]) {
    assert.ok(sw.includes(file), `el worker pre-cachea ${file}`);
  }
  assert.match(sw, /\/thread/, "el hilo siempre va a la red");
  assert.match(sw, /pi-chat-v\d+/, "versión propia que jubila las anteriores");
});

test("the document goes to the network first, so deploys arrive alone", () => {
  const sw = deployed("sw.js");
  assert.match(sw, /mode.*navigate|navigate/, "las navegaciones se detectan");
  assert.match(sw, /network/i, "el documento se pide a la red primero");
  assert.match(sw, /catch|fallback|offline/i, "y sin red cae al caché, no a un error");
});

test("the served shell renders the light theme it was designed in", () => {
  const html = deployed("index.html");
  assert.doesNotMatch(html, /<html[^>]*class="[^"]*dark/, "el claro va activo, sin clase dark en html");
  assert.match(html, /<meta\s+name="theme-color"\s+content="#fcfcfc"/, "el canvas de Roam #fcfcfc es el color de tema");
});

test("the version is stamped before building, never one behind", () => {
  const pkg = JSON.parse(readFileSync(join(pwaDir, "..", "client", "package.json"), "utf8"));
  assert.match(pkg.scripts.predeploy, /stamp/, "npm corre predeploy solo, antes del build");
});

test("the deploy keeps the shared grouping source the backend tests pin", () => {
  assert.ok(existsSync(join(pwaDir, "group.js")), "group.js sigue en pwa/");
});
