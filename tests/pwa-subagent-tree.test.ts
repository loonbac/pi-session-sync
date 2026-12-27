import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { orderSessionsWithSubagents } from "../client/src/lib/subagent-tree.ts";

const clientDir = join(dirname(fileURLToPath(import.meta.url)), "..", "client", "src");
const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

function source(name: string): string {
  const path = join(clientDir, name);
  assert.ok(existsSync(path), `${name} existe en la app React`);
  return readFileSync(path, "utf8");
}

type Row = { sessionId: string; name?: string; cwd?: string; isSubagent?: boolean; parentSessionId?: string };

test("orderSessionsWithSubagents places children directly under their parent", () => {
  const sessions: Row[] = [
    { sessionId: "p1", name: "principal" },
    { sessionId: "c1", isSubagent: true, parentSessionId: "p1" },
    { sessionId: "s1" },
    { sessionId: "c2", isSubagent: true, parentSessionId: "p1" }
  ];
  const ordered = orderSessionsWithSubagents(sessions);
  assert.deepEqual(
    ordered.map((entry) => entry.session.sessionId),
    ["p1", "c1", "c2", "s1"],
    "los subagentes quedan pegados a su padre, en el orden de entrada"
  );
  assert.deepEqual(
    ordered.map((entry) => entry.role),
    ["parent", "child", "child", "standalone"]
  );
  assert.equal(ordered[0].isLastChild, false, "el padre no es un hijo");
  assert.equal(ordered[0].parentId, undefined, "el padre no lleva parentId");
  assert.equal(ordered[1].isLastChild, false, "el primer hijo no es el último");
  assert.equal(ordered[1].parentId, "p1");
  assert.equal(ordered[2].isLastChild, true, "el último hijo de cada padre lleva isLastChild");
  assert.equal(ordered[2].parentId, "p1");
  assert.equal(ordered[3].isLastChild, false, "una fila suelta no es un último hijo");
});

test("orderSessionsWithSubagents keeps standalone sessions in place and marks the parent role only with live children", () => {
  const sessions: Row[] = [
    { sessionId: "a" },
    { sessionId: "b" },
    { sessionId: "c" }
  ];
  const ordered = orderSessionsWithSubagents(sessions);
  assert.deepEqual(
    ordered.map((entry) => entry.session.sessionId),
    ["a", "b", "c"]
  );
  assert.ok(ordered.every((entry) => entry.role === "standalone"), "sin subagentes todo es standalone");
  assert.ok(ordered.every((entry) => entry.isLastChild === false));
  assert.ok(ordered.every((entry) => entry.parentId === undefined));
});

test("orderSessionsWithSubagents treats an orphan subagent as standalone", () => {
  const ordered = orderSessionsWithSubagents<Row>([
    { sessionId: "s1" },
    { sessionId: "orphan", isSubagent: true, parentSessionId: "no-esta-viva" }
  ]);
  assert.deepEqual(
    ordered.map((entry) => [entry.session.sessionId, entry.role]),
    [["s1", "standalone"], ["orphan", "standalone"]],
    "un subagente cuyo padre no vive en la lista no se cuelga de nadie"
  );
  assert.equal(ordered[1].parentId, undefined);

  // Un padre que a su vez es subagente no es un padre válido: los hijos
  // solo cuelgan de sesiones vivas que no son subagentes.
  const nested = orderSessionsWithSubagents<Row>([
    { sessionId: "mid", isSubagent: true, parentSessionId: "root" },
    { sessionId: "leaf", isSubagent: true, parentSessionId: "mid" }
  ]);
  assert.ok(
    nested.every((entry) => entry.role === "standalone"),
    "sin una sesión principal viva, los subagentes anidados quedan sueltos"
  );
});

test("orderSessionsWithSubagents keeps children under their parent across mixed workspaces", () => {
  const sessions: Row[] = [
    { sessionId: "w1-a", cwd: "/repo-a" },
    { sessionId: "w1-child", cwd: "/repo-a", isSubagent: true, parentSessionId: "w1-a" },
    { sessionId: "w2-b", cwd: "/repo-b" },
    { sessionId: "w2-child-1", cwd: "/repo-b", isSubagent: true, parentSessionId: "w2-b" },
    { sessionId: "w2-child-2", cwd: "/repo-b", isSubagent: true, parentSessionId: "w2-b" },
    { sessionId: "w2-c", cwd: "/repo-b" }
  ];
  const ordered = orderSessionsWithSubagents(sessions);
  assert.deepEqual(
    ordered.map((entry) => entry.session.sessionId),
    ["w1-a", "w1-child", "w2-b", "w2-child-1", "w2-child-2", "w2-c"],
    "cada subagente sigue a su propio padre sin mezclar workspaces"
  );
  assert.deepEqual(
    ordered.map((entry) => entry.role),
    ["parent", "child", "parent", "child", "child", "standalone"]
  );
  assert.equal(ordered[4].isLastChild, true);
});

