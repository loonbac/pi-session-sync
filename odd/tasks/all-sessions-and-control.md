# all-sessions-and-control

Mostrar en la web **todas las conversaciones abiertas de pi** —no solo las que cargaron la extensión— y poder mandar un **reload** desde la web cuando una sesión no es compatible. En el mismo paquete entran dos cosas más que aparecieron en los mismos mensajes: que el **scroll siga la respuesta** mientras la IA escribe, y que las **preguntas** se vean.

## Specs
- S1 (verbatim usuario, llegado por el puente de la PWA, correlación `10ee51346926789361a695a5c463e893`): "Aún no veo que la app me muestre las preguntas y eso, cuando el chat tiene una pregunta y yo entro por primera vez a ese chat no sale nada creo, pero ahora lo primero que me gustaría que arregles es que muestres todas las conversaciones abiertas de pi desde port en la web, pero que pueda mandarle un reload desde acá para que la conversación funcione correctamente si es que la sesión no es compatible"
- S6 (verbatim usuario, correlación del puente, con el componente `LoadingState` completo pegado): "ademas en ces de que salga ahi un Escribiendo quiero que luego de mi mensaje salga esto que me indique que la ia si me esta respondiendl o que esta trabajando". Traducción a spec: después de su mensaje, en el hilo, un indicador de trabajo con la grilla de píxeles (wavefront tipo Drive), etiqueta con shimmer y cronómetro en vivo; en vez de la línea "escribiendo…" de la cabecera. Se retiran con motivo documentado: la variante `Surfer` y su video remoto (dependencia de red de terceros y datos móviles para un indicador de chat) y el texto "escribiendo…" de la cabecera (queda redundante; la cabecera conserva "espera tu respuesta" y "algo falló en la sesión", que sí son estados).
- S7 (medición, no spec): el diagnóstico mostró que las aprobaciones **sí llegan** al daemon (tres sesiones con `aprob=1` en `127.0.0.1:42771`) pero con `summary` genérico ("Pregunta pendiente en esta sesión"), así que el problema de las preguntas es de contenido y de camino de respuesta, no de transporte.
- S2 (verbatim usuario, correlación `c1ebdcacee2428188d8de8a75a099da6`): "Además cuando la ia está respondiendo el scroll no baja con el, eso está mal, también planea el arreglo"
- S3 (interpretación, **a confirmar por el usuario**): "desde port" se lee como *todas las conversaciones abiertas en la máquina*, incluidas las que arrancaron antes de que se cargara la extensión (por eso el `reload`). Si quería decir el puerto del daemon o sesiones de otro origen, el alcance se ajusta.
- S4 (prioridad, verbatim): "ahora lo primero que me gustaría que arregles es que muestres todas las conversaciones abiertas" → A y B primero; C queda **planeado** ("también planea el arreglo") y D (preguntas) después.
- S5: nada de esto cambia el contrato de escritura actual: `/send` sigue exigiendo Bearer, y ninguna sesión recibe nada que no pueda consumir.

## Lo que existe hoy (mapa con evidencia)
- **El registro es solo por publicación.** `Map<string, SessionSnapshot>` en memoria (`src/sync/registry.ts:32-33`); TTL 5 min (`src/shared/config.ts:48`); heartbeat 60 s (`src/shared/config.ts:51`); `/retire` borra al instante (`registry.ts:55-58`). Una sesión que muere sin despedirse **queda visible hasta 5 minutos**.
- **La extensión publica por HTTP** (`src/extension/transport.ts:9-44`) y el daemon valida y guarda (`src/sync/server.ts:241-267`).
- **El único canal de vuelta es `/send`, y no habla con pi**: escribe en el socket Unix que deja **gentle-agents** en `~/.pi/agent/gentle-agents/transport/presence/<sessionId>.<hash>.json` (`src/sync/forward.ts:39-73`), con un frame `{version:1, kind:"notification", …}` (`forward.ts:98-155`). No hay cola propia, ni socket del daemon, ni RPC de pi. **Nada en este repo ni en el CLI de pi** permite reiniciar, recargar o reenganchar una sesión desde afuera.
- **Descubrimiento posible sin la extensión**: transcripciones en `~/.pi/agent/sessions/<proyecto>/<iso>_<sessionId>.jsonl` (`src/sync/thread.ts:58-75`) y los **registros de presencia de gentle-agents** (sockets vivos). pi no mantiene PID file ni índice de sesiones vivas.
- **Preguntas**: se observan en canales bloqueados (`src/extension/index.ts:7-10,257-271`) y se publican como `{id, kind, summary, askedAt}` (`src/shared/types.ts:11-17`) — **sin el texto de la pregunta ni las opciones**. La UI solo tiene insignia en la lista y banner en el chat (`client/src/main.tsx:64-66`, `client/src/chat.tsx:293-299`). `ApprovalCard.tsx`/`GlideMenu.tsx` no los importa nadie (confirmado) y esperarían un wizard con opciones.
- **Primer ingreso vacío**: `chat.tsx:154-161` limpia el estado y llama `load(true)`; `chat.tsx:125` **aborta si la pestaña está oculta**; si no encuentra transcripción, el daemon responde 404 (`src/sync/thread.ts:58-75`, `src/sync/server.ts:209-214`) y la UI queda con lista vacía y "sin conexión"; y si todo lo que llega es parcial, `entries` no se actualiza (`chat.tsx:129-140`).
- **Scroll**: dos relojes. El revelado avanza cada 55 ms (`client/src/lib/streaming-text.tsx:103-107`) y el scroll solo se dispara cuando cambia el texto del poll (`client/src/chat.tsx:187-191`), una vez por segundo. El efecto suave está fijado por test para **no** depender del parcial (`tests/pwa-chat-scroll.test.ts:19-53`).

