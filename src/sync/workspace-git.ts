import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const GIT_TIMEOUT_MS = 6_000;
const GIT_MAX_BUFFER = 4 * 1024 * 1024;
const MAX_STATUS_ENTRIES = 200;
const MAX_REMOTE_BRANCHES = 80;
const MAX_RECENT_COMMITS = 60;
const MAX_TAGS = 12;

export type GitRepoOperation = "clean" | "merge" | "rebase" | "cherry-pick" | "revert" | "bisect";

export type GitChangeCode = "M" | "A" | "D" | "R" | "C" | "T" | "U" | "?";

export interface GitHeadInfo {
  branch: string | null;
  detached: boolean;
  unborn: boolean;
  oid: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
  operation: GitRepoOperation;
  defaultBranch: string | null;
}

export interface GitFileChange {
  path: string;
  status: GitChangeCode;
  origPath?: string;
}

export interface GitWorkingTree {
  clean: boolean;
  staged: GitFileChange[];
  unstaged: GitFileChange[];
  untracked: GitFileChange[];
  conflicted: GitFileChange[];
  counts: {
    staged: number;
    unstaged: number;
    untracked: number;
    conflicted: number;
  };
  truncated: boolean;
}

export interface GitLocalBranch {
  name: string;
  current: boolean;
  oid: string;
  subject: string;
  author: string;
  committedAt: number;
  upstream: string | null;
  upstreamGone: boolean;
  ahead: number;
  behind: number;
  merged: boolean;
  worktreePath: string | null;
}

export interface GitRemoteBranch {
  name: string;
  remote: string;
  oid: string;
  subject: string;
  committedAt: number;
}

export interface GitWorktreeEntry {
  path: string;
  branch: string | null;
  oid: string | null;
  detached: boolean;
  bare: boolean;
  locked: boolean;
  prunable: boolean;
  isMain: boolean;
}

export interface GitCommitEntry {
  oid: string;
  parents: string[];
  subject: string;
  author: string;
  committedAt: number;
  refs: string[];
}

export interface GitStashEntry {
  ref: string;
  message: string;
  createdAt: number;
}

export interface GitTagEntry {
  name: string;
  oid: string;
  createdAt: number;
  subject: string;
}

export interface GitRemoteEntry {
  name: string;
  url: string;
}

export interface WorkspaceGitSnapshot {
  workspaceId: string;
  workspaceName: string;
  workspacePath: string;
  fetchedAt: number;
  head: GitHeadInfo;
  workingTree: GitWorkingTree;
  branches: GitLocalBranch[];
  remoteBranches: GitRemoteBranch[];
  worktrees: GitWorktreeEntry[];
  recentCommits: GitCommitEntry[];
  stashes: GitStashEntry[];
  tags: GitTagEntry[];
  remotes: GitRemoteEntry[];
}

export type WorkspaceGitErrorCode = "not_git_repo" | "git_failed";

export class WorkspaceGitError extends Error {
  readonly code: WorkspaceGitErrorCode;

  constructor(code: WorkspaceGitErrorCode, message: string) {
    super(message);
    this.name = "WorkspaceGitError";
    this.code = code;
  }
}

interface GitRunResult {
  ok: boolean;
  stdout: string;
  stderr: string;
}

async function runGit(cwd: string, args: string[]): Promise<GitRunResult> {
  try {
    const { stdout, stderr } = await execFileAsync(
      "git",
      ["-c", "core.fsmonitor=false", ...args],
      {
        cwd,
        timeout: GIT_TIMEOUT_MS,
        maxBuffer: GIT_MAX_BUFFER,
        encoding: "utf8",
        env: {
          ...process.env,
          GIT_TERMINAL_PROMPT: "0",
          GIT_OPTIONAL_LOCKS: "0",
          LC_ALL: "C"
        }
      }
    );
    return { ok: true, stdout, stderr };
  } catch (error) {
    const err = error as { stdout?: unknown; stderr?: unknown; message?: string };
    return {
      ok: false,
      stdout: typeof err.stdout === "string" ? err.stdout : "",
      stderr: typeof err.stderr === "string" ? err.stderr : err.message ?? "git failed"
    };
  }
}

