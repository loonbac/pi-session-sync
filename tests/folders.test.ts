import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { listFolders, isGitDirectory, FolderListError } from "../src/sync/folders.js";

function makeTree(): string {
  const root = mkdtempSync(join(tmpdir(), "pi-folders-"));
  mkdirSync(join(root, "repo-a", ".git"), { recursive: true });
  mkdirSync(join(root, "repo-b"));
  mkdirSync(join(root, ".hidden-dir"));
  mkdirSync(join(root, "repo-a", "nested"));
  writeFileSync(join(root, "file.txt"), "no es directorio");
  return root;
}

function errorCode(error: unknown): string {
  assert.ok(error instanceof FolderListError, `se esperaba FolderListError, llegó ${String(error)}`);
  return error.code;
}

test("folders: only visible directories are listed, isGit marks repos, parent clamps to root", () => {
  const root = makeTree();
  try {
    const listing = listFolders({ root });
    assert.equal(listing.path, root);
    assert.equal(listing.parent, null, "en la raíz no hay padre");

    const names = listing.entries.map((entry) => entry.name);
    assert.ok(names.includes("repo-a"));
    assert.ok(!names.some((name) => name.startsWith(".")), "las entradas ocultas no se listan");
    assert.ok(!names.includes("file.txt"), "solo directorios");

    const repoA = listing.entries.find((entry) => entry.name === "repo-a");
    const repoB = listing.entries.find((entry) => entry.name === "repo-b");
    assert.equal(repoA?.isGit, true);
    assert.equal(repoA?.path, join(root, "repo-a"));
    assert.equal(repoB?.isGit, false);

    const nested = listFolders({ root, path: join(root, "repo-a") });
    assert.equal(nested.parent, root, "el padre se recorta a la raíz permitida");
    const nestedListing = listFolders({ root, path: join(root, "repo-a", "nested") });
    assert.equal(nestedListing.parent, join(root, "repo-a"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("folders: escaping the root is a typed outside_root error, even through a symlink", () => {
  const root = makeTree();
  try {
    assert.equal(
      (() => { try { listFolders({ root, path: join(root, "..") }); return "no-error"; } catch (error) { return errorCode(error); } })(),
      "outside_root"
    );
    assert.equal(
      (() => { try { listFolders({ root, path: "/etc" }); return "no-error"; } catch (error) { return errorCode(error); } })(),
      "outside_root"
    );
    symlinkSync("/etc", join(root, "etc-link"));
    assert.equal(
      (() => { try { listFolders({ root, path: join(root, "etc-link") }); return "no-error"; } catch (error) { return errorCode(error); } })(),
      "outside_root",
      "un symlink que apunta fuera de la raíz no lista nada"
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("folders: a file is not_directory and a missing path is not_found", () => {
  const root = makeTree();
  try {
    assert.equal(
      (() => { try { listFolders({ root, path: join(root, "file.txt") }); return "no-error"; } catch (error) { return errorCode(error); } })(),
      "not_directory"
    );
    assert.equal(
      (() => { try { listFolders({ root, path: join(root, "nope") }); return "no-error"; } catch (error) { return errorCode(error); } })(),
      "not_found"
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("isGitDirectory detects the .git entry of a repo (directory or gitdir file)", () => {
  const root = makeTree();
  try {
    assert.equal(isGitDirectory(join(root, "repo-a")), true);
    assert.equal(isGitDirectory(join(root, "repo-b")), false);
    assert.equal(isGitDirectory(join(root, "file.txt")), false);
    // Worktrees carry `.git` as a file, and that counts as a repo too.
    writeFileSync(join(root, "repo-b", ".git"), "gitdir: /somewhere/else\n");
    assert.equal(isGitDirectory(join(root, "repo-b")), true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
