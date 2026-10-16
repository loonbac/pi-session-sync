import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./tokens.css";
import TaskRows from "./components/primitives/TaskRows";
import "./tokens.css";

/**
 * Scaffold proof: the beautifului Task Rows primitive rendering live-shaped
 * session data. Data wiring (daemon aggregate) and screen-by-screen migration
 * come next; this only proves React + Tailwind + tokens compile and render.
 */
const DEMO_ROWS = [
  {
    key: "mdm-gestor",
    label: "mdm-gestor",
    amount: "deepseek-v4.1-flash",
    status: "running" as const,
    step: 2,
    details: [
      { label: "session", meta: "695196ea" },
      { label: "subagents", meta: "1" }
    ]
  },
  {
    key: "pi-custom",
    label: "pi-custom",
    amount: "gpt-5.5",
    status: "done" as const,
    details: [{ label: "session", meta: "01a13d56" }]
  }
];

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <main>
      <TaskRows rows={DEMO_ROWS} />
    </main>
  </StrictMode>
);
