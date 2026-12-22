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

/**
 * Stable order for the rail: sessions by the time they were opened
 * (startedAt ascending, sessionId as tie-break), groups by their oldest
 * session's open time (name as tie-break). Republishing or SSE refreshes
 * never reshuffle the list.
 */
export function sortGroupsByOpenTime(groups) {
  const ordered = groups.map((group) => ({
    ...group,
    sessions: [...group.sessions].sort((a, b) => {
      const at = Number(a.startedAt) || 0;
      const bt = Number(b.startedAt) || 0;
      if (at !== bt) return at - bt;
      return String(a.sessionId).localeCompare(String(b.sessionId));
    })
  }));
  return ordered.sort((a, b) => {
    const at = Number(a.sessions[0]?.startedAt) || 0;
    const bt = Number(b.sessions[0]?.startedAt) || 0;
    if (at !== bt) return at - bt;
    return String(a.name).localeCompare(String(b.name));
  });
}

/**
 * PORT spaces with their pi sessions inside, matched by exact cwd.
 *
 * A pi session belongs to the space holding a tab with the same cwd — the
 * same directory, not a sibling or a prefix, because sibling checkouts are
 * different projects that happen to share a name stem. A space with no pi
 * sessions is still listed, empty: it is open in PORT either way. Sessions no
 * PORT tab covers fall back to their own project groups, so nothing vanishes
 * when PORT is closed or a session lives outside every space.
 */
export function joinSpacesWithSessions(portSpaces, piSessions) {
  const unmatched = [...(piSessions || [])];
  const result = (portSpaces || []).map((space) => {
    const tabCwds = new Set((space.tabs || []).map((tab) => tab.cwd).filter(Boolean));
    const mine = [];
    const rest = [];
    for (const session of unmatched) {
      if (session.cwd && tabCwds.has(session.cwd)) mine.push(session);
      else rest.push(session);
    }
    unmatched.length = 0;
    unmatched.push(...rest);
    return { ...space, piSessions: mine };
  });
  for (const group of groupByProject(unmatched)) {
    result.push({ name: group.name, tabs: [], piSessions: group.sessions });
  }
  return result;
}
