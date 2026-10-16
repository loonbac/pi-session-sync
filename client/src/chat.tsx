import { useEffect, useRef, useState } from "react";

export interface ChatEntry {
  id: string;
  timestamp: string;
  role: "user" | "assistant" | "note";
  text: string;
  thinking?: string;
}

async function fetchThread(token: string, sessionId: string, since?: string): Promise<ChatEntry[]> {
  const params = new URLSearchParams({ sessionId });
  if (since) params.set("since", since);
  const response = await fetch(`./thread?${params.toString()}`, {
    headers: { Authorization: `Bearer ${token}` }
  });
  if (!response.ok) throw new Error(`http ${response.status}`);
  const body = (await response.json()) as { entries?: ChatEntry[] };
  return body.entries ?? [];
}

function typingText(activity: string): string {
  if (activity === "thinking" || activity === "tooling" || activity === "editing") {
    return "escribiendo…";
  }
  if (activity === "blocked") return "espera tu respuesta";
  if (activity === "error") return "algo falló en la sesión";
  return "";
}

/**
 * One session as a conversation: user on the right, the assistant on the
 * left, thinking collapsed under its own message, daemon notes centered.
 * Polls ./thread?since= every 2s (L3); typing comes from the live activity
 * the session already publishes, never from the thread itself.
 */
