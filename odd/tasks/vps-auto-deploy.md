# Feature: VPS auto-deploy desde GitHub main
- **Branch**: `feat/vps-auto-deploy`
- **Risk**: `item 5 (delivery/environment: systemd timer y deploy automático en el VPS)` + `item 2 (security: deploy key de solo lectura y sudo NOPASSWD para reiniciar el servicio)`

## Specs
- **S1**: "como se lanza el proyecto a la vps?" — El flujo queda versionado en el repo y documentado: `scripts/vps-setup-deploy.sh` aprovisiona (deploy key de solo lectura, clon `/opt/pi-session-sync-src`, script instalado en `/usr/local/bin/pi-session-sync-deploy`, `pi-session-sync-deploy.service` + `.timer`), `scripts/vps-deploy.sh` publica, `bin/pi-session-sync` es el wrapper que ejecuta el unit, y AGENTS.md sección 0 lo describe.
- **S2**: "como este proyecto esta conectado a github seria bueno que con cada nueva version que hagamos el server instale esa nueva version automaticamente" — Cada 2 minutos el timer hace `git fetch origin main`; si `HEAD` ya coincide no toca nada; si hay commit nuevo compila el clon (raíz + cliente con `npm run deploy`), reemplaza `dist/`, `pwa/`, `src/`, `bin/` y `package.json` en `/opt/pi-session-sync`, reinicia `pi-session-sync.service` y verifica `GET /health`. Un fallo antes del reemplazo deja la versión anterior sirviendo.

## Tasks
- [x] **T1** (S1) — Añadir `bin/pi-session-sync`, `scripts/vps-deploy.sh`, `scripts/vps-setup-deploy.sh` y documentar el flujo en `AGENTS.md` | inline | n/a
- [x] **T2** (S1) — Aprovisionar el VPS: deploy key de solo lectura en GitHub, clon, script y timer activos | inline | deploy key `vps-hostbrr auto-deploy` (read-only), timer activo
- [x] **T3** (S2) — Verificar de punta a punta: un merge a `main` dispara el timer, actualiza `/opt/pi-session-sync` y `/health` responde con la versión nueva | inline | `1b95659` desplegado, `/health` 204, shell sin «Tu token funciona», tick siguiente «up to date»

## Log
- **L1**: "por cierto como se lanza el proyecto a la vps?, como este proyecto esta conectado a github seria bueno que con cada nueva version que hagamos el server instale esa nueva version automaticamente, construye eso"
- **L2**: Decisión (reversible): polling con `systemd timer` cada 2 minutos en vez de webhook o GitHub Actions, porque el VPS solo es alcanzable por Tailscale y el repo es privado; la build ocurre en el VPS para que el shell `pwa/` salga del mismo commit.
- **L3**: Verificado en `vps-hostbrr`: el timer desplegó `1b95659` (build raíz + cliente, swap, restart, `/health` 204) y el tick siguiente reportó «up to date». El reinicio del servicio tarda ~90 s porque el proceso viejo agota el `TimeoutStopSec` por las conexiones SSE abiertas; queda como seguimiento (bajar `TimeoutStopSec` o cerrar SSE al recibir SIGTERM).
- **L4**: Revisión nativa de la lineage `review-ef7763a310b08c95`: 5 hallazgos corregidos, validador dirigido marcó `R4-002` parcial (fallo a mitad del swap), corregido en `cd0e99a`; la lineage quedó en `escalated` y ese último commit no se re-revisó.
