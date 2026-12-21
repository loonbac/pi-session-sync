# roam-design-reskin

Re-skin completo de la PWA de `pi-session-sync` con el lenguaje visual de Pi Roam (`earendil-works/pi`, `apps/roam`, MIT), manteniendo intactos daemon, contratos y datos.

## Specs
- S1 (verbatim usuario): "esta el repo disponible?, me gustaria adaptar su diseno web a nuestro proyecto completamente ya que debe estar mejor hecha seguro"
- S2 (verbatim usuario, opción elegida): "Re-skin completo de nuestras pantallas" — "Adoptar tokens/componentes de Elanor o portar su lenguaje visual a lista de sesiones y chat, manteniendo nuestro daemon y datos. Trabajo ODD grande."
- S3: el diseño fuente es `github.com/earendil-works/pi` (`apps/roam`, licencia MIT): tokens semánticos de Elanor (`@earendil-works/elanor-react`), reset/página y los módulos CSS de `transcript`, `coding/rail`, `chrome`, `sessions`, `subagents`. No se copia la arquitectura de plugins ni el daemon de Roam; se porta el lenguaje visual a nuestros componentes React/Tailwind.
- S4: la suite completa y `tsc` del cliente quedan verdes; los marcadores estructurales de `tests/` que describen la UI actual se actualizan solo cuando el rediseño cambie la marca que fijaban, y se declara cuál y por qué. El build se despliega a `pwa/` con `npm run deploy`.

## Tasks
- T1 (S1,S2,S3): explorar Elanor/Roam (tokens, reset, transcript, rail, composer) y mapear el cliente actual — hecho (handoff de explore; tokens Elanor pi + CSS de rail/transcript/composer).
- T2 (S3,S4): portar tokens y base tipográfica/theme de Roam a `client/src/tokens.css` — hecho (`client/src/tokens.css`, `client/src/scroll.css`, `client/index.html`).
- T3 (S3,S4): re-skin de la pantalla de sesiones (login, lista por proyecto, pills de estado) — hecho (`client/src/main.tsx`, `client/src/components/primitives/TaskRows.tsx`, `client/src/motion.css`).
- T4 (S3,S4): re-skin del transcript (filas, markdown, thinking, aprobaciones, streaming) — hecho (`client/src/chat.tsx`; primitives ya heredan tokens Elanor).
- T5 (S3,S4): re-skin del composer y cabecera de chat — hecho (`client/src/chat.tsx`).
- T6 (S4): build, suite completa, capturas visuales y deploy a `pwa/` — parcial: build y deploy OK en nixos-laptop; 237 tests no-browser verdes; los 2 archivos de probe con Chromium no corren en nixos-laptop (no hay chromium instalado), verificado el CSS construido (`#fcfcfc`, `#e3e3e3`, `--radius-card:12px`, `Niphra Sans`, cero `#f5f5f7`).

## Log
- L1 (usuario, verbatim): "esta el repo disponible?, me gustaria adaptar su diseno web a nuestro proyecto completamente ya que debe estar mejor hecha seguro"
- L2 (decisión, usuario): ante la pregunta de alcance eligió **"Re-skin completo de nuestras pantallas"**.
- L3: repo verificado público y MIT (`earendil-works/pi`); `@earendil-works/elanor-react@0.3.0` y `@earendil-works/elanor-markdown@0.3.0` están publicados en npm. La UI de Roam son ~100 módulos CSS de plugins sobre Elanor.
- L4: tokens Elanor pi extraídos de `@earendil-works/design-tokens@0.2.3` (`dist/pi/tokens.css`): canvas graphite-10, surface graphite-20, border-secondary graphite-100, accent cerulian-blue-600, radius small 3 / medium 6 / large 12, sans Niphra con fallbacks.
- L5: implementación inline (el writer no tenía herramientas locales): tokens reemplazados, login/lista planos con filas tipo rail de Roam, transcript en columna de 832px con respuestas sin tarjeta y burbuja de usuario en `bg-field`, composer de campo plano con borde hairline.
- L6: tests de diseño actualizados a las nuevas marcas de Roam (`pwa-token-screen-design.test.ts`: ground rgb(252,252,252), hairline rgb(227,227,227), radio 12, sombra única, sin tracking negativo, ancho ≤832; `pwa-react-deploy.test.ts`: theme-color `#fcfcfc`).
- L7: verificación en `nixos-laptop` (`/tmp/pi-sync-verify`): `npm run build` raíz OK, `tsc` cliente OK, `npm run deploy` OK (`pi-chat-v3`, bundles `index-DPC36hz6.css` / `index-fBsykU1S.js`); suite no-browser 237 pass / 6 skip / 0 fail. `pwa-token-gate.test.ts` y `pwa-token-screen-design.test.ts` no pueden correr en nixos-laptop: no hay `chromium` en PATH (el harness falla antes de abrir la app); quedan como verificación pendiente en un entorno con Chromium.
- L8: revisión nativa RDD: R2-003 corregido (comentario de TaskRows ahora describe verde=done, rojo=failed, puntos neutros=working). El probe de diseño con Chromium del store en PATH pasó 7/7; se ajustó el conteo de sombras del test para ignorar las capas transparentes de Tailwind (queda 1 capa visible).
