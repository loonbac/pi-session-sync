import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { resolveSyncConfig, type SyncConfig } from "../shared/config.js";
import { createSessionRegistry, type SessionRegistry } from "../sync/registry.js";
import { createSyncServer } from "../sync/server.js";
import { defaultSubagentTasksDirectory, liveSubagentCount } from "../sync/subagents.js";

export interface SyncDaemonOptions {
  config?: SyncConfig;
  registry?: SessionRegistry;
  tasksDirectory?: string;
  subagentCount?: () => number;
}

export interface RunningDaemon {
  base: string;
  close(): Promise<void>;
}

/**
 * The local daemon: registry plus HTTP surface plus subagent count.
 *
 * It refuses to listen without a device token: session cwds and pending
 * approvals are not public, and an unauthenticated daemon would let any local
 * process invent sessions or read what every session is waiting on.
 */
export function createSyncDaemon(options: SyncDaemonOptions = {}) {
  const config = options.config ?? resolveSyncConfig();
  const registry = options.registry ?? createSessionRegistry({ sessionTtlMs: config.sessionTtlMs });
  const tasksDirectory = options.tasksDirectory ?? config.subagentTasksDir ?? defaultSubagentTasksDirectory();
  const subagentCount = options.subagentCount ?? (() => liveSubagentCount(tasksDirectory));

  return {
    async start(): Promise<RunningDaemon> {
      if (!config.hasToken) {
        throw new Error("pi-session-sync: refusing to serve without a device token (PI_SYNC_TOKEN)");
      }
      const server: Server = createSyncServer({ registry, token: config.deviceToken, subagentCount });
      await new Promise<void>((resolve, reject) => {
        server.once("listening", () => resolve());
        server.once("error", reject);
        server.listen(config.serverPort, config.serverHost);
      });
      const address = server.address() as AddressInfo;
      const base = `http://${address.address}:${address.port}`;
      let closed = false;
      return {
        base,
        close: () => {
          if (closed) return Promise.resolve();
          closed = true;
          return new Promise<void>((resolve, reject) => {
            server.close((error) => (error ? reject(error) : resolve()));
          });
        }
      };
    }
  };
}
