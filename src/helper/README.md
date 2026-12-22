# `src/helper/`

## Responsabilidad
Composición del daemon local: conecta configuración, `SessionRegistry`, conteo de subagentes, directorio opcional del shell `pwa/` y el servidor HTTP, gestionando arranque y cierre limpio.

## API pública
- `index.ts` (campo `main: dist/helper/index.js` en `package.json`): `createSyncDaemon(options?)`, `SyncDaemonOptions`, `RunningDaemon`.

## Imports permitidos
- Biblioteca estándar de Node (`node:*`), `../shared/config.js`, `../sync/registry.js`, `../sync/server.js` y `../sync/subagents.js`.
- Prohibido importar `src/extension/`, `src/cli/` o `client/`.

## Invariantes
- `start()` falla cerrado si `!config.hasToken` (nunca escucha sin `PI_SYNC_TOKEN`).
- El directorio `pwa/` se resuelve respecto a la ubicación del módulo (o `options.pwaDir` / `PI_SYNC_PWA_DIR`); si no existe, el daemon opera en modo solo-API.
- `close()` es idempotente y cierra el servidor HTTP subyacente una sola vez.

## Dónde añadir algo nuevo
- Nueva dependencia inyectable del daemon (para pruebas o runtime): añadirla como opción en `SyncDaemonOptions` dentro de `index.ts` con un valor por defecto construido allí, sin meter lógica de negocio HTTP ni de registro.
