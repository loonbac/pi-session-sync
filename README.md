# pi-session-sync

> **Idioma / Language:** Español (este archivo) · [English (`README.en.md`)](./README.en.md)

**pi-session-sync** está pensado para usarse con **Gentle-Pi / Gentle-Shell** (sobre [Pi](https://github.com/earendil-works/pi-coding-agent)) y te permite ver y controlar tus sesiones activas desde el móvil o el navegador mediante una PWA ligera.

Una extensión de Pi publica el estado real de cada sesión hacia un daemon HTTP local (sin dependencias externas de runtime), y la interfaz web te muestra tus proyectos, hilos en vivo, aprobaciones pendientes y memorias de Engram en un solo lugar.

---

## Qué puedes hacer

- **Seguir sesiones en tiempo real:** lee el hilo completo (mensajes, pensamiento colapsable, llamadas a herramientas y diffs de código) con streaming en vivo.
- **Interactuar desde el móvil o el navegador:** envía mensajes, adjunta imágenes, usa comandos `/` (`/compact`, `/reload`, `/model` y comandos de la sesión) y menciona archivos o sesiones con `@`.
- **Responder aprobaciones sin ir a la terminal:** responde preguntas de `ask_user_choice` y `ask_user_question` desde la PWA.
- **Ver subagentes ordenados:** los subagentes aparecen debajo de su sesión padre con conexión visual tipo árbol git y vista de lectura directa.
- **Gestionar workspaces y sesiones:** añade carpetas git desde la web para abrir, reanudar o cerrar sesiones de Pi gestionadas por el daemon.
- **Explorar Memoria Engram:** abre **Memoria Engram** desde el panel izquierdo para ver un resumen de memorias, navegar por proyecto y leer cada memoria en solo lectura (`~/.engram/engram.db`).
- **Notificaciones Web Push y sesiones multi-host:** recibe avisos cuando una sesión termina o espera tu respuesta, y conecta sesiones remotas mediante el canal SSE `/inbox`.
- **Acceso protegido:** autenticación obligatoria por token (`PI_SYNC_TOKEN`) o mediante JWT de Cloudflare Access para entrar sin introducir token en el navegador.

---

## Cómo funciona

```text
[ Sesión de Pi + extensión ] ──(POST /publish + socket / SSE /inbox)──▶ [ Daemon HTTP (Node) ] ──▶ [ PWA (React) ]
```

1. **Extensión de Pi (`src/extension/`):** observa la sesión viva, publica estado y expone un canal de control sin bloquear nunca a Pi.
2. **Daemon local (`src/sync/`, `src/helper/`):** servidor HTTP en TypeScript/Node puro (cero dependencias de runtime) que agrega sesiones, sirve la PWA, lee transcripts y consulta Engram en solo lectura.
3. **PWA (`client/`):** aplicación web en React 19 + Vite + Tailwind CSS 4 con modo claro/oscuro, diseño adaptado a móvil y escritorio, y soporte de instalación como app.

---

## Inicio rápido

### Requisitos

- **Node.js** `^22.18.0` o `>=24` (raíz) y `^22.20.0` o `>=24.12.0` (cliente en `client/`).

### 1. Instalar y compilar

```bash
npm install
npm run build

cd client
npm install
npm run deploy
cd ..
```

`npm run deploy` en `client/` compila la PWA y la deja lista en `pwa/`.

### 2. Arrancar el daemon

El daemon falla cerrado si no defines un token de dispositivo:

```bash
export PI_SYNC_TOKEN="elige-un-token-largo-y-aleatorio"
node dist/cli/run-helper.js
```

Por defecto escucha en `http://127.0.0.1:42771`. Abre esa dirección en tu navegador e introduce el token.

### 3. Cargar la extensión en Pi

Registra el paquete en Pi apuntando a este repositorio:

```bash
pi install /ruta/a/pi-session-sync
```

Asegúrate de que Pi tenga disponible el mismo `PI_SYNC_TOKEN` (y `PI_SYNC_URL` si el daemon corre en otro host).

---

## Variables de entorno principales

| Variable | Descripción | Valor por defecto |
| :--- | :--- | :--- |
| `PI_SYNC_TOKEN` | **Obligatoria.** Token Bearer para autenticar la extensión y la PWA. | — |
| `PI_SYNC_HOST` | Interfaz donde escucha el daemon. | `127.0.0.1` |
| `PI_SYNC_PORT` | Puerto HTTP del daemon. | `42771` |
| `PI_SYNC_URL` | URL base del hub para extensiones que publican desde otra máquina. | `http://<host>:<port>` |
| `PI_SYNC_HOST_LABEL` | Nombre legible del host mostrado en sesiones multi-máquina. | `os.hostname()` |
| `PI_SYNC_FS_ROOT` | Carpeta raíz permitida al explorar directorios para workspaces. | `$HOME` |
| `PI_SYNC_CF_ACCESS_TEAM` | Dominio de equipo de Cloudflare Access (ej. `team.cloudflareaccess.com`). | Desactivado |
| `PI_SYNC_CF_ACCESS_AUD` | Audience tag (`AUD`) de la app de Cloudflare Access (requiere `TEAM`). | Desactivado |
| `ENGRAM_DB` | Ruta explícita a `engram.db` para la vista **Memoria Engram**. | `~/.engram/engram.db` |

---

## Servicios en la VPS (meditación + persona Ressy)

Además del daemon, la VPS corre dos servicios versionados en [`service/`](service/) e instalables con un solo script idempotente:

```bash
~/pi-session-sync-src/scripts/install-vps-services.sh   # o /opt/pi-session-sync-src/...
```

- **Meditación de Engram** (`service/meditation/` + `service/systemd/`): timers `systemd --user` que disparan sesiones Pi únicas — diaria (03:30, liviana: duplicados/contradicciones recientes) y semanal (domingos 04:30, profunda: minería de transcripts + auditoría). Fusionan/superseden topics con el protocolo de memoria, nunca borran, y nunca editan `AGENTS.md` ni skills (las propuestas quedan en el reporte). Resúmenes en Engram (visible en **Memoria**) y en `~/meditation/reports/`.
- **Persona Ressy** (`service/ressy/`): overlay híbrido sobre la persona upstream de gentle-pi (verbatim + capa propia delimitada: español neutro, modo vigilante 24/7, gate de convicción). El script `sync-ressy-persona` recopia la base vigente tras cada update y reaplica la capa; `--check` verifica sin tocar nada.
- **Linger de usuario** activado por el instalador para que los timers de usuario sobrevivan a logout y reboot.

---

## Estructura del proyecto

- `service/` — Servicios de la VPS versionados: prompts y runner de meditación (`meditation/`), unidades systemd de usuario (`systemd/`) y persona Ressy (`ressy/`); los instala `scripts/install-vps-services.sh`.
- `src/extension/` — Extensión de Pi (publicación de estado, canal de control, `/inbox` y herramientas entre pares).
- `src/sync/` — Servidor HTTP del daemon, registro de sesiones, workspaces, Web Push, Cloudflare Access, cuotas y lector de Engram.
- `src/shared/` — Tipos del protocolo, configuración compartida y lectura de transcripts JSONL.
- `src/helper/` y `src/cli/` — Composición y arranque CLI del daemon (`pi-session-sync-helper`).
- `client/` — Cliente PWA en React + Vite + Tailwind CSS.
- `tests/` — Suite de pruebas (`node:test`) unitarias, de integración y sondas de navegador.

---

## Desarrollo y pruebas

```bash
npm run lint                  # ESLint sobre src/ y client/src/
npm run build                 # Compilación y chequeo de tipos de la raíz
(cd client && npm run build)  # Chequeo de tipos y build de la PWA
npm test                      # Suite completa de pruebas
```
