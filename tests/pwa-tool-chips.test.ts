import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { groupAssistantEntries, type GroupableChatEntry } from "../client/src/lib/thread-grouping.ts";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

test("groupAssistantEntries preserves chronological order between messages and tool actions", () => {
  const tool = (id: string, name: string) => ({ id, name, arguments: {} });
  const input: GroupableChatEntry[] = [
    {
      id: "a1",
      role: "assistant",
      text: "CI verde. Mergeo el PR #78:",
      tools: [tool("t1", "bash")]
    },
    {
      id: "a2",
      role: "assistant",
      text: "",
      tools: [tool("t2", "bash"), tool("t3", "todo")]
    },
    {
      id: "a3",
      role: "assistant",
      text: "PR #78 mergeado y tareas cerradas."
    }
  ];

  const grouped = groupAssistantEntries(input);
  assert.equal(grouped.length, 3, "separa mensaje inicial, bloque de acciones intermedio y mensaje final");
  assert.equal(grouped[0].text, "CI verde. Mergeo el PR #78:");
  assert.equal(grouped[0].tools, undefined, "el primer mensaje no arrastra las acciones encima");
  assert.equal(grouped[1].text, "");
  assert.deepEqual(
    grouped[1].tools?.map((t) => t.id),
    ["t1", "t2", "t3"],
    "las acciones consecutivas entre ambos mensajes se agrupan juntas"
  );
  assert.equal(grouped[2].text, "PR #78 mergeado y tareas cerradas.");
  assert.equal(grouped[2].tools, undefined);
});

test("ToolChips expands while active and compacts automatically once actions finish", () => {
  const chips = readFileSync(join(repoRoot, "client", "src", "components", "ToolChips.tsx"), "utf8");
  const chat = readFileSync(join(repoRoot, "client", "src", "chat.tsx"), "utf8");
  assert.match(chips, /active\?:\s*boolean/, "ToolChips acepta la prop active");
  assert.match(chips, /manualOpen\s*\?\?\s*Boolean\(active\)/, "se expande mientras está activo y se compacta al terminar salvo interacción manual");
  assert.match(chat, /<ToolChips[\s\S]*?active=/, "chat pasa el estado activo al bloque de ToolChips");
});
