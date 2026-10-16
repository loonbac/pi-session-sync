# Third-party notices (vendored sources)

## beautiful-ui (MIT)

Components and design tokens vendored under `client/src/vendor/` and
`client/src/tokens.css` come from beautiful-ui:

- Repository: https://github.com/slev12397/beautiful-ui
- Site: https://www.beautifului.dev/
- License: MIT © Shane Levine / Turbo (see LICENSE-beautiful-ui, to be added
  with the vendored files)

Files taken (each self-contained per the project's own guidance):
- design tokens + keyframes foundation (`tokens.css`, from `app/globals.css`)
- `TaskRows.tsx`, `ApprovalCard.tsx` (+ `Button` atom, `GlideMenu`, `cn`
  helper) as the migration reaches each screen

Modifications vs upstream: import paths only (vendored tree), plus any
pi-specific wiring noted at the top of each file.

## ios-pwa-keyboard-fix (MIT)

Pre-lift + stability filter + scroll lock for the iOS keyboard, vendored as
`client/src/lib/use-keyboard-height.ts` and `use-scroll-lock.ts`:

- Repository: https://github.com/Crscristi28/ios-pwa-keyboard-fix
- License: MIT © 2026 Cristian Bucioaca

Modifications vs upstream: wired to our in-flow composer (the lift is
consumed as a translateY on the composer instead of a fixed bottom bar);
comments trimmed to our usage. No behavior change to the technique.
