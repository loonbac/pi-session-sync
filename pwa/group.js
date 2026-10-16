/**
 * Groups live sessions the way PORT spaces do: by project root.
 *
 * A PORT space is a directory with its tabs; a pi session carries its cwd, so
 * sessions that share a project root belong to the same group. The client joins
 * by cwd because that is the only identity both sides publish today: the daemon
 * serves pi sessions with cwd, and the PORT layout will carry cwd per tab. Pure
 * and DOM-free, so it is unit-tested without a browser.
 */

/** The visible name of a project root: its last directory, never empty. */
export function projectNameOf(cwd) {
  if (!cwd) return "sin proyecto";
  if (cwd === "/") return "/";
  const trimmed = cwd.endsWith("/") ? cwd.slice(0, -1) : cwd;
  const last = trimmed.split("/").pop();
  return last || "sin proyecto";
}

/**
 * Sessions grouped by project root, in first-seen order.
 *
 * A session without a cwd falls back to its published name instead of joining
 * a group it does not belong to. An empty list groups to nothing: no evidence
 * never becomes an invented space.
 */
export function groupByProject(sessions) {
  const groups = new Map();
  for (const session of sessions) {
    const key = session.cwd || `name:${session.name}`;
    let group = groups.get(key);
    if (!group) {
      group = { name: session.cwd ? projectNameOf(session.cwd) : session.name, sessions: [] };
      groups.set(key, group);
    }
    group.sessions.push(session);
  }
  return [...groups.values()];
}
