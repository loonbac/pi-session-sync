# agents-md-audit-fixes

Fix the findings from the read-only `AGENTS.md` compliance audit of `pi-session-sync` in small, reviewable work units. Branch: `feat/agents-md-audit-fixes` (from `feat/roam-menu-light-dark` `af42395`). All builds, tests, lint, and typechecks run on `nixos-laptop` (`loonbac@100.81.168.104`).

## Specs

- S1: "incluir `/events` y `/files` en `API_PATHS` de `client/scripts/deploy.mjs` (o derivarlos de una constante compartida) y añadir prueba." Also bump `WORKER_VERSION` so phones drop stale service worker caches. Test verifies `/events`, `/files`, and every GET API route in `src/sync/server.ts` is bypassed by `API_PATHS` in the generated `sw.js`.
- S2: "actualizar la tabla de §0 en `AGENTS.md` (y aclarar `pwa/group.js` y §9) y crear los `README.md` cortos por módulo." Document `src/sync/subagents.ts`, `forward.ts`, `thread.ts`, `server.ts`, `registry.ts`, `client/src/components/`, `client/src/components/atoms/`, `client/src/components/primitives/`, `client/src/*.css`, clarify `pwa/group.js` (hand-authored, kept by `deploy.mjs`), `client/src/version.ts`, and the §0/§9 status (no `ci/ci-local` configured yet). Add 10–30 line `README.md` for each non-trivial module: `src/extension`, `src/sync`, `src/shared`, `src/helper`, `src/cli`, `client/src/lib`, `client/src/components`, `client/src/components/primitives`, `client/src/components/atoms`.
- S3: "proponer en cambio aparte ESLint con `@typescript-eslint/switch-exhaustiveness-check` y arreglar `TodoTasks.tsx` (`status: TodoStatus` + `switch` exhaustivo)." Install ESLint + TypeScript ESLint in root devDependencies with flat config enabling `@typescript-eslint/switch-exhaustiveness-check` at `error`, add `lint` script, and refactor `TodoTasks.tsx` to use explicit `TodoStatus` union and an exhaustive `switch` with no catch-all `default` over a typed state. Verify `npm run lint` passes cleanly on `nixos-laptop`.
- S4: "extraer estado explícito en `use-keyboard-height.ts` y `ApprovalConfirm.tsx`, separar `prune()` de las consultas en `registry.ts`, renombrar `utils.ts` y limpiar `projectNameOf` duplicado."
  - `use-keyboard-height.ts`: replace overlapping `isKeyboardVisible`/`isVisibleRef`/`hasOpenedOnce` flags with a single explicit state machine type and pure transition helper, preserving `useKeyboardHeight()` public return shape, with focused unit tests.
  - `ApprovalConfirm.tsx`: replace `sending?: boolean` + `result?: "granted" | "denied" | null` with an explicit discriminated state union (preventing `sending && result`), updating callers and adding tests.
  - `src/sync/registry.ts`: separate `prune()` from query methods (`has`, `controlEndpoint`, `cwdOf`, `aggregate`) so queries are read-only; update callers (`src/sync/server.ts`) to invoke `prune()` explicitly; remove the duplicate `./registry.js` import in `src/sync/server.ts:9-10`; resolve duplicated `projectNameOf` (`pwa/group.js` vs `src/sync/registry.ts`). Add unit tests verifying query purity and `prune()` eviction.
  - Rename `client/src/lib/utils.ts` to `client/src/lib/cn.ts`, update every import and reference, and add a focused unit test for `cn`.

## Tasks

- T1 (S1): Fix `API_PATHS` in `client/scripts/deploy.mjs` (include `/events`, `/files`, bump `WORKER_VERSION`) + add sync test in `tests/pwa-react-deploy.test.ts` — route: `gentle-ai-worker` — commit: `5b1d397`
- T2 (S2): Update `AGENTS.md` §0 map/clarifications + add 10–30 line module `README.md` files — route: `gentle-ai-worker` — commit: `11dee48`
- T3 (S3): Add ESLint flat config with `@typescript-eslint/switch-exhaustiveness-check` (`error`) + fix `TodoTasks.tsx` (`TodoStatus` + exhaustive `switch`) + test — route: `gentle-ai-worker` — commit: `de375cd`
- T4a (S4): Explicit keyboard state machine in `client/src/lib/use-keyboard-height.ts` + unit test — route: `gentle-ai-worker` (completed inline after worker returned without writing files) — commit: `424414c`
- T4b (S4): Explicit discriminated state in `client/src/components/primitives/ApprovalConfirm.tsx` + caller update (`client/src/chat.tsx`) + test — route: `gentle-ai-worker` — commit: `de375cd`
- T4c (S4): Pure queries + explicit `prune()` in `src/sync/registry.ts`, remove duplicate import in `src/sync/server.ts`, deduplicate `projectNameOf` + unit tests — route: `gentle-ai-worker` (completed inline after worker returned without writing files) — commit: `4d03655`
- T4d (S4): Rename `client/src/lib/utils.ts` to `client/src/lib/cn.ts`, update all importers/refs + unit test — route: `gentle-ai-worker` — commit: `424414c`

## Log

- L1 (usuario, verbatim): "dale toda la lista de tareas completalo uno a uno todo" (responding to the 4-phase audit remediation proposal after the read-only `AGENTS.md` audit).
- L2 (evidencia, `nixos-laptop`): `npm run build` OK; `cd client && npm run build && node scripts/deploy.mjs` OK (`pi-chat-v6: 9 shell files, group.js kept`); `npm run lint` (`eslint .`) OK (0 errors, 0 warnings); `timeout 120 npm test` with Chromium on `PATH`: 271/271 pass, 0 fail (11.4s).
- L3 (decisiones reversibles):
  - Removed 2 stale `// eslint-disable-next-line react-hooks/exhaustive-deps` comments in `ApprovalCard.tsx` instead of adding `eslint-plugin-react-hooks`.
  - Kept `deriveDiscoveryProjectName` in `src/sync/registry.ts` separate from `pwa/group.js`'s `projectNameOf` (outside `tsconfig.json` `rootDir: "src"`, different empty fallback `""` vs `"sin proyecto"`).
  - Converted `CheckIcon`/`XIcon` in `TodoTasks.tsx` to function components so `node:test` can import pure helpers via `tsx` without module-level JSX executing `React.createElement`.
  - Bundled `T3` + `T4b` in `de375cd` so `client/src/chat.tsx` compiles at every commit, and `T4a` + `T4d` in `424414c`.
