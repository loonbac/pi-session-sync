# PWA Web Push (Phase 2 — VAPID)

Implement real Web Push (RFC 8292 VAPID ES256 + RFC 8291 `aes128gcm`) with zero new runtime dependencies so session notifications arrive even when the PWA is closed or the phone screen is locked (iOS 16.4+ installed PWA, Android Chrome).

## Specs

- **S1**: Zero new runtime dependencies in root `package.json`; use Node `node:crypto` for P-256 VAPID keys, ES256 JWT signing (`Authorization: vapid t=..., k=...`), and `aes128gcm` payload encryption (RFC 8291 / RFC 8188).
- **S2**: Persist VAPID keys (`vapid.json`, mode `0600`) and push subscriptions (`push-subscriptions.json`, mode `0600`) outside git under `config.stateDir` (`PI_SYNC_STATE_DIR` or `$XDG_STATE_HOME/pi-session-sync` or `~/.local/state/pi-session-sync`).
- **S3**: Expose authenticated daemon routes (same `Authorization: Bearer <token>` guard as existing API): `GET /push/public-key`, `POST /push/subscribe`, `POST /push/unsubscribe`. Validate subscription endpoints (`https:` only) and raw key lengths (`p256dh` = 65 bytes uncompressed `0x04`, `auth` = 16 bytes).
- **S4**: Trigger outbound Web Push on the exact three approved events directly from daemon `POST /publish` / `POST /retire` (never gated on connected SSE clients): new `approval.id`, `thinking|tooling|editing` → `idle`, transition into `error`. First observation of a `sessionId` sets baseline silently. Automatically prune subscriptions that respond `404` or `410`.
- **S5**: Service Worker (`client/scripts/deploy.mjs`, bumped to `pi-chat-v8`, `API_PATHS` includes `/push/public-key`) handles `push` events and always calls `self.registration.showNotification(...)` (iOS 16.4+ `userVisibleOnly` compliance).
- **S6**: Client `NotificationToggle` and `notifications.ts` subscribe/unsubscribe `PushManager` and sync with the daemon using `token`; automatically upgrade already-enabled Phase 1 clients on load; skip duplicate local `showSessionNotification` when push subscription is active, keeping Phase 1 local fallback when push is unsupported or fails.
- **S7**: Keep `AGENTS.md` invariants intact (`tests/pwa-react-deploy.test.ts` updated for `pi-chat-v8` and `/push/public-key`, `src/sync/README.md` / `client/src/lib/README.md` updated).

## Tasks

- T1 | S1, S2 | inline | Implement `src/sync/web-push.ts` (VAPID keys, RFC 8292 JWT, RFC 8291 encryption, validation, subscription store, sender) and `src/shared/config.ts` (`stateDir`, `vapidSubject`) + `src/shared/types.ts` | done
- T2 | S4 | inline | Implement `src/sync/notify-diff.ts` (session transition diff mirroring Phase 1 rules with baseline and retire cleanup) | done
- T3 | S3, S4 | inline | Wire `/push/public-key`, `/push/subscribe`, `/push/unsubscribe`, and `publish`/`retire` notifications in `src/sync/server.ts` and `src/helper/index.ts` | done
- T4 | S5, S6, S7 | inline | Add SW `push` handler (`pi-chat-v8`, `API_PATHS`), client `PushManager` sync in `notifications.ts`, `NotificationToggle.tsx`, `main.tsx`, and update READMEs | done
- T5 | S1-S7 | inline | Add unit & integration tests (`tests/web-push.test.ts`, `tests/pwa-notifications.test.ts`, `tests/pwa-react-deploy.test.ts`), verify on `nixos-laptop` (`291/291 pass`, `eslint` clean, `pi-chat-v8` deployed) | done
- T6 | S1-S7 | gentle-ai-verify + RDD | Independent high-risk verification (items 1, 2, 3), RDD review (`gentle_review_run`), issue/PR/merge, live sync & daemon restart handoff | in_progress

## Log

- **L1** (verbatim user requests): "Me gustaría que la pwa tenga notificacions" / "¿Qué alcance de notificaciones quieres implementar en la PWA?: En 2 fases (local primero, luego Web Push)" / "¿Qué eventos deberían disparar una notificación?: Aprobaciones y preguntas, Fin de turno, Errores de sesión" / "Si continua"
- **L2** (decision): Zero-dependency Web Push via Node `node:crypto` (RFC 8291 `aes128gcm` + RFC 8292 VAPID ES256) to preserve root `package.json` zero runtime deps rule.
- **L3** (decision): Default `vapidSubject` = `https://github.com/loonbac/pi-session-sync` (accepted by APNs, FCM, and Autopush). Always call `showNotification` inside SW `push` handler (required by iOS 16.4+ `userVisibleOnly: true`); client suppresses local duplicate when push subscription is active.
- **L4** (environment): Tailscale Serve HTTPS is already active (`https://nixos-pc.tail3d2680.ts.net -> http://127.0.0.1:42771`).
