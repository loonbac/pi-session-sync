# `src/sync/`

## Responsabilidad
Núcleo del daemon local: mantiene el registro de sesiones publicadas, gestiona workspaces y sesiones Pi lanzadas por el daemon, lee transcripts JSONL, reenvía mensajes/comandos por socket Unix, cuenta subagentes activos y expone la API HTTP y estáticos PWA.

## API pública
- `server.ts`, `registry.ts`, `inbox.ts`: `createSyncServer`, `createSessionRegistry`, `createSessionInbox`, `InboxDispatchError`.
- `workspaces.ts`, `folders.ts`: `createWorkspaceStore`, `WorkspaceRecord`, `listFolders`, `isGitDirectory`.
- `session-manager.ts`, `plugin-updater.ts`: `createSessionManager`, `createPluginUpdater`, `PluginUpdater`.
- `quota-tracker.ts`, `subagents.ts`, `engram.ts`: `createQuotaTracker`, `liveSubagentCount`, `listSubagents`, `createEngramReader`, `EngramUnavailableError`.
- `forward.ts`: `forwardMessage`, `forwardControl`, `readLivePresenceRecord`, `findLivePresenceRecord`, `ForwardError`, `ControlError`.
- `web-push.ts`, `notify-diff.ts`: `createWebPushService`, `createPushSubscriptionStore`, `loadOrCreateVapidKeys`, `createSessionNotifier`.
- `cloudflare-access.ts`: `createCloudflareAccessVerifier`, `CloudflareAccessVerifier`.

## Imports permitidos
- Biblioteca estándar de Node (`node:*`), `../shared/*` (`config.js`, `types.js`, `thread.js`) y módulos hermanos de `src/sync/`.
- Prohibido importar `src/extension/`, `src/helper/`, `src/cli/` o `client/`.

## Invariantes
- Toda ruta de API en `server.ts` (excepto `/health` y estáticos PWA) exige autenticación con token en tiempo constante (`timingSafeEqual`) o, en rutas de PWA cuando se configura Cloudflare Access, JWT RS256 verificado contra el JWKS del equipo (`/publish` y `/retire` exigen siempre token Bearer).
- El daemon nunca inventa sesiones ni subagentes: solo agrega lo publicado por extensiones o leído de disco.
- Cualquier ruta `GET` nueva de API en `server.ts` debe quedar excluida de caché en `API_PATHS` de `client/scripts/deploy.mjs`.

## Dónde añadir algo nuevo
- Nuevo endpoint HTTP: registrar la ruta en `server.ts` y su lógica de dominio en el archivo temático correspondiente (`registry.ts`, `thread.ts`, `forward.ts` o un archivo nuevo en `src/sync/`).
- Nueva operación hacia la sesión Pi: añadir el frame en `src/shared/types.ts` y enviarlo con `forwardControl` en `forward.ts`.
