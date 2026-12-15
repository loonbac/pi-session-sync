import net from "node:net";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomBytes } from "node:crypto";
import type { ControlCommand, ControlResponseFrame } from "../shared/types.js";

export type CommandHandlerResult = boolean | { ok: boolean; error?: string } | void;

export interface ControlServerOptions {
  sessionId: string;
  onCommand: (
    command: ControlCommand,
    model?: { provider: string; id: string }
  ) => Promise<CommandHandlerResult> | CommandHandlerResult;
  dir?: string;
}

const ADMITTED_COMMANDS: ReadonlySet<string> = new Set(["abort", "set-model", "compact", "reload"]);

function validModelFrame(value: unknown): { provider: string; id: string } | null {
  if (!isRecord(value)) return null;
  const { provider, id } = value;
  if (typeof provider !== "string" || provider.length === 0 || provider.length > 256) return null;
  if (typeof id !== "string" || id.length === 0 || id.length > 256) return null;
  return { provider, id };
}

export interface ControlServer {
  endpoint: string;
  stop: () => void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/**
 * Owns the per-session Unix domain socket control channel.
 *
 * Listens in a private per-uid directory (0700) with socket permissions (0600).
 * A random capability token in the socket filename ensures only processes with
 * access to the endpoint can issue control requests.
 */
export function startControlServer(options: ControlServerOptions): Promise<ControlServer> {
  const { sessionId, onCommand } = options;
  const uid = typeof process.getuid === "function" ? process.getuid() : 0;
  const baseDir = options.dir ?? path.join(os.tmpdir(), `pi-sync-control-${uid}`);

  try {
    fs.mkdirSync(baseDir, { recursive: true, mode: 0o700 });
    fs.chmodSync(baseDir, 0o700);
  } catch {
    // Directory might already exist
  }

  const token = randomBytes(16).toString("hex");
  // Bounded socket path to stay well within Unix 108-byte sockaddr_un limit
  const prefix = sessionId.slice(0, 32).replace(/[^a-zA-Z0-9_-]/g, "_");
  const endpoint = path.join(baseDir, `${prefix}-${token}.sock`);

  try {
    if (fs.existsSync(endpoint)) {
      fs.unlinkSync(endpoint);
    }
  } catch {
    // Ignore cleanup error
  }

  const activeSockets = new Set<net.Socket>();

  const server = net.createServer((socket) => {
    activeSockets.add(socket);
    socket.on("error", () => {
      // Socket error never crashes Pi
    });
    socket.on("close", () => {
      activeSockets.delete(socket);
    });

    let buffer = "";
    let responded = false;

    const reply = (res: ControlResponseFrame): void => {
      if (responded) return;
      responded = true;
      try {
        socket.write(`${JSON.stringify(res)}\n`, () => {
          socket.end();
        });
      } catch {
        socket.destroy();
      }
    };

    socket.on("data", async (chunk: Buffer) => {
      buffer += chunk.toString("utf8");
      const newline = buffer.indexOf("\n");
      if (newline < 0) {
        if (buffer.length > 65536) {
          reply({ version: 1, kind: "control-result", id: "", ok: false, error: "invalid_frame" });
        }
        return;
      }

      const line = buffer.slice(0, newline).trim();
      let frame: unknown;
      try {
        frame = JSON.parse(line);
      } catch {
        reply({ version: 1, kind: "control-result", id: "", ok: false, error: "invalid_frame" });
        return;
      }

      if (
        !isRecord(frame) ||
        frame.version !== 1 ||
        frame.kind !== "control" ||
        typeof frame.id !== "string" ||
        frame.id.length === 0 ||
        typeof frame.command !== "string"
      ) {
        const id = isRecord(frame) && typeof frame.id === "string" ? frame.id : "";
        reply({ version: 1, kind: "control-result", id, ok: false, error: "invalid_frame" });
        return;
      }

      if (!ADMITTED_COMMANDS.has(frame.command)) {
        reply({ version: 1, kind: "control-result", id: frame.id, ok: false, error: "invalid_frame" });
        return;
      }

      const model = validModelFrame(frame.model);
      if (frame.command === "set-model" && model === null) {
        reply({ version: 1, kind: "control-result", id: frame.id, ok: false, error: "invalid_frame" });
        return;
      }

      try {
        const result = await onCommand(frame.command as ControlCommand, model ?? undefined);
        if (result === false) {
          reply({ version: 1, kind: "control-result", id: frame.id, ok: false, error: "rejected" });
        } else if (isRecord(result) && result.ok === false) {
          reply({
            version: 1,
            kind: "control-result",
            id: frame.id,
            ok: false,
            error: typeof result.error === "string" ? result.error : "rejected"
          });
        } else {
          reply({ version: 1, kind: "control-result", id: frame.id, ok: true });
        }
      } catch (err: unknown) {
        const reason = err instanceof Error ? err.message : "error";
        reply({ version: 1, kind: "control-result", id: frame.id, ok: false, error: reason });
      }
    });
  });

  server.on("error", () => {
    // Server error never crashes Pi
  });

  const unlinkEndpoint = (): void => {
    try {
      if (fs.existsSync(endpoint)) fs.unlinkSync(endpoint);
    } catch {}
  };

  // El endpoint no debe sobrevivir al proceso: un Pi que muere sin llegar a
  // session_shutdown dejaría en /tmp un socket muerto con un token que ya
  // nadie puede usar, y el directorio se llenaría de fantasmas.
  const onExit = (): void => unlinkEndpoint();
  process.once("exit", onExit);

  const stop = (): void => {
    for (const sock of activeSockets) {
      try {
        sock.destroy();
      } catch {}
    }
    activeSockets.clear();
    try {
      server.close();
    } catch {}
    unlinkEndpoint();
    process.off("exit", onExit);
  };

  return new Promise<ControlServer>((resolve, reject) => {
    server.listen(endpoint, () => {
      try {
        fs.chmodSync(endpoint, 0o600);
      } catch {}
      // El canal de control nunca debe sostener a Pi con vida: si el proceso
      // solo espera por este listener, puede terminar. Sin esto, un test o un
      // Pi sin trabajo pendiente se queda colgado para siempre.
      server.unref();
      resolve({ endpoint, stop });
    });
    server.once("error", reject);
  });
}
