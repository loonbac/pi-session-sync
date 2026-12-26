# Feature: Plugin Auto-Updater & Session-Safe Reload
Branch: `feat/plugin-auto-updater`
Scope: `src/shared/`, `src/sync/`, `src/helper/`, `client/src/`, `tests/`

## Specs
- S1: "hay que hacer que los plugins se actualicen cada cierto tiempo" — Periodic background check (configurable via `PI_SYNC_PLUGIN_CHECK_INTERVAL_MS`, default 30 min) inspects configured Pi packages in `settings.json` (`npm:*`, `git:*`, local git repos with reachable remotes); when updates are found and no managed Pi sessions are running, applies them automatically while holding the updating lock.
- S2: "que no deje abrir una nueva sesion si pi se esta actualizando" — While `PluginUpdateState.kind === "updating"`, `POST /sessions/start` rejects with HTTP `409` `{ error: "updating_plugins", message }` and the PWA disables new/resume session controls.
- S3: "que la web detecte si hay actalizacion pendiente que permita actualizar" — Server exposes `GET /plugins/status`, `POST /plugins/check`, `POST /plugins/update` and broadcasts `event: plugins` over SSE `/events`. When updates are pending (`kind: "available"`), the PWA shows a banner with the pending plugins and an "Actualizar" button (and live progress while `updating`, retry on `error`).
- S4: "eso cerrara todas las sesiones de pi y volvera a abrirlas tal y como estaban" — Applying updates snapshots all live managed sessions (`{ sessionId, workspaceId, path }`), stops them all (retiring from registry), installs updates, and reopens every captured session via `sessionManager.start({ workspaceId, path, resumeSessionId: sessionId })` even if installation fails (`finally` reopen guarantee).

## Tasks
- [x] T1 (S1, S4) [inline]: Add `PluginUpdateState` / `PluginUpdateItem` types in `src/shared/types.ts`, `pluginCheckIntervalMs` in `src/shared/config.ts`, and `src/sync/plugin-updater.ts` with explicit state machine, periodic check, auto-apply when idle, and close/install/reopen orchestration + unit tests (`tests/plugin-updater.test.ts`).
- [x] T2 (S2, S3, S4) [inline]: Wire `pluginUpdater` into `src/sync/server.ts` (`GET /plugins/status`, `POST /plugins/check`, `POST /plugins/update`, SSE `event: plugins`, `409 updating_plugins` guard on `/sessions/start`) and `src/helper/index.ts` + server tests (`tests/plugin-updater-server.test.ts`).
- [x] T3 (S2, S3) [gentle-ai-worker]: Add `client/src/components/PluginUpdateBanner.tsx`, wire `event: plugins` + `/plugins/status` + `/plugins/update` in `client/src/main.tsx`, disable session start/resume while updating in `client/src/components/WorkspacesSection.tsx`, style in `client/src/roam.css` + PWA tests (`tests/pwa-plugin-update.test.ts`).
- [x] T4 (S1–S4) [inline]: Run full verification (`npm run lint`, `npm run build`, `cd client && npm run build && npm run deploy`, `npm test`), update `AGENTS.md` / `src/sync/README.md` map, commit, RDD review, Issue/PR/merge, and verify live on `vps-hostbrr`.

## Log
- L1 (user): "hay que hacer que los plugins se actualicen cada cierto tiempo, que no deje abrir una nueva sesion si pi se esta actualizando, y que la web detecte si hay actalizacion pendiente que permita actualizar eso cerrara todas las sesiones de pi y volvera a abrirlas tal y como estaban"
- L3 (user): "dale comprela los no bloqueqntes tambien" — resolve the non-blocking advisories from the approved RDD review: total probe failure must surface as `error` (not silent idle), git updates only when the remote HEAD descends from local HEAD, unique labels for same-basename repos, and PWA fallback polling also refreshes plugin status.
- L2 (Autonomous ODD Step 3 — reversible decisions):
  - Default check interval: 30 minutes (`1_800_000` ms), configurable via `PI_SYNC_PLUGIN_CHECK_INTERVAL_MS`. Rejected: 1–5 min (too noisy against npm/git remotes).
  - Auto-apply policy: when periodic check finds updates and `sessionManager.list().length === 0`, apply automatically right away; when ≥1 managed session is active, transition to `available` and let the user trigger the restart from the PWA so active work is never killed unexpectedly.
  - Dirty git repos (e.g. `pi-workbuddy-connect` with local patch): compare `HEAD` vs `origin/HEAD`; if dirty and behind, skip with logged note rather than clobbering local patches; if clean and behind, `git pull --ff-only` (+ `npm run build` if `scripts.build` exists).
  - `POST /plugins/update` returns `202` immediately with the `updating` state and streams phase transitions (`stopping_sessions` -> `installing` -> `reopening_sessions` -> `idle`/`error`) over SSE `event: plugins` so long `npm install` runs never time out HTTP requests.
