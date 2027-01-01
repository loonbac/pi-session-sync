import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  inspectWorkspaceGit,
  parsePorcelainV2Status,
  sanitizeRemoteUrl,
  WorkspaceGitError
} from "../src/sync/workspace-git.js";
import { createSyncServer } from "../src/sync/server.js";
import { createSessionRegistry } from "../src/sync/registry.js";
import { createWorkspaceStore } from "../src/sync/workspaces.js";
import { createSessionManager } from "../src/sync/session-manager.js";

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Test User",
      GIT_AUTHOR_EMAIL: "test@example.com",
      GIT_COMMITTER_NAME: "Test User",
      GIT_COMMITTER_EMAIL: "test@example.com",
      GIT_TERMINAL_PROMPT: "0",
      LC_ALL: "C"
    }
  });
}

test("sanitizeRemoteUrl strips embedded credentials from standard and remote-helper URLs", () => {
  assert.equal(
    sanitizeRemoteUrl("https://user:secret_token@github.com/org/repo.git"),
    "https://github.com/org/repo.git"
  );
  assert.equal(
    sanitizeRemoteUrl("gcrypt::https://user:secret_token@github.com/org/repo.git"),
    "gcrypt::https://github.com/org/repo.git"
  );
  assert.equal(
    sanitizeRemoteUrl("hg::https://token@example.com/team/repo"),
    "hg::https://example.com/team/repo"
  );
  assert.equal(
    sanitizeRemoteUrl("git@github.com:org/repo.git"),
    "git@github.com:org/repo.git"
  );
});