test("orderSessionsWithSubagents requires isSubagent to be exactly true", () => {
  const ordered = orderSessionsWithSubagents<Row>([
    { sessionId: "p1" },
    { sessionId: "not-child", isSubagent: false, parentSessionId: "p1" }
  ]);
  assert.deepEqual(
    ordered.map((entry) => entry.role),
    ["standalone", "standalone"],
    "solo isSubagent === true cuelga del padre"
  );
});

test("orderSessionsWithSubagents returns an empty list for no sessions", () => {
  assert.deepEqual(orderSessionsWithSubagents<Row>([]), []);
});

test("TaskRows renders the git-graph gutter only for tree rows", () => {
  const rows = source("components/primitives/TaskRows.tsx");
  assert.match(rows, /from "\.\.\/\.\.\/lib\/subagent-tree"/, "importa el árbol puro desde lib/");
  assert.match(rows, /tree\?: SubagentTreeNode/, "TaskRow lleva el árbol opcional");
  assert.match(rows, /roam-git-gutter/, "el gutter SVG existe");
  assert.match(rows, /viewBox="0 0 28 36"/, "el gutter usa el viewBox acordado");
  assert.match(rows, /preserveAspectRatio="none"/, "las líneas se estiran a la altura real de la fila");
  assert.match(rows, /M 10 4 C 10 18, 22 10, 22 18/, "la curva de rama es la Bézier cúbica acordada");
  assert.match(rows, /cx="22" cy="18" r="4\.2"/, "el nodo commit va en (22, 18) con r 4.2");
  assert.match(rows, /roam-git-trunk/, "el tramo de tronco del padre existe");
  assert.match(rows, /switch \(tree\.kind\)/, "el lead se decide con un switch exhaustivo");
  assert.match(rows, /case "standalone":/, "cubre standalone");
  assert.match(rows, /case "parent":/, "cubre parent");
  assert.match(rows, /case "child":/, "cubre child");
  assert.ok(!rows.includes("default:"), "sin default: el compilador exige cubrir cada variante");
});

test("main.tsx wires the tree ordering and the subagent flag into both chat call sites", () => {
  const main = source("main.tsx");
  assert.match(main, /orderSessionsWithSubagents/, "ordena las filas con el árbol puro");
  assert.match(
    main,
    /isSubagent\?: boolean;\s*\n\s*parentSessionId\?: string;/,
    "la sesión local carga isSubagent y parentSessionId"
  );
  assert.equal(
    (main.match(/isSubagent=\{Boolean\(selected\.isSubagent\)\}/g) ?? []).length,
    2,
    "pasa isSubagent a ChatView en móvil y en escritorio"
  );
});

test("chat.tsx hides the prompt bar for subagents and labels the view", () => {
  const chat = source("chat.tsx");
  assert.match(chat, /isSubagent = false,/, "el prop existe con valor por defecto falso");
  assert.match(chat, /isSubagent\?: boolean;/, "y su tipo opcional");
  const guard = chat.indexOf("{!isSubagent && (");
  const composer = chat.indexOf("ref={composerAnchorRef} data-composer");
  assert.ok(guard !== -1, "el composer queda detrás de un guard de isSubagent");
  assert.ok(composer > guard, "el guard precede al composer");
  assert.match(chat, /Subagente/, "la cabecera muestra la etiqueta Subagente");
});

test("roam.css connects the git-graph between consecutive rows", () => {
  const css = source("roam.css");
  for (const selector of [".roam-session-parent", ".roam-session-child", ".roam-git-gutter", ".roam-git-trunk"]) {
    assert.ok(css.includes(selector), `define ${selector}`);
  }
});

test("the service worker version is bumped to pi-chat-v28 and subagent view omits resume/empty-chat copy", () => {
  const deploy = readFileSync(join(repoRoot, "client", "scripts", "deploy.mjs"), "utf8");
  assert.match(deploy, /const WORKER_VERSION = "pi-chat-v28"/, "el worker sube a v28 para jubilar el caché viejo");
  const pin = readFileSync(join(repoRoot, "tests", "pwa-react-deploy.test.ts"), "utf8");
  assert.match(pin, /pi-chat-v28/, "el pin del test de deploy sigue la versión nueva");
  const chat = source("chat.tsx");
  assert.match(chat, /!isSubagent && !isStarting && workspaceId && onResumeSession/, "subagente no muestra retomar sesión anterior");
  assert.match(chat, /Subagente en curso/, "subagente muestra estado propio mientras espera entradas");
  assert.match(chat, /thinkingLevel/, "subagente expone nivel de esfuerzo");
});
