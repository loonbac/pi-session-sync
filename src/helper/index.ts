import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { resolveSyncConfig, type SyncConfig } from "../shared/config.js";
import { createSessionRegistry, type SessionRegistry } from "../sync/registry.js";
import { createSyncServer, resumePersistentHomeSessions } from "../sync/server.js";
import { createWorkspaceStore } from "../sync/workspaces.js";
import { createSessionManager } from "../sync/session-manager.js";
import { createCloudflareAccessVerifier } from "../sync/cloudflare-access.js";
import { createWebPushService, type WebPushService } from "../sync/web-push.js";
import { createQuotaTracker } from "../sync/quota-tracker.js";
import { createPluginUpdater, type PluginUpdater } from "../sync/plugin-updater.js";
import { createPendingMessageStore } from "../sync/pending-messages.js";
import { createClientErrorLog, formatClientErrorLogLine } from "../sync/client-errors.js";
import { createEngramReader, type EngramReader } from "../sync/engram.js";
import { createBrowserBridge, type BrowserBridge } from "../sync/browser.js";
import { defaultSubagentTasksDirectory, listSubagents, liveSubagentCount } from "../sync/subagents.js";
import type { SubagentSummary } from "../shared/types.js";
import { existsSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export interface SyncDaemonOptions {
  config?: SyncConfig;
  registry?: SessionRegistry;
  tasksDirectory?: string;
  subagentCount?: () => number;
  listSubagents?: (options?: { limit?: number; parentSessionId?: string; activeOnly?: boolean }) => SubagentSummary[];
  /**
   * Directory with the PWA shell, served same-origin without a token.
   * Defaults to the packaged `pwa/` next to this module when it exists;
   * unset, the daemon is API-only.
   */
  pwaDir?: string;
  /** Optional Web Push service override (used by tests); defaults to `config.stateDir`. */
  webPush?: WebPushService;
  /** Optional plugin updater override (used by tests). */
  pluginUpdater?: PluginUpdater;
  /** Optional read-only Engram SQLite reader override (used by tests). */
  engramReader?: EngramReader;
  /** Optional CDP live browser bridge override (used by tests). */
  browserBridge?: BrowserBridge;
}

/**
 * The packaged shell, when this copy of the code ships one.
 *
 * Resolved from this module's own location rather than the working directory,
 * so the daemon serves its shell no matter where it is started from. Missing,
 * it is simply absent: the daemon stays API-only instead of serving surprises.
 */
function defaultPwaDir(): string | undefined {
  try {
    const candidate = resolve(dirname(fileURLToPath(import.meta.url)), "../../pwa");
    if (existsSync(candidate) && statSync(candidate).isDirectory()) return candidate;
  } catch {
    // Unresolvable location is not a shell: API-only, like a bare checkout.
  }
  return undefined;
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
  const readSubagents =
    options.listSubagents ??
    ((query?: { limit?: number; parentSessionId?: string; activeOnly?: boolean }) => listSubagents(tasksDirectory, query));

  return {
    async start(): Promise<RunningDaemon> {
      if (!config.hasToken) {
        throw new Error("pi-session-sync: refusing to serve without a device token (PI_SYNC_TOKEN)");
      }
      let cloudflareAccess: ReturnType<typeof createCloudflareAccessVerifier> | undefined;
      switch (config.cloudflareAccess.kind) {
        case "invalid":
          throw new Error(
            `pi-session-sync: invalid Cloudflare Access configuration (${config.cloudflareAccess.reason})`
          );
        case "enabled":
          cloudflareAccess = createCloudflareAccessVerifier({
            teamDomain: config.cloudflareAccess.teamDomain,
            aud: config.cloudflareAccess.aud
          });
          break;
        case "disabled":
          break;
      }
      const pwaDir = (options.pwaDir ?? process.env.PI_SYNC_PWA_DIR?.trim()) || defaultPwaDir();
      const webPush =
        options.webPush ??
        createWebPushService({
          vapidFilePath: join(config.stateDir, "vapid.json"),
          subscriptionsFilePath: join(config.stateDir, "push-subscriptions.json"),
          subject: config.vapidSubject
        });
      const sessionManager = createSessionManager({ piBin: config.piBin, baseEnv: process.env });
      const quotaTracker = createQuotaTracker({ agyBin: config.agyBin });
      const pluginUpdater =
        options.pluginUpdater ??
        createPluginUpdater({
          checkIntervalMs: config.pluginCheckIntervalMs,
          piBin: config.piBin,
          sessionManager,
          onSessionsRetired: (ids) => {
            for (const id of ids) registry.retire(id);
          }
        });
      const engramReader = options.engramReader ?? createEngramReader();
      const browserBridge =
        options.browserBridge ??
        createBrowserBridge({
          ...(config.browserCdpUrl ? { cdpUrl: config.browserCdpUrl } : {}),
          ...(config.browserCdpToken ? { token: config.browserCdpToken } : {})
        });
      const pendingMessages = createPendingMessageStore({
        file: join(config.stateDir, "pending-messages.json")
      });
      const clientErrorLog = createClientErrorLog({
        file: join(config.stateDir, "client-errors.jsonl"),
        onRecord: (record) => console.warn(formatClientErrorLogLine(record))
      });
      const server: Server = createSyncServer({
        registry,
        token: config.deviceToken,
        subagentCount,
        listSubagents: readSubagents,
        webPush,
        quotaTracker,
        pluginUpdater,
        engramReader,
        browserBridge,
        pendingMessages,
        clientErrorLog,
        homeAgentFile: join(config.stateDir, "home-agent.json"),
        // S2-S3: los hijos Pi que este daemon lanza y los workspaces que la
        // PWA gestiona. El entorno del proceso lleva PI_SYNC_HOST/PORT/TOKEN,
        // así que cada hijo hereda la publicación de vuelta a este daemon.
        fsRoot: config.fsRoot,
        workspaces: createWorkspaceStore({ file: config.workspacesFile }),
        sessionManager,
        autoAnswerReversible: config.autoAnswerReversible,
        ...(cloudflareAccess ? { cloudflareAccess } : {}),
        ...(pwaDir ? { assetsDir: pwaDir } : {})
      });
      await new Promise<void>((resolve, reject) => {
        server.once("listening", () => resolve());
        server.once("error", reject);
        server.listen(config.serverPort, config.serverHost);
      });
      const address = server.address() as AddressInfo;
      const base = `http://${address.address}:${address.port}`;
      pluginUpdater.startBackgroundCheck();
      void resumePersistentHomeSessions(sessionManager, join(config.stateDir, "home-agent.json"))
        .then((resumed) => {
          if (resumed.length > 0) {
            console.warn(`[home-agent] auto-resumed persistent sessions: ${resumed.join(", ")}`);
          }
        })
        .catch((error: unknown) => {
          console.warn("[home-agent] auto-resume failed:", error instanceof Error ? error.message : error);
        });
      let closed = false;
      return {
        base,
        close: () => {
          if (closed) return Promise.resolve();
          closed = true;
          quotaTracker.dispose();
          pluginUpdater.dispose();
          engramReader.dispose();
          browserBridge.dispose();
          // S2: al apagarse el daemon se cierran todos los hijos gestionados.
          const childrenStopped = sessionManager.stopAll().catch(() => undefined);
          return Promise.all([
            new Promise<void>((resolve, reject) => {
              server.close((error) => (error ? reject(error) : resolve()));
              // In-flight requests get a short grace period to finish; anything
              // still open after it (an SSE stream never ends on its own) would
              // otherwise hold the stop until systemd SIGKILLs at TimeoutStopSec.
              const force = setTimeout(() => server.closeAllConnections(), 1000);
              force.unref();
              server.once("close", () => clearTimeout(force));
            }),
            childrenStopped
          ]).then(() => undefined);
        }
      };
    }
  };
}
