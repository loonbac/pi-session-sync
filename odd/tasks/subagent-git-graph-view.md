# Feature: Subagent Git-Graph Tree & Read-Only Session View
Branch: `feat/subagent-git-graph-view`
Scope: `src/shared/types.ts`, `src/extension/index.ts`, `src/sync/server.ts`, `client/src/lib/subagent-tree.ts`, `client/src/components/primitives/TaskRows.tsx`, `client/src/main.tsx`, `client/src/chat.tsx`, `client/src/roam.css`, `client/scripts/deploy.mjs`, `tests/`

## Specs
- S1: "necesito que los subagentes se puedan ver como si fuera una sesion normal pero sin la prompt bar" — Child Pi sessions (`GENTLE_PI_AGENTS_CHILD=1`) publish `isSubagent: true`; clicking a subagent opens `ChatView` with full live thread/streaming/tools/thinking and WITHOUT rendering the composer/prompt bar (`data-composer`).
- S2: "ademas que se vea que es un subagente de la sesion principal, para esto puedes hacer como el grafico de git, asi con ese diseno de esos nodos" — The daemon correlates each subagent session to its `parentSessionId` (via `GENTLE_PI_PARENT_SESSION_ID`, active task records, or same-cwd live main session); the sidebar orders subagents directly under their parent and renders an inline SVG git-graph branch connector (parent vertical trunk line + smooth cubic Bézier curve into colored branch node) matching the git-graph node style.

## Tasks
- [x] T1 (S1, S2) [inline]: Add `isSubagent`/`parentSessionId` to `SessionPublish` in `src/shared/types.ts`, publish `isSubagent` in `src/extension/index.ts`, correlate `parentSessionId` in `src/sync/server.ts` + tests (`tests/subagent-parent-link.test.ts`).
- [x] T2 (S1, S2) [gentle-ai-worker]: Add pure tree ordering in `client/src/lib/subagent-tree.ts`, git-graph SVG branch nodes in `client/src/components/primitives/TaskRows.tsx` & `client/src/roam.css`, wire tree + `isSubagent` in `client/src/main.tsx`, hide prompt bar for subagents in `client/src/chat.tsx`, bump SW to `pi-chat-v25` + tests (`tests/pwa-subagent-tree.test.ts`).
- [x] T3 (S1, S2) [inline]: Run full verification (`npm run lint`, `npm run build`, `cd client && npm run deploy`, `npm test`), commit, RDD assess/review, Issue/PR/merge, deploy & verify on `vps-hostbrr`.

## Log
- L1 (user): "[Image#6] necesito que los subagentes se puedan ver como si fuera una sesion normal pero sin la prompt bar, ademas que se vea que es un subagente de la sesion principal, para esto puedes hacer como el grafico de git, [Image#7] asi con ese diseno de esos nodos"
- L2 (Autonomous ODD Step 3 — reversible decisions):
  - Parent correlation order in `server.ts`: explicit `session.parentSessionId` -> matching active subagent task record whose `parentSessionId` is live in the same `cwd` -> single/most-recent live non-subagent session in the same `cwd` (preferring `managed: true`).
  - Sessions without subagents keep their exact existing row layout without extra indentation or git-graph gutter.
  - Subagent `ChatView` omits the entire bottom composer container (and read-only warning) while preserving live polling, streaming partials, tool chips, and pinned scroll.