## Plan por unidades
- **U1 (S1, S4) — A: descubrir todas.** El daemon suma a `/sessions` lo que no publica: presencia de gentle-agents (socket vivo ⇒ abierta y alcanzable) y transcripciones en disco, deduplicado por `sessionId`, con el **origen y el estado** declarados por entrada. La app las muestra todas, sin inventar actividad ni respuestas.
- **U2 (S1, S4) — B: control.** Acción explícita de la app que pide al daemon mandar un *reload* a una sesión no compatible. El mecanismo real depende del contrato de gentle-agents: **verificación en curso** antes de prometer nada. Si no hay socket, la acción se muestra deshabilitada con el motivo, no se finge.
- **U3 (S2) — C: scroll que sigue la respuesta.** Pin al fondo mientras el usuario esté al fondo, se suelta si scrollea hacia arriba y se reengancha al volver; criterio extraído a un helper puro con test unitario, más sonda de geometría. No se mueve ninguno de los marcadores existentes.
- **U4 (S1) — D: preguntas interactivas.** Requiere que la **extensión** publique el texto y las opciones del canal bloqueado, y un camino de respuesta. Es la unidad más grande: primero el productor, después la UI. Verificado que el transporte ya lleva la aprobación: falta el contenido.
- **U5 (S6) — E: indicador de trabajo.** Componente `WorkIndicator` derivado del `LoadingState` del usuario (grilla de píxeles con wavefront, shimmer, cronómetro), mostrado en el hilo después de su mensaje mientras la sesión está activa. La lógica del cronómetro se extrae a una función pura para poder probarla.

## Decisiones
- (a) S3: confirmar que "desde port" es "todas las abiertas en la máquina".
- (b) Qué debe hacer "reload" cuando la sesión **no tiene** socket de gentle-agents: deshabilitado con explicación (mi propuesta), o intentar un `/reload` como notificación.
- (c) Las sesiones que solo existen como transcripción: ¿se abren en **modo lectura** (sin composer) o se ocultan por defecto?

## Tasks
- U1-T1 (S1): escáner de sesiones no publicadas en el daemon (presencia + transcripciones) con su test y el shape nuevo del agregado.
- U1-T2 (S1): la app lista todas, con estado por sesión y sin actividad inventada.
- U2-T1 (S1): contrato verificado de gentle-agents y acción de reload con su test (y su estado "no alcanzable").
- U3-T1 (S2): helper puro `isPinnedToBottom` + test unitario (RED primero).
- U3-T2 (S2): `ResizeObserver` sobre el centinela del puerto, con sonda de geometría en Chromium.
- U4-T1 (S1): la extensión publica pregunta y opciones del canal bloqueado.
- U4-T2 (S1): UI de pregunta interactiva cableando `ApprovalCard` (o una pieza propia) y el camino de respuesta.
- U5-T1 (S6): `WorkIndicator` (Drive por defecto) + formatter puro `formatElapsed` con test unitario (RED primero) + marcador estructural del cableado en el hilo, y el retiro de "escribiendo…" de la cabecera.
- V1: suite completa, prueba en vivo desde el teléfono, capturas y despliegue.

## Log
- L1 (usuario, verbatim, por el puente): S1 + S2, con sus correlaciones.
- L2: mapa del registro y del canal de control entregado por un explorador de solo lectura; de ahí salen todos los `path:line` de este documento.
- L3: hallazgo que cambia el diseño de B: el único canal hacia una sesión es el **socket de gentle-agents**, no algo propio de pi-session-sync. Eso hace viable descubrir sesiones que nunca cargaron esta extensión (si tienen socket) y deja sin alcanzar a las que no lo tienen.
