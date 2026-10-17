# thread-hygiene

Tres defectos vistos en captura real del teléfono (hilo `prueba`).

## Specs
- S1 (verbatim usuario): "sale ahi un texto que dice session message from pi sync, eso no deberia salir" — las notas `custom_message` de transporte (`customType` gentle-agents.orchestrator-message, sender pi-sync-daemon) no se muestran como notas. Se convierten en entrada `user` con el texto limpio (quitar prefijo `Session message from pi-sync-daemon (correlation ...): `). Sin esa conversión el hilo jamás trae mensajes `user` y los ecos nunca confirman.
- S2: el parcial vivo tragó el JSON de argumentos de un `toolCall` (`{"mode":"readable","urls":...}`). Causa: el fallback genérico de `extractTextDelta` acepta cualquier `delta` string cuyo tipo no sea de thinking — incluidos deltas de argumentos de función. Solo se aceptan formas de texto conocidas; todo lo que huela a función/herramienta/llamada (`function`, `tool`, `call`, `input_json`, `arguments` en el tipo) se ignora. El `text_delta` genérico se conserva.
- S3 (verbatim usuario): "cuando me responde el scroll se queda tieso en ves de bajar" — el `scrollTo({behavior:"smooth"})` en cada actualización del parcial nunca termina y se ve tieso. Dos efectos: instantáneo (`auto`) cuando cambia el texto del parcial en vivo, suave (`smooth`) solo al llegar entradas confirmadas o ecos nuevos.
- S4: TDD con RED observado; suite completa; `tsc` donde aplique. Sin commit ni deploy (lo hace el padre).

## Tasks
- T1 (S1,S2,S4): `src/extension/index.ts` + `src/sync/thread.ts` + sus tests. Superficie worker A.
- T2 (S3,S4): `client/src/chat.tsx` + `tests/pwa-chat-scroll.test.ts`. Superficie worker B.

## Log
- L1 (usuario, verbatim): "mira sale ahi un texto que dice session message from pi sync, eso no deberia salir, ademas fijate como mi mensaje se mueve como si la ia me hubiera contestado antes cuando no es asi, ademas cuando me responde el scroll se queda tieso en ves de bajar correctamente, hay muchas cosas mal aqui, corrige todo" + captura.
