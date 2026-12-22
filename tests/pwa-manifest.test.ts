import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const pwaDir = join(dirname(fileURLToPath(import.meta.url)), "..", "pwa");

function readManifest() {
  const path = join(pwaDir, "manifest.webmanifest");
  assert.ok(existsSync(path), "el manifiesto debe existir para instalar la PWA");
  return JSON.parse(readFileSync(path, "utf8"));
}

test("the manifest names the app and launches it fullscreen without browser chrome", () => {
  const manifest = readManifest();
  assert.equal(manifest.name, "Ressy-Agents");
  assert.equal(manifest.short_name, "Ressy-Agents");
  assert.equal(manifest.display, "standalone");
  assert.equal(manifest.start_url, "./?source=pwa");
});

test("the manifest declares icons the phone can install, with sizes", () => {
  const manifest = readManifest();
  assert.ok(Array.isArray(manifest.icons) && manifest.icons.length > 0);
  for (const icon of manifest.icons) {
    assert.match(icon.src, /^\.\//, "rutas relativas al shell, no absolutas");
    assert.match(icon.sizes ?? "", /^[0-9]+x[0-9]+/, "toda icono declara su tamaño");
    assert.ok((icon.type ?? "").length > 0);
  }
  for (const icon of manifest.icons) {
    assert.ok(existsSync(join(pwaDir, icon.src)), `${icon.src} existe junto a la shell`);
  }
});

test("the shell links the manifest and the iOS touch icon", () => {
  const shell = readFileSync(join(pwaDir, "index.html"), "utf8");
  assert.match(shell, /rel="manifest"/, "la shell enlaza el manifiesto");
  assert.match(shell, /apple-touch-icon/, "iOS instala desde el touch icon");
});
