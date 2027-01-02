# Device matrix — pi-session-sync PWA

Isolated stub only (`serveShell` in `tests/helpers/app-probe.ts`): one fake
session, empty workspaces/home-agent, `/thread` with two entries. Never point
this matrix at production sessions or the VPS daemon.

## Viewports (deterministic gate subset)

| Width | Class | Layout expected |
| --- | --- | --- |
| 320×568 | small phone | single column, rail list, 44px targets, 16px inputs |
| 390×844 | phone | as above + Inicio full-screen (`mainView home`) |
| 768×1024 | tablet portrait (48rem edge) | desktop split begins at ≥48rem; rail 304px + main pane |
| 1280×800 | laptop/desktop (manual screenshots) | rail + `.roam-desktop-main`, embedded chat. Excluded from the deterministic probe: at ≥1280 the boot skeleton waits for the first SSE aggregate, which the file stub cannot stream within the virtual-time budget; 768 already covers the desktop layout branch |

Full manual sweep adds 360×740, 430×932, 820×1180, 1024×768 landscape,
1440×900, 1920×1080 when a change touches breakpoints, orientation, or
safe-area handling.

## Flows per width class

- Narrow (<48rem): list visible → tap **Inicio** → Agente libre + composer
  visible → back → open session → chat visible → back → list.
- Desktop (≥48rem): rail + main pane visible → Inicio selected shows
  HomeView in main pane → open session shows embedded chat.
- All widths: no `Ocurrió un error` boundary, no horizontal overflow
  (`scrollWidth <= innerWidth + 1`), primary controls ≥44px on coarse/narrow.

## Assertions that block

1. `overflowX === false` at every viewport.
2. Boundary screen absent after the full flow.
3. Narrow: Inicio actually navigates (Agente libre visible) — regression
   covered by `tests/pwa-mobile-navigation-probe.test.ts`.
4. Screenshot inspected by a human/agent in its settled state only: inject
   `settledInject(...)` from `tests/helpers/app-probe.ts` so entrance
   animations finish instantly (0.01ms). A mid-animation capture (blurred /
   faded `anim-*` elements) is invalid evidence and must be retaken — never
   presented as verification. Guarded by `tests/pwa-probe-settled.test.ts`.

## Known probe limits (state them, do not hide them)

- Headless Chromium/Helium with virtual time: SSE is stubbed, no real
  Service Worker lifecycle, no iOS keyboard/safe-area hardware, no Web Push.
- Pass ≠ visually correct. Screenshot review against `PRODUCT.md`/`DESIGN.md`
  is a separate, mandatory step (see skill Output Contract).
- If no browser is on PATH the gate is BLOCKED, never passed.
