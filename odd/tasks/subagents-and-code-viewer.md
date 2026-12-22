# Subagents Viewer & Code/Diff Viewer

Adds a read-only subagents viewer panel (header tabs + live/recent sections, no mini prompt bar) backed by `GET /subagents`, and a `CodeBlock` code/diff viewer rendered for `edit`/`write` tool calls inside `ToolChips`.

## Specs

- S1: "falta una manera de ver los subagentes, aqui tienes una idea de como agregarlo" — card with header tabs, action buttons, scrollable section rows (`label`, `sub`, `time`, `body`, resolving state), backed by real `~/.pi/agent/gentle-agents/tasks/*.json` records through authenticated `GET /subagents`.
- S2: "quitandole lo de la mini prompt bar" — the subagents panel has no prompt input, draft state, user bubble, or send button.
- S3: "para poder ver el codigo que editas seria bueno poder agregar algo asi" — `CodeBlock` supports `"Code"` (line-numbered listing, light syntax coloring, Copy button) and `"Diff"` (single gutter, green/red tint and accent bar with hatched red bar, word-level add/del highlights, `+{added} -{removed}` stats), wired into `ToolChips` for `edit` and `write` (and `mcp_pi_edit`/`mcp_pi_write`).
- S4: "quiero que cada sesion de pi abierto tenga este icono que parece el de grok bot https://github.com/sheng-yh/Reproduce-grok-bot-icon" — each open Pi session row renders an animated minimal bot-head SVG icon with expressive state-reactive eyes (`idle`/`working`/`attention`/`error`), themed with `var(--ink)` / `var(--canvas)`, respecting `prefers-reduced-motion`, authored as original clean SVG (avoiding copying copyrighted xAI artwork marked all rights reserved in the reference repo).

## Tasks

- T1 (S1): Add `SubagentStatus`/`SubagentSummary` in `src/shared/types.ts`, `listSubagents` in `src/sync/subagents.ts`, `GET /subagents` in `src/sync/server.ts`, wire in `src/helper/index.ts`, extend `tests/subagents.test.ts` and `tests/sync-server.test.ts`.
- T2 (S1, S2): Add `client/src/components/SubagentsPanel.tsx`, wire into `client/src/main.tsx` (rail action + desktop panel + mobile overlay) and optional trigger in `client/src/chat.tsx` mobile header, add `tests/pwa-subagents.test.ts`.
- T3 (S3): Add `client/src/lib/code-diff.ts` and `client/src/components/CodeBlock.tsx`, wire into `client/src/components/ToolChips.tsx` and `client/src/chat.tsx`, add `tests/code-diff.test.ts`.
- T4 (S4): Add original `client/src/components/BotIcon.tsx`, animations in `client/src/motion.css`, wire into `TaskRows.tsx` and `main.tsx` for open sessions (`source !== "transcript"`), add `tests/pwa-bot-icon.test.ts`.
- T5 (S1-S4): Run `npm run lint`, root/client `tsc`, builds, full `npm test`, and deploy PWA shell on `nixos-laptop` (`loonbac@100.81.168.104`).
- T6 (S1-S4): Run native review (RDD), commit work units, push branch, open PR, merge when green.

## Log

- L1: User requested: `falta una manera de ver los subagentes, aqui tienes una idea de como agregarlo [ChatComposer React snippet with header tabs, actions, scrollable Section rows with label/sub/time/body, and composer] quitandole lo de la mini prompt bar`
- L2: User added: `para poder ver el codigo que editas seria bueno poder agregar algo asi [CodeBlock React snippet with Code and Diff variants, syntax highlighting, copy button, unified diff gutters, hatched red bar, word-level highlights]`
- L3: Decisions (reversible, Autonomous ODD Step 3):
  - Backend keeps `SessionAggregate.subagents: number` untouched for backward compatibility; adds authenticated `GET /subagents` returning `{ subagents: SubagentSummary[] }` bounded by `mtimeMs` scan + `limit` (default 30, max 100) + `MAX_SUMMARY_CHARS = 280`.
  - Subagents payload omits `prompt`, `cwd`, `sessionPath`, and full `thread.items`.
  - CodeBlock diffs computed client-side from `tool.arguments` (`edit` oldText/newText or edits[], `write` content) with zero new dependencies; lines/rows capped at 120 to protect mobile rendering.
  - Subagents panel tabs: `Activos` and `Recientes` (no mini prompt bar, no user bubble, no send button).
- L4: User requested: `quiero que cada sesion de pi abierto tenga este icono que parece el de grok bot https://github.com/sheng-yh/Reproduce-grok-bot-icon`. The reference repository README explicitly states the xAI artwork is "all rights reserved" (copyright © xAI); implemented an original minimal bot-head SVG (`client/src/components/BotIcon.tsx`) with theme tokens (`var(--ink)`, `var(--canvas)`, `var(--accent)`, `var(--red)`), expressive state eyes (`idle`/`working`/`attention`/`error`), and reduced-motion-safe CSS animations without copying any copyrighted artwork or code.
