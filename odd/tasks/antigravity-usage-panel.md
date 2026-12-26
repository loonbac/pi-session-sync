# Antigravity Usage Panel in Ressy-Agents Sidebar

Show real-time Antigravity quota pools (Gemini and Claude/GPT; weekly + 5h windows) in the left rail of `pi-session-sync` (Ressy-Agents), collected efficiently by the daemon via `agy --print /usage --output-format json` and pushed over the existing `/events` SSE stream.

## Specs

- **S1**: "en el panel de la izquierda me muestres el usage mensual primero de antigravity" — Display Antigravity quota in the left rail (`roam-rail`) of Ressy-Agents (`pi-session-sync`), structured to allow additional providers later. Because Antigravity exposes `weekly` and `5h` windows (no monthly window), render both real windows per pool (weekly primary, 5h secondary) for **Gemini Models** and **Claude and GPT models**.
- **S2**: Collect usage from the daemon via `agy --print /usage --output-format json --print-timeout 20s` (path configurable via `PI_SYNC_AGY_BIN`, default `"agy"`), never from the browser and never reading credential files (`auth.json`).
- **S3**: Protect against overload/hangs/recursion:
  - Process timeout (25s, kill process group) and stdout cap (1 MiB).
  - Single-flight promise deduplication (at most one `agy` process running at a time).
  - Zero background executions when 0 SSE clients are connected.
  - Base periodic refresh every 180s (±10s jitter) while clients are connected.
  - Event-driven debounced refresh (12s) when an Antigravity session transitions from active (`thinking`/`tooling`/`editing`) to `idle`.
  - Global minimum cooldown of 60s between successful fetches (including manual refresh).
  - Exponential backoff on failure (`2m -> 5m -> 15m` cap) with `stale-while-revalidate` (preserve last valid groups as `kind: "stale"`).
- **S4**: Expose quota via existing daemon auth (Bearer token or Cloudflare Access JWT):
  - `GET /quota` returns `QuotaSnapshot`.
  - `POST /quota/refresh` triggers a guarded refresh (respecting single-flight and 60s cooldown) and returns `QuotaSnapshot`.
  - `GET /events` emits initial `event: quota` on connect and broadcasts updates when snapshot changes.
- **S5**: Use an explicit discriminated union (`ProviderQuotaState`: `idle | ok | stale | error`) — no implicit multi-boolean state machine. Handle missing `reset_time` gracefully (e.g., 100% intact 5h bucket).
- **S6**: Left rail UI (`QuotaPanel`) shows `Antigravity`, relative age (`stale` indicator when stale), manual refresh button, and compact rows for `Gemini` and `Claude / GPT` with `tabular-nums`, local countdown timers computed from `resetTime` without extra requests, and threshold colors (`<25%` warn, `<10%` critical).
- **S7**: All builds, lint, and tests run on `nixos-laptop` (`loonbac@100.81.168.104`). After PR merge to `main`, VPS auto-deploy picks up the commit and `PI_SYNC_AGY_BIN=/home/loonbac/.local/bin/agy` is configured in systemd on `vps-hostbrr`.

## Tasks

- [x] **T1** (S1, S5) — Define shared quota types (`src/shared/types.ts`) and `agyBin` config (`src/shared/config.ts`). Route: inline. Commit: included in slice commit on `feat/antigravity-usage-panel`.
- [x] **T2** (S2, S3, S4, S5) — Implement daemon quota tracker (`src/sync/quota-tracker.ts`), wire into `src/sync/server.ts` and `src/helper/index.ts`, and add `tests/quota-tracker.test.ts`. Route: inline (after initial worker returned no report). Commit: included in slice commit.
- [x] **T3** (S1, S5, S6) — Implement `client/src/components/QuotaPanel.tsx`, wire SSE `quota` + refresh into `client/src/main.tsx`, add styles in `client/src/roam.css`, and add `tests/pwa-quota-panel.test.ts`. Route: `gentle-ai-worker`. Commit: included in slice commit.
- [x] **T4** (S7) — Sync to `nixos-laptop`, run `npm run lint`, `npm run build`, `npm test`, and `cd client && npm run build`; add `/quota` and `/quota/refresh` to `API_PATHS` in `client/scripts/deploy.mjs` (bump `WORKER_VERSION` to `pi-chat-v22`) and pin in `tests/pwa-react-deploy.test.ts`. Route: parent. Commit: included in slice commit.
- [ ] **T5** (S7) — Run native review (RDD), open issue/PR, merge to `main`, verify VPS auto-deploy and live `/quota` response (`PI_SYNC_AGY_BIN` drop-in optional; `PATH` already includes `/home/loonbac/.local/bin`). Route: parent. Commit: pending.

## Log

- **L1** (user, verbatim): "ok, genial, necesito que en el panel de la izquierda me muestres el usage mensual primero de antigravity" -> after plan noting Antigravity exposes `weekly` + `5h` (no monthly) and asking whether it refers to `pi-session-sync` or Gentle Shell -> "si, es de este proyecto, perdon no habia habierto la sesion en la carpeta correcta"
- **L2** (decision, autonomous ODD step 3): Proceeds with `weekly` (primary) + `5h` (secondary) real windows for Gemini and Claude/GPT pools, 180s base cadence + 12s post-turn debounce + 60s cooldown + single-flight + 0-client pause. Reversible choice: can add local-transcript monthly estimate separately if requested later.
- **L3** (evidence): Live probe on `vps-hostbrr` (`agy 1.6.4`) confirmed `agy --print /usage --output-format json --print-timeout 20s` returns `command.data.groups[]` with `Gemini Models` (`gemini-weekly`, `gemini-5h`) and `Claude and GPT models` (`3p-weekly`, `3p-5h` with omitted `reset_time`).
- **L4** (verification, `nixos-laptop`): `npm run lint` passed, root `npm run build` passed, `cd client && npm run build` passed, full suite passed 404/405 with 1 failure (`tests/pwa-react-deploy.test.ts` requiring `/quota` in `API_PATHS`). Added `/quota` and `/quota/refresh` to `client/scripts/deploy.mjs`, bumped `WORKER_VERSION` to `pi-chat-v22`, updated `tests/pwa-react-deploy.test.ts`; re-ran `npm run lint` and targeted suite (`tests/pwa-react-deploy.test.ts`, `tests/quota-tracker.test.ts`, `tests/pwa-quota-panel.test.ts`): 25/25 passed.
- **L5** (evidence, `vps-hostbrr`): `/etc/systemd/system/pi-session-sync.service.d/pi-bin.conf` already includes `/home/loonbac/.local/bin` in `PATH`, and `/home/loonbac/.local/bin/agy` exists and is executable (`-rwxr-xr-x`).
