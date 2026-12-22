# `client/src/components/`

## Responsabilidad
Componentes de UI específicos del dominio de la PWA que combinan estado local y presentación para la vista de sesiones y el hilo de chat.

## API pública
- `ThemeToggle.tsx`: export `default` `ThemeToggle`.
- `NotificationToggle.tsx`: export `default` `NotificationToggle`.
- `TodoTasks.tsx`: export `default` `TodoTasks`, `parseTodoStatus`, `todoStatusLabel` y tipos `TodoTask`, `TodoStatus`.
- `ToolChips.tsx`: export `default` `ToolChips` y tipos `ToolStep`, `ToolDetailLine`.
- Subcarpetas propias: `atoms/` (controles atómicos) y `primitives/` (primitivas de interacción y layout).

## Imports permitidos
- `react`, `../lib/*`, `./atoms/*` y `./primitives/*`.
- Prohibido importar `main.tsx`, `chat.tsx` o módulos del backend (`src/`).

## Invariantes
- Usan exclusivamente los tokens semánticos de `client/src/tokens.css` y `roam.css` (soporte light/dark sin colores fijos fuera de tokens).
- No realizan llamadas `fetch` directas al daemon: reciben datos y callbacks por props.
- Conservan sus tipos exportados y accesibilidad básica (`aria-*`, roles y estados explícitos).

## Dónde añadir algo nuevo
- Nuevo componente ligado al dominio del chat o la lista: crear `<NombreComponente>.tsx` aquí.
- Pieza genérica reutilizable sin dominio específico: ubicarla en `atoms/` (control elemental) o `primitives/` (patrón de interacción).
