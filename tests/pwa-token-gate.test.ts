import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { Server } from "node:http";
import { existsSync, readFileSync } from "node:fs";
import { spawnSync, execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, extname, normalize } from "node:path";
import { fileURLToPath } from "node:url";

// La puerta del token, medida en la app REAL que se sirve: el shell
// desplegado en pwa/ con un /sessions que responde lo que decidamos.
//
// El defecto que cubre: al guardar un token rechazado la app volvía a pedir
// el token en silencio, así que el botón «guardar» parecía no hacer nada.
// Un pin estructural no lo ve: hace falta mirar lo que el usuario ve.

const pwaDir = join(dirname(fileURLToPath(import.meta.url)), "..", "pwa");

const chromium = spawnSync("sh", ["-c", "command -v chromium || command -v chromium-browser"])
  .stdout.toString()
  .trim();

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".webmanifest": "application/manifest+json",
  ".png": "image/png",
  ".svg": "image/svg+xml"
};

const SESSION = {
  app: "pi-session-sync",
  sessionId: "token-probe-session",
  name: "sesion de prueba",
  cwd: "/tmp",
  provider: "probe",
  model: "probe",
  activity: "idle",
  startedAt: 1,
  approvals: [],
  source: "published",
  reachable: true
};

interface Harness {
  base: string;
  close: () => Promise<void>;
}

/** Sirve el shell desplegado y contesta /sessions como le pidamos. */
async function serve(sessions: () => { status: number; body: unknown }): Promise<Harness> {
  const server: Server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (url.pathname === "/sessions") {
      const answer = sessions();
      res.writeHead(answer.status, { "content-type": "application/json" });
      res.end(JSON.stringify(answer.body));
      return;
    }
    if (url.pathname === "/thread") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ entries: [] }));
      return;
    }
    // Cualquier ruta que no sea un archivo real cae en index.html: es una SPA.
    const relative = normalize(url.pathname).replace(/^\/+/, "");
    const candidate = join(pwaDir, relative);
    const isFile = relative !== "" && !relative.endsWith("/") && existsSync(candidate);
    const file = isFile ? candidate : join(pwaDir, "index.html");
    try {
      res.writeHead(200, { "content-type": MIME[extname(file)] ?? "application/octet-stream" });
      res.end(readFileSync(file));
    } catch {
      res.writeHead(500).end("probe: no se pudo leer el shell desplegado");
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  return {
    base: `http://127.0.0.1:${port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve()))
  };
}

const run = promisify(execFile);

/**
 * Abre la app real en Chromium y devuelve el DOM que quedó en pantalla.
 *
 * Asíncrono a propósito: el servidor del stub vive en ESTE proceso, así que
 * un spawnSync bloquearía el event loop y Chromium se quedaría esperando una
 * respuesta que Node ya no puede dar. Ese cuelgue no es un fallo del producto.
 */
async function render(base: string, query: string): Promise<string> {
  // El perfil va en /tmp, nunca dentro del repo: es un desecho de la prueba.
  const profile = mkdtempSync(join(tmpdir(), "probe-token-"));
  try {
    const { stdout } = await run(
      chromium,
      [
        "--headless=new",
        "--disable-gpu",
        "--no-sandbox",
        "--no-first-run",
        "--disable-extensions",
        `--user-data-dir=${profile}`,
        "--virtual-time-budget=6000",
        "--dump-dom",
        `${base}/${query}`
      ],
      { encoding: "utf8", timeout: 45_000, maxBuffer: 8 * 1024 * 1024 }
    );
    return stdout;
  } catch (caught) {
    // Si Chromium alcanzó a pintar algo, ese DOM es la evidencia que sirve.
    const partial = (caught as { stdout?: string }).stdout;
    if (partial && partial.trim().length > 0) return partial;
    const first = String((caught as Error).message ?? caught).split("\n")[0];
    throw new Error(`el probe no devolvió DOM (Chromium colgado o sin arrancar): ${first}`);
  } finally {
    rmSync(profile, { recursive: true, force: true });
  }
}

function alertText(dom: string): string | null {
  const match = /role="alert"[^>]*>([^<]*)/.exec(dom);
  return match ? match[1].trim() : null;
}

test("un token rechazado se dice en pantalla, no se traga en silencio", async () => {
  const harness = await serve(() => ({ status: 401, body: { error: "unauthorized" } }));
  try {
    const dom = await render(harness.base, "?token=token-rechazado");
    assert.match(dom, /id="tokenbox"/, "vuelve a pedir el token: el malo no se guarda");
    const message = alertText(dom);
    assert.ok(message !== null, "hay un aviso visible (role=alert) cuando el servidor rechaza el token");
    assert.ok((message ?? "").length > 0, "y el aviso dice algo, no es un hueco vacío");
  } finally {
    await harness.close();
  }
});

test("un token aceptado entra al listado y no muestra ningún aviso", async () => {
  const harness = await serve(() => ({ status: 200, body: { sessions: [SESSION], subagents: 0 } }));
  try {
    const dom = await render(harness.base, "?token=token-bueno");
    assert.ok(!dom.includes('id="tokenbox"'), "con el token bueno la puerta queda atrás");
    assert.match(dom, /sesion de prueba/, "y se ve la sesión que publica el daemon");
    assert.equal(alertText(dom), null, "sin aviso cuando no hay rechazo");
  } finally {
    await harness.close();
  }
});
