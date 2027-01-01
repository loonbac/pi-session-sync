import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  filterGitBranches,
  formatGitOperation,
  formatGitRelativeTime,
  normalizeWorkspaceGitSnapshot,
  splitGitPath,
  totalWorkingTreeChanges
} from "../client/src/lib/workspace-git.ts";
import { buildGitGraphLayout, classifyGitRef } from "../client/src/lib/git-graph.ts";

function clientSource(rel: string): string {
  return readFileSync(resolve(process.cwd(), "client/src", rel), "utf8");
}

test("normalizeWorkspaceGitSnapshot fills defaults safely for partial payloads", () => {
  const snapshot = normalizeWorkspaceGitSnapshot(
    {
      head: { branch: "main", oid: "abc1234", ahead: 2, behind: 1, operation: "rebase" },
      workingTree: {
        staged: [{ path: "src/a.ts", status: "A" }],
        unstaged: [{ path: "src/b.ts", status: "M" }],
        untracked: [{ path: "tmp.txt", status: "?" }],
        conflicted: []
      },
      branches: [{ name: "main", current: true, oid: "abc1234", subject: "init" }]
    },
    { id: "ws-1", name: "demo", path: "/tmp/demo" }
  );

  assert.equal(snapshot.workspaceId, "ws-1");
  assert.equal(snapshot.workspaceName, "demo");
  assert.equal(snapshot.head.branch, "main");
  assert.equal(snapshot.head.operation, "rebase");
  assert.equal(snapshot.workingTree.clean, false);
  assert.equal(totalWorkingTreeChanges(snapshot.workingTree), 3);
  assert.equal(snapshot.branches.length, 1);
  assert.deepEqual(snapshot.remoteBranches, []);
});

test("splitGitPath separates directory prefix and filename", () => {
  assert.deepEqual(splitGitPath("README.md"), { dir: "", file: "README.md" });
  assert.deepEqual(splitGitPath("client/src/components/WorkspaceGitDrawer.tsx"), {
    dir: "client/src/components/",
    file: "WorkspaceGitDrawer.tsx"
  });
});

test("formatGitOperation and formatGitRelativeTime return Spanish human labels", () => {
  assert.equal(formatGitOperation("clean"), null);
  assert.equal(formatGitOperation("rebase"), "Rebase en curso");
  assert.equal(formatGitOperation("merge"), "Merge en curso");

  const now = 1_700_000_000_000;
  assert.equal(formatGitRelativeTime(now - 10_000, now), "ahora");
  assert.equal(formatGitRelativeTime(now - 5 * 60_000, now), "hace 5 min");
  assert.equal(formatGitRelativeTime(now - 3 * 3600_000, now), "hace 3 h");
  assert.equal(formatGitRelativeTime(now - 2 * 86_400_000, now), "hace 2 d");
});

test("filterGitBranches matches by branch name or last commit subject", () => {
  const list = [
    { name: "main", subject: "Release 1.0" },
    { name: "feat/git-drawer", subject: "Add slide-over panel" },
    { name: "fix/mobile-scroll", subject: "Lock viewport height" }
  ];
  assert.equal(filterGitBranches(list, "").length, 3);
  assert.deepEqual(
    filterGitBranches(list, "drawer").map((b) => b.name),
    ["feat/git-drawer"]
  );
  assert.deepEqual(
    filterGitBranches(list, "viewport").map((b) => b.name),
    ["fix/mobile-scroll"]
  );
});

