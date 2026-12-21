# web-stack-optimization

Optimizar el stack web de `pi-session-sync` sin cambiar de backend: push por SSE en vez de polling de 5s, caché de transcripts, HTTP condicional (ETag/304) y compresión gzip.

## Specs
- S1 (verbatim usuario): "que manera tenemos para optimizar el stack web?, quiza otro backend?, go?"
- S2 (verbatim usuario): "dale, continua haciendo todo eso mientras estoy fuera"
- S3: se mantiene Node/TypeScript como daemon y extensión; no se introduce Go ni otra dependencia de runtime. Las optimizaciones son: endpoint SSE `/events` autenticado que empuja el agregado de sesiones cuando cambia; cliente con stream SSE y fallback a polling de 5s; ETag/If-None-Match (304) en `/sessions` y `/thread`; compresión gzip en JSON y estáticos cuando el cliente la acepta; caché de lectura/parseo de transcripts por (ruta, mtime, tamaño).
- S4: la suite completa queda verde; se agregan pruebas de comportamiento para SSE, ETag/304, gzip y caché de transcripts.

## Tasks
- T1 (S3,S4): SSE `/events` + broadcast en publish/retire y timer de cambios — hecho (`src/sync/server.ts`).
- T2 (S3,S4): ETag/304 y gzip en `/sessions`, `/thread` y estáticos — hecho (`src/sync/server.ts`).
- T3 (S3,S4): caché de transcripts y metadata por mtime/tamaño — hecho (`src/sync/thread.ts`, `src/sync/registry.ts`).
- T4 (S3,S4): cliente con stream SSE y fallback a polling — hecho (`client/src/main.tsx`).
- T5 (S4): verificar suite completa y build en nixos-laptop — hecho: `tests/sync-web-optimization.test.ts` 5/5 y suite no-browser 237 pass / 0 fail; build y `tsc` OK en nixos-laptop.

## Log
- L1 (usuario, verbatim): "que manera tenemos para optimizar el stack web?, quiza otro backend?, go?"
- L2 (usuario, verbatim): "dale, continua haciendo todo eso mientras estoy fuera"
- L3: diagnóstico — el backend son ~3.6k líneas TS sin dependencias; los costos reales son polling cada 5s, relectura de transcripts y falta de compresión/ETag. Go no se adopta.
- L4: `/events` es SSE autenticado; al conectar manda el agregado actual y luego difunde solo cuando cambia (publish/retire inmediato + timer de 1s mientras haya clientes). El cliente usa `fetch` con stream (no `EventSource`, que no permite header Authorization) y cae a polling de 5s si el stream falla.
- L5: ETag débil por SHA-1 del cuerpo; `If-None-Match` devuelve 304 sin cuerpo. Gzip desde 512 bytes cuando `Accept-Encoding` incluye gzip; estáticos con hash en `/assets/` llevan `Cache-Control: immutable`.
- L6: la caché de transcripts se invalida por `mtimeMs + size` y se prueba que una línea nueva aparece en la siguiente lectura; la metadata de descubrimiento usa la misma identidad de archivo.
- L7: revisión nativa RDD (lineage review-82545ca61d5d9c1f) encontró R1-001 (POST /events sin auth llegaba al SSE), R4-001 (backpressure SSE sin límite), R4-002/R2-001/R3-001 (nuevo cliente pisaba el watermark y dejaba viejos sin snapshot), R4-003 (stream sin heartbeat ni watchdog), R4-004 (caché de transcripts sin tope), R4-005/R3-003 (gzip;q=0 ignorado), R4-006/R3-004/R2-002 (ETag sobre texto UTF-8 en vez de bytes crudos) y R3-002 (refresh inicial podía pisar un frame SSE más nuevo). Todos corregidos: auth para cualquier método en /events + 405 a no-GET, evicción por backpressure, watermark intacto al conectar, heartbeat de 10s + watchdog de 25s en cliente, tope de 1000 entradas por transcript, negociación q de gzip y ETag débil sobre bytes crudos. Tests nuevos: POST /events 401/405, gzip;q=0, ETag cambia con el cuerpo.
- L8: suite completa en nixos-laptop con Chromium del store en PATH (`/nix/store/kkbid9hhapp4pxd3rsy1bcllxcl2d9g2-chromium-151.0.7922.108/bin`): 253/253 pass, 0 fail. `npm run build`, `tsc` cliente y `npm run deploy` OK.
