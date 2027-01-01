---
name: pwa-device-matrix
description: "Trigger: probar en celular/tablet/laptop/desktop, otra resolución, device matrix, responsive, se ve bien en todos los dispositivos, verificar la PWA antes de entregar. Runs the isolated deterministic device-matrix probe (320/390/768) plus visual screenshot review against PRODUCT.md/DESIGN.md before any UI change ships."
license: Apache-2.0
metadata:
  author: gentleman-programming
  version: "1.0"
---

# PWA Device Matrix

## Activation Contract

- Activate before: any visual/layout change in `client/`, any commit/push/deploy touching the PWA, and whenever the user asks to verify look/responsiveness on another device.
- Do not use for backend-only changes with zero `client/` diff (state that exemption explicitly).

## Hard Rules

- Never probe production sessions: use the isolated stub (`tests/helpers/app-probe.ts` `serveShell`) or a throwaway daemon state dir.
- Never declare a visual change done from code reading, types, or a single viewport.
- Treat a screenshot taken mid-animation (faded/blurred) as no evidence: wait for `anim-*` to finish before capturing.
- Report every anomaly found, even if it looks like a design pattern; the human classifies error vs pattern. Never self-approve.
- A failing matrix cell blocks commit/push/deploy. No exceptions, no "fix later".

## Decision Gates

| Situation | Action |
| --- | --- |
| No browser (`helium`/`chromium`) on PATH | Report the gate as BLOCKED with the missing browser; never claim it passed |
| Probe passes but screenshot looks wrong | FAIL: fix or report as unresolved; probe green does not override the image |
| Anomaly may be an established pattern | List it as suspect with MD citation; let the human classify |
| `pwa/` shell stale vs `client/src` | Run `(cd client && npm run deploy)` first, then probe |

## Execution Steps

1. Deploy the shell if stale: `(cd client && npm run deploy)`.
2. Run the deterministic gate: `npm run test:devices` (matrix probe + mobile navigation probe).
3. Capture screenshots at 390×844 (list, Inicio, chat) and 768×1024 / 1280×800 (home, desktop pane) with the stub; read every image.
4. Capture settled only: inject `settledInject` from `tests/helpers/app-probe.ts` (freezes entrance animations) — a mid-animation image is invalid evidence, retake it.
5. Compare each image against `PRODUCT.md` and `DESIGN.md` (tokens, radii, touch ≥44px <48rem, no horizontal overflow, no boundary screen).
5. Exercise flows per width class: narrow → list → Inicio → back → session → back; desktop → rail + main pane + session open.
6. Record findings as a numbered suspect list (image evidence + MD rule + confidence). Hand classification to the human.

## Output Contract

- Gate command and per-viewport verdicts (320 / 390 / 768; 1280 in manual screenshots).
- Screenshot paths inspected.
- Numbered suspect list: evidence, MD rule cited, confidence, open question for the human.
- Explicit state: gate passed, failed, or blocked (missing browser). Never soften a failure.

## References

- `references/device-matrix.md` — viewport matrix, flows, and assertions.
- `tests/pwa-device-matrix-probe.test.ts` — deterministic executable gate.
- `tests/pwa-mobile-navigation-probe.test.ts` — narrow-width navigation flow.
