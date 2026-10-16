import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const pwaDir = join(dirname(fileURLToPath(import.meta.url)), "..", "pwa");

function sw(): string {
  const path = join(pwaDir, "sw.js");
  assert.ok(existsSync(path), "el service worker debe existir para instalar y reconectar");
  return readFileSync(path, "utf8");
}

function shell(): string {
  return readFileSync(join(pwaDir, "index.html"), "utf8");
}

test("the service worker caches the shell and never the live API", () => {
  const source = sw();
  assert.match(source, /addEventListener\(["']install["']/, "pre-cachea en install");
  assert.match(source, /addEventListener\(["']fetch["']/, "intercepta fetch");
  for (const asset of ["index.html", "group.js", "manifest.webmanifest"]) {
    assert.ok(source.includes(asset), `la cáscara (${asset}) va al caché`);
  }
  assert.match(source, /sessions/, "la API se nombra para NO cachearla");
  assert.match(source, /no-store|network-only|networkFirst/i, "la API siempre va a la red");
});

test("the shell registers the worker and retries the aggregate with backoff", () => {
  const html = shell();
  assert.match(html, /serviceWorker\.register/, "la shell registra el worker");
  assert.match(html, /wakeLock/, "la shell pide wake lock para seguir visible");
  assert.match(html, /setInterval|setTimeout/, "la shell reintenta sola");
  assert.match(html, /reintentando|reconnect|retry/i, "y lo dice en la pantalla, no en silencio");
});

test("the worker version moved past the stuck v1 cache", () => {
  const source = sw();
  assert.ok(!source.includes('"pi-sync-v1"'), "v1 dejó teléfonos con la primera cáscara para siempre");
  assert.match(source, /pi-sync-v\d+/, "la versión existe y cambia");
});

test("an empty aggregate guides instead of going mute", () => {
  const html = shell();
  assert.match(html, /reinicia tus sesiones/i, "dice qué hacer cuando no publica nadie");
  assert.match(html, /token funciona|token est[aá] bien/i, "separa token bueno de lista vacía");
});
