import { spawn as defaultSpawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";

export type SessionManagerErrorCode = "conflict" | "not_found" | "spawn_failed";

export class SessionManagerError extends Error {
  readonly code: SessionManagerErrorCode;
  constructor(code: SessionManagerErrorCode, detail?: string) {
    super(`session manager: ${code}${detail ? ` (${detail})` : ""}`);
    this.name = "SessionManagerError";
    this.code = code;
  }
}

/** Lo que responde `POST /sessions/start`: el id con el que la extensión publicará. */
export interface SpawnedSession {
  sessionId: string;
  workspaceId: string;
  mode: "new" | "resume";
}

export interface ManagedSessionInfo {
  sessionId: string;
  workspaceId: string;
  path: string;
  startedAt: number;
}

export type SpawnFunction = typeof defaultSpawn;

export interface SessionManagerOptions {
  /** Binario Pi a lanzar (`PI_SYNC_PI_BIN`, por defecto `pi`). */
  piBin: string;
  /** Entorno heredado por los hijos: debe llevar PI_SYNC_HOST/PORT/TOKEN del daemon. */
  baseEnv: NodeJS.ProcessEnv;
  /** Inyectable para las pruebas; por defecto `child_process.spawn`. */
  spawn?: SpawnFunction;
  /** Plazo entre cerrar stdin y SIGTERM en `stop`. Por defecto 10 s. */
  killTimeoutMs?: number;
  /** Ventana de arranque en la que el hijo debe seguir vivo para contar como iniciado. Por defecto 500 ms. */
  startupGraceMs?: number;
}

export interface SessionManager {
  start(input: { workspaceId: string; path: string; resumeSessionId?: string }): Promise<SpawnedSession>;
  stop(sessionId: string): Promise<void>;
  stopAll(): Promise<void>;
  list(): ManagedSessionInfo[];
}

interface ManagedEntry {
  sessionId: string;
  workspaceId: string;
  path: string;
  startedAt: number;
  child: ChildProcess;
}

const DEFAULT_KILL_TIMEOUT_MS = 10_000;
const DEFAULT_STARTUP_GRACE_MS = 500;
const STDERR_TAIL_CHARS = 8_192;

/**
 * Los hijos Pi que este daemon lanza y controla (S2 de
 * odd/tasks/pi-session-manager.md).
 *
 * Un workspace puede ejecutar varias sesiones gestionadas a la vez; solo
 * reanudar un `sessionId` que ya está vivo es un conflicto. La salida del hijo
 * (ordenada o por SIGTERM) retira esa sesión de `live`. El hijo hereda el
 * entorno del daemon, así que una extensión de Pi normal publica de vuelta a
 * este mismo daemon y aparece en `GET /sessions` como cualquier otra sesión
 * publicada.
 */
export function createSessionManager(options: SessionManagerOptions): SessionManager {
  const spawn = options.spawn ?? defaultSpawn;
  const killTimeoutMs = options.killTimeoutMs ?? DEFAULT_KILL_TIMEOUT_MS;
  const startupGraceMs = options.startupGraceMs ?? DEFAULT_STARTUP_GRACE_MS;
  const live = new Map<string, ManagedEntry>();

  async function start(input: { workspaceId: string; path: string; resumeSessionId?: string }): Promise<SpawnedSession> {
    const resume = input.resumeSessionId;
    if (resume && live.has(resume)) {
      throw new SessionManagerError("conflict", `session ${resume} is already live`);
    }

    const sessionId = resume ?? randomUUID();
    const args = ["--mode", "rpc", ...(resume ? ["--session", resume] : ["--session-id", sessionId])];

    let child: ChildProcess;
    try {
      // stdout is ignored on purpose: `pi --mode rpc` writes its event stream
      // there and nothing here reads it, so a pipe would fill and freeze the
      // child; control goes through the extension's Unix socket instead.
      // Managed sessions are an interactive RPC host for gentle-pi: with this
      // flag its ask tools enable dialog flows (ctx.ui.select/input/confirm),
      // which our extension wraps to the phone/PWA. Without it they return
      // "unavailable outside the interactive TUI" and questions never surface.
      child = spawn(options.piBin, args, {
        cwd: input.path,
        env: { ...options.baseEnv, GENTLE_SHELL_INTERACTIVE_HOST: "1" },
        stdio: ["pipe", "ignore", "pipe"]
      });
    } catch (error) {
      throw new SessionManagerError("spawn_failed", error instanceof Error ? error.message : String(error));
    }

    let stderrTail = "";
    child.stderr?.on("data", (chunk: Buffer | string) => {
      stderrTail = (stderrTail + chunk.toString()).slice(-STDERR_TAIL_CHARS);
    });

    const entry: ManagedEntry = {
      sessionId,
      workspaceId: input.workspaceId,
      path: input.path,
      startedAt: Date.now(),
      child
    };
    // Registrado y olvidado de forma síncrona: una salida (o un error de
    // spawn) entre awaits no puede dejar un hijo muerto ocupando el workspace.
    const forget = (): void => {
      live.delete(sessionId);
    };
    let rejectFailure!: (error: SessionManagerError) => void;
    const failure = new Promise<never>((_, reject) => {
      rejectFailure = reject;
    });
    failure.catch(() => undefined);
    const failSpawn = (detail: string): void => {
      forget();
      rejectFailure(new SessionManagerError("spawn_failed", detail));
    };
    child.once("error", (error: Error) => {
      failSpawn(error.message);
    });
    child.on("exit", (code, signal) => {
      forget();
      const abnormal = (typeof code === "number" && code !== 0) || (signal !== null && signal !== "SIGTERM");
      if (abnormal && stderrTail) {
        // Diagnóstico acotado: lo último que el hijo dijo por stderr.
        console.error(`[pi-session-sync] managed session ${sessionId} in ${input.path} exited (${signal ?? code}):\n${stderrTail}`);
      }
      failSpawn(`exited (${signal ?? code})${stderrTail ? `: ${stderrTail}` : ""}`);
    });
    live.set(sessionId, entry);

    // Un binario ausente no lanza: llega como evento "error" del hijo en los
    // próximos ticks. Se espera un tick para surfacearlo como spawn_failed;
    // después de ese tick el rechazo queda sin destinatario y se silencia.
    await Promise.race([new Promise<void>((resolve) => setImmediate(resolve)), failure]);

    // Un hijo que muere durante el arranque (p. ej. un plugin roto) no puede
    // contar como sesión reabierta: se exige que siga vivo tras la gracia.
    await Promise.race([
      new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, startupGraceMs);
        timer.unref?.();
      }),
      failure
    ]);

    return { sessionId, workspaceId: input.workspaceId, mode: resume ? "resume" : "new" };
  }

  function terminate(child: ChildProcess): Promise<void> {
    return new Promise<void>((resolve) => {
      if (child.exitCode !== null || child.signalCode !== null) {
        resolve();
        return;
      }
      let settled = false;
      const done = (): void => {
        if (settled) return;
        settled = true;
        resolve();
      };
      child.once("exit", done);
      try {
        child.stdin?.end();
      } catch {
        // Un stdin ya cerrado no cambia el desenlace.
      }
      const killTimer = setTimeout(() => {
        try {
          child.kill("SIGTERM");
        } catch {
          // Un hijo ya muerto no necesita la señal.
        }
      }, killTimeoutMs);
      killTimer.unref?.();
      // Tras la señal, una gracia corta: ningún hijo terco sostiene el apagado.
      const giveUp = setTimeout(done, killTimeoutMs + 1_000);
      giveUp.unref?.();
    });
  }

  async function stop(sessionId: string): Promise<void> {
    const entry = live.get(sessionId);
    if (!entry) {
      throw new SessionManagerError("not_found", `no managed session ${sessionId}`);
    }
    live.delete(sessionId);
    await terminate(entry.child);
  }

  return {
    start,
    stop,
    async stopAll(): Promise<void> {
      const ids = [...live.keys()];
      await Promise.all(ids.map((id) => stop(id).catch(() => undefined)));
    },
    list(): ManagedSessionInfo[] {
      return [...live.values()].map(({ sessionId, workspaceId, path, startedAt }) => ({
        sessionId,
        workspaceId,
        path,
        startedAt
      }));
    }
  };
}
