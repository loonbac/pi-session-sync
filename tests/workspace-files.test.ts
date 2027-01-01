import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  listWorkspaceFiles,
  readWorkspaceTextFile,
  workspaceFileLanguage,
  WorkspaceFileError
} from "../src/sync/workspace-files.js";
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

function makeRepo(): { root: string; repoDir: string } {
  const root = mkdtempSync(join(tmpdir(), "pi-sync-files-"));
  const repoDir = join(root, "repo");
  git(root, ["init", "-b", "main", repoDir]);
  mkdirSync(join(repoDir, "src"), { recursive: true });
  writeFileSync(join(repoDir, "src", "tracked.ts"), "export const a = 1;\n");
  writeFileSync(join(repoDir, ".gitignore"), "ignored.log\n");
  git(repoDir, ["add", "."]);
  git(repoDir, ["commit", "-m", "init"]);
  return { root, repoDir };
}

test("listWorkspaceFiles decorates staged, unstaged, untracked files and lists ignored entries greyed/stubbed", async () => {
  const { root, repoDir } = makeRepo();
  try {
    writeFileSync(join(repoDir, "src", "tracked.ts"), "export const a = 2;\n"); // unstaged M
    writeFileSync(join(repoDir, "src", "both.ts"), "export const c = 1;\n");
    git(repoDir, ["add", "src/both.ts"]);
    writeFileSync(join(repoDir, "src", "both.ts"), "export const c = 2;\n"); // staged A + unstaged M a la vez
    writeFileSync(join(repoDir, "src", "staged.ts"), "export const b = 1;\n");
    git(repoDir, ["add", "src/staged.ts"]); // staged A
    writeFileSync(join(repoDir, "notes.tmp"), "untracked\n"); // ?
    writeFileSync(join(repoDir, "ignored.log"), "secret\n"); // gitignored: se lista como ignored
    mkdirSync(join(repoDir, "ignored-dir"), { recursive: true });
    writeFileSync(join(repoDir, "ignored-dir", "x.txt"), "x\n");
    writeFileSync(join(repoDir, ".gitignore"), "ignored.log\nignored-dir/\n");

    const files = await listWorkspaceFiles(repoDir);
    const byPath = new Map(files.map((f) => [f.path, f]));
    assert.equal(byPath.get("src/tracked.ts")?.status, "M");
    assert.equal(byPath.get("src/staged.ts")?.stagedStatus, "A");
    assert.equal(byPath.get("src/tracked.ts")?.bucket, "unstaged");
    assert.equal(byPath.get("src/staged.ts")?.status, "A");
    assert.equal(byPath.get("src/staged.ts")?.bucket, "staged");
    assert.equal(byPath.get("src/both.ts")?.stagedStatus, "A");
    assert.equal(byPath.get("src/both.ts")?.unstagedStatus, "M");
    assert.equal(byPath.get("notes.tmp")?.status, "?");
    assert.equal(byPath.get("notes.tmp")?.bucket, "untracked");
    assert.equal(byPath.get(".gitignore")?.status, "M"); // reescrito en la prueba
    const ignoredFile = byPath.get("ignored.log");
      assert.equal(ignoredFile?.ignored, true, "los ignorados de raiz se listan marcados ignored");
      assert.equal(ignoredFile?.stub, false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("listWorkspaceFiles still shows staged deletions even though ls-files omits them", async () => {
  const { root, repoDir } = makeRepo();
  try {
    git(repoDir, ["rm", "-q", "src/tracked.ts"]);
    const files = await listWorkspaceFiles(repoDir);
    const deleted = files.find((f) => f.path === "src/tracked.ts");
    assert.equal(deleted?.status, "D");
    assert.equal(deleted?.bucket, "staged");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("ignored stub folders expand lazily via prefix listing", async () => {
  const { root, repoDir } = makeRepo();
  try {
    mkdirSync(join(repoDir, "ignored-dir"), { recursive: true });
    writeFileSync(join(repoDir, "ignored-dir", "deep.txt"), "deep\n");
    writeFileSync(join(repoDir, ".gitignore"), "ignored.log\nignored-dir/\n");
    const rootFiles = await listWorkspaceFiles(repoDir);
    const stub = rootFiles.find((f) => f.path === "ignored-dir/");
    assert.equal(stub?.stub, true);
    assert.equal(stub?.ignored, true);
    const expanded = await listWorkspaceFiles(repoDir, "ignored-dir");
    assert.equal(expanded.length, 1);
    assert.equal(expanded[0]?.path, "ignored-dir/deep.txt");
    assert.equal(expanded[0]?.ignored, true);
    await assert.rejects(
      () => listWorkspaceFiles(repoDir, "../outside"),
      (err: unknown) => err instanceof WorkspaceFileError && err.code === "invalid_path"
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("readWorkspaceTextFile reads text with language and rejects traversal, binary and missing files", () => {
  const { root, repoDir } = makeRepo();
  try {
    const file = readWorkspaceTextFile(repoDir, "src/tracked.ts");
    assert.equal(file.path, "src/tracked.ts");
    assert.match(file.content, /export const a = 1/);
    assert.equal(file.language, "TypeScript");

    assert.equal(workspaceFileLanguage("a/b.rs"), "Rust");
    assert.equal(workspaceFileLanguage("Dockerfile"), "Dockerfile");

    for (const bad of ["../outside.txt", "/etc/passwd", "src/../../etc/passwd", ""]) {
      assert.throws(
        () => readWorkspaceTextFile(repoDir, bad),
        (err: unknown) => err instanceof WorkspaceFileError && err.code === "invalid_path",
        `debe rechazar ${JSON.stringify(bad)}`
      );
    }
    assert.throws(
      () => readWorkspaceTextFile(repoDir, "no-existe.ts"),
      (err: unknown) => err instanceof WorkspaceFileError && err.code === "not_found"
    );
    assert.throws(
      () => readWorkspaceTextFile(repoDir, "src"),
      (err: unknown) => err instanceof WorkspaceFileError && err.code === "not_file"
    );

    writeFileSync(join(repoDir, "bin.dat"), Buffer.from([0x00, 0x01, 0x02, 0x03]));
    assert.throws(
      () => readWorkspaceTextFile(repoDir, "bin.dat"),
      (err: unknown) => err instanceof WorkspaceFileError && err.code === "binary"
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("readWorkspaceTextFile rejects NUL bytes after the first 8 KiB (verifier regression)", () => {
  const { root, repoDir } = makeRepo();
  try {
    const buf = Buffer.alloc(9000, 0x41);
    buf[8500] = 0;
    writeFileSync(join(repoDir, "late-nul.dat"), buf);
    assert.throws(
      () => readWorkspaceTextFile(repoDir, "late-nul.dat"),
      (err: unknown) => err instanceof WorkspaceFileError && err.code === "binary"
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("prefix listing rejects scheme-like prefixes and symlinked directory escapes (verifier regression)", async () => {
  const { root, repoDir } = makeRepo();
  try {
    const outside = join(root, "outside");
    mkdirSync(outside, { recursive: true });
    writeFileSync(join(outside, "secret.txt"), "secret\n");
    symlinkSync(outside, join(repoDir, "escape-link"));
    mkdirSync(join(repoDir, "ignored-dir"), { recursive: true });
    writeFileSync(join(repoDir, "ignored-dir", "x.txt"), "x\n");
    symlinkSync(outside, join(repoDir, "ignored-dir", "link-out"));
    writeFileSync(join(repoDir, ".gitignore"), "ignored.log\nignored-dir/\n");
    for (const bad of ["file:///etc/passwd", "https://example.com/x", "C:\\Windows", "escape-link", "ignored-dir/link-out"]) {
      await assert.rejects(
        () => listWorkspaceFiles(repoDir, bad),
        (err: unknown) => err instanceof WorkspaceFileError && err.code === "invalid_path",
        `debe rechazar ${bad}`
      );
    }
    const ignored = await listWorkspaceFiles(repoDir, "ignored-dir");
    assert.deepEqual(
      ignored.map((e) => [e.path, e.ignored, e.stub]),
      [["ignored-dir/x.txt", true, false]]
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("GET /workspaces/:id/files and /file enforce auth, 404 and traversal protection", async () => {
  const { root, repoDir } = makeRepo();
  try {
    const store = createWorkspaceStore({ file: join(root, "workspaces.json") });
    const ws = store.add(repoDir);
    const token = "files-token";
    const server = createSyncServer({
      token,
      registry: createSessionRegistry(),
      workspaces: store,
      sessionManager: createSessionManager({})
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
    const port = (server.address() as { port: number }).port;
    const base = `http://127.0.0.1:${port}`;
    try {
      assert.equal((await fetch(`${base}/workspaces/${ws.id}/files`)).status, 401);
      assert.equal(
        (await fetch(`${base}/workspaces/${ws.id}/file?path=${encodeURIComponent("src/tracked.ts")}`)).status,
        401,
        "el endpoint de lectura de un archivo tambien exige auth sin token"
      );
      assert.equal(
        (await fetch(`${base}/workspaces/nope/files`, { headers: { authorization: `Bearer ${token}` } })).status,
        404
      );
      const listRes = await fetch(`${base}/workspaces/${ws.id}/files`, {
        headers: { authorization: `Bearer ${token}` }
      });
      assert.equal(listRes.status, 200);
      const listBody = (await listRes.json()) as { files: Array<{ path: string }> };
      assert.ok(listBody.files.some((f) => f.path === "src/tracked.ts"));

      const fileRes = await fetch(`${base}/workspaces/${ws.id}/file?path=${encodeURIComponent("src/tracked.ts")}`, {
        headers: { authorization: `Bearer ${token}` }
      });
      assert.equal(fileRes.status, 200);
      assert.match(((await fileRes.json()) as { content: string }).content, /export const a/);

      const evil = await fetch(`${base}/workspaces/${ws.id}/file?path=${encodeURIComponent("../../etc/passwd")}`, {
        headers: { authorization: `Bearer ${token}` }
      });
      assert.equal(evil.status, 400);
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
