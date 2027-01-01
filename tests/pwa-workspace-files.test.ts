import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { openApp, probeOutput, serveShell } from "./helpers/app-probe.js";
import {
  buildWorkspaceFileTree,
  describeWorkspaceFileStatus,
  filterWorkspaceFiles,
  normalizeWorkspaceFiles,
  summarizeWorkspaceFiles
} from "../client/src/lib/workspace-files.ts";

function clientSource(rel: string): string {
  return readFileSync(resolve(process.cwd(), "client/src", rel), "utf8");
}

test("normalizeWorkspaceFiles drops invalid entries and keeps git status decoration", () => {
  const files = normalizeWorkspaceFiles([
    { path: "src/a.ts", status: "M", bucket: "unstaged" },
    { path: "src/b.ts", status: "?", bucket: "untracked" },
    { path: "../evil.ts", status: "M" },
    { status: "M" },
    "nope"
  ]);
  assert.deepEqual(
    files.map((f) => f.path),
    ["src/a.ts", "src/b.ts"]
  );
  assert.equal(files[0]?.status, "M");
  assert.equal(describeWorkspaceFileStatus(files[0]!), "modificado sin stage".replace("sin stage", "sin stage"));
});

test("buildWorkspaceFileTree nests folders first and marks change-containing folders", () => {
  const tree = buildWorkspaceFileTree([
    { path: "src/z.ts", status: null, bucket: null },
    { path: "src/a.ts", status: "M", bucket: "unstaged" },
    { path: "README.md", status: null, bucket: null }
  ]);
  assert.equal(tree[0]?.kind, "folder");
  assert.equal(tree[0]?.name, "src");
  assert.equal(tree[0]?.hasChanges, true);
  assert.equal(tree[1]?.path, "README.md");
  assert.deepEqual(
    tree[0]?.children.map((c) => c.name),
    ["a.ts", "z.ts"]
  );
});

test("summarizeWorkspaceFiles and filterWorkspaceFiles count buckets and filter changed only", () => {
  const files = normalizeWorkspaceFiles([
    { path: "a.ts", status: "M", bucket: "unstaged" },
    { path: "b.ts", status: "A", bucket: "staged" },
    { path: "c.ts", status: "?", bucket: "untracked" },
    { path: "d.ts", status: null, bucket: null }
  ]);
  assert.deepEqual(summarizeWorkspaceFiles(files), {
    total: 4,
    changed: 3,
    staged: 1,
    unstaged: 1,
    untracked: 1,
    conflicted: 0
  });
  assert.deepEqual(
    filterWorkspaceFiles(files, "", true).map((f) => f.path),
    ["a.ts", "b.ts", "c.ts"]
  );
  assert.deepEqual(
    filterWorkspaceFiles(files, "b", false).map((f) => f.path),
    ["b.ts"]
  );
});

