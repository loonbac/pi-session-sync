import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createTokenUsageAggregator,
  tokenDaysFromTranscript
} from "../src/sync/token-usage.js";

function assistantLine(timestamp: string, usage: Record<string, number>): string {
  return JSON.stringify({
    type: "message",
    id: `id-${timestamp}-${Math.random()}`,
    timestamp,
    message: { role: "assistant", content: [{ type: "text", text: "hola" }], usage }
  });
}

test("tokenDaysFromTranscript: suma por día UTC y tolera líneas ajenas", () => {
  const raw = [
    assistantLine("2026-11-20T10:00:00.000Z", { totalTokens: 100, input: 10, output: 90 }),
    assistantLine("2026-11-20T23:59:59.000Z", { input: 5, output: 7, cacheRead: 3, cacheWrite: 0 }),
    assistantLine("2026-11-21T00:00:01.000Z", { totalTokens: 42 }),
    JSON.stringify({ type: "message", timestamp: "2026-11-20T10:00:00.000Z", message: { role: "user", content: [] } }),
    "esto no es json",
    ""
  ].join("\n");
  const byDay = tokenDaysFromTranscript(raw);
  assert.equal(byDay.get("2026-11-20"), 115, "totalTokens manda; sin él, la suma de partes");
  assert.equal(byDay.get("2026-11-21"), 42);
  assert.equal(byDay.size, 2);
});

test("aggregator: recorre proyectos y gentle-agents, cachea por archivo y calcula totales", async () => {
  const root = mkdtempSync(join(tmpdir(), "pi-sync-token-usage-"));
  const sessionsDir = join(root, "agent", "sessions");
  const projectDir = join(sessionsDir, "--home-loonbac-Proyectos-x--");
  const gentleDir = join(root, "agent", "gentle-agents", "sessions");
  mkdirSync(projectDir, { recursive: true });
  mkdirSync(gentleDir, { recursive: true });
  writeFileSync(
    join(projectDir, "2026-11-20T10-00-00-000Z_aaa.jsonl"),
    [
      assistantLine("2026-11-19T08:00:00.000Z", { totalTokens: 10 }),
      assistantLine("2026-11-20T08:00:00.000Z", { totalTokens: 100 })
    ].join("\n")
  );
  writeFileSync(
    join(gentleDir, "2026-11-20T09-00-00-000Z_bbb.jsonl"),
    assistantLine("2026-11-20T09:00:00.000Z", { totalTokens: 23 })
  );
  writeFileSync(join(projectDir, "notas.txt"), assistantLine("2026-11-20T09:00:00.000Z", { totalTokens: 999 }));

  const aggregator = createTokenUsageAggregator({
    sessionsDir,
    now: () => new Date("2026-11-20T12:00:00.000Z")
  });
  const first = await aggregator.report();
  assert.deepEqual(first.days, [
    { date: "2026-11-19", tokens: 10 },
    { date: "2026-11-20", tokens: 123 }
  ]);
  assert.equal(first.today, 123);
  assert.equal(first.thisMonth, 133);
  assert.equal(first.allTime, 133);

  // Un archivo que crece se re-parsea; el resto sale del caché por identidad.
  const firstFile = join(projectDir, "2026-11-20T10-00-00-000Z_aaa.jsonl");
  writeFileSync(
    firstFile,
    [
      assistantLine("2026-11-19T08:00:00.000Z", { totalTokens: 10 }),
      assistantLine("2026-11-20T08:00:00.000Z", { totalTokens: 100 }),
      assistantLine("2026-11-20T11:00:00.000Z", { totalTokens: 7 })
    ].join("\n")
  );
  const second = await aggregator.report();
  assert.equal(second.today, 130, "el turno nuevo del archivo cambiado suma");
  assert.equal(second.allTime, 140);
});

test("aggregator: directorio inexistente responde vacío, sin lanzar", async () => {
  const aggregator = createTokenUsageAggregator({
    sessionsDir: join(tmpdir(), "pi-sync-token-usage-inexistente"),
    now: () => new Date("2026-11-20T12:00:00.000Z")
  });
  const report = await aggregator.report();
  assert.deepEqual(report.days, []);
  assert.equal(report.allTime, 0);
});
