import { useEffect, useState } from "react";
import {
  readNotificationsState,
  requestNotificationsPermission,
  saveNotificationsPref,
  syncPushSubscription,
  unsubscribePush,
  type NotificationsState
} from "../lib/notifications";

function labelFor(state: NotificationsState): string {
  switch (state) {
    case "enabled":
      return "Silenciar notificaciones";
    case "disabled":
      return "Activar notificaciones";
    case "default":
      return "Permitir notificaciones";
    case "denied":
      return "Notificaciones bloqueadas en el navegador";
    case "unsupported":
      return "Notificaciones no soportadas";
  }
}

/** Roam-style icon control: opts into browser + SW + Web Push session notifications. */
export default function NotificationToggle({ token = "" }: { token?: string }) {
  const [state, setState] = useState<NotificationsState>("default");

  useEffect(() => {
    setState(readNotificationsState());
  }, []);

  if (state === "unsupported") return null;

  const active = state === "enabled";
  const blocked = state === "denied";
  const label = labelFor(state);

  const toggle = async () => {
    switch (state) {
      case "enabled":
        saveNotificationsPref(false);
        setState("disabled");
        void unsubscribePush(token);
        return;
      case "disabled":
        saveNotificationsPref(true);
        setState("enabled");
        void syncPushSubscription(token);
        return;
      case "default": {
        const next = await requestNotificationsPermission();
        setState(next);
        if (next === "enabled") void syncPushSubscription(token);
        return;
      }
      case "denied":
        return;
    }
  };

  return (
    <button
      type="button"
      className="roam-icon-btn"
      aria-label={label}
      aria-pressed={active}
      title={label}
      disabled={blocked}
      onClick={() => void toggle()}
    >
      {active ? (
        <svg key="on" className="anim-icon-pop" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9" />
          <path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" />
        </svg>
      ) : (
        <svg key="off" className="anim-icon-pop" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M8.7 3A6 6 0 0 1 18 8a21.3 21.3 0 0 0 .6 5" />
          <path d="M17 17H3s3-2 3-9a4.67 4.67 0 0 1 .3-1.7" />
          <path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" />
          <path d="m2 2 20 20" />
        </svg>
      )}
    </button>
  );
}
