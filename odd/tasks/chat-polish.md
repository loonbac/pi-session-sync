# chat-polish

Dos frentes de UI en la PWA, ambos verificables en teléfono.

## Specs
- S1 (verbatim usuario): "la pantalla principal tambien esta todo abierto desperdiciando espacio fatal" — la lista de sesiones debe ser compacta y densa, sin aire desperdiciado. Leer `tests/pwa-react-spaces.test.ts` y `tests/pwa-react-detail-wire.test.ts` antes de tocar nada: los marcadores que fijan no se mueven; si un marcador estorba, se para y se reporta, no se cambia el test.
- S2 (verbatim usuario): "de verdad estas usando ese componente que te pase?? ... no lo veo ... metelo bien" — integrar su `StreamingText` en las burbujas del asistente: palabras reveladas + caret durante el parcial (content = tokens del texto vivo, que crece con cada poll), fila de acciones al completar, markdown escape-first fijado al completar (ya existe `MarkdownText`).
- S3 (adaptación honesta, documentada): sin datos de fuentes ni follow-ups en el hilo, esas secciones se ocultan cuando están vacías; de las 4 acciones solo copiar (clipboard) y reintentar (recarga el hilo) tienen efecto real — las otras dos se retiran, no se fingen. `loop=false`, `fill=true`. Sin dependencias nuevas.
- S4: `prefers-reduced-motion` muestra completo al instante; sin scroll horizontal nuevo; el parcial nunca hace avanzar el cursor.
- S5: TDD con RED observado, suite completa, `tsc` cliente. Sin commit ni deploy (lo hace el padre).

## Tasks
- T1 (S2-S5): componente + cableado en `client/src/chat.tsx`. Superficie worker A.
- T2 (S1,S5): compactar lista en `client/src/main.tsx` + `TaskRows`. Superficie worker B.

## Log
- L1 (usuario, verbatim): "la pantalla principal tambien esta todo abierto desperdiciando espacio fatal, de verdad estas usando ese componente que te pase?? ... no lo veo se ve fatal lo que pusiste ahi, metelo bien, delega" + código `StreamingText` completo (segundo envío).
