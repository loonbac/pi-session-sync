# apple-light-ui

Aplicar la skill `apple-liquid-glass` (instalada en `.agents/skills/`) a la PWA servida desde `pwa/`: la app pasa del tema oscuro actual al sistema Apple claro de la skill, sin romper lista, chat ni service worker.

## Specs
- S1 (verbatim usuario): "listo, aplica la skill de apple para que la web sea asi bien apple" — el look objetivo es el de `.agents/skills/apple-liquid-glass/`: suelo frío `#f5f5f7`, superficies blancas `#fff`, hairlines `rgba(0,0,0,.07)`, grayscale + un solo acento (`#0071e3`), tipografía del sistema con tracking negativo, radius/shadow por tiers nombrados, glass **solo** donde hay solapamiento real. `reference.html` de la skill es la verdad visual y `checklist.md` es la puerta antes de decir "listo".
- S2 (verbatim usuario): "no trackees agents agregalo a ignore" — `.agents/` queda ignorado por git; las skills no se commitean.
- S3 (verbatim usuario): "sigamos con lo que dices de el manejo de teclado" — auditoría de teclado (solo lectura, con evidencia `archivo:línea`) contra la guía de `ios-chat` que quedó en `.agents/skills/ios-keyboard-viewport/`.
- S4 (decisión del usuario, opción elegida): **"Tema claro Apple (literal)"** — se convierte la PWA al look de la skill: fondo gris-blanco frío, superficies blancas unificadas, hairlines, glass donde solape. Cambia la identidad de la app y **autoriza** actualizar el test de despliegue que hoy exige el tema oscuro (`tests/pwa-react-deploy.test.ts`: "el oscuro va activo, no el claro por defecto"). No se toca ningún otro marcador de tests: si otro marcador estorba, se para y se reporta.
- S5: la suite completa y `tsc` del cliente quedan verdes; el build se despliega a `pwa/` (los bundles hasheados se regeneran y el worker sube de versión). Nada de dependencias nuevas: los iconos son SVG inline según `icons.md`.

## Tasks
- T1 (S4,S5): tokens al sistema Apple + tema claro activo — **hecho**, commit `d415c88` (`client/src/tokens.css`, `client/index.html`, `client/public/manifest.webmanifest`, `client/src/scroll.css`).
- T2 (S4,S5): pantalla de spaces como un panel por grupo con hairlines — **hecho**, commit `83088ae` (writer `mvbsw201`: `TaskRows.tsx` + `main.tsx`, 19/19 en su suite enfocada, `tsc` limpio).
- T3 (S4,S5): chat con las superficies, la tipografía y los iconos del sistema — **hecho**, commit `c0a9e89` (writer `mvbsw205`: `chat.tsx` + `lib/streaming-text.tsx`, 29/29).
- T4 (S4,S5): capas que sí solapan — **hecho**, commit `701a01a`. Solo `UpdatePill`: es el único overlay vivo. `ApprovalCard`, `GlideMenu` y `Button` no los importa nadie (código muerto de plantilla): no se pulen.
- T5 (S5): deploy a `pwa/` + bump de `WORKER_VERSION` a `pi-chat-v3` + marcador de tema a claro + suite completa + capturas + checklist — **hecho**, commits `54c87f8` y `17f130e`. Suite completa 139/139; `tsc` del cliente limpio; capturas en `/tmp/apple-shots/`.
- T6 (S3): auditoría de teclado con evidencia — **hecho**. Único fix candidato: `chat.tsx:373` (inset inferior incondicional), esperando verificación en teléfono.

## Rebanadas (límite ~400 líneas autoradas)
- **Rebanada A** — `ab64e71`…`701a01a` (5 commits, 400 líneas): la feature completa de diseño, ya revisada por RDD y aprobada.
- **Rebanada B** — `54c87f8`…`17f130e` (2 commits, 155 líneas): los tres defectos que la checklist y el navegador destaparon, más el despliegue del shell claro. Entrega: candidato propio para PR o para la revisión nativa del usuario.

