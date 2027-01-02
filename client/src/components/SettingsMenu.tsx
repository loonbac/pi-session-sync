import { useEffect, useState } from "react";
import { WALLPAPERS } from "../lib/wallpapers";

/**
 * Botón de configuración (engranaje) con su modal flotante. Hoy el modal
 * tiene una sola sección, «Fondos»: la galería de wallpapers del Inicio.
 * Elegir uno lo aplica al instante (el padre persiste la elección) y el
 * modal queda abierto para poder comparar; se cierra con la X, la tecla
 * Escape o tocando fuera.
 */
export default function SettingsMenu({
  wallpaperId,
  onSelectWallpaper
}: {
  wallpaperId: string;
  onSelectWallpaper: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open]);

  return (
    <>
      <button
        type="button"
        className="roam-icon-btn"
        aria-label="Configuración"
        title="Configuración"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(true)}
      >
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <circle cx="12" cy="12" r="3" />
          <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
        </svg>
      </button>
      {open && (
        <div
          className="fixed inset-0 z-50 flex items-start justify-center bg-black/35 px-4 pt-[10vh]"
          onClick={(event) => {
            if (event.target === event.currentTarget) setOpen(false);
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="settings-title"
            className="anim-panel-enter max-h-[88vh] w-[min(94vw,44rem)] overflow-y-auto rounded-[12px] border border-line bg-surface p-5 shadow-overlay"
          >
            <div className="flex items-center justify-between gap-3">
              <h2 id="settings-title" className="text-[16px] font-semibold text-ink">Configuración</h2>
              <button
                type="button"
                autoFocus
                aria-label="Cerrar configuración"
                onClick={() => setOpen(false)}
                className="btn-spring flex size-9 items-center justify-center rounded-full text-ink-3 hover:bg-hover hover:text-ink [@media(pointer:coarse)]:min-h-11"
              >
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12" /></svg>
              </button>
            </div>
            <div className="mt-4 flex flex-col gap-4 sm:flex-row sm:gap-0">
              <aside aria-label="Secciones de configuración" className="shrink-0 sm:w-44 sm:border-r sm:border-line sm:pr-3">
                <nav>
                  <ul>
                    <li>
                      <span aria-current="page" className="flex items-center gap-2 rounded-[8px] bg-inset px-2.5 py-2 text-[13px] font-medium text-ink">
                        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="2" /><circle cx="9" cy="9" r="2" /><path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21" /></svg>
                        Fondos
                      </span>
                    </li>
                  </ul>
                </nav>
              </aside>
              <section aria-label="Fondos" className="min-w-0 flex-1 sm:pl-5">
              <h3 className="text-[13px] font-semibold text-ink">Fondos</h3>
              <p className="mt-1 text-[12.5px] text-ink-3">El fondo del Inicio. Toca uno para aplicarlo.</p>
              <ul className="mt-3 grid grid-cols-2 gap-3">
                {WALLPAPERS.map((wallpaper) => {
                  const selected = wallpaper.id === wallpaperId;
                  return (
                    <li key={wallpaper.id}>
                      <button
                        type="button"
                        aria-pressed={selected}
                        aria-label={`Usar fondo ${wallpaper.label}`}
                        onClick={() => onSelectWallpaper(wallpaper.id)}
                        className={`btn-spring flex w-full min-w-0 flex-col gap-1.5 rounded-[10px] p-1.5 text-left ${
                          selected ? "bg-inset ring-2 ring-[var(--accent)]" : "hover:bg-hover"
                        }`}
                      >
                        <img
                          src={wallpaper.src}
                          alt=""
                          style={{ objectPosition: wallpaper.position }}
                          className="h-24 w-full rounded-[8px] border border-line object-cover"
                        />
                        <span className="flex w-full items-center justify-between gap-2 px-0.5 text-[12.5px] font-medium text-ink">
                          <span className="truncate">{wallpaper.label}</span>
                          {selected && <span className="shrink-0 text-[11px] font-semibold text-accent-ink">Actual</span>}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
              </section>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
