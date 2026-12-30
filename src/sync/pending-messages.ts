import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { InboxSender } from "../shared/types.js";

/**
 * A durable pending message waiting for a specific Pi session to reconnect.
 * Strictly scoped to `sessionId`: never delivered to any other session.
 */
export interface PendingMessageRecord {
  id: string;
  sessionId: string;
  message: string;
  createdAt: number;
  sender?: InboxSender;
}

export interface PendingMessageStoreOptions {
  /** Path to the persisted JSON file (default `$stateDir/pending-messages.json`). */
  file: string;
}

export interface PendingMessageStore {
  enqueue(input: { sessionId: string; message: string; sender?: InboxSender }): PendingMessageRecord;
  list(sessionId: string): PendingMessageRecord[];
  remove(id: string): boolean;
  count(sessionId?: string): number;
}

interface PendingMessagesFile {
  messages: PendingMessageRecord[];
}

function isValidSender(value: unknown): value is InboxSender {
  if (typeof value !== "object" || value === null) return false;
  const sender = value as Record<string, unknown>;
  if (typeof sender.sessionId !== "string" || sender.sessionId.length === 0) return false;
  if (sender.name !== undefined && typeof sender.name !== "string") return false;
  if (sender.host !== undefined && typeof sender.host !== "string") return false;
  return true;
}

function isPendingMessageRecord(value: unknown): value is PendingMessageRecord {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.id === "string" && record.id.length > 0 &&
    typeof record.sessionId === "string" && record.sessionId.length > 0 &&
    typeof record.message === "string" && record.message.trim().length > 0 &&
    typeof record.createdAt === "number" && Number.isFinite(record.createdAt) &&
    (record.sender === undefined || isValidSender(record.sender))
  );
}

/**
 * Durable per-session pending message store backed by an atomically written
 * private JSON file (`0700` dir / `0600` file).
 */
export function createPendingMessageStore(options: PendingMessageStoreOptions): PendingMessageStore {
  const { file } = options;

  function load(): PendingMessageRecord[] {
    let raw: string;
    try {
      raw = readFileSync(file, "utf8");
    } catch {
      return [];
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return [];
    }
    if (typeof parsed !== "object" || parsed === null || !Array.isArray((parsed as PendingMessagesFile).messages)) {
      return [];
    }
    const seen = new Set<string>();
    const records: PendingMessageRecord[] = [];
    for (const entry of (parsed as PendingMessagesFile).messages) {
      if (!isPendingMessageRecord(entry) || seen.has(entry.id)) continue;
      seen.add(entry.id);
      records.push({
        id: entry.id,
        sessionId: entry.sessionId,
        message: entry.message,
        createdAt: entry.createdAt,
        ...(entry.sender ? { sender: { ...entry.sender } } : {})
      });
    }
    return records;
  }

  function persist(messages: PendingMessageRecord[]): void {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`;
    writeFileSync(tmp, JSON.stringify({ messages } satisfies PendingMessagesFile, null, 2), { mode: 0o600 });
    renameSync(tmp, file);
  }

  let messages: PendingMessageRecord[] = load();

  return {
    enqueue(input: { sessionId: string; message: string; sender?: InboxSender }): PendingMessageRecord {
      const record: PendingMessageRecord = {
        id: randomUUID(),
        sessionId: input.sessionId,
        message: input.message,
        createdAt: Date.now(),
        ...(input.sender ? { sender: { ...input.sender } } : {})
      };
      messages = [...messages, record];
      persist(messages);
      return { ...record, ...(record.sender ? { sender: { ...record.sender } } : {}) };
    },

    list(sessionId: string): PendingMessageRecord[] {
      return messages
        .filter((record) => record.sessionId === sessionId)
        .sort((a, b) => a.createdAt - b.createdAt)
        .map((record) => ({ ...record, ...(record.sender ? { sender: { ...record.sender } } : {}) }));
    },

    remove(id: string): boolean {
      const index = messages.findIndex((record) => record.id === id);
      if (index < 0) return false;
      messages.splice(index, 1);
      persist(messages);
      return true;
    },

    count(sessionId?: string): number {
      if (sessionId === undefined) return messages.length;
      return messages.filter((record) => record.sessionId === sessionId).length;
    }
  };
}
