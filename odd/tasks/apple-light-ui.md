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
- T5 (S5): deploy a `pwa/` + bump de `WORKER_VERSION` + marcador de tema a claro + suite completa + `tsc` + capturas en Chromium 390×844 + checklist — **en curso** (writer `mvbtawdi`).
- T6 (S3): auditoría de teclado con evidencia — **hecho**. Único fix candidato: `chat.tsx:373` (inset inferior incondicional), esperando verificación en teléfono.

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
