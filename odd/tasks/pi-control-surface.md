# pi-control-surface

Convertir la PWA de visor en **superficie de control** de una sesión de Pi: modelo, comandos, fuentes `@`, adjuntos, dictado y envío, con datos reales de Pi. La anatomía de la PromptBar entra; sus datos de demostración no.

Estado: **T1 y T2 hechos** (T1: canal de control + `POST /abort` + botón detener, L5; T2: dictado real, `20bf6cf`, L6); orden de rebanadas T3–T7 pendiente de retomar.

## Specs

- **S1** — «quiero tener practicamente todo pi en el telefono en la pwa» (L1, verbatim).
- **S2** — «la prompt bar quiero que sea esta stay inline.» (L2, verbatim). La anatomía de la barra entra y el composer **queda en flujo**: dentro de la columna flex, con el lift por `translateY`; no se convierte en overlay fijo anclado al viewport (que es lo que hace el upstream de `ios-chat`).
- **S3** — Controles pedidos en la barra: envío de texto, selector de modelo («cambio de modelo»), comandos («comandos tambien»), fuentes `@`, adjuntos, dictado.
- **S4** — Cada control se respalda con datos reales de Pi. No entran listas de demostración de otra app: `Sprinkles 5` / `Vanilla 1` / `Freezer Burn 0.4`, `Scoop Data`, `Flavor records`, `Figma`, `Slack`, `Gmail`, `flavor-chart.png`, `summer-menu.pdf`, `pos-export.csv`, y el `DICTATION` fijo («Compare pistachio weekends to last summer»).
- **S5** — Se conserva la disciplina vigente del composer, con sus aserciones intactas: en flujo, lift por `translateY`, `paddingBottom` que anula el inset del home indicator con el teclado abierto, campo de 16px, `Enter` envía y `Shift+Enter` hace salto de línea.

## Restricciones descubiertas (evidencia en L3)

- **R1** — El socket de gentle-agents acepta **solo** `{kind:"notification"}` (validado en `gentle-pi/lib/agents-session-transport.ts:246-248,269-271,472-475`) y el mensaje tiene tope de 8192 caracteres, sin binario. Ningún control nuevo puede viajar por ahí: hace falta un **canal de control propio del extension**.
- **R2** — Ese canal obliga a **recargar el extension en cada sesión viva** para tomar efecto. Una sesión ya abierta no gana el canal hasta su reload.
- **R3** — `GET /files` es superficie sensible: expone código y requiere validación de rutas bajo `session.cwd` (sin traversal, sin fuga fuera del proyecto). Riesgo item 2.
- **R4** — Responder una aprobación **no se puede desde este repo solo**: `gentle-pi/extensions/ask-user-question.ts:152` bloquea en `ctx.ui.custom()` sobre la terminal y no expone resolución programática. Requiere tocar `gentle-pi` o envolver la tool con `pi.registerTool()` dentro de este repo. Decisión del usuario.
- **R5** — `expandPromptTemplates` expande **plantillas de prompt**, no los built-ins de la TUI (`/model`, `/compact`, `/reload`). Los built-ins se mapean a APIs dedicadas (`pi.setModel()` en `types.d.ts:1287`, `ctx.compact()` en `types.d.ts:238`, `ctx.abort()` en `types.d.ts:233`). Antes de prometer «comandos», verificar qué comandos son alcanzables.

## Tasks

Orden propuesto en dependencia (pendiente de confirmación, L3). Cada rebanada es una unidad de trabajo con su propio commit.

| ID | Rebanada | Specs | Ruta | Commit |
| --- | --- | --- | --- | --- |
| T1 | Canal de control del extension (socket propio por sesión) + ruta `POST /abort` en el daemon + botón detener en el composer | S1,S3 | gentle-ai-worker | `204054a` (+`ac89604`, `271cb60`) |
| T2 | Dictado real con `SpeechRecognition` (sin puente; se oculta si el navegador no lo soporta) | S3 | inline | `20bf6cf` |
| T3 | Selector de modelo: `scopedModels` en `SessionPublish`, `POST /model`, `pi.setModel()` | S3 | gentle-ai-worker | — |
| T4 | Fuentes `@` reales: sesiones abiertas primero; después `GET /files` acotado a `session.cwd` con validación (R3) | S3,S4 | gentle-ai-worker | — |
| T5 | Comandos `/`: solo los alcanzables tras verificar R5 | S3 | por definir | — |
| T6 | Adjuntos: imagen a base64 por el canal de control, `sendUserMessage` con `ImageContent` | S3 | gentle-ai-worker | — |
| T7 | Responder aprobaciones desde el teléfono (bloqueada por R4: requiere decisión) | S1 | por definir | — |

