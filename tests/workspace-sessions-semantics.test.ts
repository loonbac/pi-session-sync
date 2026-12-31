import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { createSessionRegistry } from "../src/sync/registry.js";
import { createSyncServer } from "../src/sync/server.js";
import { createWorkspaceStore } from "../src/sync/workspaces.js";
import type { SessionManager } from "../src/sync/session-manager.js";

const jl = (o: unknown) => JSON.stringify(o);
const sess = (id: string, cwd: string) => jl({ type: "session", version: 3, id, timestamp: "2026-01-01T00:00:00.000Z", cwd });
const info = (name: string) => jl({ type: "session_info", id: "i-" + name, timestamp: "2026-01-01T00:00:01.000Z", name });
const user = (text: string, i = 0) => jl({ type: "message", id: "u" + i, timestamp: "2026-01-01T00:00:02.000Z", message: { role: "user", content: [{ type: "text", text }] } });
const asst = (text: string, i = 0) => jl({ type: "message", id: "a" + i, timestamp: "2026-01-01T00:00:03.000Z", message: { role: "assistant", content: [{ type: "text", text }] } });

async function harness(
  build: (sd: string, ws: string, write: (id: string, lines: string[], mtime: number) => string) => void,
  run: (q: () => Promise<Array<{ sessionId: string; name: string; updatedAt: number; preview: string }>>, ws: string, sd: string) => Promise<void>
) {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "ws-heads-"));
  const sd = path.join(scratch, "sessions");
  const ws = path.join(scratch, "workspace");
  fs.mkdirSync(sd, { recursive: true });
  fs.mkdirSync(path.join(ws, ".git"), { recursive: true });
  const write = (id: string, lines: string[], mtime: number) => {
    const dir = path.join(sd, "proj");
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `2026-01-01T00-00-00-000Z_${id}.jsonl`);
    fs.writeFileSync(file, lines.join("\n") + "\n");
    fs.utimesSync(file, mtime, mtime);
    return file;
  };
  build(sd, ws, write);
  const store = createWorkspaceStore({ file: path.join(scratch, "ws.json") });
  const rec = store.add(ws);
  const server = createSyncServer({
    registry: createSessionRegistry({ sessionTtlMs: 0 }), token: "t",
    workspaces: store, sessionManager: {} as SessionManager,
    sessionsDir: sd, presenceDir: path.join(scratch, "presence"), fsRoot: scratch
  });
  await new Promise<void>((res, rej) => { server.once("listening", res); server.once("error", rej); server.listen(0, "127.0.0.1"); });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const q = async () => {
    const r = await fetch(`${base}/workspaces/${rec.id}/sessions`, { headers: { Authorization: "Bearer t" } });
    assert.equal(r.status, 200);
    return ((await r.json()) as { sessions: Array<{ sessionId: string; name: string; updatedAt: number; preview: string }> }).sessions;
  };
  try { await run(q, ws, sd); } finally {
    await new Promise<void>((r) => server.close(() => r()));
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}
const filler = "Z".repeat(55 * 1024);

test("workspace session names/previews preserve full-scan semantics", async () => {
  await harness((sd, ws, write) => {
    write("early", [sess("early", ws), info("Early Name"), user("primer mensaje", 1)], 1700000001);
    write("nomiddle", [sess("nomiddle", ws), ...Array.from({ length: 20 }, (_, i) => asst(filler + i, i)), info("Middle Name"), ...Array.from({ length: 8 }, (_, i) => asst(filler + (20 + i), 20 + i)), user("middle user", 1)], 1700000002);
    write("oldhead", [sess("oldhead", ws), info("Old Head Name"), ...Array.from({ length: 20 }, (_, i) => asst(filler + i, i)), info("New Middle Name"), ...Array.from({ length: 8 }, (_, i) => asst(filler + (20 + i), 20 + i)), user("middle user", 1)], 1700000003);
    write("tail", [sess("tail", ws), info("Old Head"), user("hola", 1), ...Array.from({ length: 24 }, (_, i) => asst(filler + i, i)), info("Renamed Tail")], 1700000004);
    write("derived", [sess("derived", ws), user("migra la tabla a audit", 1), asst("ok", 2)], 1700000005);
    write("lateuser", [sess("lateuser", ws), ...Array.from({ length: 22 }, (_, i) => asst(filler + i, i)), user("primer mensaje tardio", 1), asst("respuesta", 30)], 1700000006);
  }, async (q) => {
    const byId = new Map((await q()).map((s) => [s.sessionId, s]));
    assert.equal(byId.get("early")?.name, "Early Name");
    assert.equal(byId.get("early")?.preview, "primer mensaje");
    assert.equal(byId.get("nomiddle")?.name, "Middle Name");
    assert.equal(byId.get("oldhead")?.name, "New Middle Name", "latest session_info wins even in the middle of >1MB");
    assert.equal(byId.get("tail")?.name, "Renamed Tail");
    assert.equal(byId.get("derived")?.name, "Tabla a audit");
    assert.equal(byId.get("derived")?.preview, "migra la tabla a audit");
    assert.equal(byId.get("lateuser")?.name, "Primer mensaje tardio");
    assert.equal(byId.get("lateuser")?.preview, "primer mensaje tardio");
  });
});

