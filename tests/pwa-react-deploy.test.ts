import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const pwaDir = join(dirname(fileURLToPath(import.meta.url)), "..", "pwa");

function deployed(name: string): string {
  const path = join(pwaDir, name);
  assert.ok(existsSync(path), `${name} desplegado en pwa/`);
  return readFileSync(path, "utf8");
}

test("the viewport lets supporting browsers resize with the keyboard", () => {
  const html = deployed("index.html");
  assert.match(html, /interactive-widget=resizes-content/, "Chromium empuja el contenido sobre el teclado");
  assert.match(html, /maximum-scale=1/, "iOS Safari no deja la PWA con zoom/pan horizontal");
});

test("the deployed shell is the React chat app, installable", () => {
  const html = deployed("index.html");
  assert.match(html, /manifest\.webmanifest/, "enlaza el manifiesto");
  assert.match(html, /\/assets\/index-[A-Za-z0-9_-]+\.js/, "carga el bundle con hash");
  assert.match(html, /id=\"root\"/, "monta la app React");
  assert.ok(!html.includes("showTokenBox"), "la shell vainilla se retiró, no convive");
});

test("the deployed worker precaches exactly the built assets, never the API", () => {
  const sw = deployed("sw.js");
  const assets = readdirSync(join(pwaDir, "assets"));
  const js = assets.filter((f) => f.endsWith(".js"));
  const css = assets.filter((f) => f.endsWith(".css"));
  assert.ok(js.length > 0 && css.length > 0, "hay bundle construido");
  for (const file of [...js, ...css]) {
    assert.ok(sw.includes(file), `el worker pre-cachea ${file}`);
  }
  assert.match(sw, /\/thread/, "el hilo siempre va a la red");
  assert.match(sw, /pi-chat-v\d+/, "versión propia que jubila las anteriores");
});

test("the document goes to the network first, so deploys arrive alone", () => {
  const sw = deployed("sw.js");
  assert.match(sw, /mode.*navigate|navigate/, "las navegaciones se detectan");
  assert.match(sw, /network/i, "el documento se pide a la red primero");
  assert.match(sw, /catch|fallback|offline/i, "y sin red cae al caché, no a un error");
});

test("the served shell renders the light theme it was designed in", () => {
  const html = deployed("index.html");
  assert.doesNotMatch(html, /<html[^>]*class="[^"]*dark/, "el claro va activo, sin clase dark en html");
  assert.match(html, /<meta\s+name="theme-color"\s+content="#fcfcfc"/, "el canvas de Roam #fcfcfc es el color de tema");
});

test("the version is stamped before building, never one behind", () => {
  const pkg = JSON.parse(readFileSync(join(pwaDir, "..", "client", "package.json"), "utf8"));
  assert.match(pkg.scripts.predeploy, /stamp/, "npm corre predeploy solo, antes del build");
});

test("the deploy keeps the shared grouping source the backend tests pin", () => {
  assert.ok(existsSync(join(pwaDir, "group.js")), "group.js sigue en pwa/");
});

function extractGetRoutesFromIsApiRoute(apiBlock: string): Set<string> {
  // Strip any `(req.method === "POST" && (...))` branch by balanced parentheses
  // so GET routes placed either before or after POST are still captured.
  const postMarker = 'req.method === "POST"';
  let withoutPost = apiBlock;
  let markerIdx = withoutPost.indexOf(postMarker);
  while (markerIdx !== -1) {
    const startParen = withoutPost.lastIndexOf("(", markerIdx);
    assert.ok(startParen !== -1, "rama POST en isApiRoute envuelta en paréntesis");
    let depth = 0;
    let endParen = -1;
    for (let i = startParen; i < withoutPost.length; i++) {
      if (withoutPost[i] === "(") depth++;
      else if (withoutPost[i] === ")") {
        depth--;
        if (depth === 0) {
          endParen = i;
          break;
        }
      }
    }
    assert.ok(endParen !== -1, "rama POST en isApiRoute tiene paréntesis balanceados");
    withoutPost = withoutPost.slice(0, startParen) + withoutPost.slice(endParen + 1);
    markerIdx = withoutPost.indexOf(postMarker);
  }
  const routes = new Set<string>();
  for (const match of withoutPost.matchAll(/path === "(\/[^"]+)"/g)) {
    routes.add(match[1]);
  }
  return routes;
}

test("extractGetRoutesFromIsApiRoute captures GET routes both before and after POST", () => {
  const sample = `
    path === "/events" ||
    (req.method === "POST" && (path === "/send" || path === "/abort")) ||
    (req.method === "GET" && (path === "/sessions" || path === "/after-post"))
  `;
  const routes = extractGetRoutesFromIsApiRoute(sample);
  assert.deepEqual([...routes].sort(), ["/after-post", "/events", "/sessions"]);
});

test("the deploy script bypasses every GET API route in server.ts, including /events and /files", () => {
  const repoRoot = join(pwaDir, "..");
  const deploySource = readFileSync(join(repoRoot, "client", "scripts", "deploy.mjs"), "utf8");
  const apiMatch = deploySource.match(/const API_PATHS = (\[[^\]]+\]);/);
  assert.ok(apiMatch, "deploy.mjs declara API_PATHS como arreglo literal");
  const apiPaths = JSON.parse(apiMatch[1]) as string[];

  const serverSource = readFileSync(join(repoRoot, "src", "sync", "server.ts"), "utf8");
  const getRoutes = new Set<string>();
  for (const match of serverSource.matchAll(/req\.url === "(\/[^"]+)"/g)) {
    getRoutes.add(match[1]);
  }
  const apiBlockMatch = serverSource.match(/const isApiRoute =([\s\S]*?);/);
  assert.ok(apiBlockMatch, "server.ts declara isApiRoute");
  for (const route of extractGetRoutesFromIsApiRoute(apiBlockMatch[1])) {
    getRoutes.add(route);
  }

  assert.ok(getRoutes.has("/events"), "server.ts expone GET /events");
  assert.ok(getRoutes.has("/files"), "server.ts expone GET /files");
  assert.ok(getRoutes.has("/subagents"), "server.ts expone GET /subagents");
  for (const route of getRoutes) {
    assert.ok(apiPaths.includes(route), `API_PATHS incluye la ruta GET ${route}`);
  }
  assert.match(deploySource, /const WORKER_VERSION = "pi-chat-v26"/, "WORKER_VERSION subido para renovar caché");

  const sw = deployed("sw.js");
  assert.match(sw, /"\/events"/, "sw.js desplegado excluye /events del caché");
  assert.match(sw, /"\/files"/, "sw.js desplegado excluye /files del caché");
  assert.match(sw, /"\/subagents"/, "sw.js desplegado excluye /subagents del caché");
  assert.match(sw, /"\/push\/public-key"/, "sw.js desplegado excluye /push/public-key del caché");
  assert.match(sw, /"\/quota"/, "sw.js desplegado excluye /quota del caché");
  assert.match(sw, /"\/plugins\/status"/, "sw.js desplegado excluye /plugins/status del caché");
  assert.match(sw, /addEventListener\("push"/, "sw.js maneja eventos Web Push");
  assert.match(sw, /notificationclick/, "sw.js maneja clics en notificaciones");
});
