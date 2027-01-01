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

test("WorkspacesSection exposes a right-side git button inside workspace-actions and main mounts WorkspaceGitDrawer", () => {
  const section = clientSource("components/WorkspacesSection.tsx");
  const main = clientSource("main.tsx");
  const drawer = clientSource("components/WorkspaceGitDrawer.tsx");
  const motion = clientSource("motion.css");

  assert.match(section, /onOpenGit\?:\s*\(workspace:\s*Workspace\)\s*=>\s*void/, "WorkspacesSection acepta onOpenGit");
  assert.match(section, /aria-label=\{`Estado de git en \$\{workspace\.name\}`\}/, "botón accesible de git por workspace");
  assert.match(main, /WorkspaceGitDrawer\s*=\s*lazy\(\(\)\s*=>\s*import\("\.\/components\/WorkspaceGitDrawer"\)\)/, "main importa WorkspaceGitDrawer de forma diferida");
  assert.match(main, /onOpenGit=\{\(workspace\) => setGitWorkspace\(workspace\)\}/, "main conecta el botón git al drawer");
  assert.match(main, /<WorkspaceGitDrawer/, "main monta WorkspaceGitDrawer");

  assert.match(drawer, /role="dialog"/, "WorkspaceGitDrawer declara role=dialog");
  assert.match(drawer, /aria-modal="true"/, "WorkspaceGitDrawer es modal accesible");
  assert.match(drawer, /createPortal\(drawer,\s*document\.body\)/, "WorkspaceGitDrawer se monta en portal sobre body");
  assert.match(drawer, /anim-drawer-in/, "WorkspaceGitDrawer usa animación deslizante desde la derecha");
  assert.match(motion, /@keyframes drawer-slide-in/, "motion.css define drawer-slide-in");
});
