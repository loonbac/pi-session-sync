import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { liveSubagentCount } from "../src/sync/subagents.js";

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
