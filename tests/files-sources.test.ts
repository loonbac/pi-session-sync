import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { readFileSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createSessionRegistry } from "../src/sync/registry.js";
import { createSyncServer } from "../src/sync/server.js";

// T4 de odd/tasks/pi-control-surface.md (R3): GET /files lista el proyecto de
// UNA sesión, siempre dentro de su cwd. Todo lo que escape —`../`, absoluto,
// symlink hacia fuera— se rechaza: los nombres de archivo son superficie
// sensible y el daemon corre con los permisos del usuario.

const TOKEN = "device-token-for-tests";
const auth = { Authorization: `Bearer ${TOKEN}` };

interface Fixture {
  project: string;
  outside: string;
  base: string;
  close: () => Promise<void>;
}

async function withFixture(run: (fx: Fixture) => Promise<void>): Promise<void> {
  const project = fs.mkdtempSync(path.join(os.tmpdir(), "pi-sync-files-project-"));
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), "pi-sync-files-outside-"));
  fs.writeFileSync(path.join(outside, "secret.txt"), "fuera del proyecto");
  fs.writeFileSync(path.join(project, "a.txt"), "raiz");
  fs.mkdirSync(path.join(project, "sub"));
  fs.writeFileSync(path.join(project, "sub", "inner.ts"), "adentro");
  fs.mkdirSync(path.join(project, "node_modules"));
  fs.writeFileSync(path.join(project, "node_modules", "pkg.js"), "ruido");
  fs.mkdirSync(path.join(project, ".git"));
  fs.writeFileSync(path.join(project, ".git", "config"), "ruido");
  fs.symlinkSync(outside, path.join(project, "link-out"));
  fs.symlinkSync(path.join(project, "sub"), path.join(project, "link-in"));

  const registry = createSessionRegistry({ sessionTtlMs: 0 });
  const server: Server = createSyncServer({ registry, token: TOKEN, subagentCount: () => 0 });
  await new Promise<void>((resolve, reject) => {
    server.once("listening", () => resolve());
    server.once("error", reject);
    server.listen(0, "127.0.0.1");
  });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  await fetch(`${base}/publish`, {
    method: "POST",
    headers: { "content-type": "application/json", ...auth },
    body: JSON.stringify({
      app: "pi-session-sync",
      sessionId: "files-session",
      name: "sesion-files",
      cwd: project,
      provider: "p",
      model: "m",
      activity: "idle",
      startedAt: 1_700_000_000,
      approvals: []
    })
  });
  try {
    await run({
      project,
      outside,
      base,
      close: () => new Promise<void>((resolve) => server.close(() => resolve()))
    });
  } finally {
    server.close();
  }
}

const getFiles = (base: string, qs: string, headers = auth) =>
  fetch(`${base}/files?${qs}`, { headers });

test("GET /files lista la raíz del cwd: directorios primero, sin node_modules/.git ni escapes", async () => {
  await withFixture(async ({ base }) => {
    const res = await getFiles(base, "sessionId=files-session");
    assert.equal(res.status, 200);
    const body = (await res.json()) as {
      path: string;
      entries: { name: string; path: string; type: string }[];
    };
    assert.equal(body.path, "");
    const names = body.entries.map((e) => e.name);
    assert.ok(!names.includes("node_modules"), "node_modules no se lista");
    assert.ok(!names.includes(".git"), ".git no se lista");
    assert.ok(!names.includes("link-out"), "el symlink que escapa no se ofrece");
    assert.ok(names.includes("a.txt") && names.includes("sub"));
    assert.equal(body.entries.find((e) => e.name === "sub")?.type, "dir");
    assert.equal(body.entries.find((e) => e.name === "a.txt")?.type, "file");
    assert.equal(body.entries[0]?.type, "dir", "los directorios van primero");
  });
});

test("GET /files navega subcarpetas con rutas relativas al cwd", async () => {
  await withFixture(async ({ base }) => {
    const res = await getFiles(base, "sessionId=files-session&path=sub");
    assert.equal(res.status, 200);
    const body = (await res.json()) as { path: string; entries: { name: string; path: string }[] };
    assert.equal(body.path, "sub");
    assert.deepEqual(body.entries.map((e) => e.path), ["sub/inner.ts"]);
  });
});

test("GET /files rechaza traversal, absolutos y symlinks hacia fuera; 404 lo que no existe", async () => {
  await withFixture(async ({ base }) => {
    for (const bad of ["../outside", "sub/../../etc", "/etc", "link-out", "link-out/secret.txt"]) {
      const res = await getFiles(base, `sessionId=files-session&path=${encodeURIComponent(bad)}`);
      assert.equal(res.status, 400, `${bad} debe rechazarse con 400, no ${res.status}`);
    }
    const missing = await getFiles(base, "sessionId=files-session&path=no-existe");
    assert.equal(missing.status, 404);
    const unknown = await getFiles(base, "sessionId=fantasma");
    assert.equal(unknown.status, 404);
    const noSession = await getFiles(base, "path=sub");
    assert.equal(noSession.status, 400);
  });
});

test("GET /files exige token como el resto de la API", async () => {
  await withFixture(async ({ base }) => {
    const res = await getFiles(base, "sessionId=files-session", {});
    assert.equal(res.status, 401);
  });
});

test("el cliente ofrece Fuentes @ (sesiones y archivos) e inserta la mención en el borrador", () => {
  const chat = readFileSync("client/src/chat.tsx", "utf8");
  const main = readFileSync("client/src/main.tsx", "utf8");
  assert.match(main, /peerSessions/, "main pasa las sesiones pares al chat");
  assert.match(chat, /aria-label=\{activeMenu === "at" \? "Fuentes y archivos" : "Comandos"\}/, "hay menú de fuentes en el composer");
  assert.match(chat, /fetch\(`\.\/files\?/, "los archivos se piden a GET /files del daemon");
  assert.match(chat, /insertToken\(`@/, "la mención cae en el borrador");
  assert.match(chat, /replacePromptToken\(previous, promptToken, insertion\)/, "la mención reemplaza el token activo del borrador");
});
