import { resolveSyncConfig } from "../shared/config.js";
import { createSyncDaemon } from "../helper/index.js";

/**
 * Entry point of the local sync daemon.
 *
 * The Pi extension auto-starts this when it needs to publish and no daemon
 * answers; the operator can also run it by hand. It refuses to listen without
 * a device token, so a tokenless start fails closed instead of serving every
 * session's cwds and pending approvals to any local process.
 */
async function main(): Promise<void> {
  const config = resolveSyncConfig();
  const daemon = createSyncDaemon({ config });
  try {
    const { base, close } = await daemon.start();
    console.log(`pi-session-sync listening at ${base}`);
    const shutdown = () => {
      void close().finally(() => process.exit(0));
    };
    process.on("SIGINT", shutdown);
    process.on("SIGTERM", shutdown);
  } catch (error) {
    console.error(`pi-session-sync: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}

void main();
