# `src/cli/`

## Responsabilidad
Punto de entrada ejecutable del daemon local (`pi-session-sync-helper`): lee la configuración de entorno, arranca `createSyncDaemon` y conecta el cierre ordenado por señales del sistema.

## API pública
- `run-helper.ts`: binario `pi-session-sync-helper` (`dist/cli/run-helper.js` declarado en `bin` de `package.json`). No exporta símbolos de librería.

## Imports permitidos
- `../shared/config.js` y `../helper/index.js`.
- Prohibido importar internos de `src/sync/`, `src/extension/` o `client/`.

## Invariantes
- Capa estrictamente delgada: no contiene lógica de HTTP, registro ni descubrimiento.
- Ante fallo de arranque (por ejemplo, falta de `PI_SYNC_TOKEN`), escribe el error en `stderr` y termina con código `1`.
- Ante `SIGINT` o `SIGTERM`, invoca `close()` antes de salir con código `0`.

## Dónde añadir algo nuevo
- Opciones de configuración del daemon: añadirlas en `src/shared/config.ts` y `src/helper/index.ts`, no en este archivo.
- Nuevo binario CLI independiente: crear un archivo dedicado en `src/cli/` y registrarlo en `bin` de `package.json`.
