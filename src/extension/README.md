# `src/extension/`

## Responsabilidad
Extensión de Pi que observa una sesión viva, publica su estado al daemon local, expone un socket Unix de control y envuelve las tools `ask_user_choice` / `ask_user_question` para responder desde terminal o móvil.

## API pública
- `index.ts`: export `default` (entrada `pi.extensions` en `package.json`) y `extractTextDelta`.
- `state.ts`: `SessionState`, `collectSessionModels`, `collectSessionCommands`, `heartbeatMs`.
- `transport.ts`: `publishSession`, `retireSession`.
- `control-server.ts`: `startControlServer` y tipos `ControlServer`, `ControlServerOptions`, `CommandHandlerResult`.
- `ask-wrapper.ts`: `createAskTools`, `asRecord` y tipos `Ask*`.
- `inbox-client.ts`: `startInboxClient`, `InboxClient`, `InboxClientOptions`, `InboxClientState`.
- `peer-tools.ts`: `createPeerTools`, `PeerSelfIdentity`, `PeerSendPayload`, `PeerToolsDeps`.

## Imports permitidos
- Biblioteca estándar de Node (`node:*`), `../shared/*` (`config.js`, `types.js`, `thread.js`) y archivos hermanos en `./`.
- Prohibido importar `src/sync/`, `src/helper/`, `src/cli/` o `client/`.

## Invariantes
- Ningún fallo de publicación o control debe bloquear la sesión de Pi (`transport.ts` aplica timeout corto de 2 s).
- El canal de control usa frames validados por `ControlCommand` y libera el socket al cerrar la sesión.
- `ask-wrapper.ts` no depende de módulos del daemon: coordina aprobaciones mediante callbacks inyectados (`AskWrapperDeps`).

## Dónde añadir algo nuevo
- Nuevo comando de control: ampliar `ControlCommand` en `src/shared/types.ts`, despachar en `control-server.ts` y cablear el handler en `index.ts`.
- Nuevo dato publicado de sesión: agregar el campo en `src/shared/types.ts`, acumularlo en `state.ts` y enviarlo desde `index.ts`.
