# `src/shared/`

## Responsabilidad
Contratos de datos, resolución de configuración y lectura pura de transcripts JSONL compartidos entre la extensión de Pi, el daemon (`src/sync/`), `src/helper/` y `src/cli/`.

## API pública
- `types.ts`: `SessionActivity`, `SessionSource`, `ControlCommand`, `ControlRequestFrame`, `ControlResponseFrame`, `SessionCommandInfo`, `SessionModelInfo`, `ApprovalQuestionPayload`, `SessionApproval`, `LivePartial`, `SessionPublish`, `SessionSnapshot`, `SessionAggregate`.
- `config.ts`: `CloudflareAccessConfig`, `SyncConfig`, `resolveSyncConfig(env?)`.
- `thread.ts`: `findTranscript`, `readThreadEntries`, `readTodoState`, `readLatestThinkingLevel` y tipos `Thread*`.

## Imports permitidos
- Ningún import de otros módulos del repo (`src/extension/`, `src/sync/`, `src/helper/`, `src/cli/`, `client/`).
- Sin dependencias externas de runtime (solo tipos/APIs estándar de Node si hacen falta).

## Invariantes
- Todo tipo aquí debe tener al menos dos módulos consumidores; no colocar helpers privados de un solo módulo.
- `resolveSyncConfig` no muta `process.env` ni realiza E/S: calcula `hasToken` de forma determinista para que el daemon falle cerrado si falta `PI_SYNC_TOKEN`.
- Cada campo de `SessionPublish` / `SessionSnapshot` representa estado observado de la sesión, nunca valores inventados.

## Dónde añadir algo nuevo
- Nuevo tipo de protocolo o comando de control compartido: añadirlo en `types.ts` y actualizar productores y consumidores en el mismo cambio.
- Nueva variable de entorno compartida: añadir el campo en `SyncConfig` y su resolución en `resolveSyncConfig` dentro de `config.ts`.