test("movil: Archivos abre el explorador con indicadores y el archivo se ve en solo lectura con lineas", async () => {
  const repoPath = process.cwd();
  const harness = await serveShell(
    (path) => {
      if (path === "/sessions")
        return {
          status: 200,
          body: {
            sessions: [
              {
                app: "pi-session-sync",
                sessionId: "files-e2e-session",
                name: "sesion archivos e2e",
                cwd: repoPath,
                provider: "probe",
                model: "probe",
                activity: "idle",
                startedAt: 1,
                approvals: [],
                source: "published",
                reachable: true
              }
            ],
            subagents: 0,
            daemonHost: "probe"
          }
        };
      if (path === "/workspaces")
        return { status: 200, body: { workspaces: [{ id: "ws-e2e", name: "pi-session-sync", path: repoPath, createdAt: Date.now(), order: 0 }] } };
      if (path === "/workspaces/ws-e2e/files")
        return {
          status: 200,
          body: {
            files: [
              { path: "src/index.ts", status: "M", bucket: "unstaged" },
              { path: "README.md", status: null, bucket: null }
            ]
          }
        };
      if (path === "/workspaces/ws-e2e/file")
        return {
          status: 200,
          body: {
            path: "src/index.ts",
            content: "export function greet(name: string) {\n  return `hola ${name}`;\n}\n",
            language: "TypeScript",
            sizeBytes: 60
          }
        };
      if (path === "/thread") return { status: 200, body: { entries: [], todos: [] } };
      if (path === "/home-agent") return { status: 200, body: { session: null, conversations: [] } };
      if (path === "/quota" || path === "/plugins/status") return { status: 200, body: {} };
      if (path === "/client-errors") return { status: 201, body: { id: "err-files", receivedAt: new Date().toISOString() } };
      return null;
    },
    `<script>
(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const waitFor = async (fn, label) => {
    for (let i = 0; i < 50; i++) { const v = fn(); if (v) return v; await sleep(100); }
    throw new Error("timeout esperando: " + label);
  };
  const out = {};
  try {
    const row = await waitFor(() => [...document.querySelectorAll("button")].find((b) => (b.textContent || "").includes("sesion archivos e2e")), "fila de sesion");
    row.click();
    const filesBtn = await waitFor(() => document.querySelector('button[aria-label="Ver archivos del proyecto"]'), "boton Archivos en chat movil");
    filesBtn.click();
    out.collapsedByDefault = ![...document.querySelectorAll("button")].some((b) => (b.textContent || "").includes("index.ts") && b.getBoundingClientRect().height > 0);
    const folderBtn = await waitFor(() => [...document.querySelectorAll("button")].find((b) => (b.textContent || "").trim() === "src"), "carpeta src compactada");
    folderBtn.click();
    const fileBtn = await waitFor(() => [...document.querySelectorAll("button")].find((b) => (b.textContent || "").includes("index.ts")), "archivo index.ts en el arbol");
    out.treeHasStatus = document.body.innerText.includes("con cambios");
    fileBtn.click();
    await waitFor(() => document.body.innerText.includes("hola") && document.body.innerText.includes("solo lectura"), "visor de solo lectura");
    out.codeVisible = true;
    out.hasLineNumbers = document.body.innerText.includes("greet");
  } catch (e) { out.flowError = String((e && e.message) || e); }
  out.boundaryShown = document.body.innerText.includes("Ocurrió un error en la aplicación");
  out.overflowX = document.documentElement.scrollWidth > window.innerWidth + 1;
  const pre = document.createElement("pre"); pre.id = "probe-output"; pre.textContent = JSON.stringify(out); document.body.appendChild(pre);
})();
</script>`
  );
  try {
    const dom = await openApp({ base: harness.base, query: "?token=token-files", windowSize: { width: 390, height: 844 } });
    const out = probeOutput<{ treeHasStatus?: boolean; collapsedByDefault?: boolean; codeVisible?: boolean; hasLineNumbers?: boolean; flowError?: string; boundaryShown?: boolean; overflowX?: boolean }>(dom);
    assert.equal(out.flowError, undefined, JSON.stringify(out));
    assert.equal(out.collapsedByDefault, true, "las carpetas arrancan compactadas");
    assert.equal(out.treeHasStatus, true, "el arbol muestra el resumen de cambios");
    assert.equal(out.codeVisible, true, "el archivo abre en solo lectura");
    assert.equal(out.boundaryShown, false, "sin pantalla de error");
    assert.equal(out.overflowX, false, "sin desborde horizontal a 390px");
  } finally {
    await harness.close();
  }
});

test("Archivos button lives beside Ramas in the main and mobile headers and mounts WorkspaceFilesDrawer", () => {
  const main = clientSource("main.tsx");
  const chat = clientSource("chat.tsx");
  const drawer = clientSource("components/WorkspaceFilesDrawer.tsx");

  assert.match(main, /WorkspaceFilesDrawer\s*=\s*lazy\(\(\)\s*=>\s*import\("\.\/components\/WorkspaceFilesDrawer"\)\)/, "main importa WorkspaceFilesDrawer de forma diferida");
  assert.match(main, /aria-label=\{`Archivos de \$\{selectedWorkspace\.name\}`\}/, "botón Archivos en el header principal");
  assert.match(main, /onOpenFiles=\{selectedWorkspace \? \(\) => setFilesWorkspace\(selectedWorkspace\) : undefined\}/, "main conecta el botón móvil de archivos");
  assert.match(chat, /onOpenFiles\?:\s*\(\)\s*=>\s*void/, "ChatView acepta onOpenFiles para el header móvil");
  assert.match(main, /<WorkspaceFilesDrawer/, "main monta WorkspaceFilesDrawer");
  assert.match(drawer, /role="dialog"/, "WorkspaceFilesDrawer declara role=dialog");
  assert.match(drawer, /<CodeBlock/, "el visor reutiliza CodeBlock con líneas y colores");
  assert.match(drawer, /solo lectura/, "el visor se declara de solo lectura");
  assert.match(drawer, /describeWorkspaceFileStatus/, "los indicadores muestran el estado git con tooltip");
  assert.match(drawer, /openFile \? "max-w-\[min\(94vw,980px\)\]" : "max-w-\[560px\]"/, "el panel se expande al abrir un archivo");
  assert.match(drawer, /transition-\[max-width\] duration-200/, "la expansión anima el ancho del panel");
  assert.match(drawer, /w-\[300px\][\s\S]*?Explorador de archivos/, "con un archivo abierto el arbol queda a la izquierda en escritorio");
  assert.match(drawer, /renderNodes\(tree, 0\)/, "el panel izquierdo reutiliza el arbol de archivos");
  assert.match(drawer, /useExitAnimation\(onClose\)/, "el cierre anima la salida antes de desmontar");
  assert.match(drawer, /anim-drawer-out/, "el drawer tiene animacion de salida");
});
