import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createEngramReader, EngramUnavailableError } from "../src/sync/engram.js";
import { createSessionRegistry } from "../src/sync/registry.js";
import { createSyncServer } from "../src/sync/server.js";

function seedEngramDb(dbPath: string): void {
  const db = new DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE sessions (
      id TEXT PRIMARY KEY,
      project TEXT NOT NULL,
      directory TEXT NOT NULL,
      started_at TEXT NOT NULL DEFAULT (datetime('now')),
      ended_at TEXT,
      summary TEXT
    );
    CREATE TABLE observations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      sync_id TEXT,
      session_id TEXT NOT NULL,
      type TEXT NOT NULL,
      title TEXT NOT NULL,
      content TEXT NOT NULL,
      tool_name TEXT,
      project TEXT,
      scope TEXT NOT NULL DEFAULT 'project',
      topic_key TEXT,
      revision_count INTEGER NOT NULL DEFAULT 1,
      duplicate_count INTEGER NOT NULL DEFAULT 1,
      last_seen_at TEXT,
      pinned BOOLEAN NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      deleted_at TEXT
    );
    CREATE VIRTUAL TABLE observations_fts USING fts5(
      title, content, tool_name, type, project, topic_key,
      tokenize='trigram remove_diacritics 1',
      content='observations',
      content_rowid='id'
    );
    CREATE TABLE observation_versions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      observation_id INTEGER NOT NULL,
      title TEXT,
      content TEXT NOT NULL,
      version INTEGER NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE user_prompts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id TEXT NOT NULL,
      content TEXT NOT NULL,
      project TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE memory_relations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      sync_id TEXT NOT NULL UNIQUE,
      source_id TEXT,
      target_id TEXT,
      relation TEXT NOT NULL DEFAULT 'related',
      reason TEXT,
      confidence REAL,
      superseded_at TEXT
    );
  `);

  db.prepare("INSERT INTO sessions (id, project, directory, started_at, summary) VALUES (?, ?, ?, ?, ?)").run(
    "sess-1",
    "pi-session-sync",
    "/home/user/pi-session-sync",
    "2026-12-28 10:00:00",
    "Added Engram memory viewer"
  );
  db.prepare("INSERT INTO sessions (id, project, directory, started_at, summary) VALUES (?, ?, ?, ?, ?)").run(
    "sess-2",
    "other-app",
    "/home/user/other-app",
    "2026-12-29 01:00:00",
    "Fixed cache invalidation"
  );

  db.prepare("INSERT INTO user_prompts (session_id, content, project, created_at) VALUES (?, ?, ?, ?)").run(
    "sess-1",
    "Agrega Memoria Engram al panel izquierdo",
    "pi-session-sync",
    "2026-12-28 10:01:00"
  );

  const insertObs = db.prepare(`
    INSERT INTO observations (sync_id, session_id, type, title, content, project, scope, topic_key, revision_count, pinned, created_at, updated_at, deleted_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  insertObs.run(
    "sync-1",
    "sess-1",
    "architecture",
    "Use node:sqlite read-only for Engram",
    "**What**: Open engram.db read-only with DatabaseSync.",
    "pi-session-sync",
    "project",
    "engram/viewer",
    2,
    1,
    "2026-12-28 10:05:00",
    "2026-12-28 10:10:00",
    null
  );
  insertObs.run(
    "sync-2",
    "sess-1",
    "decision",
    "Exclude /engram/ from SW cache",
    "**Why**: Fresh reads on every view load.",
    "pi-session-sync",
    "project",
    "engram/viewer",
    1,
    0,
    "2026-12-28 10:12:00",
    "2026-12-28 10:12:00",
    null
  );
  insertObs.run(
    "sync-3",
    "sess-2",
    "bugfix",
    "Fix cache key collision",
    "Normalized prefix in other-app.",
    "other-app",
    "project",
    "cache/keys",
    1,
    0,
    "2026-12-29 01:05:00",
    "2026-12-29 01:05:00",
    null
  );
  insertObs.run(
    "sync-del",
    "sess-1",
    "note",
    "Deleted memory",
    "Should never appear.",
    "pi-session-sync",
    "project",
    null,
    1,
    0,
    "2026-12-28 10:00:00",
    "2026-12-28 10:00:00",
    "2026-12-28 11:00:00"
  );

  db.exec("INSERT INTO observations_fts(observations_fts) VALUES('rebuild')");

  db.prepare("INSERT INTO observation_versions (observation_id, title, content, version, created_at) VALUES (?, ?, ?, ?, ?)").run(
    1,
    "Initial draft",
    "Old content before revision",
    1,
    "2026-12-28 10:05:00"
  );

  db.prepare(
    "INSERT INTO memory_relations (sync_id, source_id, target_id, relation, reason, confidence) VALUES (?, ?, ?, ?, ?, ?)"
  ).run("rel-1", "sync-1", "sync-2", "supports", "SW bypass keeps viewer fresh", 0.92);

  db.close();
}

