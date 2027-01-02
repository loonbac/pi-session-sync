import homeWallpaperUrl from "../assets/home-wallpaper.webp";
import eveningWallpaperUrl from "../assets/wallpaper-evening.webp";

/**
 * Catálogo de fondos del Inicio: cada opción es una imagen de
 * `client/src/assets/` con su etiqueta. Añadir un fondo nuevo es sumar
 * una entrada aquí y su archivo; la galería de Configuración y la
 * persistencia de la elección no cambian.
 */

export interface WallpaperOption {
  id: string;
  label: string;
  src: string;
  /** object-position del <img> a pantalla completa (centro de interés de la imagen). */
  position: string;
}

export const WALLPAPERS: WallpaperOption[] = [
  { id: "principal", label: "Principal", src: homeWallpaperUrl, position: "35% 20%" },
  { id: "atardecer", label: "Atardecer", src: eveningWallpaperUrl, position: "50% 25%" }
];

export const WALLPAPER_STORAGE_KEY = "piHomeWallpaper";

/** La opción guardada si existe en el catálogo; si no, la primera. */
export function resolveWallpaper(id: string | null | undefined): WallpaperOption {
  return WALLPAPERS.find((wallpaper) => wallpaper.id === id) ?? WALLPAPERS[0];
}

export function initialWallpaperId(): string {
  try {
    return resolveWallpaper(localStorage.getItem(WALLPAPER_STORAGE_KEY)).id;
  } catch {
    return WALLPAPERS[0].id;
  }
}

export function storeWallpaperId(id: string): void {
  try {
    localStorage.setItem(WALLPAPER_STORAGE_KEY, resolveWallpaper(id).id);
  } catch {
    // Sin almacenamiento disponible la elección dura lo que dura la sesión.
  }
}
