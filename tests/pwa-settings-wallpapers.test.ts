import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const srcDir = join(dirname(fileURLToPath(import.meta.url)), "..", "client", "src");

function source(name: string): string {
  const path = join(srcDir, name);
  assert.ok(existsSync(path), `${name} existe en la app React`);
  return readFileSync(path, "utf8");
}

test("catálogo de wallpapers: las dos imágenes del usuario, con foco propio y respaldo al primero", () => {
  const catalog = source("lib/wallpapers.ts");
  assert.match(catalog, /id: "principal"/, "el primer wallpaper conserva su id");
  assert.match(catalog, /id: "atardecer"/, "el segundo wallpaper entra al catálogo");
  assert.match(catalog, /resolveWallpaper\(id: string \| null \| undefined\)/, "resolver valida contra el catálogo");
  assert.match(catalog, /WALLPAPERS\[0\]/, "un id desconocido cae al primer fondo, nunca a undefined");
  assert.match(catalog, /piHomeWallpaper/, "la elección se guarda en localStorage");
  assert.match(catalog, /position:/, "cada fondo declara su foco (object-position)");
});

test("SettingsMenu: botón de engranaje junto al tema y modal flotante con la sección Fondos", () => {
  const menu = source("components/SettingsMenu.tsx");
  assert.match(menu, /aria-label="Configuración"/, "el botón de configuración es identificable");
  assert.match(menu, /aria-haspopup="dialog"/, "anuncia que abre un diálogo");
  assert.match(menu, /role="dialog"/, "el modal es un dialog accesible");
  assert.match(menu, /aria-modal="true"/, "el modal es modal");
  assert.match(menu, /<h3[^>]*>Fondos<\/h3>/, "el modal tiene la sección Fondos");
  assert.match(menu, /aria-label="Secciones de configuración"/, "la navegación lateral de secciones está etiquetada");
  assert.match(menu, /aria-current="page"[\s\S]{0,600}Fondos/, "en la navegación, Fondos es la sección actual");
  assert.match(menu, /sm:flex-row/, "en escritorio el modal es de dos columnas (secciones | contenido)");
  assert.match(menu, /sm:w-44 sm:border-r/, "la columna de secciones lleva su separador");
  assert.match(menu, /WALLPAPERS\.map/, "la galería sale del catálogo, no de una lista a mano");
  assert.match(menu, /onSelectWallpaper\(wallpaper\.id\)/, "tocar un fondo lo aplica al instante");
  assert.match(menu, /aria-pressed=\{selected\}/, "el fondo actual se anuncia como pulsado");
  assert.match(menu, /Escape/, "Escape cierra el modal");
  assert.match(menu, /event\.target === event\.currentTarget/, "tocar fuera del modal lo cierra");

  const main = source("main.tsx");
  assert.match(
    main,
    /roam-foot-theme flex items-center gap-1">\s*<SettingsMenu[^>]*\/>\s*<ThemeToggle \/>/,
    "en el pie del rail el engranaje va pegado al botón de tema"
  );
  assert.match(
    main,
    /roam-topbar-actions flex items-center gap-1">\s*<SettingsMenu[^>]*\/>\s*<ThemeToggle \/>/,
    "en la cabecera pre-autenticación también van juntos"
  );
});

test("main: la elección persiste y llega a HomeView por prop en ambas rutas", () => {
  const main = source("main.tsx");
  assert.match(main, /initialWallpaperId\(\)/, "el estado inicial sale de lo guardado");
  assert.match(main, /storeWallpaperId\(id\)/, "elegir un fondo lo guarda");
  const applications = main.match(/wallpaper=\{resolveWallpaper\(wallpaperId\)\}/g) ?? [];
  assert.equal(applications.length, 2, "HomeView recibe el fondo en angosto y en escritorio");

  const home = source("components/HomeView.tsx");
  assert.match(home, /style=\{\{ objectPosition: wallpaper\.position \}\}/, "el foco de cada fondo se aplica en el Inicio");
  assert.doesNotMatch(home, /assets\/home-wallpaper\.webp/, "HomeView ya no importa un asset concreto: manda el catálogo");
});
