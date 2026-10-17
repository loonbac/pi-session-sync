# apple-light-ui

Aplicar la skill `apple-liquid-glass` (instalada en `.agents/skills/`) a la PWA servida desde `pwa/`: la app pasa del tema oscuro actual al sistema Apple claro de la skill, sin romper lista, chat ni service worker.

## Specs
- S1 (verbatim usuario): "listo, aplica la skill de apple para que la web sea asi bien apple" — el look objetivo es el de `.agents/skills/apple-liquid-glass/`: suelo frío `#f5f5f7`, superficies blancas `#fff`, hairlines `rgba(0,0,0,.07)`, grayscale + un solo acento (`#0071e3`), tipografía del sistema con tracking negativo, radius/shadow por tiers nombrados, glass **solo** donde hay solapamiento real. `reference.html` de la skill es la verdad visual y `checklist.md` es la puerta antes de decir "listo".
- S2 (verbatim usuario): "no trackees agents agregalo a ignore" — `.agents/` queda ignorado por git; las skills no se commitean.
- S3 (verbatim usuario): "sigamos con lo que dices de el manejo de teclado" — auditoría de teclado (solo lectura, con evidencia `archivo:línea`) contra la guía de `ios-chat` que quedó en `.agents/skills/ios-keyboard-viewport/`.
- S4 (decisión del usuario, opción elegida): **"Tema claro Apple (literal)"** — se convierte la PWA al look de la skill: fondo gris-blanco frío, superficies blancas unificadas, hairlines, glass donde solape. Cambia la identidad de la app y **autoriza** actualizar el test de despliegue que hoy exige el tema oscuro (`tests/pwa-react-deploy.test.ts`: "el oscuro va activo, no el claro por defecto"). No se toca ningún otro marcador de tests: si otro marcador estorba, se para y se reporta.
- S5: la suite completa y `tsc` del cliente quedan verdes; el build se despliega a `pwa/` (los bundles hasheados se regeneran y el worker sube de versión). Nada de dependencias nuevas: los iconos son SVG inline según `icons.md`.

## Tasks
- T1 (S4,S5): tokens al sistema Apple + tema claro activo (`client/src/tokens.css`, `client/index.html`, `pwa/index.html` vía deploy, manifest/theme-color) + marcador de tema. Ruta: inline.
- T2 (S4,S5): pantalla de spaces — una sola superficie con hairlines en vez de cards sueltas (`client/src/components/primitives/TaskRows.tsx`, `main.tsx`), jerarquía por peso/tamaño, touch targets ≥44px. Ruta: inline.
- T3 (S4,S5): chat — superficies y tipografía Apple en burbujas, composer y thinking (`client/src/chat.tsx`, `lib/streaming-text.tsx`), iconos de línea. Ruta: inline.
- T4 (S4,S5): capas que sí solapan — `UpdatePill`, `GlideMenu`, `ApprovalCard`: glass real, shadow de overlay y materialize con la curva de `motion.md`. Ruta: inline.
- T5 (S5): build + deploy a `pwa/`, suite completa, `tsc`, capturas en Chromium 390×844 y checklist de la skill. Ruta: inline.
- T6 (S3): auditoría de teclado reportada (hallazgos con evidencia, sin tocar código no autorizado). Ruta: inline.

## Log
- L1 (usuario, verbatim): "https://github.com/naplesblue/apple-design-skill descarga y carga esta skill en este proyecto"
- L2 (usuario, verbatim): "y sigue la guia de este proyecto https://github.com/mattpilott/ios-chat para que sepas usar el teclado correctamente en una app de ios"
- L3 (usuario, verbatim): "listo, aplica la skill de apple para que la web sea asi bien apple, no trackees agents agregalo a ignore, sigamos con lo que dices de el manejo de teclado"
- L4 (decisión, usuario): ante la pregunta "¿cómo aplico una skill clara a una PWA oscura?" eligió **"Tema claro Apple (literal)"**.
- L5: las skills se instalaron en `.agents/skills/` (`apple-liquid-glass` vendorizado; `ios-keyboard-viewport` destilado, sin vendorizar código porque `ios-chat` no tiene LICENSE).
