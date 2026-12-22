# `client/src/components/primitives/`

## Responsabilidad
Primitivas de interacción y layout de la PWA reutilizadas entre la lista de sesiones y el chat: aprobaciones interactivas, confirmación rápida, resaltado deslizante de menú, filas de sesiones y trazas de pensamiento.

## API pública
- `ApprovalCard.tsx`: export `default` `ApprovalCard`, `toggleAnswer` y tipos `ApprovalQuestion`, `ApprovalLabels`, `ApprovalCardProps`.
- `ApprovalConfirm.tsx`: export `default` `ApprovalConfirm`, `canRespondToConfirm`, `confirmStatusText` y tipo `ApprovalConfirmState`.
- `GlideMenu.tsx`: export `default` `GlideMenu`.
- `TaskRows.tsx`: export `default` `TaskRows` y tipos `TaskRow`, `TaskDetail`, `TaskRowsLabels`.
- `ThinkingState.tsx`: export `default` `ThinkingState` y tipo `ThinkingRow`.

## Imports permitidos
- `react`, `../atoms/*`, `../../lib/*` y primitivas hermanas en `./`.
- Prohibido importar `main.tsx`, `chat.tsx`, componentes de `../` o módulos del backend (`src/`).

## Invariantes
- Son componentes controlados o con estado visual local encapsulado; nunca ejecutan llamadas de red ni leen `localStorage`.
- Mantienen compatibilidad con los tokens de `tokens.css` / `roam.css`, `prefers-reduced-motion` y los marcadores probados en `tests/pwa-*.test.ts`.
- Cada archivo exporta una primitiva principal y sus tipos de contrato.

## Dónde añadir algo nuevo
- Nueva primitiva visual o de interacción reutilizable: crear `<NombrePrimitiva>.tsx` en este directorio, construirla sobre `atoms/` y tokens semánticos, y añadir su cobertura en `tests/pwa-*.test.ts`.
