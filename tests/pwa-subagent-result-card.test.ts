import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { parseSubagentResultNote } from "../client/src/components/SubagentResultCard.tsx";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

test("parseSubagentResultNote parses RDD subagent completion notes with verdict and body", () => {
  const sample = `Subagent gentle-ai-verify (task my862msk-1-c6z5, "Verificar tarball portable PR #73") finished.

Verdict: PASS
Observed HEAD: f9c619c83f6710d4afe3dca6b18e3e7dd9552978 on feat/portable-tarball.
No repo mutations; no unverified checks.`;

  const parsed = parseSubagentResultNote(sample);
  assert.ok(parsed, "debe reconocer notas de subagentes terminados");
  assert.equal(parsed.agent, "gentle-ai-verify");
  assert.equal(parsed.taskId, "my862msk-1-c6z5");
  assert.equal(parsed.label, "Verificar tarball portable PR #73");
  assert.equal(parsed.outcome, "finished");
  assert.equal(parsed.verdict, "PASS");
  assert.match(parsed.body, /Observed HEAD: f9c619c83f/);
});

test("parseSubagentResultNote handles failed/cancelled/timed out outcomes and no verdict", () => {
  const failed = parseSubagentResultNote(
    'Subagent gentle-ai-worker (task abc-1, "Fix parser") failed.\n\nVerdict: FAIL\nExit code 1'
  );
  assert.ok(failed);
  assert.equal(failed.outcome, "failed");
  assert.equal(failed.verdict, "FAIL");

  const timedOut = parseSubagentResultNote(
    'Subagent gentle-ai-explore (task xyz-2, "Map auth") timed out.\n\nPartial output'
  );
  assert.ok(timedOut);
  assert.equal(timedOut.outcome, "timed_out");
  assert.equal(timedOut.verdict, undefined);
});

test("parseSubagentResultNote ignores ordinary system notes", () => {
  assert.equal(
    parseSubagentResultNote("Receipt-driven development is enabled, and this worktree holds an unreviewed candidate."),
    null
  );
  assert.equal(parseSubagentResultNote(""), null);
});

test("chat.tsx wires SubagentResultCard collapsed by default for subagent notes", () => {
  const chat = readFileSync(join(repoRoot, "client", "src", "chat.tsx"), "utf8");
  const card = readFileSync(join(repoRoot, "client", "src", "components", "SubagentResultCard.tsx"), "utf8");
  assert.match(chat, /parseSubagentResultNote/, "chat detecta notas de subagentes");
  assert.match(chat, /<SubagentResultCard/, "chat monta la tarjeta especializada");
  assert.match(card, /useState\(false\)/, "la tarjeta arranca colapsada para no tapar el hilo");
});