test("createEngramReader reads meta, stats, observations, detail, sessions and graph read-only", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-sync-engram-"));
  const dbPath = path.join(dir, "engram.db");
  seedEngramDb(dbPath);
  const reader = createEngramReader({ dbPath });
  try {
    const meta = reader.getMeta();
    assert.equal(meta.total, 3, "excludes soft-deleted observations");
    assert.equal(meta.sessions, 2);
    assert.deepEqual(meta.projects, [
      { project: "pi-session-sync", count: 2 },
      { project: "other-app", count: 1 }
    ]);

    const stats = reader.getStats("pi-session-sync");
    assert.equal(stats.memories, 2);
    assert.equal(stats.sessions, 1);
    assert.equal(stats.pinned, 1);
    assert.equal(stats.revisions, 1);
    assert.equal(stats.prompts, 1);
    assert.equal(stats.lastSession?.id, "sess-1");
    assert.equal(stats.lastSession?.saved, 2);

    const list = reader.listObservations({ project: "pi-session-sync" });
    assert.equal(list.total, 2);
    assert.equal(list.items[0]?.id, 1, "pinned observation is ordered first");
    assert.equal(list.items[1]?.id, 2);

    const searchFts = reader.listObservations({ q: "DatabaseSync" });
    assert.deepEqual(searchFts.items.map((i) => i.id), [1]);

    const searchShort = reader.listObservations({ q: "SW" });
    assert.deepEqual(searchShort.items.map((i) => i.id), [2]);

    const detail = reader.getObservation(1);
    assert.ok(detail);
    assert.equal(detail.obs.title, "Use node:sqlite read-only for Engram");
    assert.equal(detail.versions.length, 1);
    assert.equal(detail.session?.id, "sess-1");
    assert.equal(detail.relations.length, 1);
    assert.equal(detail.relations[0]?.id, 2);
    assert.equal(detail.sameTopic.length, 1);
    assert.equal(detail.sameSession.length, 1);
    assert.equal(reader.getObservation(4), null, "deleted observation is not returned");

    const sessions = reader.listSessions({ project: "pi-session-sync" });
    assert.equal(sessions.length, 1);
    assert.equal(sessions[0]?.prompts.length, 1);
    assert.equal(sessions[0]?.observations.length, 2);

    const graph = reader.getGraph("pi-session-sync");
    assert.equal(graph.nodes.length, 2);
    assert.equal(graph.edges.length, 1);
    assert.equal(graph.edges[0]?.kind, "relation");
  } finally {
    reader.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("createEngramReader throws EngramUnavailableError when database file does not exist", () => {
  const missingPath = path.join(os.tmpdir(), "pi-sync-missing-engram-db-never-created.db");
  const reader = createEngramReader({ dbPath: missingPath });
  assert.throws(
    () => reader.getMeta(),
    (err: unknown) => err instanceof EngramUnavailableError && err.code === "db_missing"
  );
  assert.equal(fs.existsSync(missingPath), false, "read-only reader never creates a missing file");
});

test("HTTP /engram/* routes require auth and serve meta, stats, observations, detail, sessions, graph and 503", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-sync-engram-http-"));
  const dbPath = path.join(dir, "engram.db");
  seedEngramDb(dbPath);
  const TOKEN = "engram-test-token";
  const auth = { Authorization: `Bearer ${TOKEN}` };
  const engramReader = createEngramReader({ dbPath });
  const server: Server = createSyncServer({
    registry: createSessionRegistry({ sessionTtlMs: 0 }),
    token: TOKEN,
    subagentCount: () => 0,
    engramReader
  });
  await new Promise<void>((resolve, reject) => {
    server.once("listening", () => resolve());
    server.once("error", reject);
    server.listen(0, "127.0.0.1");
  });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    assert.equal((await fetch(`${base}/engram/meta`)).status, 401, "unauthenticated request is rejected");

    const metaRes = await fetch(`${base}/engram/meta`, { headers: auth });
    assert.equal(metaRes.status, 200);
    assert.equal(((await metaRes.json()) as { total: number }).total, 3);

    const statsRes = await fetch(`${base}/engram/stats?project=pi-session-sync`, { headers: auth });
    assert.equal(statsRes.status, 200);
    assert.equal(((await statsRes.json()) as { memories: number }).memories, 2);

    const obsRes = await fetch(`${base}/engram/observations?project=pi-session-sync&q=DatabaseSync`, { headers: auth });
    assert.equal(obsRes.status, 200);
    assert.equal(((await obsRes.json()) as { items: unknown[] }).items.length, 1);

    const detailRes = await fetch(`${base}/engram/observations/1`, { headers: auth });
    assert.equal(detailRes.status, 200);
    assert.equal(((await detailRes.json()) as { obs: { id: number } }).obs.id, 1);

    assert.equal((await fetch(`${base}/engram/observations/abc`, { headers: auth })).status, 400);
    assert.equal((await fetch(`${base}/engram/observations/9999`, { headers: auth })).status, 404);

    assert.equal((await fetch(`${base}/engram/sessions?project=pi-session-sync`, { headers: auth })).status, 200);
    assert.equal((await fetch(`${base}/engram/graph?project=pi-session-sync`, { headers: auth })).status, 200);

    // Removing DB file yields 503 db_missing cleanly.
    engramReader.dispose();
    fs.rmSync(dbPath);
    const missingRes = await fetch(`${base}/engram/meta`, { headers: auth });
    assert.equal(missingRes.status, 503);
    assert.equal(((await missingRes.json()) as { error: string }).error, "db_missing");
  } finally {
    engramReader.dispose();
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