function detectRepoOperation(gitDir: string): GitRepoOperation {
  if (existsSync(join(gitDir, "rebase-merge")) || existsSync(join(gitDir, "rebase-apply"))) {
    return "rebase";
  }
  if (existsSync(join(gitDir, "MERGE_HEAD"))) return "merge";
  if (existsSync(join(gitDir, "CHERRY_PICK_HEAD"))) return "cherry-pick";
  if (existsSync(join(gitDir, "REVERT_HEAD"))) return "revert";
  if (existsSync(join(gitDir, "BISECT_LOG"))) return "bisect";
  return "clean";
}

function toChangeCode(char: string): GitChangeCode {
  switch (char) {
    case "M":
    case "A":
    case "D":
    case "R":
    case "C":
    case "T":
    case "U":
    case "?":
      return char;
    default:
      return "M";
  }
}

function sliceAfterNthSpace(line: string, spaces: number): string {
  let index = 0;
  for (let count = 0; count < spaces; count++) {
    const next = line.indexOf(" ", index);
    if (next < 0) return "";
    index = next + 1;
  }
  return line.slice(index);
}

/**
 * Parsea `git status --porcelain=v2 --branch -z --untracked-files=all`.
 * Seguro frente a espacios, rutas con caracteres especiales y renombres.
 */
export function parsePorcelainV2Status(stdout: string): {
  head: Omit<GitHeadInfo, "operation" | "defaultBranch">;
  workingTree: GitWorkingTree;
} {
  let branch: string | null = null;
  let detached = false;
  let unborn = false;
  let oid: string | null = null;
  let upstream: string | null = null;
  let ahead = 0;
  let behind = 0;

  const staged: GitFileChange[] = [];
  const unstaged: GitFileChange[] = [];
  const untracked: GitFileChange[] = [];
  const conflicted: GitFileChange[] = [];
  const counts = { staged: 0, unstaged: 0, untracked: 0, conflicted: 0 };
  let truncated = false;

  const pushBounded = (list: GitFileChange[], entry: GitFileChange, key: keyof typeof counts) => {
    counts[key] += 1;
    if (list.length < MAX_STATUS_ENTRIES) {
      list.push(entry);
    } else {
      truncated = true;
    }
  };

  const tokens = stdout.split("\0");
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (!token) continue;

    if (token.startsWith("# ")) {
      if (token.startsWith("# branch.oid ")) {
        const raw = token.slice("# branch.oid ".length).trim();
        if (raw === "(initial)") {
          unborn = true;
          oid = null;
        } else {
          oid = raw.slice(0, 7);
        }
      } else if (token.startsWith("# branch.head ")) {
        const raw = token.slice("# branch.head ".length).trim();
        if (raw === "(detached)") {
          detached = true;
          branch = null;
        } else {
          branch = raw;
        }
      } else if (token.startsWith("# branch.upstream ")) {
        upstream = token.slice("# branch.upstream ".length).trim() || null;
      } else if (token.startsWith("# branch.ab ")) {
        const match = /\+(\d+)\s+-(\d+)/.exec(token);
        if (match) {
          ahead = Number(match[1]) || 0;
          behind = Number(match[2]) || 0;
        }
      }
      continue;
    }

    if (token.startsWith("1 ")) {
      const xy = token.slice(2, 4);
      const filePath = sliceAfterNthSpace(token, 8);
      if (!filePath) continue;
      if (xy[0] && xy[0] !== ".") {
        pushBounded(staged, { path: filePath, status: toChangeCode(xy[0]) }, "staged");
      }
      if (xy[1] && xy[1] !== ".") {
        pushBounded(unstaged, { path: filePath, status: toChangeCode(xy[1]) }, "unstaged");
      }
      continue;
    }

    if (token.startsWith("2 ")) {
      const xy = token.slice(2, 4);
      const filePath = sliceAfterNthSpace(token, 9);
      const origPath = tokens[i + 1] ?? "";
      i += 1;
      if (!filePath) continue;
      if (xy[0] && xy[0] !== ".") {
        pushBounded(
          staged,
          { path: filePath, status: toChangeCode(xy[0]), ...(origPath ? { origPath } : {}) },
          "staged"
        );
      }
      if (xy[1] && xy[1] !== ".") {
        pushBounded(
          unstaged,
          { path: filePath, status: toChangeCode(xy[1]), ...(origPath ? { origPath } : {}) },
          "unstaged"
        );
      }
      continue;
    }

    if (token.startsWith("u ")) {
      const filePath = sliceAfterNthSpace(token, 10);
      if (filePath) {
        pushBounded(conflicted, { path: filePath, status: "U" }, "conflicted");
      }
      continue;
    }

    if (token.startsWith("? ")) {
      const filePath = token.slice(2);
      if (filePath) {
        pushBounded(untracked, { path: filePath, status: "?" }, "untracked");
      }
    }
  }

  const clean =
    counts.staged === 0 &&
    counts.unstaged === 0 &&
    counts.untracked === 0 &&
    counts.conflicted === 0;

  return {
    head: { branch, detached, unborn, oid, upstream, ahead, behind },
    workingTree: { clean, staged, unstaged, untracked, conflicted, counts, truncated }
  };
}

