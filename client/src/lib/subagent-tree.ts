/**
 * Pure ordering for the session rail's git-graph tree: subagent sessions
 * hang directly underneath their live parent session, in input order, and
 * every row learns its role so the rail can draw the branch connectors.
 * DOM-free so node tests and the app share one source of truth.
 */

/** Visual role of a rail row in the git-graph tree. */
export type SubagentTreeNode =
  | { kind: "standalone" }
  | { kind: "parent"; hasChildren: true; trunkColor: string }
  | { kind: "child"; isLast: boolean; parentColor: string; branchColor: string };

export interface OrderedSession<T> {
  session: T;
  role: "standalone" | "parent" | "child";
  /** True only on the last child of a parent (drives the curve-away trunk). */
  isLastChild: boolean;
  /** Set only on child rows: the live parent session's id. */
  parentId?: string;
}

/**
 * Orders sessions for the rail: each subagent (`isSubagent === true`) whose
 * `parentSessionId` matches a live non-subagent session in the list is moved
 * directly underneath its parent. The parent becomes `'parent'` when it has
 * at least one child in the list; each child becomes `'child'` with
 * `isLastChild` on the last one; everything else stays `'standalone'` in its
 * original order (including orphan subagents with no live parent).
 */
export function orderSessionsWithSubagents<
  T extends { sessionId: string; isSubagent?: boolean; parentSessionId?: string }
>(sessions: readonly T[]): Array<OrderedSession<T>> {
  const liveIds = new Set(sessions.map((session) => session.sessionId));
  const childrenByParent = new Map<string, T[]>();
  for (const session of sessions) {
    if (session.isSubagent !== true) continue;
    const parentId = session.parentSessionId;
    if (typeof parentId !== "string" || parentId === "" || !liveIds.has(parentId)) continue;
    const parent = sessions.find((candidate) => candidate.sessionId === parentId);
    if (!parent || parent.isSubagent === true) continue;
    const siblings = childrenByParent.get(parentId);
    if (siblings) siblings.push(session);
    else childrenByParent.set(parentId, [session]);
  }

  const childParentIds = new Set<string>();
  for (const children of childrenByParent.values()) {
    for (const child of children) childParentIds.add(child.sessionId);
  }

  const ordered: Array<OrderedSession<T>> = [];
  for (const session of sessions) {
    if (childParentIds.has(session.sessionId)) continue;
    const children = childrenByParent.get(session.sessionId);
    if (!children || children.length === 0) {
      ordered.push({ session, role: "standalone", isLastChild: false });
      continue;
    }
    ordered.push({ session, role: "parent", isLastChild: false });
    children.forEach((child, index) => {
      ordered.push({
        session: child,
        role: "child",
        isLastChild: index === children.length - 1,
        parentId: session.sessionId
      });
    });
  }
  return ordered;
}
