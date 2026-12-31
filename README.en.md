# pi-session-sync

> **Language / Idioma:** English (this file) · [Español (`README.md`)](./README.md)

**pi-session-sync** is designed to be used with **Gentle-Pi / Gentle-Shell** (on top of [Pi](https://github.com/earendil-works/pi-coding-agent)) and lets you view and control your live coding sessions from your phone or desktop browser through a lightweight PWA.

A Pi extension publishes each live session's state to a local HTTP daemon (zero runtime dependencies), and the web UI brings your projects, live conversation threads, pending approvals, and Engram memories into one clean interface.

---

## What you can do

- **Follow sessions in real time:** read the full conversation thread (messages, collapsible thinking, tool calls, and code diffs) with live streaming.
- **Interact from mobile or desktop:** send prompts, attach images, trigger `/` commands (`/compact`, `/reload`, `/model`, and session commands), and mention files or peer sessions with `@`.
- **Answer approvals away from the terminal:** respond to `ask_user_choice` and `ask_user_question` prompts directly from the PWA.
- **Track subagents cleanly:** subagents appear underneath their parent orchestrator session with a git-graph tree connector and a read-only conversation view.
- **Manage workspaces and sessions:** add git folders from the web UI to start, resume, or close daemon-managed Pi sessions.
- **Browse Engram memory:** open **Memoria Engram** from the left rail to view a memory summary, browse by project, and read each memory in read-only mode (`~/.engram/engram.db`).
- **Web Push notifications & multi-host support:** get notified when a session finishes or needs your input, and connect remote sessions over the SSE `/inbox` channel.
- **Protected access:** fail-closed Bearer token authentication (`PI_SYNC_TOKEN`) plus optional Cloudflare Access RS256 JWT verification for tokenless browser login.

---

## How it works

```text
[ Pi session + extension ] ──(POST /publish + socket / SSE /inbox)──▶ [ HTTP Daemon (Node) ] ──▶ [ PWA (React) ]
```

1. **Pi extension (`src/extension/`):** observes each live session, publishes snapshots, and exposes a control channel without ever blocking Pi.
2. **Local daemon (`src/sync/`, `src/helper/`):** pure TypeScript/Node HTTP server (zero runtime dependencies) that aggregates sessions, serves the PWA, reads JSONL transcripts, and queries Engram read-only.
3. **PWA (`client/`):** React 19 + Vite + Tailwind CSS 4 web app with light/dark theme, responsive mobile & desktop layouts, and installable PWA support.

---

## Quick start

### Requirements

- **Node.js** `^22.18.0` or `>=24` (root) and `^22.20.0` or `>=24.12.0` (`client/`).

### 1. Install and build

```bash
npm install
npm run build

cd client
npm install
npm run deploy
cd ..
```

`npm run deploy` inside `client/` builds the PWA and copies the static shell into `pwa/`.

### 2. Start the daemon

The daemon fails closed unless a device token is set:

```bash
export PI_SYNC_TOKEN="choose-a-long-random-token"
node dist/cli/run-helper.js
```

By default it listens on `http://127.0.0.1:42771`. Open that URL in your browser and enter your token.

### 3. Register the Pi extension

Install this package in Pi pointing to your local checkout:

```bash
pi install /path/to/pi-session-sync
```

Make sure Pi has access to the same `PI_SYNC_TOKEN` (and `PI_SYNC_URL` if the daemon runs on another host).

---

## Main environment variables

| Variable | Description | Default |
| :--- | :--- | :--- |
| `PI_SYNC_TOKEN` | **Required.** Bearer token used to authenticate the extension and PWA. | — |
| `PI_SYNC_HOST` | Bind host for the HTTP daemon. | `127.0.0.1` |
| `PI_SYNC_PORT` | HTTP port for the daemon. | `42771` |
| `PI_SYNC_URL` | Hub base URL for extensions publishing from another machine. | `http://<host>:<port>` |
| `PI_SYNC_HOST_LABEL` | Human-readable host badge shown in multi-host setups. | `os.hostname()` |
| `PI_SYNC_FS_ROOT` | Root directory allowed when browsing folders for workspaces. | `$HOME` |
| `PI_SYNC_CF_ACCESS_TEAM` | Cloudflare Access team domain (e.g. `team.cloudflareaccess.com`). | Disabled |
| `PI_SYNC_CF_ACCESS_AUD` | Cloudflare Access application `AUD` tag (requires `TEAM`). | Disabled |
| `ENGRAM_DB` | Explicit path to `engram.db` for the **Memoria Engram** view. | `~/.engram/engram.db` |

---

## VPS services (meditation + Ressy persona)

Besides the daemon, the VPS runs two services versioned in [`service/`](service/), installed with one idempotent script:

```bash
~/pi-session-sync-src/scripts/install-vps-services.sh   # or /opt/pi-session-sync-src/...
```

- **Engram meditation** (`service/meditation/` + `service/systemd/`): `systemd --user` timers firing one-shot Pi sessions — daily (03:30, light: recent duplicates/contradictions) and weekly (Sundays 04:30, deep: transcript mining + audit). They merge/supersede stale memory topics, never delete, and never edit `AGENTS.md` or skills on their own (proposals land in the report). Summaries land in Engram (visible in **Memoria**) and `~/meditation/reports/`.
- **Ressy persona** (`service/ressy/`): hybrid overlay on gentle-pi's upstream persona (verbatim base + own delimited layer: neutral Spanish, 24/7 watcher mode, conviction gate). `sync-ressy-persona` re-copies the current base after every update and reapplies the layer; `--check` verifies without changes.
- **User linger** enabled by the installer so user timers survive logout and reboot.

---

## Project layout

- `service/` — Versioned VPS services: meditation prompts/runner (`meditation/`), user systemd units (`systemd/`), and the Ressy persona (`ressy/`); installed by `scripts/install-vps-services.sh`.
- `src/extension/` — Pi extension (state publishing, control channel, `/inbox`, and peer tools).
- `src/sync/` — HTTP daemon, session registry, workspaces, Web Push, Cloudflare Access, provider quotas, and Engram reader.
- `src/shared/` — Shared protocol types, config resolution, and JSONL transcript reader.
- `src/helper/` & `src/cli/` — Daemon wiring and CLI entrypoint (`pi-session-sync-helper`).
- `client/` — React + Vite + Tailwind CSS PWA client.
- `tests/` — Full `node:test` suite (unit, integration, and browser probes).

---

## Development and testing

```bash
npm run lint                  # ESLint across src/ and client/src/
npm run build                 # Root TypeScript build & typecheck
(cd client && npm run build)  # Client typecheck & Vite build
npm test                      # Full test suite
```
