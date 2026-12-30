export type ToastTone = "error" | "success" | "info";

export interface ToastItem {
  id: string;
  message: string;
  tone: ToastTone;
  createdAt: number;
}

const MAX_TOASTS = 4;
const DEDUPE_WINDOW_MS = 1_500;

let nextSeq = 1;
let toasts: ToastItem[] = [];
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of listeners) listener();
}

export function formatNoticeText(message: string): string {
  const trimmed = message.trim();
  if (!trimmed) return "";
  return trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
}

export function pushToast(message: string, tone: ToastTone = "info", now = Date.now()): string {
  const formatted = formatNoticeText(message);
  if (!formatted) return "";

  const existing = toasts.find(
    (item) => item.message === formatted && item.tone === tone && now - item.createdAt < DEDUPE_WINDOW_MS
  );
  if (existing) return existing.id;

  const id = `toast-${nextSeq++}`;
  const next: ToastItem = { id, message: formatted, tone, createdAt: now };
  toasts = [...toasts, next].slice(-MAX_TOASTS);
  notify();
  return id;
}

export function dismissToast(id: string): void {
  const filtered = toasts.filter((item) => item.id !== id);
  if (filtered.length === toasts.length) return;
  toasts = filtered;
  notify();
}

export function clearToasts(): void {
  if (toasts.length === 0) return;
  toasts = [];
  notify();
}

export function getToasts(): ToastItem[] {
  return toasts;
}

export function subscribeToasts(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
