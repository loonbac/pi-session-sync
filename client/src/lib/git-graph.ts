/**
 * Motor puro de layout de carriles (lanes) para renderizar un grafo DAG de Git
 * a partir de commits ordenados topológicamente (`git log --all --topo-order`).
 */

import type { GitCommitEntry } from "./workspace-git";

/** Paleta semántica derivada de `tokens.css` para carriles de ramas (light y dark). */
export const GRAPH_LANE_COLORS = [
  "var(--accent)",
  "var(--green)",
  "var(--orange)",
  "var(--red)",
  "color-mix(in oklch, var(--accent) 55%, var(--red) 45%)",
  "color-mix(in oklch, var(--green) 55%, var(--accent) 45%)"
] as const;

export interface GitGraphPassThrough {
  lane: number;
  colorIndex: number;
}

export interface GitGraphEdge {
  fromLane: number;
  toLane: number;
  colorIndex: number;
}

export interface GitGraphRow {
  commit: GitCommitEntry;
  lane: number;
  colorIndex: number;
  isHead: boolean;
  isMerge: boolean;
  /** Carriles que cruzan esta fila de arriba a abajo sin tocar el nodo actual. */
  passThrough: GitGraphPassThrough[];
  /** Conexiones que llegan desde la fila superior hacia el nodo actual. */
  incoming: GitGraphEdge[];
  /** Conexiones que salen desde el nodo actual hacia sus padres en filas inferiores. */
  outgoing: GitGraphEdge[];
  /** Cantidad de carriles activos en esta fila (para dimensionar el ancho del rail). */
  laneCount: number;
}

export interface GitGraphLayout {
  rows: GitGraphRow[];
  maxLanes: number;
}

export type GitRefKind = "head" | "local" | "remote" | "tag";

export interface ClassifiedGitRef {
  raw: string;
  label: string;
  kind: GitRefKind;
}

const DEFAULT_REMOTE_NAMES = new Set(["origin", "upstream"]);

/** Clasifica una decoración de `git log %D` en HEAD, tag, remota o rama local. */
export function classifyGitRef(
  raw: string,
  remoteNames: ReadonlySet<string> = DEFAULT_REMOTE_NAMES
): ClassifiedGitRef {
  const trimmed = raw.trim();
  if (trimmed === "HEAD") {
    return { raw: trimmed, label: "HEAD", kind: "head" };
  }
  if (trimmed.startsWith("HEAD -> ")) {
    return { raw: trimmed, label: trimmed.slice("HEAD -> ".length), kind: "head" };
  }
  if (trimmed.startsWith("tag: ")) {
    return { raw: trimmed, label: trimmed.slice("tag: ".length), kind: "tag" };
  }
  const slash = trimmed.indexOf("/");
  if (slash > 0 && remoteNames.has(trimmed.slice(0, slash))) {
    return { raw: trimmed, label: trimmed, kind: "remote" };
  }
  return { raw: trimmed, label: trimmed, kind: "local" };
}

export function laneColor(colorIndex: number): string {
  const safe = ((colorIndex % GRAPH_LANE_COLORS.length) + GRAPH_LANE_COLORS.length) % GRAPH_LANE_COLORS.length;
  return GRAPH_LANE_COLORS[safe]!;
}

interface ActiveLane {
  oid: string;
  colorIndex: number;
}

function allocateLane(lanes: Array<ActiveLane | null>): number {
  const empty = lanes.indexOf(null);
  if (empty >= 0) return empty;
  lanes.push(null);
  return lanes.length - 1;
}

function trimTrailingNulls(lanes: Array<ActiveLane | null>): void {
  while (lanes.length > 0 && lanes[lanes.length - 1] === null) {
    lanes.pop();
  }
}

/**
 * Calcula los carriles, curvas de entrada/salida y colores de cada fila del grafo.
 * Preserva el orden exacto de entrada (`commits`) y nunca muta el array recibido.
 */