test("UTF-8 shrink rewrite rescans fully and no-newline final info is preserved", async () => {
  await harness((sd, ws, write) => {
    write("utfshrink", [sess("utfshrink", ws), info("Old Tail"), user("á".repeat(300000), 1)], 1700000100);
    write("nonlfinal", [], 1700000300);
  }, async (q, _ws, sd) => {
    await q(); // poblar el índice con la versión grande
    const f1 = path.join(sd, "proj", "2026-01-01T00-00-00-000Z_utfshrink.jsonl");
    const raw = [sess("utfshrink", _ws), info("New Head"), user("á".repeat(175000), 1)].join("\n") + "\n";
    fs.writeFileSync(f1, raw);
    fs.utimesSync(f1, 1700000200, 1700000200);
    const f2 = path.join(sd, "proj", "2026-01-01T00-00-00-000Z_nonlfinal.jsonl");
    fs.writeFileSync(f2, [sess("nonlfinal", _ws), info("Older Name"), info("Final No NL")].join("\n"));
    fs.utimesSync(f2, 1700000300, 1700000300);
    const byId = new Map((await q()).map((s) => [s.sessionId, s]));
    assert.equal(byId.get("utfshrink")?.name, "New Head");
    assert.equal(byId.get("nonlfinal")?.name, "Final No NL");
  });
});

test("in-place rewrite at same or larger size invalidates name index", async () => {
  await harness((sd, ws, write) => {
    write("rw", [sess("rw", ws), info("Name AAA"), user("á".repeat(5000), 1)], 1700001000);
  }, async (q, ws, sd) => {
    assert.equal((await q()).find((s) => s.sessionId === "rw")?.name, "Name AAA");
    const f = path.join(sd, "proj", "2026-01-01T00-00-00-000Z_rw.jsonl");
    fs.writeFileSync(f, [sess("rw", ws), info("Name BBB"), user("á".repeat(5000), 1)].join("\n") + "\n");
    fs.utimesSync(f, 1700001100, 1700001100);
    assert.equal((await q()).find((s) => s.sessionId === "rw")?.name, "Name BBB");
    fs.writeFileSync(f, [sess("rw", ws), info("Name CCC"), user("á".repeat(6000), 1)].join("\n") + "\n");
    fs.utimesSync(f, 1700001200, 1700001200);
    assert.equal((await q()).find((s) => s.sessionId === "rw")?.name, "Name CCC");
  });
});

test("warm head cache invalidates after append rename and keeps shape/order/limit", async () => {
  await harness((sd, ws, write) => {
    for (let i = 0; i < 55; i++) write(`h${i}`, [sess(`h${i}`, ws), user(`mensaje ${i}`, i)], 1700000000 + i);
    write("rename", [sess("rename", ws), info("Before Append"), user("hola", 1), ...Array.from({ length: 24 }, (_, i) => asst(filler + i, i))], 1700000100);
  }, async (q, _ws, sd) => {
    const first = await q();
    assert.equal(first.length, 50, "WORKSPACE_SESSIONS_LIMIT preserved");
    assert.deepEqual(Object.keys(first[0]).sort(), ["name", "preview", "sessionId", "updatedAt"]);
    assert.ok(first.every((s, i) => i === 0 || first[i - 1].updatedAt >= s.updatedAt));
    const file = path.join(sd, "proj", "2026-01-01T00-00-00-000Z_rename.jsonl");
    assert.equal((await q()).find((s) => s.sessionId === "rename")?.name, "Before Append");
    fs.appendFileSync(file, "\n" + info("After Append") + "\n");
    assert.equal((await q()).find((s) => s.sessionId === "rename")?.name, "After Append");
  });
});
