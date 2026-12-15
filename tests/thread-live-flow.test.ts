import test from "node:test";
import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, mkdirSync, writeFileSync, appendFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSessionRegistry } from "../src/sync/registry.js";
import { createSyncServer } from "../src/sync/server.js";

/**
 * Historia ficticia completa del streaming en vivo, contra un daemon real
 * con directorios de repuesto (nada toca ~/.pi):
 *
 * 1. La sesión transmite y publica su parcial -> /thread lo anexa vivo.
 * 2. La PWA vuelve a pedir con since= (el cursor no avanza con parciales).
 * 3. El mensaje completo llega al transcript -> el vivo desaparece.
 */
const TOKEN = "live-flow-token";
const SESSION_ID = "live-flow-session";

type Entry = Record<string, unknown>;

async function boot(run: (ctx: { base: string; dir: string }) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "pi-sync-liveflow-"));
  try {
    mkdirSync(join(dir, "proj"), { recursive: true });
    writeFileSync(
      join(dir, "proj", `2026-10-16T16-00-00-000Z_${SESSION_ID}.jsonl`),
      JSON.stringify({
        type: "message",
        id: "m1",
        timestamp: "2026-10-16T16:00:00.000Z",
        message: { role: "user", content: [{ type: "text", text: "cuéntame algo" }] }
      }) + "\n"
    );
    const registry = createSessionRegistry({ sessionTtlMs: 0 });
    const server: Server = createSyncServer({
      registry,
      token: TOKEN,
      subagentCount: () => 0,
      sessionsDir: dir
    });
    await new Promise<void>((resolve, reject) => {
      server.once("listening", () => resolve());
      server.once("error", reject);
      server.listen(0, "127.0.0.1");
    });
    const port = (server.address() as AddressInfo).port;
    try {
      await run({ base: `http://127.0.0.1:${port}`, dir });
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function thread(base: string, since?: string): Promise<Entry[]> {
  const params = new URLSearchParams({ sessionId: SESSION_ID });
  if (since) params.set("since", since);
  const response = await fetch(`${base}/thread?${params.toString()}`, {
    headers: { Authorization: `Bearer ${TOKEN}` }
  });
  assert.equal(response.status, 200, "el hilo existe");
  return ((await response.json()) as { entries: Entry[] }).entries;
}

test("el parcial ficticio viaja de la publicación al hilo en vivo", async () => {
  await boot(async ({ base }) => {
    const liveText = "Esto es una prueba **en vivo** del...";
    const publish = await fetch(`${base}/publish`, {
      method: "POST",
      headers: { "content-type": "application/json", Authorization: `Bearer ${TOKEN}` },
      body: JSON.stringify({
        app: "pi-session-sync",
        sessionId: SESSION_ID,
        name: "demo",
        cwd: "/tmp",
        provider: "demo",
        model: "demo",
        activity: "thinking",
        startedAt: 1792193670,
        approvals: [],
        livePartial: { text: liveText, updatedAtMs: Date.parse("2026-10-16T16:00:10.000Z") }
      })
    });
    assert.equal(publish.status, 204, "el daemon acepta el parcial");

    const first = await thread(base);
    const live = first.filter((e) => e.partial === true);
    assert.equal(live.length, 1, "el hilo trae exactamente un vivo");
    assert.equal(live[0].id, `live-${SESSION_ID}`, "con el id que el contrato promete");
    assert.equal(live[0].role, "assistant");
    assert.equal(live[0].text, liveText, "con el texto íntegro, sin recortes");

    const committed = first.filter((e) => !e.partial);
    const cursor = (committed.at(-1)?.timestamp ?? "") as string;
    const second = await thread(base, cursor);
    assert.ok(
      second.some((e) => e.partial === true),
      "el vivo sigue llegando con since= (el cursor no lo consume)"
    );
  });
});

test("cuando el completo llega, el vivo se retira sin duplicar", async () => {
  await boot(async ({ base, dir }) => {
    await fetch(`${base}/publish`, {
      method: "POST",
      headers: { "content-type": "application/json", Authorization: `Bearer ${TOKEN}` },
      body: JSON.stringify({
        app: "pi-session-sync",
        sessionId: SESSION_ID,
        name: "demo",
        cwd: "/tmp",
        provider: "demo",
        model: "demo",
        activity: "thinking",
        startedAt: 1792193670,
        approvals: [],
        livePartial: { text: "texto a medias", updatedAtMs: Date.parse("2026-10-16T16:00:10.000Z") }
      })
    });
    appendFileSync(
      join(dir, "proj", `2026-10-16T16-00-00-000Z_${SESSION_ID}.jsonl`),
      JSON.stringify({
        type: "message",
        id: "m2",
        timestamp: "2026-10-16T16:00:12.000Z",
        message: { role: "assistant", content: [{ type: "text", text: "texto completo y final" }] }
      }) + "\n"
    );
    const entries = await thread(base);
    assert.equal(
      entries.filter((e) => e.partial === true).length,
      0,
      "ni un vivo cuando el completo ya es posterior"
    );
    assert.ok(
      entries.some((e) => e.text === "texto completo y final" && !e.partial),
      "el completo queda como entrada final"
    );
  });
});

test("sesión idle o que publica sin livePartial no deja vivo fantasma en /thread", async () => {
  await boot(async ({ base, dir }) => {
    // 1. Sesión estaba pensando y transmitiendo
    await fetch(`${base}/publish`, {
      method: "POST",
      headers: { "content-type": "application/json", Authorization: `Bearer ${TOKEN}` },
      body: JSON.stringify({
        app: "pi-session-sync",
        sessionId: SESSION_ID,
        name: "demo",
        cwd: "/tmp",
        provider: "demo",
        model: "demo",
        activity: "thinking",
        startedAt: 1792193670,
        approvals: [],
        livePartial: { text: "mensaje que terminó de responder", updatedAtMs: Date.parse("2026-10-16T16:00:15.000Z") }
      })
    });

    // Transcript escribió el mensaje asistente con un timestamp ligeramente anterior o igual
    appendFileSync(
      join(dir, "proj", `2026-10-16T16-00-00-000Z_${SESSION_ID}.jsonl`),
      JSON.stringify({
        type: "message",
        id: "m2",
        timestamp: "2026-10-16T16:00:14.500Z", // Timestamp en transcript anterior a updatedAtMs
        message: { role: "assistant", content: [{ type: "text", text: "mensaje que terminó de responder" }] }
      }) + "\n"
    );

    // 2. La sesión pasa a idle y publica sin livePartial
    await fetch(`${base}/publish`, {
      method: "POST",
      headers: { "content-type": "application/json", Authorization: `Bearer ${TOKEN}` },
      body: JSON.stringify({
        app: "pi-session-sync",
        sessionId: SESSION_ID,
        name: "demo",
        cwd: "/tmp",
        provider: "demo",
        model: "demo",
        activity: "idle",
        startedAt: 1792193670,
        approvals: []
      })
    });

    // Al pedir /thread, NO debe haber ningún parcial fantasma
    const entries = await thread(base);
    const partials = entries.filter((e) => e.partial === true);
    assert.equal(
      partials.length,
      0,
      "una sesión en reposo (idle) o que publicó sin livePartial nunca debe devolver un vivo fantasma"
    );
  });
});