export function buildGitGraphLayout(
  commits: readonly GitCommitEntry[],
  headOid: string | null = null
): GitGraphLayout {
  const activeLanes: Array<ActiveLane | null> = [];
  const rows: GitGraphRow[] = [];
  let nextColor = 0;
  let maxLanes = 1;

  for (const commit of commits) {
    // 1. Encontrar todos los carriles que esperaban este commit.
    const matchingSlots: number[] = [];
    for (let i = 0; i < activeLanes.length; i++) {
      if (activeLanes[i]?.oid === commit.oid) {
        matchingSlots.push(i);
      }
    }

    let lane: number;
    let colorIndex: number;
    const incoming: GitGraphEdge[] = [];

    if (matchingSlots.length > 0) {
      lane = matchingSlots[0]!;
      colorIndex = activeLanes[lane]!.colorIndex;
      for (const slot of matchingSlots) {
        const slotColor = activeLanes[slot]!.colorIndex;
        incoming.push({ fromLane: slot, toLane: lane, colorIndex: slotColor });
        if (slot !== lane) {
          activeLanes[slot] = null;
        }
      }
    } else {
      lane = allocateLane(activeLanes);
      colorIndex = nextColor % GRAPH_LANE_COLORS.length;
      nextColor += 1;
      activeLanes[lane] = { oid: commit.oid, colorIndex };
    }

    // 2. Carriles que pasan de largo por esta fila (no corresponden al commit actual).
    const passThrough: GitGraphPassThrough[] = [];
    for (let i = 0; i < activeLanes.length; i++) {
      if (i === lane) continue;
      const entry = activeLanes[i];
      if (entry) {
        passThrough.push({ lane: i, colorIndex: entry.colorIndex });
      }
    }

    // 3. Aristas de salida hacia los padres del commit actual.
    const outgoing: GitGraphEdge[] = [];
    if (commit.parents.length === 0) {
      activeLanes[lane] = null;
    } else {
      const [firstParent, ...extraParents] = commit.parents;
      const existingFirst = activeLanes.findIndex(
        (entry, idx) => idx !== lane && entry !== null && entry.oid === firstParent
      );

      if (existingFirst >= 0) {
        outgoing.push({ fromLane: lane, toLane: existingFirst, colorIndex });
        activeLanes[lane] = null;
      } else {
        activeLanes[lane] = { oid: firstParent!, colorIndex };
        outgoing.push({ fromLane: lane, toLane: lane, colorIndex });
      }

      for (const parentOid of extraParents) {
        const existingParent = activeLanes.findIndex(
          (entry) => entry !== null && entry.oid === parentOid
        );
        if (existingParent >= 0) {
          outgoing.push({
            fromLane: lane,
            toLane: existingParent,
            colorIndex: activeLanes[existingParent]!.colorIndex
          });
        } else {
          const newSlot = allocateLane(activeLanes);
          const newColor = nextColor % GRAPH_LANE_COLORS.length;
          nextColor += 1;
          activeLanes[newSlot] = { oid: parentOid, colorIndex: newColor };
          outgoing.push({ fromLane: lane, toLane: newSlot, colorIndex: newColor });
        }
      }
    }

    const rowLaneCount = Math.max(
      lane + 1,
      activeLanes.length,
      ...incoming.map((e) => Math.max(e.fromLane, e.toLane) + 1),
      ...outgoing.map((e) => Math.max(e.fromLane, e.toLane) + 1),
      ...passThrough.map((p) => p.lane + 1)
    );
    if (rowLaneCount > maxLanes) maxLanes = rowLaneCount;

    const isHead =
      commit.refs.some((ref) => ref === "HEAD" || ref.startsWith("HEAD -> ")) ||
      (headOid !== null && commit.oid === headOid);

    rows.push({
      commit,
      lane,
      colorIndex,
      isHead,
      isMerge: commit.parents.length > 1,
      passThrough,
      incoming,
      outgoing,
      laneCount: rowLaneCount
    });

    trimTrailingNulls(activeLanes);
  }

  return { rows, maxLanes };
}
