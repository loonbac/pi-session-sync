import { createServer } from "node:http";
import type { Server } from "node:http";
import { accessSync, constants, existsSync, readFileSync, mkdtempSync, rmSync } from "node:fs";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { tmpdir } from "node:os";
import { delimiter, join, dirname, extname, normalize } from "node:path";
import { fileURLToPath } from "node:url";

// Harness compartido para mirar la app REAL que se sirve: el shell desplegado
// en pwa/ más las rutas de API que decidamos. Existe para que las pruebas de
// comportamiento (la puerta del token, el diseño de esa pantalla) no tengan
// cada una su propio servidor y sus propios flags de navegador.

const pwaDir = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "pwa");

const BROWSER_CANDIDATES = [
  "helium",
  "chromium",
  "chromium-browser",
  "google-chrome",
  "google-chrome-stable"
] as const;

function isExecutableFile(candidate: string): boolean {
  try {
    accessSync(candidate, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export function findProbeBrowser(
  pathEnv = process.env.PATH ?? "",
  isExecutable: (candidate: string) => boolean = isExecutableFile
): string {
  const dirs = pathEnv.split(delimiter).filter(Boolean);
  for (const name of BROWSER_CANDIDATES) {
    for (const dir of dirs) {
      const candidate = join(dir, name);
      if (isExecutable(candidate)) return candidate;
    }
  }
  return "";
}

const probeBrowser = findProbeBrowser();

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".webmanifest": "application/manifest+json",
  ".png": "image/png",
  ".svg": "image/svg+xml"
};

const run = promisify(execFile);

export interface ShellHarness {
  base: string;
  close: () => Promise<void>;
}

export interface StubAnswer {
  status: number;
  body: unknown;
}

/**
 * Congela animaciones/transiciones de entrada para que ninguna captura o
 * medición del probe pueda tomarse a mitad de vuelo (el error recurrente:
 * screenshots con blur/opacity de anim-* porque el presupuesto virtual
 * expiraba antes de que la animación terminara en el reloj del compositor).
 * Todo probe visual nuevo debe inyectar esto vía `settledInject`.
 */
export const SETTLED_PROBE_STYLE =
  "<style>*,*::before,*::after{animation:none !important;transition:none !important;scroll-behavior:auto !important}</style>";

export function settledInject(script: string): string {
  return `${SETTLED_PROBE_STYLE}${script}`;
}

/**
 * Sirve el shell desplegado. `respond` decide las rutas de API: devolver
 * `null` significa «esto no es API, serví el archivo de pwa/».
 * `inject` mete un script al final del index.html, que es cómo las pruebas
 * miden la pantalla sin necesitar un navegador controlable por CDP.
 */
export async function serveShell(
  respond: (path: string) => StubAnswer | null,
  inject = ""
): Promise<ShellHarness> {
  const server: Server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const answer = respond(url.pathname);
    if (answer) {
      res.writeHead(answer.status, { "content-type": "application/json" });
      res.end(JSON.stringify(answer.body));
      return;
    }
    // Cualquier ruta que no sea un archivo real cae en index.html: es una SPA.
    const relative = normalize(url.pathname).replace(/^\/+/, "");
    const candidate = join(pwaDir, relative);
    const isFile = relative !== "" && !relative.endsWith("/") && existsSync(candidate);
    const file = isFile ? candidate : join(pwaDir, "index.html");
    try {
      const raw = readFileSync(file, "utf8");
      const body = file.endsWith("index.html") && inject ? raw.replace("</body>", `${inject}</body>`) : raw;
      res.writeHead(200, { "content-type": MIME[extname(file)] ?? "application/octet-stream" });
      res.end(body);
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

/**
 * Abre la app real en Chromium y devuelve el DOM que quedó en pantalla.
 *
 * Asíncrono a propósito: el servidor del stub vive en ESTE proceso, así que un
 * spawnSync bloquearía el event loop y Chromium se quedaría esperando una
 * respuesta que Node ya no puede dar. Ese cuelgue no es un fallo del producto.
 */
export async function openApp(options: { base: string; query?: string; timeoutMs?: number; windowSize?: { width: number; height: number }; virtualTimeBudgetMs?: number }): Promise<string> {
  if (!probeBrowser) {
    throw new Error(
      "el probe no encontró un navegador compatible en PATH (helium, chromium, chromium-browser o google-chrome)"
    );
  }
  // El perfil va en /tmp, nunca dentro del repo: es un desecho de la prueba.
  const profile = mkdtempSync(join(tmpdir(), "app-probe-"));
  try {
    const { stdout } = await run(
      probeBrowser,
      [
        "--headless=new",
        "--disable-gpu",
        "--no-sandbox",
        "--no-first-run",
        "--disable-extensions",
        "--password-store=basic",
        "--use-mock-keychain",
        `--user-data-dir=${profile}`,
        `--virtual-time-budget=${options.virtualTimeBudgetMs ?? 6000}`,
        ...(options.windowSize ? [`--window-size=${options.windowSize.width},${options.windowSize.height}`] : []),
        "--dump-dom",
        `${options.base}/${options.query ?? ""}`
      ],
      { encoding: "utf8", timeout: options.timeoutMs ?? 45_000, maxBuffer: 8 * 1024 * 1024 }
    );
    return stdout;
  } catch (caught) {
    // Si el navegador alcanzó a pintar algo, ese DOM es la evidencia que sirve.
    const partial = (caught as { stdout?: string }).stdout;
    if (partial && partial.trim().length > 0) return partial;
    const first = String((caught as Error).message ?? caught).split("\n")[0];
    throw new Error(`el probe no devolvió DOM (navegador colgado o sin arrancar): ${first}`);
  } finally {
    rmSync(profile, { recursive: true, force: true });
  }
}

/** El texto del primer aviso visible, o null si no hay ninguno. */
export function alertText(dom: string): string | null {
  const match = /role="alert"[^>]*>([^<]*)/.exec(dom);
  return match ? match[1].trim() : null;
}

/**
 * Lee el JSON que dejó el script inyectado en `<pre id="probe-output">`.
 * Falla con un mensaje claro si el script no llegó a medir: un probe mudo no
 * debe leerse como un producto roto.
 */
export function probeOutput<T>(dom: string): T {
  const match = /<pre id="probe-output"[^>]*>([\s\S]*?)<\/pre>/.exec(dom);
  if (!match) throw new Error("el probe no dejó mediciones: la pantalla no llegó a renderizar en el presupuesto de tiempo");
  return JSON.parse(match[1].replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")) as T;
}
