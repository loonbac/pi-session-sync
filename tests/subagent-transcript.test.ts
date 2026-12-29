import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { findTranscript, readLatestThinkingLevel, readThreadEntries } from "../src/shared/thread.js";

describe("subagent transcript discovery and thinkingLevel", () => {
  it("finds flat gentle-agents/sessions transcripts and reads entries + latest thinkingLevel", () => {
    const agentRoot = mkdtempSync(join(tmpdir(), "pi-sync-subagent-thread-"));
    try {
      const sessionsDir = join(agentRoot, "sessions");
      const subagentSessionsDir = join(agentRoot, "gentle-agents", "sessions");
      mkdirSync(sessionsDir, { recursive: true });
      mkdirSync(subagentSessionsDir, { recursive: true });

      const sid = "01a2b39c-1f70-7279-9919-af57fd282573";
      const file = join(subagentSessionsDir, `2026-12-26T18-28-03-057Z_${sid}.jsonl`);
      writeFileSync(
        file,
        [
          JSON.stringify({ type: "session", version: 3, id: sid, timestamp: "2026-12-26T18:28:03.057Z", cwd: "/repo" }),
          JSON.stringify({ type: "model_change", id: "m1", timestamp: "2026-12-26T18:28:28.181Z", provider: "opencode-go", modelId: "deepseek-v4.1-flash" }),
          JSON.stringify({ type: "thinking_level_change", id: "t1", timestamp: "2026-12-26T18:28:28.181Z", thinkingLevel: "max" }),
          JSON.stringify({ type: "thinking_level_change", id: "t2", timestamp: "2026-12-26T18:28:31.544Z", thinkingLevel: "high" }),
          JSON.stringify({
            type: "message",
            id: "u1",
            timestamp: "2026-12-26T18:28:32.000Z",
            message: { role: "user", content: [{ type: "text", text: "Explora el repositorio" }] }
          }),
          JSON.stringify({
            type: "message",
            id: "a1",
            timestamp: "2026-12-26T18:28:35.000Z",
            message: {
              role: "assistant",
              content: [{ type: "text", text: "Revisando archivos principales." }]
            }
          })
        ].join("\n") + "\n"
      );

      assert.equal(findTranscript(sessionsDir, sid), file);
      assert.equal(readLatestThinkingLevel(sessionsDir, sid), "high");
      const entries = readThreadEntries(sessionsDir, sid);
      assert.ok(entries && entries.length === 2);
      assert.equal(entries[0]!.text, "Explora el repositorio");
      assert.equal(entries[1]!.text, "Revisando archivos principales.");
    } finally {
      rmSync(agentRoot, { recursive: true, force: true });
    }
  });
});
