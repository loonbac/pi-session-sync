import { StrictMode, useCallback, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import "./tokens.css";
import TaskRows, { type TaskRow } from "./components/primitives/TaskRows";
import ChatView from "./chat";
// Plain JS shared with the daemon's static shell (typed as any here); the
// aggregate shape it consumes is covered by the server tests, not by types.
import { groupByProject } from "../../pwa/group.js";

type SessionActivity = "starting" | "thinking" | "tooling" | "editing" | "idle" | "error";

interface SessionApproval {
  id: string;
  kind: string;
  summary: string;
  askedAt: number;
}

interface SessionSnapshot {
  sessionId: string;
  name: string;
  cwd: string;
  provider: string;
  model: string;
  activity: SessionActivity;
  startedAt: number;
  approvals: SessionApproval[];
}

interface Aggregate {
  sessions: SessionSnapshot[];
  subagents: number;
}

/**
 * Device token: ?token= wins and is remembered, stored token otherwise.
 * Same contract as the vanilla shell, so both clients share devices.
 */
function readToken(): string {
  const fromUrl = new URLSearchParams(location.search).get("token") || "";
  try {
    if (fromUrl) {
      localStorage.setItem("piToken", fromUrl);
      return fromUrl;
    }
    return localStorage.getItem("piToken") || "";
  } catch {
    return fromUrl;
  }
}

function toRow(session: SessionSnapshot): TaskRow {
  return {
    key: session.sessionId,
    label: session.name || session.sessionId,
    amount: session.model || session.provider,
    status: session.activity === "idle" ? "done" : "running",
    details: [
      { label: "model", meta: session.model || session.provider },
      { label: "cwd", meta: session.cwd || "—" },
      ...(session.approvals.length > 0
        ? [{ label: "pendientes", meta: String(session.approvals.length) }]
        : [])
    ]
  };
}

function App() {
  const [token] = useState(readToken);
  const [groups, setGroups] = useState<{ name: string; sessions: SessionSnapshot[] }[]>([]);
  const [error, setError] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (!token) return;
    try {
      const response = await fetch("./sessions", {
        headers: { Authorization: `Bearer ${token}` }
      });
      if (!response.ok) throw new Error(`http ${response.status}`);
      const aggregate = (await response.json()) as Aggregate;
      setGroups(groupByProject(aggregate.sessions || []));
      setError("");
    } catch {
      setError("sin conexión — revisa VPN y token");
    }
  }, [token]);

  useEffect(() => {
    if (!token) return;
    void refresh();
    const timer = setInterval(() => void refresh(), 5000);
    return () => clearInterval(timer);
  }, [token, refresh]);

  if (!token) {
    return (
      <main>
        <p>pega tu token una vez — queda guardado en este teléfono</p>
      </main>
    );
  }

  const allSessions = groups.flatMap((group) => group.sessions);
  const selected = selectedId ? (allSessions.find((s) => s.sessionId === selectedId) ?? null) : null;

  if (selected) {
    return (
      <main>
        <ChatView
          sessionId={selected.sessionId}
          name={selected.name}
          activity={selected.activity}
          token={token}
          onBack={() => setSelectedId(null)}
        />
      </main>
    );
  }

  return (
    <main>
      {error !== "" && <p role="status">{error}</p>}
      {groups.length === 0 ? (
        <p>sin sesiones abiertas</p>
      ) : (
        groups.map((group) => (
          <section key={group.name}>
            <h2>{group.name}</h2>
            <TaskRows rows={group.sessions.map(toRow)} onToggleRow={(key) => setSelectedId(key)} />
          </section>
        ))
      )}
    </main>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>
);
