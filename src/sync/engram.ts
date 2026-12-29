import { existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

export interface EngramProjectCount {
  project: string;
  count: number;
}

export interface EngramMeta {
  dbPath: string;
  size: number;
  mtime: string | null;
  total: number;
  sessions: number;
  projects: EngramProjectCount[];
}

export interface EngramTypeCount {
  type: string;
  count: number;
}

export interface EngramActivityDay {
  day: string;
  count: number;
}

export interface EngramRecentItem {
  id: number;
  type: string;
  title: string;
  project: string;
  createdAt: string;
}

export interface EngramLastSession {
  id: string;
  project: string;
  startedAt: string;
  endedAt: string | null;
  summary: string | null;
  prompts: string[];
  saved: number;
}

export interface EngramStats {
  memories: number;
  sessions: number;
  pinned: number;
  revisions: number;
  prompts: number;
  weekMemories: number;
  weekSessions: number;
  byType: EngramTypeCount[];
  activity: EngramActivityDay[];
  recent: EngramRecentItem[];
  lastSession: EngramLastSession | null;
}

export interface EngramObservationSummary {
  id: number;
  type: string;
  title: string;
  excerpt: string;
  project: string;
  scope: string;
  topicKey: string | null;
  pinned: boolean;
  revisionCount: number;
  sessionId: string;
  createdAt: string;
  updatedAt: string;
}

export interface EngramObservationsPage {
  total: number;
  types: EngramTypeCount[];
  items: EngramObservationSummary[];
}

export interface EngramObservationFull {
  id: number;
  syncId: string | null;
  sessionId: string;
  type: string;
  title: string;
  content: string;
  toolName: string | null;
  project: string;
  scope: string;
  topicKey: string | null;
  revisionCount: number;
  duplicateCount: number;
  lastSeenAt: string | null;
  pinned: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface EngramObservationVersion {
  version: number;
  title: string | null;
  content: string;
  createdAt: string;
}

export interface EngramBriefObservation {
  id: number;
  type: string;
  title: string;
}

export interface EngramObservationRelation extends EngramBriefObservation {
  relation: string;
  reason: string | null;
  confidence: number | null;
}

export interface EngramSessionBrief {
  id: string;
  project: string;
  directory: string;
  startedAt: string;
  endedAt: string | null;
  summary: string | null;
}

export interface EngramObservationDetail {
  obs: EngramObservationFull;
  versions: EngramObservationVersion[];
  session: EngramSessionBrief | null;
  relations: EngramObservationRelation[];
  sameTopic: EngramBriefObservation[];
  sameSession: EngramBriefObservation[];
}

export interface EngramSessionPrompt {
  content: string;
  createdAt: string;
}

export interface EngramSessionRecord extends EngramSessionBrief {
  prompts: EngramSessionPrompt[];
  observations: EngramBriefObservation[];
}

export interface EngramGraphNode {
  id: number;
  type: string;
  title: string;
  project: string;
  topicKey: string | null;
  createdAt: string;
}

export interface EngramGraphEdge {
  a: number;
  b: number;
  kind: "relation" | "topic" | "session";
  label: string;
}

export interface EngramGraphData {
  nodes: EngramGraphNode[];
  edges: EngramGraphEdge[];
}

export interface EngramReaderOptions {
  dbPath?: string;
  env?: NodeJS.ProcessEnv;
}

export interface EngramReader {
  readonly dbPath: string;
  getMeta(): EngramMeta;
  getStats(project?: string | null): EngramStats;
  listObservations(query?: {
    project?: string | null;
    type?: string;
    q?: string;
    limit?: number;
  }): EngramObservationsPage;
  getObservation(id: number): EngramObservationDetail | null;
  listSessions(query?: { project?: string | null; limit?: number }): EngramSessionRecord[];
  getGraph(project?: string | null): EngramGraphData;
  dispose(): void;
}

export class EngramUnavailableError extends Error {
  readonly code = "db_missing" as const;
  readonly dbPath: string;

  constructor(dbPath: string) {
    super(`Engram database not found at ${dbPath}`);
    this.name = "EngramUnavailableError";
    this.dbPath = dbPath;
  }
}

export function defaultEngramDbPath(env: NodeJS.ProcessEnv = process.env): string {
  const explicit = env.ENGRAM_DB?.trim();
  if (explicit) return explicit;
  const dataDir = env.ENGRAM_DATA_DIR?.trim() || join(homedir(), ".engram");
  return join(dataDir, "engram.db");
}

const LIVE = "deleted_at IS NULL";

type SqlParam = string | number | null;

function projectClause(project: string | null | undefined, col = "project"): { where: string; args: SqlParam[] } {
  if (project === null || project === undefined) {
    return { where: "", args: [] };
  }
  return { where: ` AND coalesce(${col}, '') = ?`, args: [project] };
}

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function asNullableString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function asNumber(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : Number(value ?? 0) || 0;
}

function asNullableNumber(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

export function createEngramReader(options: EngramReaderOptions = {}): EngramReader {
  const dbPath = options.dbPath?.trim() || defaultEngramDbPath(options.env);
  let db: DatabaseSync | null = null;

  const openDb = (): DatabaseSync => {
    if (!existsSync(dbPath)) {
      if (db) {
        try {
          db.close();
        } catch {
          // ignore
        }
        db = null;
      }
      throw new EngramUnavailableError(dbPath);
    }
    if (!db) {
      db = new DatabaseSync(dbPath, { readOnly: true });
    }
    return db;
  };

  const all = (sql: string, ...params: SqlParam[]): Record<string, unknown>[] =>
    openDb().prepare(sql).all(...params) as Record<string, unknown>[];

  const one = (sql: string, ...params: SqlParam[]): Record<string, unknown> | undefined =>
    openDb().prepare(sql).get(...params) as Record<string, unknown> | undefined;

  const countOf = (sql: string, ...params: SqlParam[]): number => asNumber(one(sql, ...params)?.c);

  const safeAll = (sql: string, ...params: SqlParam[]): Record<string, unknown>[] => {
    try {
      return all(sql, ...params);
    } catch {
      return [];
    }
  };

  return {
    dbPath,

    getMeta(): EngramMeta {
      openDb();
      let size = 0;
      let mtime: string | null = null;
      try {
        const stats = statSync(dbPath);
        size = stats.size;
        mtime = stats.mtime.toISOString();
      } catch {
        // stat failed
      }
      const projects = all(
        `SELECT coalesce(project, '') AS project, count(*) AS count
         FROM observations
         WHERE ${LIVE}
         GROUP BY 1
         ORDER BY count DESC, project ASC`
      ).map((row) => ({
        project: asString(row.project),
        count: asNumber(row.count)
      }));
      return {
        dbPath,
        size,
        mtime,
        total: countOf(`SELECT count(*) AS c FROM observations WHERE ${LIVE}`),
        sessions: countOf("SELECT count(*) AS c FROM sessions"),
        projects
      };
    },

    getStats(project?: string | null): EngramStats {
      const o = projectClause(project);
      const s = projectClause(project, "project");
      const lastRow = one(
        `SELECT id, project, started_at, ended_at, summary
         FROM sessions
         WHERE 1=1${s.where}
         ORDER BY started_at DESC
         LIMIT 1`,
        ...s.args
      );
      let lastSession: EngramLastSession | null = null;
      if (lastRow) {
        const sid = asString(lastRow.id);
        const prompts = safeAll(
          "SELECT content FROM user_prompts WHERE session_id = ? ORDER BY created_at LIMIT 4",
          sid
        ).map((r) => asString(r.content));
        const saved = countOf(`SELECT count(*) AS c FROM observations WHERE session_id = ? AND ${LIVE}`, sid);
        lastSession = {
          id: sid,
          project: asString(lastRow.project),
          startedAt: asString(lastRow.started_at),
          endedAt: asNullableString(lastRow.ended_at),
          summary: asNullableString(lastRow.summary),
          prompts,
          saved
        };
      }

      const byType = all(
        `SELECT type, count(*) AS c
         FROM observations
         WHERE ${LIVE}${o.where}
         GROUP BY type
         ORDER BY c DESC, type ASC`,
        ...o.args
      ).map((row) => ({
        type: asString(row.type),
        count: asNumber(row.c)
      }));

      const activity = all(
        `SELECT date(created_at, 'localtime') AS d, count(*) AS c
         FROM observations
         WHERE ${LIVE} AND created_at >= date('now', '-130 days')${o.where}
         GROUP BY d
         ORDER BY d ASC`,
        ...o.args
      ).map((row) => ({
        day: asString(row.d),
        count: asNumber(row.c)
      }));

      const recent = all(
        `SELECT id, type, title, coalesce(project, '') AS project, created_at
         FROM observations
         WHERE ${LIVE}${o.where}
         ORDER BY created_at DESC, id DESC
         LIMIT 8`,
        ...o.args
      ).map((row) => ({
        id: asNumber(row.id),
        type: asString(row.type),
        title: asString(row.title),
        project: asString(row.project),
        createdAt: asString(row.created_at)
      }));

      let promptsCount = 0;
      try {
        promptsCount = countOf(`SELECT count(*) AS c FROM user_prompts WHERE 1=1${s.where}`, ...s.args);
      } catch {
        promptsCount = 0;
      }

      return {
        memories: countOf(`SELECT count(*) AS c FROM observations WHERE ${LIVE}${o.where}`, ...o.args),
        sessions: countOf(`SELECT count(*) AS c FROM sessions WHERE 1=1${s.where}`, ...s.args),
        pinned: countOf(`SELECT count(*) AS c FROM observations WHERE ${LIVE} AND pinned = 1${o.where}`, ...o.args),
        revisions: countOf(
          `SELECT coalesce(sum(revision_count - 1), 0) AS c FROM observations WHERE ${LIVE}${o.where}`,
          ...o.args
        ),
        prompts: promptsCount,
        weekMemories: countOf(
          `SELECT count(*) AS c FROM observations WHERE ${LIVE} AND created_at >= datetime('now', '-7 days')${o.where}`,
          ...o.args
        ),
        weekSessions: countOf(
          `SELECT count(*) AS c FROM sessions WHERE started_at >= datetime('now', '-7 days')${s.where}`,
          ...s.args
        ),
        byType,
        activity,
        recent,
        lastSession
      };
    },

    listObservations(query = {}): EngramObservationsPage {
      const o = projectClause(query.project);
      const typeFilter = (query.type ?? "").trim();
      const q = (query.q ?? "").trim();
      const limit = Math.max(1, Math.min(500, Math.floor(query.limit ?? 300)));

      let where = `${LIVE}${o.where}`;
      const args: SqlParam[] = [...o.args];

      if (q) {
        let ftsIds: number[] | null = null;
        if (q.length >= 3) {
          try {
            ftsIds = all(
              "SELECT rowid AS id FROM observations_fts WHERE observations_fts MATCH ? LIMIT 2000",
              `"${q.replace(/"/g, '""')}"`
            ).map((row) => asNumber(row.id));
          } catch {
            ftsIds = null;
          }
        }
        if (ftsIds !== null) {
          where += ` AND id IN (${ftsIds.length > 0 ? ftsIds.join(",") : "NULL"})`;
        } else {
          where += " AND (title LIKE ? OR content LIKE ? OR topic_key LIKE ?)";
          const like = `%${q}%`;
          args.push(like, like, like);
        }
      }

      const types = all(
        `SELECT type, count(*) AS c
         FROM observations
         WHERE ${where}
         GROUP BY type
         ORDER BY c DESC, type ASC`,
        ...args
      ).map((row) => ({
        type: asString(row.type),
        count: asNumber(row.c)
      }));

      const withType = typeFilter ? `${where} AND type = ?` : where;
      const withTypeArgs = typeFilter ? [...args, typeFilter] : args;

      const items = all(
        `SELECT id, type, title, substr(content, 1, 260) AS excerpt, coalesce(project, '') AS project,
                scope, topic_key, pinned, revision_count, session_id, created_at, updated_at
         FROM observations
         WHERE ${withType}
         ORDER BY pinned DESC, created_at DESC, id DESC
         LIMIT ?`,
        ...withTypeArgs,
        limit
      ).map((row) => ({
        id: asNumber(row.id),
        type: asString(row.type),
        title: asString(row.title),
        excerpt: asString(row.excerpt),
        project: asString(row.project),
        scope: asString(row.scope) || "project",
        topicKey: asNullableString(row.topic_key),
        pinned: Boolean(row.pinned),
        revisionCount: Math.max(1, asNumber(row.revision_count)),
        sessionId: asString(row.session_id),
        createdAt: asString(row.created_at),
        updatedAt: asString(row.updated_at)
      }));

      return {
        total: types.reduce((acc, item) => acc + item.count, 0),
        types,
        items
      };
    },

    getObservation(id: number): EngramObservationDetail | null {
      if (!Number.isInteger(id) || id <= 0) return null;
      const row = one(
        `SELECT id, sync_id, session_id, type, title, content, tool_name, coalesce(project, '') AS project,
                scope, topic_key, revision_count, duplicate_count, last_seen_at, pinned, created_at, updated_at
         FROM observations
         WHERE id = ? AND ${LIVE}`,
        id
      );
      if (!row) return null;

      const obs: EngramObservationFull = {
        id: asNumber(row.id),
        syncId: asNullableString(row.sync_id),
        sessionId: asString(row.session_id),
        type: asString(row.type),
        title: asString(row.title),
        content: asString(row.content),
        toolName: asNullableString(row.tool_name),
        project: asString(row.project),
        scope: asString(row.scope) || "project",
        topicKey: asNullableString(row.topic_key),
        revisionCount: Math.max(1, asNumber(row.revision_count)),
        duplicateCount: Math.max(1, asNumber(row.duplicate_count)),
        lastSeenAt: asNullableString(row.last_seen_at),
        pinned: Boolean(row.pinned),
        createdAt: asString(row.created_at),
        updatedAt: asString(row.updated_at)
      };

      const versions = safeAll(
        `SELECT version, title, content, created_at
         FROM observation_versions
         WHERE observation_id = ?
         ORDER BY version DESC`,
        obs.id
      ).map((v) => ({
        version: asNumber(v.version),
        title: asNullableString(v.title),
        content: asString(v.content),
        createdAt: asString(v.created_at)
      }));

      const sessionRow = one(
        "SELECT id, project, directory, started_at, ended_at, summary FROM sessions WHERE id = ?",
        obs.sessionId
      );
      const session: EngramSessionBrief | null = sessionRow
        ? {
            id: asString(sessionRow.id),
            project: asString(sessionRow.project),
            directory: asString(sessionRow.directory),
            startedAt: asString(sessionRow.started_at),
            endedAt: asNullableString(sessionRow.ended_at),
            summary: asNullableString(sessionRow.summary)
          }
        : null;

      const relations: EngramObservationRelation[] = obs.syncId
        ? safeAll(
            `SELECT o.id, o.type, o.title, r.relation, r.reason, r.confidence
             FROM memory_relations r
             JOIN observations o ON o.sync_id = CASE WHEN r.source_id = ? THEN r.target_id ELSE r.source_id END
             WHERE (r.source_id = ? OR r.target_id = ?)
               AND r.superseded_at IS NULL
               AND o.deleted_at IS NULL
               AND o.id <> ?`,
            obs.syncId,
            obs.syncId,
            obs.syncId,
            obs.id
          ).map((r) => ({
            id: asNumber(r.id),
            type: asString(r.type),
            title: asString(r.title),
            relation: asString(r.relation),
            reason: asNullableString(r.reason),
            confidence: asNullableNumber(r.confidence)
          }))
        : [];

      const sameTopic: EngramBriefObservation[] = obs.topicKey
        ? all(
            `SELECT o.id, o.type, o.title
             FROM observations o
             WHERE o.topic_key = ? AND o.id <> ? AND o.deleted_at IS NULL
             ORDER BY o.created_at DESC
             LIMIT 8`,
            obs.topicKey,
            obs.id
          ).map((r) => ({
            id: asNumber(r.id),
            type: asString(r.type),
            title: asString(r.title)
          }))
        : [];

      const sameSession: EngramBriefObservation[] = obs.sessionId
        ? all(
            `SELECT o.id, o.type, o.title
             FROM observations o
             WHERE o.session_id = ? AND o.id <> ? AND o.deleted_at IS NULL
             ORDER BY o.created_at DESC
             LIMIT 8`,
            obs.sessionId,
            obs.id
          ).map((r) => ({
            id: asNumber(r.id),
            type: asString(r.type),
            title: asString(r.title)
          }))
        : [];

      return { obs, versions, session, relations, sameTopic, sameSession };
    },

    listSessions(query = {}): EngramSessionRecord[] {
      const s = projectClause(query.project);
      const limit = Math.max(1, Math.min(300, Math.floor(query.limit ?? 150)));
      const rows = all(
        `SELECT id, project, directory, started_at, ended_at, summary
         FROM sessions
         WHERE 1=1${s.where}
         ORDER BY started_at DESC
         LIMIT ?`,
        ...s.args,
        limit
      );
      if (rows.length === 0) return [];

      const records: EngramSessionRecord[] = rows.map((row) => ({
        id: asString(row.id),
        project: asString(row.project),
        directory: asString(row.directory),
        startedAt: asString(row.started_at),
        endedAt: asNullableString(row.ended_at),
        summary: asNullableString(row.summary),
        prompts: [],
        observations: []
      }));
      const byId = new Map(records.map((rec) => [rec.id, rec]));
      const ids = records.map((rec) => rec.id);
      const placeholders = ids.map(() => "?").join(",");

      for (const p of safeAll(
        `SELECT session_id, content, created_at FROM user_prompts WHERE session_id IN (${placeholders}) ORDER BY created_at ASC`,
        ...ids
      )) {
        const target = byId.get(asString(p.session_id));
        if (target) {
          target.prompts.push({ content: asString(p.content), createdAt: asString(p.created_at) });
        }
      }

      for (const m of all(
        `SELECT session_id, id, type, title FROM observations WHERE session_id IN (${placeholders}) AND ${LIVE} ORDER BY created_at ASC`,
        ...ids
      )) {
        const target = byId.get(asString(m.session_id));
        if (target) {
          target.observations.push({
            id: asNumber(m.id),
            type: asString(m.type),
            title: asString(m.title)
          });
        }
      }

      return records;
    },

    getGraph(project?: string | null): EngramGraphData {
      const o = projectClause(project);
      const rawNodes = all(
        `SELECT id, sync_id, type, title, coalesce(project, '') AS project, topic_key, session_id, created_at
         FROM observations
         WHERE ${LIVE}${o.where}
         ORDER BY created_at DESC, id DESC
         LIMIT 250`,
        ...o.args
      );
      const bySync = new Map<string, number>();
      for (const row of rawNodes) {
        const syncId = asNullableString(row.sync_id);
        if (syncId) bySync.set(syncId, asNumber(row.id));
      }

      const seen = new Set<string>();
      const edges: EngramGraphEdge[] = [];
      const addEdge = (a: number | undefined, b: number | undefined, kind: EngramGraphEdge["kind"], label: string) => {
        if (a === undefined || b === undefined || a === b) return;
        const key = a < b ? `${a}-${b}` : `${b}-${a}`;
        if (seen.has(key)) return;
        seen.add(key);
        edges.push({ a, b, kind, label });
      };

      for (const r of safeAll(
        "SELECT source_id, target_id, relation FROM memory_relations WHERE superseded_at IS NULL"
      )) {
        addEdge(bySync.get(asString(r.source_id)), bySync.get(asString(r.target_id)), "relation", asString(r.relation));
      }

      const chain = (field: "topic_key" | "session_id", kind: "topic" | "session", label: string) => {
        const groups = new Map<string, number[]>();
        for (const row of rawNodes) {
          const val = asNullableString(row[field]);
          if (!val) continue;
          let list = groups.get(val);
          if (!list) {
            list = [];
            groups.set(val, list);
          }
          list.push(asNumber(row.id));
        }
        for (const ids of groups.values()) {
          for (let i = 1; i < ids.length; i += 1) {
            addEdge(ids[i - 1], ids[i], kind, label);
          }
        }
      };

      chain("topic_key", "topic", "mismo tema");
      chain("session_id", "session", "misma sesión");

      const nodes: EngramGraphNode[] = rawNodes.map((row) => ({
        id: asNumber(row.id),
        type: asString(row.type),
        title: asString(row.title),
        project: asString(row.project),
        topicKey: asNullableString(row.topic_key),
        createdAt: asString(row.created_at)
      }));

      return { nodes, edges };
    },

    dispose(): void {
      if (db) {
        try {
          db.close();
        } catch {
          // ignore
        }
        db = null;
      }
    }
  };
}