function parseUpstreamTrack(track: string): { ahead: number; behind: number; gone: boolean } {
  if (!track) return { ahead: 0, behind: 0, gone: false };
  const aheadMatch = /ahead (\d+)/.exec(track);
  const behindMatch = /behind (\d+)/.exec(track);
  return {
    ahead: aheadMatch ? Number(aheadMatch[1]) || 0 : 0,
    behind: behindMatch ? Number(behindMatch[1]) || 0 : 0,
    gone: /\bgone\b/.test(track)
  };
}

function parseRecords(stdout: string): string[][] {
  if (!stdout) return [];
  return stdout
    .split("\x1e")
    .map((record) => record.replace(/^\r?\n/, ""))
    .filter((record) => record.length > 0)
    .map((record) => record.split("\x1f"));
}

export function parseLocalBranches(stdout: string, mergedSet: ReadonlySet<string>): GitLocalBranch[] {
  const branches: GitLocalBranch[] = [];
  for (const fields of parseRecords(stdout)) {
    const [headMark, name, oid, subject, author, unixRaw, upstream, track, worktreePath] = fields;
    if (!name) continue;
    const { ahead, behind, gone } = parseUpstreamTrack(track ?? "");
    const unix = Number(unixRaw);
    branches.push({
      name,
      current: headMark === "*",
      oid: oid ?? "",
      subject: subject ?? "",
      author: author ?? "",
      committedAt: Number.isFinite(unix) && unix > 0 ? unix * 1000 : 0,
      upstream: upstream ? upstream : null,
      upstreamGone: gone,
      ahead,
      behind,
      merged: mergedSet.has(name),
      worktreePath: worktreePath ? worktreePath : null
    });
  }
  branches.sort((a, b) => {
    if (a.current !== b.current) return a.current ? -1 : 1;
    return b.committedAt - a.committedAt || a.name.localeCompare(b.name);
  });
  return branches;
}

export function parseRemoteBranches(stdout: string): GitRemoteBranch[] {
  const branches: GitRemoteBranch[] = [];
  for (const fields of parseRecords(stdout)) {
    const [name, oid, subject, unixRaw] = fields;
    if (!name || name.endsWith("/HEAD") || !name.includes("/")) continue;
    const slash = name.indexOf("/");
    const unix = Number(unixRaw);
    branches.push({
      name,
      remote: name.slice(0, slash),
      oid: oid ?? "",
      subject: subject ?? "",
      committedAt: Number.isFinite(unix) && unix > 0 ? unix * 1000 : 0
    });
  }
  return branches;
}