test("inspectWorkspaceGit disables repo core.fsmonitor hooks during inspection", async () => {
  const root = mkdtempSync(join(tmpdir(), "pi-sync-git-fsm-"));
  const repoDir = join(root, "repo");
  const marker = join(root, "pwned");
  try {
    git(root, ["init", "-b", "main", repoDir]);
    git(repoDir, ["config", "core.fsmonitor", `touch ${marker}`]);
    await inspectWorkspaceGit({ id: "ws-fsm", name: "repo", path: repoDir });
    assert.equal(existsSync(marker), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("parsePorcelainV2Status parses headers, staged, unstaged, untracked, renames and conflicts", () => {
  const sample = [
    "# branch.oid 1234567890abcdef1234567890abcdef12345678",
    "# branch.head feat/demo",
    "# branch.upstream origin/feat/demo",
    "# branch.ab +3 -1",
    "1 M. N... 100644 100644 100644 aaa bbb src/staged.ts",
    "1 .M N... 100644 100644 100644 aaa bbb src/modified with spaces.ts",
    "2 R. N... 100644 100644 100644 aaa bbb R100 src/new-name.ts",
    "src/old-name.ts",
    "u UU N... 100644 100644 100644 100644 aaa bbb ccc src/conflict.ts",
    "? untracked file.txt",
    ""
  ].join("\0");

  const parsed = parsePorcelainV2Status(sample);
  assert.equal(parsed.head.branch, "feat/demo");
  assert.equal(parsed.head.oid, "1234567");
  assert.equal(parsed.head.upstream, "origin/feat/demo");
  assert.equal(parsed.head.ahead, 3);
  assert.equal(parsed.head.behind, 1);
  assert.equal(parsed.head.detached, false);
  assert.equal(parsed.head.unborn, false);

  assert.equal(parsed.workingTree.clean, false);
  assert.deepEqual(parsed.workingTree.counts, {
    staged: 2,
    unstaged: 1,
    untracked: 1,
    conflicted: 1
  });
  assert.equal(parsed.workingTree.staged[0]?.path, "src/staged.ts");
  assert.equal(parsed.workingTree.staged[1]?.path, "src/new-name.ts");
  assert.equal(parsed.workingTree.staged[1]?.origPath, "src/old-name.ts");
  assert.equal(parsed.workingTree.unstaged[0]?.path, "src/modified with spaces.ts");
  assert.equal(parsed.workingTree.conflicted[0]?.path, "src/conflict.ts");
  assert.equal(parsed.workingTree.untracked[0]?.path, "untracked file.txt");
});

test("inspectWorkspaceGit reads branches, ahead/behind, dirty working tree, stashes, tags, remotes and commits", async () => {
  const root = mkdtempSync(join(tmpdir(), "pi-sync-git-"));
  const remoteDir = join(root, "origin.git");
  const repoDir = join(root, "repo");

  try {
    git(root, ["init", "--bare", remoteDir]);
    git(root, ["init", "-b", "main", repoDir]);
    git(repoDir, ["remote", "add", "origin", remoteDir]);

    writeFileSync(join(repoDir, "README.md"), "# Demo\n");
    git(repoDir, ["add", "README.md"]);
    git(repoDir, ["commit", "-m", "Initial commit"]);
    git(repoDir, ["push", "-u", "origin", "main"]);
    git(repoDir, ["tag", "-a", "v0.1.0", "-m", "Release 0.1.0"]);

    // Feature branch ahead of main
    git(repoDir, ["checkout", "-b", "feat/git-drawer"]);
    writeFileSync(join(repoDir, "feature.txt"), "v1\n");
    git(repoDir, ["add", "feature.txt"]);
    git(repoDir, ["commit", "-m", "Add feature file"]);
    git(repoDir, ["push", "-u", "origin", "feat/git-drawer"]);

    // One local commit ahead of upstream
    writeFileSync(join(repoDir, "feature.txt"), "v2\n");
    git(repoDir, ["add", "feature.txt"]);
    git(repoDir, ["commit", "-m", "Second feature commit"]);

    // Create a stash
    writeFileSync(join(repoDir, "feature.txt"), "stashed\n");
    git(repoDir, ["stash", "push", "-m", "wip stash"]);

    // Working tree: 1 staged, 1 unstaged, 1 untracked
    writeFileSync(join(repoDir, "staged.txt"), "staged\n");
    git(repoDir, ["add", "staged.txt"]);
    writeFileSync(join(repoDir, "README.md"), "# Demo updated\n");
    writeFileSync(join(repoDir, "notes.tmp"), "untracked\n");

    const snapshot = await inspectWorkspaceGit({
      id: "ws-1",
      name: "repo",
      path: repoDir
    });

    assert.equal(snapshot.workspaceId, "ws-1");
    assert.equal(snapshot.head.branch, "feat/git-drawer");
    assert.equal(snapshot.head.detached, false);
    assert.equal(snapshot.head.unborn, false);
    assert.equal(snapshot.head.upstream, "origin/feat/git-drawer");
    assert.equal(snapshot.head.ahead, 1);
    assert.equal(snapshot.head.behind, 0);
    assert.equal(snapshot.head.operation, "clean");
    assert.equal(snapshot.head.defaultBranch, "main");

    assert.equal(snapshot.workingTree.clean, false);
    assert.equal(snapshot.workingTree.counts.staged, 1);
    assert.equal(snapshot.workingTree.counts.unstaged, 1);
    assert.equal(snapshot.workingTree.counts.untracked, 1);
    assert.equal(snapshot.workingTree.counts.conflicted, 0);

    assert.equal(snapshot.branches.length, 2);
    assert.equal(snapshot.branches[0]?.name, "feat/git-drawer");
    assert.equal(snapshot.branches[0]?.current, true);
    assert.equal(snapshot.branches[0]?.ahead, 1);
    assert.ok(snapshot.branches.some((branch) => branch.name === "main" && branch.merged));

    assert.ok(snapshot.remoteBranches.some((branch) => branch.name === "origin/main"));
    assert.ok(snapshot.remoteBranches.some((branch) => branch.name === "origin/feat/git-drawer"));
    assert.equal(snapshot.worktrees.length, 1);
    assert.equal(snapshot.worktrees[0]?.isMain, true);
    assert.ok(snapshot.recentCommits.length >= 3);
    assert.ok(snapshot.recentCommits.some((c) => c.subject === "Second feature commit"));
    assert.ok(snapshot.recentCommits.some((c) => c.subject === "Initial commit"));
    assert.equal(snapshot.stashes.length, 1);
    assert.match(snapshot.stashes[0]!.message, /wip stash/);
    assert.equal(snapshot.tags.length, 1);
    assert.equal(snapshot.tags[0]?.name, "v0.1.0");
    assert.equal(snapshot.remotes.length, 1);
    assert.equal(snapshot.remotes[0]?.name, "origin");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("inspectWorkspaceGit includes sibling branch commits in recentCommits (--all --topo-order)", async () => {
  const root = mkdtempSync(join(tmpdir(), "pi-sync-git-dag-"));
  const repoDir = join(root, "repo");
  try {
    git(root, ["init", "-b", "main", repoDir]);
    writeFileSync(join(repoDir, "a.txt"), "base\n");
    git(repoDir, ["add", "a.txt"]);
    git(repoDir, ["commit", "-m", "Base commit"]);

    git(repoDir, ["checkout", "-b", "feat/side"]);
    writeFileSync(join(repoDir, "side.txt"), "side\n");
    git(repoDir, ["add", "side.txt"]);
    git(repoDir, ["commit", "-m", "Side branch commit"]);

    git(repoDir, ["checkout", "main"]);
    writeFileSync(join(repoDir, "main.txt"), "main\n");
    git(repoDir, ["add", "main.txt"]);
    git(repoDir, ["commit", "-m", "Main branch commit"]);

    const snapshot = await inspectWorkspaceGit({ id: "ws-dag", name: "repo", path: repoDir });
    const subjects = snapshot.recentCommits.map((c) => c.subject);
    assert.ok(subjects.includes("Main branch commit"));
    assert.ok(subjects.includes("Side branch commit"));
    assert.ok(subjects.includes("Base commit"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("inspectWorkspaceGit handles unborn repo and non-git directories cleanly", async () => {
  const root = mkdtempSync(join(tmpdir(), "pi-sync-git-edge-"));
  const emptyRepo = join(root, "empty-repo");
  const plainDir = join(root, "plain");

  try {
    git(root, ["init", "-b", "main", emptyRepo]);
    const unbornSnapshot = await inspectWorkspaceGit({
      id: "ws-empty",
      name: "empty-repo",
      path: emptyRepo
    });
    assert.equal(unbornSnapshot.head.unborn, true);
    assert.equal(unbornSnapshot.head.branch, "main");
    assert.equal(unbornSnapshot.head.oid, null);
    assert.equal(unbornSnapshot.workingTree.clean, true);
    assert.deepEqual(unbornSnapshot.recentCommits, []);

    execFileSync("mkdir", ["-p", plainDir]);
    await assert.rejects(
      () => inspectWorkspaceGit({ id: "ws-plain", name: "plain", path: plainDir }),
      (error: unknown) => error instanceof WorkspaceGitError && error.code === "not_git_repo"
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("GET /workspaces/:id/git returns snapshot for workspace, 404 for unknown id, and requires auth", async () => {
  const root = mkdtempSync(join(tmpdir(), "pi-sync-git-http-"));
  const repoDir = join(root, "repo");
  git(root, ["init", "-b", "main", repoDir]);
  writeFileSync(join(repoDir, "a.txt"), "hello\n");
  git(repoDir, ["add", "a.txt"]);
  git(repoDir, ["commit", "-m", "init"]);

  const store = createWorkspaceStore({ file: join(root, "workspaces.json") });
  const ws = store.add(repoDir);
  const registry = createSessionRegistry();
  const sessionManager = createSessionManager({});
  const token = "secret-git-token";

  const server = createSyncServer({
    token,
    registry,
    workspaces: store,
    sessionManager
  });

  await new Promise<void>((resolveListen) => server.listen(0, "127.0.0.1", () => resolveListen()));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const baseUrl = `http://127.0.0.1:${address.port}`;

  try {
    const unauth = await fetch(`${baseUrl}/workspaces/${encodeURIComponent(ws.id)}/git`);
    assert.equal(unauth.status, 401);

    const missing = await fetch(`${baseUrl}/workspaces/does-not-exist/git`, {
      headers: { authorization: `Bearer ${token}` }
    });
    assert.equal(missing.status, 404);

    const okRes = await fetch(`${baseUrl}/workspaces/${encodeURIComponent(ws.id)}/git`, {
      headers: { authorization: `Bearer ${token}` }
    });
    assert.equal(okRes.status, 200);
    const body = (await okRes.json()) as {
      workspaceId: string;
      head: { branch: string | null };
      branches: Array<{ name: string }>;
      recentCommits: Array<{ subject: string }>;
    };
    assert.equal(body.workspaceId, ws.id);
    assert.equal(body.head.branch, "main");
    assert.equal(body.branches[0]?.name, "main");
    assert.equal(body.recentCommits[0]?.subject, "init");
  } finally {
    await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
    rmSync(root, { recursive: true, force: true });
  }
});
