# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

- **Operador único (confirmado):** el propio dueño del hub. Opera sus sesiones Pi desde el móvil o el navegador, sin ir a la terminal, en una instalación personal servida por su daemon (VPS y equipos NixOS propios). No hay cuentas de equipo ni usuarios públicos confirmados.

## Product Purpose

`pi-session-sync` (PWA «Ressy-Agents») permite ver y controlar sesiones vivas de Pi desde el móvil o el navegador: hilo en vivo con streaming, aprobaciones pendientes sin ir a la terminal, comandos de sesión, gestión de workspaces/sesiones, subagentes, cuotas, actualización de plugins/Pi y lectura de la memoria Engram, todo en una sola superficie.

El éxito es operativo: seguir el trabajo real de las sesiones, responder bloqueos y abrir/cerrar sesiones gestionadas desde cualquier lugar, con el estado publicado por la propia sesión de Pi a través de `POST /publish` y el canal SSE `/inbox`.

## Positioning

Todo-en-uno Gentle-Pi + Engram (confirmado): un mismo hub local reúne sesiones Pi multi-host, sesiones gestionadas por workspace, cola durable de mensajes por sesión, subagentes, cuotas de proveedores, actualizador de plugins y Pi, Web Push y memoria Engram en solo lectura. Un producto vecino centrado solo en leer transcripts no puede ofrecer ese control operativo en vivo con verdad.

## Operating Context

- Topología: sesión Pi + extensión (`src/extension/`) → daemon HTTP Node (`src/sync/`, `src/helper/`) → PWA React (`client/`), servida desde `pwa/`.
- Despliegue confirmado: servicio systemd `pi-session-sync.service` (habilitado en boot) en la VPS, con timer de despliegue desde GitHub `main`; cola persistente por sesión en disco del daemon (`pending-messages.json`).
- Flujo diario: abrir la PWA, elegir workspace/sesión, leer el hilo, responder aprobaciones, enviar mensajes/comandos y adjuntar imágenes; los watchers externos pueden encolar avisos con `POST /send` + `queueIfOffline: true` para la `sessionId` que los creó.
- Idioma de interfaz confirmado: español.

## Capabilities and Constraints

- Daemon TypeScript/Node sin dependencias de runtime; PWA React 19 + Vite + Tailwind CSS 4, instalable como app, temas claro/oscuro, móvil y escritorio.
- Acceso protegido y fail-closed: token de dispositivo obligatorio (`PI_SYNC_TOKEN`) o JWT de Cloudflare Access; sin token el daemon no sirve.
- Personal y sin telemetría (confirmado): instalación de un solo operador; no hay analytics, cuentas ni roles.
- Persistencia local por sesión en disco; los mensajes offline se entregan solo a la sesión dueña al reconectar, nunca a otra.
- Plataforma web (confirmado): PWA servida por el daemon; no es una app nativa iOS/Android.
- **Decisión abierta:** objetivo formal de accesibilidad (p. ej. WCAG 2.2 AA) no adoptado como requisito de producto en la entrevista; queda como decisión pendiente, no como hecho.
- Sin framework nuevo que adoptar: la PWA existente (React/Vite/Tailwind) es el stack vigente.

## Brand Commitments

- Nombre del producto/repo: `pi-session-sync`; título visible de la PWA: **Ressy-Agents**.
- UI y copy en **español neutro** (formas de tú/usted, sin voseo), tono directo y operativo.
- Identidad visual vigente tipo Roam/Elanor (superficies claras, hairlines, un acento azul) como sistema en uso; cualquier reemplazo visual es trabajo posterior, no parte de este registro.

## Evidence on Hand

- `README.md` / `README.en.md`: capacidades, arquitectura y arranque.
- `AGENTS.md`: mapa de módulos, comandos (`npm test`, `npm run lint`, builds) y reglas de entrega/verificación.
- Suite `tests/` (`node:test`): unitarias del daemon/extensión/cliente y sondas reales de la PWA en navegador.
- `client/src/` (`chat.tsx`, `main.tsx`, componentes y primitivas), `src/sync/` y `src/extension/`: implementación viva de las capacidades declaradas.
- Ausencias que el trabajo futuro no debe fabricar: testimonios, clientes, benchmarks, pricing o métricas de adopción; el producto confirmado es de uso personal.

## Product Principles

1. **La verdad viene de la sesión viva:** estado, actividad y aprobaciones se publican desde Pi en tiempo real; nada de capturas estáticas como fuente.
2. **Controlar sin interrumpir:** la extensión nunca bloquea a Pi y el hub conserva eventos por sesión sin inyectarlos en sesiones ajenas.
3. **Local primero, dependencias mínimas:** daemon sin dependencias de runtime, datos en la máquina del operador, despliegue propio.
4. **Una superficie para todo el loop:** sesiones, aprobaciones, comandos, workspaces, subagentes, avisos y memoria Engram sin saltar entre herramientas.
5. **Privacidad por defecto:** fail-closed con token, sin telemetría ni cuentas en la instalación personal.
