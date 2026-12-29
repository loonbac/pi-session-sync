# Cross-Host Pi Session Hub

Feature branch: `feat/cross-host-peer-hub`
Source plan: Engram `pi-session-sync/cross-host-peer-plan` (observation #11362)

## Specs

- **S1 — Host metadata + outbound SSE `/inbox` delivery:**
  "Architecture: Multi-host hub in pi-session-sync over Tailscale (PC sessions publish to VPS hub and also appear in PWA). Remote delivery uses outbound SSE `GET /inbox` from the PC extension to the VPS hub (no inbound ports/SSH needed on PC)."
  - `SessionPublish` / `SessionSnapshot` include `host?: string`; `parsePublish` accepts it.
  - `resolveSyncConfig` supports `PI_SYNC_URL` (for extension client base URL) and `PI_SYNC_HOST_LABEL` (fallback `os.hostname()`).
  - Server exposes extension-authenticated `GET /inbox?sessionId=<id>` (SSE stream) and `POST /inbox/ack` (delivery acknowledgement), plus routes `/send` and control commands (`/abort`, `/compact`, `/reload`, `/answer`, `/image`, `/model`) through the session's active `/inbox` when the session is remote or lacks a local socket.
  - Extension connects to `GET /inbox`, executes incoming frames via its existing command handler, and posts `POST /inbox/ack`, reconnecting automatically with explicit connection states.

- **S2 — `sync_peer_list` and `sync_peer_send` extension tools:**
  - "Target selection: Any open session on the target host; send directly if 1 matches, ask user (by name/repo/host, never UID) if multiple match."
  - "Autonomy: Bidirectional (like local orchestrator sessions) — PC executes authorized tasks (asking for sudo/destructive ops) and replies back to the VPS session."
  - "Offline/no-session fallback: Inform the user in the VPS chat and output a copy-pasteable prompt."
  - Extension registers `sync_peer_list` and `sync_peer_send` via `pi.registerTool`, using `PI_SYNC_URL` + auth token.

- **S3 — PWA multi-host badge:**
  - `SessionAggregate` exposes `daemonHost?: string`; `client/src/main.tsx` mirrors `host?: string` on `SessionSnapshot`.
  - PWA renders a subtle host badge in the sidebar row and desktop/mobile chat header when a session is on a remote host or multiple hosts are active, without breaking existing workspace cards or `pwa/group.js` contracts.

- **S4 — Tailscale bind on VPS + `PI_SYNC_URL` on `nixos-pc`:**
  - VPS daemon reachable over Tailscale (`100.78.76.81:42771`) while preserving local `/health` and Cloudflare Tunnel loopback access (`scripts/vps-deploy.sh`, `bin/pi-session-sync`, VPS systemd unit).
  - `nixos-pc` configured to publish to the VPS hub over Tailscale (`PI_SYNC_URL` + matching token), coordinating with the `.nixos` owner session if `~/.nixos` requires edits.

## Tasks

- [x] **T1** (S1) — Add host metadata, `PI_SYNC_URL`, server `/inbox` + `/inbox/ack` SSE delivery, and extension inbox client (`inline`, commit: `e871d99`)
- [x] **T2** (S2) — Add `sync_peer_list` and `sync_peer_send` extension tools with target resolution, bidirectional reply headers, and offline fallback (`inline`, commit: `922f912`)
- [ ] **T3** (S3) — Add PWA multi-host badge and `daemonHost` awareness + deploy shell (`inline`, commit: pending)
- [ ] **T4** (S4) — Configure Tailscale bind on `vps-hostbrr` and `PI_SYNC_URL` on `nixos-pc` + end-to-end verification (`inline`, commit: pending)

## Log

- **L1 (user request):** `pi-session-sync/cross-host-peer-plan) continua con esto`
- **L2 (source plan #11362):** Agreed 4-slice cross-host Pi session hub over Tailscale: (1) host metadata + outbound SSE `/inbox` delivery, (2) `sync_peer_list`/`sync_peer_send` extension tools, (3) PWA multi-host badge, (4) Tailscale bind on VPS + `PI_SYNC_URL` on `nixos-pc`.
