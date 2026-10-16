# chat-streaming-reveal

Adaptar la librería `StreamingText` pasada por el usuario al chat de la PWA: los mensajes del asistente se revelan palabra por palabra en vez de aparecer de golpe.

## Specs
- S1 (verbatim usuario): "quiero que lo incluyas para generar texto en cada chat" + librería `StreamingText` (WORD_MS 55, blur-resolve, caret, acciones, citas, follow-ups, loop).
- S2 (decisión arquitectura): el hilo no hace streaming real — el daemon manda entradas completas por polling cada 2s. Lo adaptable es revelado local animado, no tokens en vivo. Sin loop.
- S3: fuera de alcance el chrome del demo sin datos que lo respalden: citas/fuentes, follow-ups, iconos de acción. Solo el núcleo de revelado de palabras.
- S4: compone con el markdown escape-first (`lib/markdown.ts`): durante el revelado se muestran palabras de texto plano; al completar se fija el HTML markdown. Nunca HTML a medias.
- S5: respeta `prefers-reduced-motion` (muestra completo al instante) y anima una sola vez por mensaje (estable frente al polling cada 2s y StrictMode).
- S6: sin scroll horizontal nuevo: el revelado vive dentro de las burbujas ya ajustadas; sin dependencias nuevas.

## Tasks
- T1 (productor): `src/extension/*` + `src/sync/*` + `src/shared/types.ts` + tests — RED 6 fallos → GREEN. Commit: work-unit productor.
- T2 (consumidor): `client/src/chat.tsx` + `lib/streaming.ts` + `motion.css` + tests — RED (export ausente) → GREEN. Commit: work-unit consumidor.
- T3: suite integrada + `tsc` raíz/cliente + redeploy shell + commit doc + assess por slice.

## Decisión (usuario, verbatim)
- "dale hay que hacer la b primero, marca la a como posibilidad si llego a incomodarme con la opcion principal"
- B: parciales dentro de `/thread` + polling acelerado. A (SSE `/stream`): aparcada como fallback si la latencia molesta.

## Contrato B (fija ambas puntas)
- La extensión escucha `provider_stream_event` (solo lectura, en orden; el handler solo encola, nunca bloquea) y publica el parcial vigente por sesión (debounce ~250ms) con `{ text, updatedAtMs }`.
- El daemon guarda el parcial solo en memoria por `sessionId` (nunca al transcript) y `/thread` lo anexa como entrada sintética `{ id: "live-<sessionId>", role: "assistant", text, partial: true }`, salvo que ya exista una entrada completa con `timestamp` posterior (el completo siempre gana).
- La PWA acelera el poll de `./thread` a 1s solo mientras el documento está visible Y (la actividad de la sesión está activa O hay parcial); si no, 2s como hoy. El parcial se pinta con caret; al llegar el completo se fija el markdown escape-first y el parcial desaparece sin parpadeo.
- Auth y errores iguales que hoy: mismo Bearer, sin parcial = comportamiento actual.

## Log
- L1 (usuario, verbatim): "te habia pasado una libreria que queria que incluyas, quiero que lo incluyas para generar texto en cada chat" + código `StreamingText` completo.
- L2 (usuario, verbatim): "quiero hacerlo bien, hay que hacer streaming real y todo eso, hay que planear como hacerlo con el plugin"
- L3 (usuario, verbatim): "dale hay que hacer la b primero, marca la a como posibilidad si llego a incomodarme con la opcion principal"