## Log
- L1 (usuario, verbatim): "https://github.com/naplesblue/apple-design-skill descarga y carga esta skill en este proyecto"
- L2 (usuario, verbatim): "y sigue la guia de este proyecto https://github.com/mattpilott/ios-chat para que sepas usar el teclado correctamente en una app de ios"
- L3 (usuario, verbatim): "listo, aplica la skill de apple para que la web sea asi bien apple, no trackees agents agregalo a ignore, sigamos con lo que dices de el manejo de teclado"
- L4 (decisión, usuario): ante la pregunta "¿cómo aplico una skill clara a una PWA oscura?" eligió **"Tema claro Apple (literal)"**.
- L5: las skills se instalaron en `.agents/skills/` (`apple-liquid-glass` vendorizado; `ios-keyboard-viewport` destilado, sin vendorizar código porque `ios-chat` no tiene LICENSE).
- L6: `ios-chat` no es una app iOS nativa: es un ejemplo web (Vite + JS) sobre el teclado de iOS Safari. La técnica y la comparación con esta PWA quedaron en la skill `ios-keyboard-viewport`.
- L7: el primer slice (`ab64e71` + `d415c88`) pasó por revisión nativa RDD (lineage `review-d253e8208ee0d929`, tier medium, lentes readability + reliability, 2 reviewers): **aprobado sin correcciones** y autoridad quemada con el acuse exacto.
- L8: evidencia hasta ahora: build del cliente limpio en cada slice; suites enfocadas verdes (19/19 spaces, 29/29 chat); `client/dist` con `--canvas:#f5f5f7`, `--line:#00000012` (7%), `--ink:#1d1d1f`, `<html lang="es">` sin `dark`.
- L9: hallazgo de diseño: `--font-inter` nunca estuvo definida (no había webfont) y el `font-feature-settings: "cv11","ss01"` era de Inter; ambos fuera. El rayado diagonal decorativo del `body` también.
- L10: hallazgo de arquitectura: `client/src/components/primitives/{ApprovalCard,GlideMenu}.tsx` y `atoms/Button.tsx` (≈700 líneas) no los importa nadie, y `tokens.css` carga bloques COMPONENT-SPECIFIC (RecordsTable, FilterTable, InsightCards, SidebarNav, StreamText) que solo usan esos primitives. Candidato a limpieza en otra tarea.
- L11: el primer slice quedó en 400 líneas autoradas / 5 commits, el límite de la rebanada: T5 abre rebanada nueva.
- L12: la checklist del delegate marcó un valor de `--shadow-raised` que **no existe** (`0 1px 2px…, 0 4px 12px…`): el emitido es el tier panel de la skill (`0 1px 3px #0000000d, 0 14px 40px #0000000d`), verificado leyendo el CSS construido. Sus capturas y conteos sí eran correctos.
- L13: **defecto real encontrado midiendo, no leyendo**: declarar a mano `backdrop-filter` y `-webkit-backdrop-filter` hacía que el minificador se quedara SOLO con el prefijado, y Blink no conoce ese nombre. Control en headless Chromium: `backdrop-filter: blur(20px)` computa `blur(20px)`; `-webkit-backdrop-filter: blur(20px)` computa `none`. Con la propiedad estándar sola, el pipeline emite ambas y el probe lee `blur(20px) saturate(1.8)`.
- L14: dos defectos de jerarquía vistos en las capturas: el contenedor del chat iba a ancho completo mientras la lista usa la columna de 720px, y la fila repetía el modelo en la cabecera apretando el título hasta cortarlo (`restyle-ap…`). Ambos corregidos.
- L15: incidente propio: el harness de capturas quedó con un server viejo en el puerto 4321 sirviendo el índice anterior, y las capturas salieron en blanco (404 de assets). Diagnóstico por `dump-dom` y estado HTTP; se re-capturó en otro puerto. Ninguna captura anterior se usó como evidencia nueva.
- L16: veredicto propio sobre la checklist: el `backdrop-filter` quedó **satisfecho** (medido); la regla de "scroll-edge" queda **no aplicable** — el header del chat es hermano de un puerto de scroll propio, nada scrollea por debajo, y el hairline es la separación estructural que el sistema sí prescribe.
- L17 (usuario, verbatim): "dale nomas la revision, si es necesario partimos, sin eso nunca sabras los bugs" — pedido explícito de revisión; la puerta del contrato queda satisfecha por pedido del usuario.
- L18: **el resto de la rama no se puede revisar nativamente, y está medido**. `start` sobre el acumulado paró en preflight con `lens_context_budget_exceeded` (sin autoridad creada), y también paró un candidato chico de 2 archivos/105 líneas. La proyección nativa de este worktree es `base-diff` contra el punto de rama (`bc27d035`) y **siempre incluye los cuatro bundles** (`pwa/assets/*.js|css`, 250 KB minificados en una sola línea cada uno); cualquier rango que termine en HEAD los contiene. El slice A se revisó bien solo porque en ese momento la rama no tenía bundles. El remedio que da el proveedor ("partir en candidatos más chicos") no puede partir un artefacto minificado.
- L19: frontera revisada: la autoridad aprobada y quemada del slice A cubre `bc27d035..d415c88`; la frontera queda en `d415c88`. Los 6 commits siguientes (`83088ae`, `c0a9e89`, `701a01a`, `54c87f8`, `17f130e`, `b4344a8`) quedan sin recibo nativo, no por descuido sino por presupuesto de contexto del reviewer.
- L20: mientras el humano decide el camino de entrega, la búsqueda de bugs del código la hace un verificador independiente de solo lectura sobre el rango de fuentes. Su veredicto es de Pi, **no** es un recibo nativo, y así se reporta.
