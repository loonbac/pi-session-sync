import assert from "node:assert/strict";
import { describe, it } from "node:test";
import extension from "../src/extension/index.js";
import { forwardControl } from "../src/sync/forward.js";
import type { SessionPublish } from "../src/shared/types.js";

function createFakePiHost() {
  const handlers = new Map<string, Array<(event: unknown, ctx: unknown) => Promise<void> | void>>();
  const published: SessionPublish[] = [];
  const origFetch = globalThis.fetch;

  globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
    if (typeof init?.body === "string") {
      try {
        const parsed = JSON.parse(init.body) as SessionPublish;
        if (parsed.app === "pi-session-sync") published.push(parsed);
      } catch {
        // ignore non-publish payloads
      }
    }
    return new Response("{}", { status: 200 });
  }) as typeof fetch;

  const pi = {
    on(event: string, handler: (event: unknown, ctx: unknown) => Promise<void> | void) {
      const list = handlers.get(event) ?? [];
      list.push(handler);
      handlers.set(event, list);
    },
    events: {
      on() {},
      emit() {}
    }
  };

  return {
    pi,
    published,
    async emit(event: string, payload: unknown, ctx: unknown) {
      for (const h of handlers.get(event) ?? []) {
        await h(payload, ctx);
      }
    },
    restore() {
      globalThis.fetch = origFetch;
    }
  };
}