Fuera de alcance: el layout de las celdas del composer se conserva; no se reorganiza nada más del cliente.

## Log

- **L1** — Usuario: «todo lo que hay ahi hay en pi, cambio de modelo, etc etc, comandos tambien, quiero tener practicamente todo pi en el telefono en la pwa».
- **L2** — Usuario: «la prompt bar quiero que sea esta stay inline.» (verbatim), junto con el componente `PromptBar` completo: composer con `+` de fuentes `@`, comandos `/`, selector de modelo, dictado con onda `eq-bounce`, adjuntos, botón enviar, y barrido arcoíris vía `glimm` (`accentChain`, `ACCENTS`, `createShader`, `playSweep`).
- **L3** — Matriz de capacidades levantada por `gentle-ai-explore` (2026-10-18). Hoy la PWA **solo** puede: enviar texto (`POST /send` → `forwardMessage()` → socket de notification → `pi.sendMessage({deliverAs:"followUp"})`), consultar `/sessions` y `/thread`, y recargar su propio bundle. La tarjeta de aprobación **no responde nada**: `ApprovalCard.onSubmitted` solo escribe el texto elegido en el borrador (`client/src/chat.tsx:422-430`), así que la tool que espera en la terminal sigue esperando. Verificado también: el socket de notification solo acepta `{kind:"notification"}`.
- **L4** — PromptBar: `glimm@0.3.1` es un paquete real («WebGL sweep transitions for the web», glimm.dev, repo `nomanjack/glimm`), así que el barrido es instalable; sería la primera dependencia de runtime del cliente. Si el sweep se adopta, entra como rebanada propia por su riesgo (item 5) — no dentro de la rebanada del composer.
- **L5** — Retoma pedida por la sesión de `~/.nixos` (vía cross-session, por instrucción del usuario: fuera de casa no pudo controlar las sesiones de Pi desde el celular por SSH/Sunshine — Moonlight no mostraba el teclado y un prompt de autorización en la sesión `loon-routing` quedó bloqueado hasta inyectarle Enter con `wtype`; conclusión del usuario: terminar esta PWA resuelve eso desde el teléfono). Al retomar, este documento estaba stale: decía «nada implementado» y T1 sin commit, pero el código ya tiene T1 completo — `src/extension/control-server.ts:115` (frame `abort`), `src/sync/server.ts:222,398,425` (`POST /abort` → `forwardControl`), `client/src/chat.tsx:378` (`fetch("./abort")`) — con commits `204054a` (feat: el teléfono puede detener un turno por el canal propio de la sesión), `ac89604` (fix del union de estado del botón detener) y `271cb60` (fix: sesión idle dice idle y el daemon conserva el canal aceptado); shell estampada v101 en `3e52325`. Verificado también que T2 (dictado) y T3 (modelo) todavía no existen en `client/src` ni `src`. Pendiente: T2–T7; T7 (responder aprobaciones desde el teléfono) sigue bloqueada por R4 y es exactamente el incidente que motivó la retoma.
- **L6** — T2 implementado (inline): helper puro `client/src/lib/dictation.ts` (`pickSpeechRecognition` estándar/`webkit` o null, `finalTranscript` solo finales, `appendTranscript` con un solo espacio) + botón de micrófono en el composer de `client/src/chat.tsx` que **solo se monta si hay constructor** (sin soporte no existe el control), un disparo por pulsación (`continuous=false`, `interimResults=false`, `lang` del documento), el resultado final cae en el borrador, y se detiene al enviar y al desmontar. Evidencia: test nuevo `tests/pwa-dictation.test.ts` RED (módulo ausente) → GREEN 4/4 en `nixos-laptop`; build del cliente (`tsc` + `vite build`) y deploy en el laptop con shell estampada **v103**; suite completa **189/189** = 175/175 en el laptop (28 archivos sin las sondas de navegador) + 14/14 de las 4 sondas de navegador corridas en esta PC **con Helium** (el navegador actual del usuario, vía shim `chromium → helium`), porque el Helium headless del laptop se cuelga con páginas HTTP locales (verificado a mano: `--dump-dom` contra `http://127.0.0.1` no devuelve en 30s, con o sin `--virtual-time-budget`; cada sonda quemaba su timeout de 45s y la suite quedó colgada ~2,5h). Commit: `20bf6cf`.
