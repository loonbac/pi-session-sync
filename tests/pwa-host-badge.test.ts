import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { resolveHostBadge } from "../client/src/components/primitives/TaskRows.tsx";

const clientDir = join(dirname(fileURLToPath(import.meta.url)), "..", "client", "src");

function source(name: string): string {
  const path = join(clientDir, name);
  assert.ok(existsSync(path), `${name} existe en la app React`);
  return readFileSync(path, "utf8");
}

// ---------------------------------------------------------------------------
// Pure host-badge rule
// ---------------------------------------------------------------------------

test("a session on a different host than the daemon shows its host badge", () => {
  assert.equal(
    resolveHostBadge("nixos-pc", "vps-hostbrr", ["nixos-pc"]),
    "nixos-pc",
    "host remoto respecto al daemonHost conocido"
  );
});

test("a local-only host stays quiet when it matches daemonHost and no other host is live", () => {
  assert.equal(
    resolveHostBadge("vps-hostbrr", "vps-hostbrr", ["vps-hostbrr"]),
    undefined,
    "un solo host igual al daemon no ensucia la UI"
  );
});

test("a session without daemonHost knowledge shows its badge only when multiple distinct hosts are live", () => {
  assert.equal(
    resolveHostBadge("nixos-pc", undefined, ["nixos-pc"]),
    undefined,
    "un único host vivo no basta para mostrar insignia"
  );
  assert.equal(
    resolveHostBadge("nixos-pc", undefined, ["nixos-pc", "vps-hostbrr"]),
    "nixos-pc",
    "dos hosts distintos entre sesiones vivas activan la insignia"
  );
});

test("multiple live hosts activate the badge even when the session host matches daemonHost", () => {
  assert.equal(
    resolveHostBadge("vps-hostbrr", "vps-hostbrr", ["vps-hostbrr", "nixos-pc"]),
    "vps-hostbrr",
    "hay más de un host vivo"
  );
});

test("empty or whitespace host never renders and valid hosts are trimmed", () => {
  assert.equal(resolveHostBadge(undefined, "vps-hostbrr", ["nixos-pc"]), undefined);
  assert.equal(resolveHostBadge("", "vps-hostbrr", ["nixos-pc"]), undefined);
  assert.equal(resolveHostBadge("   ", "vps-hostbrr", ["nixos-pc"]), undefined);
  assert.equal(resolveHostBadge("  nixos-pc  ", "vps-hostbrr", ["nixos-pc"]), "nixos-pc");
});

test("empty host entries do not count as distinct live hosts", () => {
  assert.equal(
    resolveHostBadge("nixos-pc", undefined, ["nixos-pc", "", "   ", undefined]),
    undefined,
    "solo hay un host no vacío"
  );
});

// ---------------------------------------------------------------------------
// Structural markers: aggregate capture, rendering, and styles
// ---------------------------------------------------------------------------

test("main.tsx mirrors host on SessionSnapshot and captures daemonHost from aggregate payloads", () => {
  const main = source("main.tsx");
  assert.match(main, /interface SessionSnapshot \{[\s\S]*?host\?: string;[\s\S]*?\}/, "SessionSnapshot declara host opcional");
  assert.match(main, /interface Aggregate \{[\s\S]*?daemonHost\?: string;[\s\S]*?\}/, "Aggregate declara daemonHost opcional");
  assert.match(main, /const applySessions = useCallback\(\(aggregate: Aggregate\) => \{[\s\S]*?setDaemonHost\(/, "applySessions captura daemonHost del agregado");
  assert.match(main, /applySessions\(payload as Aggregate\)/, "el evento SSE de sesiones pasa por applySessions");
  assert.match(main, /import TaskRows, \{[\s\S]*?resolveHostBadge[\s\S]*?\} from "\.\/components\/primitives\/TaskRows"/, "importa la regla pura de host");
  assert.match(main, /resolveHostBadge\(/, "usa la regla pura para decidir la insignia");
  assert.match(main, /hostBadge=\{selectedHostBadge\}/, "pasa la insignia calculada a ChatView");
  assert.equal((main.match(/hostBadge=\{selectedHostBadge\}/g) ?? []).length, 2, "la pasa en móvil y escritorio");
});

test("main.tsx renders the host badge in the desktop header next to the subagent badge", () => {
  const main = source("main.tsx");
  assert.match(
    main,
    /\{selected\.isSubagent && <span className="roam-subagent-badge">Subagente<\/span>\}[\s\S]{0,200}\{selectedHostBadge && <span className="roam-host-badge">\{selectedHostBadge\}<\/span>\}/,
    "la cabecera de escritorio muestra .roam-host-badge junto a .roam-subagent-badge"
  );
});

test("chat.tsx accepts hostBadge and renders it in the mobile header next to the subagent badge", () => {
  const chat = source("chat.tsx");
  assert.match(chat, /hostBadge\?: string;/, "ChatView declara hostBadge opcional");
  assert.match(
    chat,
    /\{isSubagent && <span className="roam-subagent-badge">Subagente<\/span>\}[\s\S]{0,200}\{hostBadge && <span className="roam-host-badge">\{hostBadge\}<\/span>\}/,
    "la cabecera móvil muestra .roam-host-badge junto a .roam-subagent-badge"
  );
});

test("TaskRows rows keep the title full-width: no host badge, no elapsed counter, hold-to-close instead of X", () => {
  const rows = source("components/primitives/TaskRows.tsx");
  assert.match(rows, /host\?: string;/, "TaskRow declara host opcional (lo usa el header del chat, no la fila)");
  assert.doesNotMatch(rows, /row\.host &&/, "la fila ya no pinta el badge de host: el título ocupa todo el ancho");
  assert.doesNotMatch(rows, /row\.amount/, "la fila ya no pinta el contador de tiempo transcurrido");
  assert.doesNotMatch(rows, /Cerrar sesión/, "sin botón X de cerrar en la fila");
  assert.match(rows, /startHoldClose/, "la fila cerrable se cierra manteniendo presionado");
  assert.match(rows, /Mantén presionado para cerrar/, "el cierre por presión sostenida se anuncia en el title");
});

test("roam.css styles .roam-host-badge with theme tokens matching .roam-subagent-badge proportions", () => {
  const css = source("roam.css");
  const rule = css.match(/\.roam-host-badge\s*\{[^}]*\}/);
  assert.ok(rule, "existe la regla .roam-host-badge");
  assert.match(rule[0], /border-radius:\s*999px/, "forma de píldora como la insignia de subagente");
  assert.match(rule[0], /border:\s*1px solid var\(--line\)/, "borde con token de tema");
  assert.match(rule[0], /background:\s*var\(--surface\)/, "fondo con token de tema");
  assert.match(rule[0], /color:\s*var\(--ink-2\)/, "tinta con token de tema");
  assert.match(rule[0], /font-size:\s*11px/, "proporción de texto como .roam-subagent-badge");
  assert.match(rule[0], /line-height:\s*1\.5/, "misma altura de línea que .roam-subagent-badge");
  assert.match(rule[0], /white-space:\s*nowrap/, "no parte el nombre del host");
  assert.doesNotMatch(rule[0], /#[0-9a-f]{3,8}\b/i, "sin colores fijos: los tokens cubren claro y oscuro");
});
