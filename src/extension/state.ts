import { resolveSyncConfig } from "../shared/config.js";
import type {
  LivePartial,
  SessionActivity,
  SessionApproval,
  SessionCommandInfo,
  SessionModelInfo,
  SessionPublish
} from "../shared/types.js";

/** Structural view of a Pi model as the extension reads it from its ctx. */
export interface ModelLikeView {
  provider: string;
  id: string;
  name?: string;
  contextWindow?: number;
}

export interface ModelCatalogView {
  scopedModels?: readonly { model: ModelLikeView }[];
  modelRegistry?: {
    getAvailable?: () => readonly ModelLikeView[];
    getAll?: () => readonly ModelLikeView[];
  };
}

/**
 * The model catalog this session offers the phone (T3): the scoped set when
 * the session has one, otherwise every available model. Undefined when the
 * ctx exposes neither — the selector must not invent a list.
 */
export function collectSessionModels(view: ModelCatalogView): SessionModelInfo[] | undefined {
  const source: readonly ModelLikeView[] =
    view.scopedModels && view.scopedModels.length > 0
      ? view.scopedModels.map((entry) => entry.model)
      : (view.modelRegistry?.getAvailable?.() ?? view.modelRegistry?.getAll?.() ?? []);
  if (source.length === 0) return undefined;
  const seen = new Set<string>();
  const models: SessionModelInfo[] = [];
  for (const model of source) {
    if (!model || typeof model.provider !== "string" || typeof model.id !== "string") continue;
    const key = `${model.provider}/${model.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const contextWindow =
      typeof model.contextWindow === "number" && Number.isFinite(model.contextWindow) && model.contextWindow > 0
        ? model.contextWindow
        : undefined;
    models.push({
      provider: model.provider,
      id: model.id,
      ...(typeof model.name === "string" && model.name.length > 0 ? { name: model.name } : {}),
      ...(contextWindow !== undefined ? { contextWindow } : {})
    });
  }
  return models.length > 0 ? models : undefined;
}

/** Structural view of one command as ctx.getCommands() reports it. */
export interface CommandLikeView {
  name: string;
  description?: string;
  source: string;
}

export interface CommandCatalogView {
  getCommands?: () => readonly CommandLikeView[];
}

/**
 * The slash commands this session offers (T5), deduped by name. Undefined
 * when the ctx exposes none — the phone menu must not invent commands.
 */
export function collectSessionCommands(view: CommandCatalogView): SessionCommandInfo[] | undefined {
  const source = view.getCommands?.() ?? [];
  const seen = new Set<string>();
  const commands: SessionCommandInfo[] = [];
  for (const command of source) {
    if (!command || typeof command.name !== "string") continue;
    const name = command.name.trim();
    if (name.length === 0 || /\s/.test(name) || seen.has(name)) continue;
    seen.add(name);
    const sourceName =
      typeof command.source === "string" && command.source.length > 0 ? command.source : "extension";
    commands.push(
      typeof command.description === "string" && command.description.length > 0
        ? { name, description: command.description, source: sourceName }
        : { name, source: sourceName }
    );
  }
  return commands.length > 0 ? commands : undefined;
}

/**
 * What this session looks like to the PWA.
 *
 * Keeps the latest normalized snapshot: identity once, activity as it changes.
 * Approvals are the session's own pending questions — the only ones it can see,
 * because pending consents live in this process's memory and no other session's
 * extension can read them.
 */
export class SessionState {
  private snapshot: SessionPublish = {
    app: "pi-session-sync",
    sessionId: "",
    name: "unnamed",
    cwd: "",
    provider: "unknown",
    model: "unknown",
    activity: "starting",
    startedAt: Math.floor(Date.now() / 1000),
    approvals: []
  };

  startSession(partial: Partial<SessionPublish> = {}): SessionPublish {
    this.snapshot = {
      ...this.snapshot,
      ...partial,
      app: "pi-session-sync",
      activity: partial.activity ?? "starting",
      startedAt: partial.startedAt ?? Math.floor(Date.now() / 1000),
      approvals: partial.approvals ?? []
    };
    delete this.snapshot.livePartial;
    return this.view();
  }

  update(partial: Partial<SessionPublish>): SessionPublish {
    this.snapshot = { ...this.snapshot, ...partial, app: "pi-session-sync" };
    return this.view();
  }

  setActivity(activity: SessionActivity): SessionPublish {
    return this.update({ activity });
  }

  setApprovals(approvals: SessionApproval[]): SessionPublish {
    return this.update({ approvals });
  }

  setLivePartial(livePartial?: LivePartial): SessionPublish {
    if (livePartial) {
      this.snapshot = { ...this.snapshot, livePartial };
    } else {
      const next = { ...this.snapshot };
      delete next.livePartial;
      this.snapshot = next;
    }
    return this.view();
  }

  view(): SessionPublish {
    const copy: SessionPublish = {
      ...this.snapshot,
      approvals: [...this.snapshot.approvals]
    };
    if (this.snapshot.livePartial) {
      copy.livePartial = { ...this.snapshot.livePartial };
    }
    if (this.snapshot.models) {
      copy.models = this.snapshot.models.map((model) => ({ ...model }));
    }
    if (this.snapshot.commands) {
      copy.commands = this.snapshot.commands.map((command) => ({ ...command }));
    }
    return copy;
  }
}

/** How long an open session waits between reports, in milliseconds. */
export function heartbeatMs(): number {
  return resolveSyncConfig().heartbeatMs;
}