export default function ChatView({
  sessionId,
  name,
  activity,
  approvals,
  token,
  onBack
}: {
  sessionId: string;
  name: string;
  activity: string;
  approvals: { summary: string }[];
  token: string;
  onBack: () => void;
}) {
  const [entries, setEntries] = useState<ChatEntry[]>([]);
  const [error, setError] = useState("");
  const [draft, setDraft] = useState("");
  const [sendState, setSendState] = useState<
    { kind: "idle" } | { kind: "sending" } | { kind: "sent" } | { kind: "closed" } | { kind: "failed"; status: string }
  >({ kind: "idle" });
  const [keyboardInset, setKeyboardInset] = useState(0);
  const cursor = useRef<string | undefined>(undefined);
  const bottom = useRef<HTMLDivElement>(null);
  const draftRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    setEntries([]);
    setError("");
    cursor.current = undefined;
    let alive = true;
    const load = async (initial: boolean) => {
      if (!alive || document.visibilityState === "hidden") return;
      try {
        const fresh = await fetchThread(token, sessionId, initial ? undefined : cursor.current);
        if (!alive) return;
        if (fresh.length > 0) {
          cursor.current = fresh[fresh.length - 1].timestamp || cursor.current;
          setEntries((previous) => {
            const known = new Set(previous.map((entry) => entry.id));
            return [...previous, ...fresh.filter((entry) => !known.has(entry.id))];
          });
        }
        setError("");
      } catch {
        if (alive) setError("sin conexión — reintentando…");
      }
    };
    void load(true);
    const timer = setInterval(() => void load(false), 2000);
    const onVisible = () => void load(false);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      alive = false;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [sessionId, token]);

  useEffect(() => {
    bottom.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [entries.length]);

  // iOS does not shrink dvh with the keyboard, so the composer would float
  // above a gap: measure the real keyboard and ride on top of it. The inset
  // applies only while typing — otherwise the browser toolbar (same signal,
  // no keyboard) would leave a phantom gap forever. The safe-area base stays
  // for the keyboard-closed case.
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    const update = () => {
      const open = document.activeElement === draftRef.current;
      setKeyboardInset(
        open ? Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop) : 0
      );
    };
    update();
    viewport.addEventListener("resize", update);
    viewport.addEventListener("scroll", update);
    document.addEventListener("focusin", update);
    document.addEventListener("focusout", update);
    return () => {
      viewport.removeEventListener("resize", update);
      viewport.removeEventListener("scroll", update);
      document.removeEventListener("focusin", update);
      document.removeEventListener("focusout", update);
    };
  }, []);

  // The composer grows with the text up to a cap instead of scrolling one
  // row: reset, measure, clamp. Past the cap it scrolls inside (max-h-28).
  useEffect(() => {
    const el = draftRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 112)}px`;
  }, [draft]);

  const typing = typingText(activity);

  const send = async () => {
    const text = draft.trim();
    if (!text) return;
    setSendState({ kind: "sending" });
    try {
      const response = await fetch("./send", {
        method: "POST",
        headers: { "content-type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ sessionId, message: text })
      });
      if (response.ok) {
        setDraft("");
        setSendState({ kind: "sent" });
      } else if (response.status === 404) {
        setSendState({ kind: "closed" });
      } else {
        setSendState({ kind: "failed", status: `http ${response.status}` });
      }
    } catch {
      setSendState({ kind: "failed", status: "sin conexión" });
    }
  };

  return (
    <div className="flex h-dvh w-full flex-col bg-canvas">
      <header className="flex shrink-0 items-center gap-2 border-b border-line bg-surface px-3 pb-2.5 pt-[max(0.625rem,env(safe-area-inset-top))]">
        <button
          type="button"
          onClick={onBack}
          aria-label="Volver a spaces"
          className="flex size-11 items-center justify-center rounded-full text-[17px] text-ink transition-colors duration-100 hover:bg-hover active:bg-hover"
        >
          ←
        </button>
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-[15px] font-semibold text-ink">{name || sessionId}</h2>
          {typing !== "" && <p className="text-[12px] text-ink-3">{typing}</p>}
        </div>
      </header>

      {approvals.length > 0 && (
        <div className="shrink-0 border-b border-line bg-surface px-3 py-2" role="status">
          <p className="text-[12.5px] text-ink">
            {approvals.length} pendiente{approvals.length === 1 ? "" : "s"}: {approvals[0].summary}
          </p>
        </div>
      )}
      <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-3 py-3">
        {error !== "" && (
          <p role="status" className="text-center text-[12px] text-ink-3">
            {error}
          </p>
        )}
        {entries.map((entry) =>
          entry.role === "user" ? (
            <div key={entry.id} className="flex justify-end pl-12">
              <div className="rounded-2xl rounded-br-md bg-ink px-3.5 py-2 text-[14px] leading-[1.45] text-canvas">
                {entry.text}
              </div>
            </div>
          ) : entry.role === "note" ? (
            <p
              key={entry.id}
              className="px-6 text-center text-[12px] leading-[1.4] text-ink-3"
            >
              {entry.text}
            </p>
          ) : (
            <div key={entry.id} className="flex flex-col gap-1 pr-8">
              {entry.thinking && (
                <details className="rounded-xl bg-field px-3 py-1.5 text-[12.5px] text-ink-2">
                  <summary className="cursor-pointer list-none text-[12px] text-ink-3 [&::-webkit-details-marker]:hidden">
                    pensando…
                  </summary>
                  <p className="mt-1 leading-[1.5] whitespace-pre-wrap">{entry.thinking}</p>
                </details>
              )}
              <div className="rounded-2xl rounded-bl-md bg-surface px-3.5 py-2 text-[14px] leading-[1.45] text-ink shadow-card">
                <span className="whitespace-pre-wrap">{entry.text}</span>
              </div>
            </div>
          )
        )}
        <div ref={bottom} />
      </div>

      <div
        className="shrink-0 border-t border-line bg-surface p-2"
        style={{ paddingBottom: `calc(max(0.5rem, env(safe-area-inset-bottom)) + ${keyboardInset}px)` }}
      >
        {(sendState.kind === "sent" || sendState.kind === "closed" || sendState.kind === "failed") && (
          <p className="px-1 pb-1 text-[12px] text-ink-3">
            {sendState.kind === "sent" && "enviado — llega como turno nuevo"}
            {sendState.kind === "closed" && "esa sesión ya no está abierta"}
            {sendState.kind === "failed" && `no se pudo enviar (${sendState.status})`}
          </p>
        )}
        <div className="flex items-end gap-2">
          <textarea
            ref={draftRef}
            value={draft}
            rows={1}
            placeholder={`Mensaje para ${name || "la sesión"}…`}
            aria-label="Mensaje para la sesión"
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault();
                void send();
              }
            }}
            className="max-h-28 min-h-10 flex-1 resize-none rounded-2xl border border-line bg-field px-3.5 py-2 text-[14px] leading-[1.4] text-ink outline-none placeholder:text-ink-3 focus:border-line-strong"
          />
          <button
            type="button"
            aria-label="Enviar"
            disabled={draft.trim().length === 0 || sendState.kind === "sending"}
            onClick={() => void send()}
            className="flex size-10 shrink-0 items-center justify-center rounded-full bg-ink text-[17px] text-canvas transition-[transform,opacity] duration-150 enabled:active:scale-95 disabled:opacity-40"
          >
            ↑
          </button>
        </div>
      </div>
    </div>
  );
}
