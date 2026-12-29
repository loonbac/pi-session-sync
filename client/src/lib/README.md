# `client/src/lib/`

## Responsabilidad
Helpers puros, utilidades de formato/red y hooks de React compartidos por la PWA (`main.tsx`, `chat.tsx` y componentes), aislados del DOM completo para poder probarse en `tests/pwa-*.test.ts`.

## API pública
- Helpers puros: `attachment.ts`, `auth-headers.ts`, `bot-colors.ts`, `cn.ts`, `code-diff.ts`, `dictation.ts`, `echo.ts`, `folders.ts`, `markdown.ts`, `notification-sound.ts`, `notifications.ts`, `pinned-scroll.ts`, `prefetch.ts`, `prompt-token.ts`, `streaming.ts`, `subagent-tree.ts`, `theme.ts`, `thread-grouping.ts`, `workspaces.ts`.
- Hooks de viewport/scroll: `use-keyboard-height.ts` (`useKeyboardHeight`, `transitionKeyboardState`), `use-scroll-lock.ts`, `use-visual-height.ts`.
- Presentación de streaming/progreso: `streaming-text.tsx` (`StreamingText`, `MessageActions`), `work-indicator.tsx` (`WorkIndicator`, `formatElapsed`, `resolveWorkIndicatorLabel`).

## Imports permitidos
- `react`, dependencias de `client/package.json` (`clsx`, `tailwind-merge`) y archivos hermanos de `client/src/lib/`.
- Prohibido importar `client/src/components/`, `main.tsx`, `chat.tsx` o módulos del servidor (`src/`).

## Invariantes
- `renderMarkdown` escapa el texto crudo antes de emitir HTML propio y solo genera enlaces seguros (`rel="noopener"`).
- Los helpers puros no acceden a `window`/`document` sin guardas, para ejecutarse en `node:test`.
- Cada archivo nuevo tiene un nombre específico de su concepto (sin nombres genéricos) y su prueba en `tests/pwa-*.test.ts`.

## Dónde añadir algo nuevo
- Nueva lógica pura o hook reutilizable: crear `client/src/lib/<concepto>.ts` (o `.tsx` si retorna JSX) con una exportación principal clara y su prueba espejo en `tests/pwa-<concepto>.test.ts`.