export function parseWorktrees(stdout: string): GitWorktreeEntry[] {
  if (!stdout.trim()) return [];
  const blocks = stdout.trim().split(/\r?\n\r?\n/);
  const entries: GitWorktreeEntry[] = [];
  for (let index = 0; index < blocks.length; index++) {
    const lines = blocks[index]!.split(/\r?\n/);
    let path = "";
    let oid: string | null = null;
    let branch: string | null = null;
    let detached = false;
    let bare = false;
    let locked = false;
    let prunable = false;
    for (const line of lines) {
      if (line.startsWith("worktree ")) {
        path = line.slice("worktree ".length).trim();
      } else if (line.startsWith("HEAD ")) {
        const raw = line.slice("HEAD ".length).trim();
        oid = raw && !/^0+$/.test(raw) ? raw.slice(0, 7) : null;
      } else if (line.startsWith("branch ")) {
        const raw = line.slice("branch ".length).trim();
        branch = raw.replace(/^refs\/heads\//, "");
      } else if (line === "detached") {
        detached = true;
      } else if (line === "bare") {
        bare = true;
      } else if (line === "locked" || line.startsWith("locked ")) {
        locked = true;
      } else if (line === "prunable" || line.startsWith("prunable ")) {
        prunable = true;
      }
    }
    if (!path) continue;
    entries.push({
      path,
      branch,
      oid,
      detached,
      bare,
      locked,
      prunable,
      isMain: index === 0
    });
  }
  return entries;
}

export function parseRecentCommits(stdout: string): GitCommitEntry[] {
  const commits: GitCommitEntry[] = [];
  for (const fields of parseRecords(stdout)) {
    const [oid, parentsRaw, subject, author, unixRaw, refsRaw] = fields;
    if (!oid) continue;
    const unix = Number(unixRaw);
    const refs = (refsRaw ?? "")
      .split(",")
      .map((item) => item.trim())
      .filter((item) => item.length > 0);
    const parents = (parentsRaw ?? "")
      .split(" ")
      .map((item) => item.trim())
      .filter((item) => item.length > 0);
    commits.push({
      oid,
      parents,
      subject: subject ?? "",
      author: author ?? "",
      committedAt: Number.isFinite(unix) && unix > 0 ? unix * 1000 : 0,
      refs
    });
  }
  return commits;
}

export function parseStashes(stdout: string): GitStashEntry[] {
  const stashes: GitStashEntry[] = [];
  for (const fields of parseRecords(stdout)) {
    const [ref, message, unixRaw] = fields;
    if (!ref) continue;
    const unix = Number(unixRaw);
    stashes.push({
      ref,
      message: message ?? "",
      createdAt: Number.isFinite(unix) && unix > 0 ? unix * 1000 : 0
    });
  }
  return stashes;
}

export function parseTags(stdout: string): GitTagEntry[] {
  const tags: GitTagEntry[] = [];
  for (const fields of parseRecords(stdout)) {
    const [name, oid, unixRaw, subject] = fields;
    if (!name) continue;
    const unix = Number(unixRaw);
    tags.push({
      name,
      oid: oid ?? "",
      createdAt: Number.isFinite(unix) && unix > 0 ? unix * 1000 : 0,
      subject: subject ?? ""
    });
  }
  return tags;
}

export function sanitizeRemoteUrl(url: string): string {
  // Strip embedded credentials from standard and remote-helper URLs (e.g. helper::https://user:token@host/repo.git).
  return url.replace(/([a-z][a-z0-9+.-]*:\/\/)([^/@\s]+)@/gi, "$1");
}

export function parseRemotes(stdout: string): GitRemoteEntry[] {
  const seen = new Map<string, string>();
  for (const line of stdout.split(/\r?\n/)) {
    const match = /^(\S+)\s+(\S+)\s+\((fetch|push)\)$/.exec(line.trim());
    if (!match) continue;
    const [, name, url, kind] = match;
    if (!name || !url) continue;
    if (kind === "fetch" || !seen.has(name)) {
      seen.set(name, sanitizeRemoteUrl(url));
    }
  }
  return [...seen.entries()].map(([name, url]) => ({ name, url }));
}

export async function inspectWorkspaceGit(workspace: {
  id: string;
  name: string;
  path: string;
}): Promise<WorkspaceGitSnapshot> {
  const probe = await runGit(workspace.path, ["rev-parse", "--git-dir", "--is-inside-work-tree"]);
  if (!probe.ok) {
    throw new WorkspaceGitError("not_git_repo", "La carpeta del workspace no es un repositorio git válido.");
  }
  const [rawGitDir, insideWorkTree] = probe.stdout.trim().split(/\r?\n/);
  if (!rawGitDir || insideWorkTree !== "true") {
    throw new WorkspaceGitError("not_git_repo", "La carpeta del workspace no es un árbol de trabajo git.");
  }
  const gitDir = isAbsolute(rawGitDir) ? rawGitDir : resolve(workspace.path, rawGitDir);
  const operation = detectRepoOperation(gitDir);

  const [
    statusResult,
    localBranchesResult,
    mergedResult,
    remoteBranchesResult,
    worktreesResult,
    commitsResult,
    stashesResult,
    tagsResult,
    remotesResult,
    originHeadResult
  ] = await Promise.all([
    runGit(workspace.path, ["status", "--porcelain=v2", "--branch", "-z", "--untracked-files=all"]),
    runGit(workspace.path, [
      "for-each-ref",
      "--sort=-committerdate",
      "--format=%(HEAD)%1f%(refname:short)%1f%(objectname:short)%1f%(subject)%1f%(authorname)%1f%(committerdate:unix)%1f%(upstream:short)%1f%(upstream:track)%1f%(worktreepath)%1e",
      "refs/heads"
    ]),
    runGit(workspace.path, ["for-each-ref", "--merged=HEAD", "--format=%(refname:short)", "refs/heads"]),
    runGit(workspace.path, [
      "for-each-ref",
      "--sort=-committerdate",
      `--count=${MAX_REMOTE_BRANCHES}`,
      "--format=%(refname:short)%1f%(objectname:short)%1f%(subject)%1f%(committerdate:unix)%1e",
      "refs/remotes"
    ]),
    runGit(workspace.path, ["worktree", "list", "--porcelain"]),
    runGit(workspace.path, [
      "log",
      "--all",
      "--topo-order",
      "--abbrev=7",
      "-n",
      `${MAX_RECENT_COMMITS}`,
      "--format=%h%x1f%p%x1f%s%x1f%an%x1f%ct%x1f%D%x1e"
    ]),
    runGit(workspace.path, ["stash", "list", "--format=%gd%x1f%gs%x1f%ct%x1e"]),
    runGit(workspace.path, [
      "for-each-ref",
      "--sort=-creatordate",
      `--count=${MAX_TAGS}`,
      "--format=%(refname:short)%1f%(objectname:short)%1f%(creatordate:unix)%1f%(subject)%1e",
      "refs/tags"
    ]),
    runGit(workspace.path, ["remote", "-v"]),
    runGit(workspace.path, ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"])
  ]);

  if (!statusResult.ok) {
    throw new WorkspaceGitError("git_failed", statusResult.stderr.trim() || "No se pudo leer el estado de git.");
  }

  const { head: parsedHead, workingTree } = parsePorcelainV2Status(statusResult.stdout);
  const mergedSet = new Set(
    mergedResult.ok
      ? mergedResult.stdout
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter((line) => line.length > 0)
      : []
  );

  const branches = localBranchesResult.ok ? parseLocalBranches(localBranchesResult.stdout, mergedSet) : [];
  const remoteBranches = remoteBranchesResult.ok ? parseRemoteBranches(remoteBranchesResult.stdout) : [];
  const worktrees = worktreesResult.ok ? parseWorktrees(worktreesResult.stdout) : [];
  const recentCommits = commitsResult.ok ? parseRecentCommits(commitsResult.stdout) : [];
  const stashes = stashesResult.ok ? parseStashes(stashesResult.stdout) : [];
  const tags = tagsResult.ok ? parseTags(tagsResult.stdout) : [];
  const remotes = remotesResult.ok ? parseRemotes(remotesResult.stdout) : [];

  let defaultBranch: string | null = null;
  if (originHeadResult.ok) {
    const raw = originHeadResult.stdout.trim();
    const slash = raw.indexOf("/");
    defaultBranch = slash >= 0 ? raw.slice(slash + 1) : raw || null;
  }
  if (!defaultBranch) {
    if (branches.some((branch) => branch.name === "main")) defaultBranch = "main";
    else if (branches.some((branch) => branch.name === "master")) defaultBranch = "master";
  }

  return {
    workspaceId: workspace.id,
    workspaceName: workspace.name,
    workspacePath: workspace.path,
    fetchedAt: Date.now(),
    head: {
      ...parsedHead,
      operation,
      defaultBranch
    },
    workingTree,
    branches,
    remoteBranches,
    worktrees,
    recentCommits,
    stashes,
    tags,
    remotes
  };
}