test("buildGitGraphLayout assigns lanes and Bezier edges across forks and merges", () => {
  const layout = buildGitGraphLayout(
    [
      { oid: "m1", parents: ["c2", "f1"], subject: "Merge feat", author: "dev", committedAt: 4000, refs: ["HEAD -> main"] },
      { oid: "f1", parents: ["c1"], subject: "Feat work", author: "dev", committedAt: 3000, refs: ["feat/x"] },
      { oid: "c2", parents: ["c1"], subject: "Main work", author: "dev", committedAt: 2000, refs: [] },
      { oid: "c1", parents: [], subject: "Initial", author: "dev", committedAt: 1000, refs: ["tag: v0.1"] }
    ],
    "m1"
  );

  assert.equal(layout.rows.length, 4);
  assert.ok(layout.maxLanes >= 2, "merge + fork opens at least 2 parallel lanes");
  assert.equal(layout.rows[0]?.isHead, true);
  assert.equal(layout.rows[0]?.isMerge, true);
  assert.equal(layout.rows[0]?.outgoing.length, 2, "merge commit emits two outgoing edges");
  assert.notEqual(layout.rows[1]?.lane, layout.rows[2]?.lane, "divergent branches occupy distinct lanes");
  assert.equal(layout.rows[3]?.outgoing.length, 0, "root commit terminates its rail");
});

test("classifyGitRef distinguishes HEAD, local, remote and tag decorations", () => {
  assert.deepEqual(classifyGitRef("HEAD -> main"), { raw: "HEAD -> main", label: "main", kind: "head" });
  assert.deepEqual(classifyGitRef("tag: v1.0.0"), { raw: "tag: v1.0.0", label: "v1.0.0", kind: "tag" });
  assert.deepEqual(classifyGitRef("origin/main"), { raw: "origin/main", label: "origin/main", kind: "remote" });
  assert.deepEqual(classifyGitRef("feat/graph"), { raw: "feat/graph", label: "feat/graph", kind: "local" });
});

test("Git button lives in the right main header (not inside WorkspacesSection) and mounts WorkspaceGitDrawer", () => {
  const section = clientSource("components/WorkspacesSection.tsx");
  const main = clientSource("main.tsx");
  const chat = clientSource("chat.tsx");
  const drawer = clientSource("components/WorkspaceGitDrawer.tsx");
  const graphView = clientSource("components/GitGraphView.tsx");
  const motion = clientSource("motion.css");

  assert.doesNotMatch(section, /onOpenGit/, "WorkspacesSection no lleva el botón de git");
  assert.match(main, /WorkspaceGitDrawer\s*=\s*lazy\(\(\)\s*=>\s*import\("\.\/components\/WorkspaceGitDrawer"\)\)/, "main importa WorkspaceGitDrawer de forma diferida");
  assert.match(main, /roam-main-topbar[\s\S]*?selected && selectedWorkspace[\s\S]*?setGitWorkspace\(selectedWorkspace\)/, "el botón de ramas vive a la derecha del header principal");
  assert.match(main, /onOpenGit=\{selectedWorkspace \? \(\) => setGitWorkspace\(selectedWorkspace\) : undefined\}/, "main conecta el botón de ramas al header móvil de ChatView");
  assert.match(chat, /onOpenGit\?:\s*\(\)\s*=>\s*void/, "ChatView acepta onOpenGit para el header móvil");
  assert.match(main, /<WorkspaceGitDrawer/, "main monta WorkspaceGitDrawer");

  assert.match(drawer, /role="dialog"/, "WorkspaceGitDrawer declara role=dialog");
  assert.match(drawer, /aria-modal="true"/, "WorkspaceGitDrawer es modal accesible");
  assert.match(drawer, /createPortal\(drawer,\s*document\.body\)/, "WorkspaceGitDrawer se monta en portal sobre body");
  assert.match(drawer, /anim-drawer-in/, "WorkspaceGitDrawer usa animación deslizante desde la derecha");
  assert.match(drawer, /<GitGraphView/, "WorkspaceGitDrawer renderiza GitGraphView");
  assert.match(drawer, /Mirrored GitGraphView card with 2-lane DAG rail/, "el skeleton de carga espeja el grafo DAG real");
  assert.match(graphView, /buildGitGraphLayout/, "GitGraphView usa el motor puro buildGitGraphLayout");
  assert.match(motion, /@keyframes drawer-slide-in/, "motion.css define drawer-slide-in");
});
