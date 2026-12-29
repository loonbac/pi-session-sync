# `client/src/components/atoms/`

## Responsabilidad
Controles elementales de UI sin lógica de negocio, compartidos por las primitivas y vistas de la PWA.

## API pública
- `Button.tsx`: `Button`, `buttonVariants` (`cva`) y tipo `ButtonVariant`.
- `HoldButton.tsx`: export `default` `HoldButton` (botón de confirmación por pulsación sostenida).

## Imports permitidos
- `react`, utilidades de estilo de `client/package.json` (`class-variance-authority`) y `../../lib/cn` (`cn`).
- Prohibido importar `../primitives/*`, componentes de dominio (`../*`), `main.tsx`, `chat.tsx` o módulos del backend (`src/`).

## Invariantes
- Solo encapsulan apariencia, variantes y atributos HTML nativos; nunca contienen estado de negocio, red ni almacenamiento.
- Todos los estilos dependen de tokens semánticos de `client/src/tokens.css` para funcionar en modo claro y oscuro.
- Mantienen compatibilidad con props nativos del elemento HTML subyacente (p. ej. `ButtonHTMLAttributes`).

## Dónde añadir algo nuevo
- Nuevo control elemental reutilizado en varias primitivas o vistas (p. ej. `Badge`, `Input`): crear `<NombreAtomo>.tsx` aquí con una exportación principal clara y variantes declaradas con `cva` + `cn`.
