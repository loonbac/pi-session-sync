import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createWorkspaceStore } from "../src/sync/workspaces.js";

function scratchDir(prefix = "pi-workspaces-"): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

test("workspaces: add/list/remove with the persisted shape the PWA reads", () => {
  const dir = scratchDir();
  try {
    const file = join(dir, "nested", "workspaces.json");
    const store = createWorkspaceStore({ file });

    const created = store.add("/home/loonbac/Proyectos/mdm-gestor");
    assert.match(created.id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
    assert.equal(created.name, "mdm-gestor", "el nombre es el basename de la ruta");
    assert.equal(created.path, "/home/loonbac/Proyectos/mdm-gestor");
    assert.equal(typeof created.createdAt, "number");

    // Dedupe by path: the same directory added twice is one workspace.
    const again = store.add("/home/loonbac/Proyectos/mdm-gestor/");
    assert.equal(again.id, created.id);
    assert.equal(store.list().length, 1);

    store.add("/home/loonbac/Proyectos/pi-custom");
    const listed = store.list();
    assert.equal(listed.length, 2);
    assert.ok(listed[0].createdAt <= listed[1].createdAt, "GET /workspaces promete orden por createdAt");

    // The payload on disk is exactly the contracted shape, with no temp leftovers.
    const persisted = JSON.parse(readFileSync(file, "utf8")) as { workspaces: Array<{ path: string }> };
    assert.deepEqual(
      persisted.workspaces.map((w) => w.path).sort(),
      ["/home/loonbac/Proyectos/mdm-gestor", "/home/loonbac/Proyectos/pi-custom"]
    );
    assert.equal(readdirSync(join(dir, "nested")).filter((name) => name.endsWith(".tmp")).length, 0, "el volcado es tmp+rename: no quedan parciales");

    const removed = store.remove(created.id);
    assert.equal(removed?.path, "/home/loonbac/Proyectos/mdm-gestor");
    assert.equal(store.get(created.id), undefined);
    assert.equal(store.list().length, 1);
    assert.equal(store.remove(created.id), undefined, "quitar dos veces dice que no existe");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("workspaces: a reload from disk keeps the same records", () => {
  const dir = scratchDir();
  try {
    const file = join(dir, "workspaces.json");
    const first = createWorkspaceStore({ file });
    const a = first.add("/tmp/repo-a");
    const b = first.add("/tmp/repo-b");

    const second = createWorkspaceStore({ file });
    assert.deepEqual(
      second.list().map((w) => w.id).sort(),
      [a.id, b.id].sort()
    );
    assert.equal(second.get(b.id)?.path, "/tmp/repo-b");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("workspaces: the state directory is private (0700) and the file too (0600)", () => {
  const dir = scratchDir();
  try {
    const stateDir = join(dir, "state");
    const file = join(stateDir, "workspaces.json");
    const store = createWorkspaceStore({ file });
    store.add("/tmp/repo-x");
    assert.equal(statSync(stateDir).mode & 0o777, 0o700);
    assert.equal(statSync(file).mode & 0o777, 0o600);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("workspaces: a corrupt or absent file starts empty instead of crashing", () => {
  const dir = scratchDir();
  try {
    const file = join(dir, "workspaces.json");
    writeFileSync(file, "esto no es json");
    const store = createWorkspaceStore({ file });
    assert.deepEqual(store.list(), []);

    // And a store on a missing directory works too.
    const elsewhere = createWorkspaceStore({ file: join(dir, "otro", "workspaces.json") });
    assert.deepEqual(elsewhere.list(), []);
    assert.equal(elsewhere.add("/tmp/repo-z").path, "/tmp/repo-z");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("workspaces: reorder persists display order and rejects unknown ids without changes", () => {
  const dir = scratchDir();
  try {
    const file = join(dir, "workspaces.json");
    const store = createWorkspaceStore({ file });
    const a = store.add("/tmp/repo-a");
    const b = store.add("/tmp/repo-b");
    const c = store.add("/tmp/repo-c");
    assert.deepEqual(store.list().map((w) => w.id), [a.id, b.id, c.id]);

    assert.equal(store.reorder([c.id, a.id, b.id]), true);
    assert.deepEqual(store.list().map((w) => w.id), [c.id, a.id, b.id]);
    assert.deepEqual(store.list().map((w) => w.order), [0, 1, 2]);

    // Survives reload from disk.
    const reloaded = createWorkspaceStore({ file });
    assert.deepEqual(reloaded.list().map((w) => w.id), [c.id, a.id, b.id]);

    // Unknown id: rejected, order untouched.
    assert.equal(reloaded.reorder(["no-existe"]), false);
    assert.deepEqual(reloaded.list().map((w) => w.id), [c.id, a.id, b.id]);

    // Partial reorder: listed ids go first, the rest keep relative order.
    assert.equal(reloaded.reorder([b.id]), true);
    assert.deepEqual(reloaded.list().map((w) => w.id), [b.id, c.id, a.id]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
