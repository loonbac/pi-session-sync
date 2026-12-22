import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { listSubagents, liveSubagentCount } from "../src/sync/subagents.js";

function record(status: string): string {
  return JSON.stringify({ task: { agent: "gentle-ai-worker", status, parentSessionId: "s-parent" } });
}

test("counts only the subagents still running", () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-sync-agents-"));
  try {
    writeFileSync(join(dir, "a.json"), record("running"));
    writeFileSync(join(dir, "b.json"), JSON.stringify({ task: { agent: "gentle-ai-verify", status: "running" } }));
    writeFileSync(join(dir, "c.json"), record("completed"));
    writeFileSync(join(dir, "d.json"), record("failed"));

    assert.equal(liveSubagentCount(dir), 2);

    writeFileSync(join(dir, "a.json"), record("completed"));
    assert.equal(liveSubagentCount(dir), 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("no evidence reads as zero, never as an invented number", () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-sync-agents-"));
  try {
    writeFileSync(join(dir, "a.json"), record("completed"));
    assert.equal(liveSubagentCount(dir), 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  assert.equal(liveSubagentCount(join(tmpdir(), "pi-sync-no-existe-9931")), 0);
});

test("malformed records are ignored instead of throwing", () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-sync-agents-"));
  try {
    writeFileSync(join(dir, "broken.json"), "{not json");
    writeFileSync(join(dir, "nested.json"), JSON.stringify({ nothing: true }));
    writeFileSync(join(dir, "good.json"), record("queued"));
    assert.equal(liveSubagentCount(dir), 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("listSubagents returns bounded summaries sorted live-first and hides prompts/paths", () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-sync-agents-"));
  try {
    const longResult = "resultado ".repeat(60);
    writeFileSync(
      join(dir, "done.json"),
      JSON.stringify({
        task: {
          id: "t-done",
          agent: "gentle-ai-verify",
          label: "verify diff",
          explicitLabel: "Verificar cambio",
          parentSessionId: "s-a",
          status: "completed",
          prompt: "SECRETO DEL PROMPT",
          cwd: "/tmp/secret-cwd",
          sessionPath: "/tmp/secret.jsonl",
          startedAt: 1000,
          endedAt: 5000,
          turns: 4,
          toolCalls: 8,
          result: longResult
        },
        thread: { items: [{ kind: "thinking", text: "ignored" }] }
      })
    );
    writeFileSync(
      join(dir, "live.json"),
      JSON.stringify({
        task: {
          id: "t-live",
          agent: "gentle-ai-explore",
          label: "map repo",
          parentSessionId: "s-b",
          status: "running",
          lastStep: "reading src/sync/server.ts",
          startedAt: 2000,
          lastActivityAt: 4000,
          turns: 2,
          toolCalls: 5
        }
      })
    );
    writeFileSync(
      join(dir, "fail.json"),
      JSON.stringify({
        task: {
          id: "t-fail",
          agent: "gentle-ai-worker",
          label: "fix bug",
          parentSessionId: "s-a",
          status: "failed",
          error: "command exited 1",
          startedAt: 1500,
          endedAt: 6000
        }
      })
    );

    const all = listSubagents(dir);
    assert.deepEqual(
      all.map((item) => item.id),
      ["t-live", "t-fail", "t-done"],
      "live first, then most recently ended"
    );
    assert.equal(all[0].summary, "reading src/sync/server.ts");
    assert.equal(all[1].summary, "command exited 1");
    assert.equal(all[2].label, "Verificar cambio");
    assert.ok(all[2].summary && all[2].summary.endsWith("…"));
    assert.ok(all[2].summary!.length <= 281);

    const serialized = JSON.stringify(all[2]);
    assert.ok(!serialized.includes("SECRETO DEL PROMPT"));
    assert.ok(!serialized.includes("/tmp/secret-cwd"));
    assert.ok(!serialized.includes("/tmp/secret.jsonl"));

    const onlyA = listSubagents(dir, { parentSessionId: "s-a" });
    assert.deepEqual(
      onlyA.map((item) => item.id),
      ["t-fail", "t-done"]
    );

    assert.equal(listSubagents(dir, { limit: 1 }).length, 1);
    assert.deepEqual(
      listSubagents(dir, { activeOnly: true }).map((item) => item.id),
      ["t-live"]
    );
    assert.deepEqual(listSubagents(join(tmpdir(), "pi-sync-no-existe-list-9931")), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
