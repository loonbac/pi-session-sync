# pwa-idle-prefetch

Continuar la sesión `pi-session-2026-10-16T20-29-18` (PWA v47): cerrar el prefetch aparcado sin romper lista, chat ni SW.

## Specs
- S1: "luego investigas prefetch" — prefetch de DATOS (`./thread` de sesiones no abiertas en idle, respetando conexión lenta); speculation-rules NO (SPA + sin Safari); bundle ya precacheado por SW.
- S2: El prefetch nunca cambia estado visible: fallos tragados, sin error UI, sin mutar el cursor del chat abierto; solo calienta la caché HTTP (GET con el mismo `Authorization`).
- S3: El polling del chat abierto cada 2s queda intacto; la lista cada 5s queda intacta.
- S4: El export de sesión de 19 MB no se commitea (va a `~/.pi/agent/session-exports/` + `pi-session-*.html` en `.gitignore`).

## Tasks
- T1 (S1,S2,S3): helper `client/src/lib/prefetch.ts` + test `tests/pwa-prefetch.test.ts` — RED luego GREEN. Ruta: inline (small). Commit: `f48001c`.
- T2 (S1,S3): cablear idle en `client/src/main.tsx` (solo lista, `selectedId==null`, visible, `requestIdleCallback` con fallback). Commit: `f48001c`.
- T3 (S4): limpieza export + `.gitignore`. Commit: `f48001c` (higiene, 1 línea + moves fuera del árbol).
- T4: verificación teléfono v47 (humano, pendiente).
- T5: push/PR de 21+ commits (humano, pendiente autorización).

## Log
- L1 (usuario, verbatim): "hay qe continuar con este trabajo pi-session-2026-10-16T20-29-18-292Z_01a14667-9e54-71bd-be23-2ae56721704b.html busca esta sesion para continuar"
- L2 (usuario, verbatim): "dale hay que hacer eso que dices, lee los ultimos mensajes para ver en que nos habiamos quedado"
- L3 (usuario, verbatim): "dale todo el procedimiento real odd y rdd y todo eso"
- L4: RED `tests/pwa-prefetch.test.ts` (módulo ausente) → GREEN 3/3; suite 94/94; `npm run build` limpio.
- L5: RDD `assess` work-unit → reviewDue false (under_budget, autoverificación basta). `inspect` ofreció `review.start` sobre el acumulado de 22 commits; `start` frenó en preflight (`lens_context_budget_exceeded`, sin autoridad creada, terminal): el acumulado no cabe en presupuesto; el slice `f485f53` ya quedó cubierto por assess. Sin revisión nativa; no reintentar ese candidato.