describe("extension UI bridge (confirm, select, input)", () => {
  it("bridges ctx.ui.select to approvals and resolves from web /answer in ApprovalCard format", async () => {
    const prevToken = process.env.PI_SYNC_TOKEN;
    process.env.PI_SYNC_TOKEN = "test-token-ui-bridge";
    const host = createFakePiHost();
    let terminalAborted = false;

    const ctx = {
      cwd: "/tmp/hyperemia",
      hasUI: true,
      mode: "rpc",
      model: { provider: "opencode-go", id: "muse-ember-1.1" },
      sessionManager: {
        getSessionId: () => "sess-select-1",
        getSessionName: () => "Hyperemia"
      },
      ui: {
        confirm: async () => new Promise<boolean>(() => {}),
        select: async (_title: string, _options: string[], opts?: { signal?: AbortSignal }) =>
          new Promise<string | undefined>((resolve) => {
            opts?.signal?.addEventListener("abort", () => {
              terminalAborted = true;
              resolve(undefined);
            });
          }),
        input: async () => new Promise<string | undefined>(() => {})
      }
    };

    try {
      extension(host.pi as never);
      await host.emit("session_start", {}, ctx);
      const endpoint = host.published.at(-1)?.control?.endpoint;
      assert.ok(endpoint, "control endpoint should be published");

      const title = "Allow git push?\ngit push origin wallpaper-daemon";
      const choices = ["Allow once", "Allow for this session", "Deny"];
      const selectPromise = ctx.ui.select(title, choices);

      // Give publishCurrent a tick to run.
      await new Promise((r) => setTimeout(r, 15));
      const latest = host.published.at(-1);
      assert.ok(latest, "should have published approval");
      assert.equal(latest.approvals.length, 1);
      assert.equal(latest.approvals[0]!.kind, "select");
      assert.equal(latest.approvals[0]!.summary, "Allow git push?");
      assert.equal(latest.approvals[0]!.message, "git push origin wallpaper-daemon");
      assert.deepEqual(latest.approvals[0]!.questions, [
        { q: title, type: "radio", options: choices }
      ]);

      // Answer using ApprovalCard's `${question.q}: ${label}` format.
      await forwardControl(endpoint, "answer", { text: `${title}: Allow once` });
      const chosen = await selectPromise;
      assert.equal(chosen, "Allow once");
      assert.equal(terminalAborted, true, "terminal select should be aborted once web answers");

      await new Promise((r) => setTimeout(r, 15));
      assert.equal(host.published.at(-1)?.approvals.length, 0, "approval should clear after resolution");
    } finally {
      await host.emit("session_shutdown", {}, ctx);
      host.restore();
      if (prevToken === undefined) delete process.env.PI_SYNC_TOKEN;
      else process.env.PI_SYNC_TOKEN = prevToken;
    }
  });

  it("bridges ctx.ui.input to approvals and resolves typed answer from web", async () => {
    const prevToken = process.env.PI_SYNC_TOKEN;
    process.env.PI_SYNC_TOKEN = "test-token-ui-bridge";
    const host = createFakePiHost();

    const ctx = {
      cwd: "/tmp/hyperemia",
      hasUI: true,
      mode: "rpc",
      model: { provider: "opencode-go", id: "muse-ember-1.1" },
      sessionManager: {
        getSessionId: () => "sess-input-1",
        getSessionName: () => "Hyperemia"
      },
      ui: {
        confirm: async () => new Promise<boolean>(() => {}),
        select: async () => new Promise<string | undefined>(() => {}),
        input: async (_title: string, _placeholder?: string, opts?: { signal?: AbortSignal }) =>
          new Promise<string | undefined>((resolve) => {
            opts?.signal?.addEventListener("abort", () => resolve(undefined));
          })
      }
    };

    try {
      extension(host.pi as never);
      await host.emit("session_start", {}, ctx);
      const endpoint = host.published.at(-1)?.control?.endpoint;
      assert.ok(endpoint);

      const inputPromise = ctx.ui.input("New profile name", "e.g. deep-work");
      await new Promise((r) => setTimeout(r, 15));
      const latest = host.published.at(-1);
      assert.equal(latest?.approvals.length, 1);
      assert.equal(latest?.approvals[0]?.kind, "input");
      assert.equal(latest?.approvals[0]?.summary, "New profile name");

      await forwardControl(endpoint, "answer", { text: "New profile name: deep-work" });
      const value = await inputPromise;
      assert.equal(value, "deep-work");
    } finally {
      await host.emit("session_shutdown", {}, ctx);
      host.restore();
      if (prevToken === undefined) delete process.env.PI_SYNC_TOKEN;
      else process.env.PI_SYNC_TOKEN = prevToken;
    }
  });

  it("abort command cancels a pending ctx.ui.select prompt and calls ctx.abort", async () => {
    const prevToken = process.env.PI_SYNC_TOKEN;
    process.env.PI_SYNC_TOKEN = "test-token-ui-bridge";
    const host = createFakePiHost();
    let ctxAborted = false;

    const ctx = {
      cwd: "/tmp/hyperemia",
      hasUI: true,
      mode: "rpc",
      model: { provider: "opencode-go", id: "muse-ember-1.1" },
      abort: async () => {
        ctxAborted = true;
      },
      sessionManager: {
        getSessionId: () => "sess-abort-select",
        getSessionName: () => "Hyperemia"
      },
      ui: {
        select: async (_title: string, _options: string[], opts?: { signal?: AbortSignal }) =>
          new Promise<string | undefined>((resolve) => {
            opts?.signal?.addEventListener("abort", () => resolve(undefined));
          })
      }
    };

    try {
      extension(host.pi as never);
      await host.emit("session_start", {}, ctx);
      const endpoint = host.published.at(-1)?.control?.endpoint;
      assert.ok(endpoint);

      const selectPromise = ctx.ui.select("Allow git push?", ["Allow once", "Deny"]);
      await new Promise((r) => setTimeout(r, 15));
      assert.equal(host.published.at(-1)?.approvals.length, 1);

      await forwardControl(endpoint, "abort");
      const result = await selectPromise;
      assert.equal(result, undefined);
      assert.equal(ctxAborted, true);
    } finally {
      await host.emit("session_shutdown", {}, ctx);
      host.restore();
      if (prevToken === undefined) delete process.env.PI_SYNC_TOKEN;
      else process.env.PI_SYNC_TOKEN = prevToken;
    }
  });
});
