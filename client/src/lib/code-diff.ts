export type CodePiece = {
  text: string;
  change?: "add" | "del";
};

export type DiffRow = {
  old: number | null;
  cur: number | null;
  type: "ctx" | "add" | "del";
  pieces: CodePiece[];
};

export type ToolCodeBlock =
  | {
      variant: "Code";
      filename: string;
      lines: string[];
      code: string;
    }
  | {
      variant: "Diff";
      filename: string;
      diff: DiffRow[];
    };

type RawLineOp = {
  type: "ctx" | "add" | "del";
  old: number | null;
  cur: number | null;
  text: string;
};

const MAX_LCS_CELLS = 250_000;

function normalizeLines(text: string): string[] {
  if (text.length === 0) return [];
  return text.replace(/\r\n/g, "\n").split("\n");
}

function mergePieces(pieces: CodePiece[]): CodePiece[] {
  const merged: CodePiece[] = [];
  for (const piece of pieces) {
    if (piece.text.length === 0) continue;
    const prev = merged[merged.length - 1];
    if (prev && prev.change === piece.change) {
      prev.text += piece.text;
    } else {
      merged.push(piece.change ? { text: piece.text, change: piece.change } : { text: piece.text });
    }
  }
  return merged;
}

function tokenizeLine(line: string): string[] {
  return line.match(/\w+|\s+|[^\w\s]+/g) ?? [];
}

function diffLinePieces(oldLine: string, newLine: string): { delPieces: CodePiece[]; addPieces: CodePiece[] } {
  const oldTokens = tokenizeLine(oldLine);
  const newTokens = tokenizeLine(newLine);

  let prefix = 0;
  while (prefix < oldTokens.length && prefix < newTokens.length && oldTokens[prefix] === newTokens[prefix]) {
    prefix++;
  }

  let suffix = 0;
  while (
    suffix < oldTokens.length - prefix &&
    suffix < newTokens.length - prefix &&
    oldTokens[oldTokens.length - 1 - suffix] === newTokens[newTokens.length - 1 - suffix]
  ) {
    suffix++;
  }

  const prefixText = oldTokens.slice(0, prefix).join("");
  const oldMidText = oldTokens.slice(prefix, oldTokens.length - suffix).join("");
  const newMidText = newTokens.slice(prefix, newTokens.length - suffix).join("");
  const suffixText = suffix > 0 ? oldTokens.slice(oldTokens.length - suffix).join("") : "";

  const delPieces = mergePieces([
    { text: prefixText },
    ...(oldMidText.length > 0 ? [{ text: oldMidText, change: "del" as const }] : []),
    { text: suffixText },
  ]);

  const addPieces = mergePieces([
    { text: prefixText },
    ...(newMidText.length > 0 ? [{ text: newMidText, change: "add" as const }] : []),
    { text: suffixText },
  ]);

  return {
    delPieces: delPieces.length > 0 ? delPieces : [{ text: oldLine }],
    addPieces: addPieces.length > 0 ? addPieces : [{ text: newLine }],
  };
}

function diffMiddleLines(
  oldMid: string[],
  newMid: string[],
  oldStart: number,
  newStart: number,
): RawLineOp[] {
  const m = oldMid.length;
  const n = newMid.length;

  if (m === 0 && n === 0) return [];
  if (m === 0) {
    return newMid.map((text, idx) => ({ type: "add", old: null, cur: newStart + idx, text }));
  }
  if (n === 0) {
    return oldMid.map((text, idx) => ({ type: "del", old: oldStart + idx, cur: null, text }));
  }

  if (m * n > MAX_LCS_CELLS) {
    const ops: RawLineOp[] = [];
    for (let i = 0; i < m; i++) {
      ops.push({ type: "del", old: oldStart + i, cur: null, text: oldMid[i] });
    }
    for (let j = 0; j < n; j++) {
      ops.push({ type: "add", old: null, cur: newStart + j, text: newMid[j] });
    }
    return ops;
  }

  const dp: Uint32Array[] = Array.from({ length: m + 1 }, () => new Uint32Array(n + 1));
  for (let i = m - 1; i >= 0; i--) {
    const row = dp[i];
    const nextRow = dp[i + 1];
    for (let j = n - 1; j >= 0; j--) {
      if (oldMid[i] === newMid[j]) {
        row[j] = nextRow[j + 1] + 1;
      } else {
        row[j] = nextRow[j] >= row[j + 1] ? nextRow[j] : row[j + 1];
      }
    }
  }

  const ops: RawLineOp[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (oldMid[i] === newMid[j]) {
      ops.push({ type: "ctx", old: oldStart + i, cur: newStart + j, text: oldMid[i] });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      ops.push({ type: "del", old: oldStart + i, cur: null, text: oldMid[i] });
      i++;
    } else {
      ops.push({ type: "add", old: null, cur: newStart + j, text: newMid[j] });
      j++;
    }
  }
  while (i < m) {
    ops.push({ type: "del", old: oldStart + i, cur: null, text: oldMid[i] });
    i++;
  }
  while (j < n) {
    ops.push({ type: "add", old: null, cur: newStart + j, text: newMid[j] });
    j++;
  }
  return ops;
}

export function buildDiffRows(oldText: string, newText: string, maxRows = 120): DiffRow[] {
  const limit = Math.max(0, maxRows);
  if (limit === 0) return [];

  const oldLines = normalizeLines(oldText);
  const newLines = normalizeLines(newText);
  if (oldLines.length === 0 && newLines.length === 0) return [];

  let prefix = 0;
  while (prefix < oldLines.length && prefix < newLines.length && oldLines[prefix] === newLines[prefix]) {
    prefix++;
  }

  let suffix = 0;
  while (
    suffix < oldLines.length - prefix &&
    suffix < newLines.length - prefix &&
    oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]
  ) {
    suffix++;
  }

  const ops: RawLineOp[] = [];
  for (let i = 0; i < prefix; i++) {
    ops.push({ type: "ctx", old: i + 1, cur: i + 1, text: oldLines[i] });
  }

  const oldMid = oldLines.slice(prefix, oldLines.length - suffix);
  const newMid = newLines.slice(prefix, newLines.length - suffix);
  ops.push(...diffMiddleLines(oldMid, newMid, prefix + 1, prefix + 1));

  for (let k = 0; k < suffix; k++) {
    const oldIdx = oldLines.length - suffix + k;
    const newIdx = newLines.length - suffix + k;
    ops.push({ type: "ctx", old: oldIdx + 1, cur: newIdx + 1, text: oldLines[oldIdx] });
  }

  const rows: DiffRow[] = [];
  let idx = 0;
  while (idx < ops.length && rows.length < limit) {
    const op = ops[idx];
    if (op.type === "ctx") {
      rows.push({ old: op.old, cur: op.cur, type: "ctx", pieces: [{ text: op.text }] });
      idx++;
      continue;
    }

    const dels: RawLineOp[] = [];
    while (idx < ops.length && ops[idx].type === "del") {
      dels.push(ops[idx]);
      idx++;
    }
    const adds: RawLineOp[] = [];
    while (idx < ops.length && ops[idx].type === "add") {
      adds.push(ops[idx]);
      idx++;
    }

    const pairCount = Math.min(dels.length, adds.length);
    const delPieceLists: CodePiece[][] = [];
    const addPieceLists: CodePiece[][] = [];

    for (let p = 0; p < pairCount; p++) {
      const { delPieces, addPieces } = diffLinePieces(dels[p].text, adds[p].text);
      delPieceLists.push(delPieces);
      addPieceLists.push(addPieces);
    }

    for (let d = 0; d < dels.length && rows.length < limit; d++) {
      rows.push({
        old: dels[d].old,
        cur: null,
        type: "del",
        pieces: d < pairCount ? delPieceLists[d] : [{ text: dels[d].text }],
      });
    }
    for (let a = 0; a < adds.length && rows.length < limit; a++) {
      rows.push({
        old: null,
        cur: adds[a].cur,
        type: "add",
        pieces: a < pairCount ? addPieceLists[a] : [{ text: adds[a].text }],
      });
    }
  }

  return rows;
}

function readFilename(args: Record<string, unknown>, fallback: string): string {
  const candidates = [args.path, args.file_path, args.filePath];
  for (const candidate of candidates) {
    if (typeof candidate === "string" && candidate.trim().length > 0) {
      return candidate.trim();
    }
  }
  return fallback;
}

function extractEdits(args: Record<string, unknown>): Array<{ oldText: string; newText: string }> {
  if (Array.isArray(args.edits)) {
    const valid: Array<{ oldText: string; newText: string }> = [];
    for (const entry of args.edits) {
      if (
        entry &&
        typeof entry === "object" &&
        typeof (entry as Record<string, unknown>).oldText === "string" &&
        typeof (entry as Record<string, unknown>).newText === "string"
      ) {
        valid.push({
          oldText: (entry as Record<string, unknown>).oldText as string,
          newText: (entry as Record<string, unknown>).newText as string,
        });
      }
    }
    return valid;
  }

  if (typeof args.oldText === "string" && typeof args.newText === "string") {
    return [{ oldText: args.oldText, newText: args.newText }];
  }

  return [];
}

export function buildToolCodeBlock(
  toolName: string,
  args: Record<string, unknown>,
  maxLines = 120,
): ToolCodeBlock | null {
  const base = toolName.replace(/^mcp_pi_/, "");
  const limit = Math.max(0, maxLines);

  if (base === "edit") {
    const edits = extractEdits(args);
    if (edits.length === 0) return null;

    const filename = readFilename(args, toolName);
    const diff: DiffRow[] = [];

    for (let i = 0; i < edits.length && diff.length < limit; i++) {
      if (i > 0 && diff.length > 0 && diff.length < limit - 1) {
        diff.push({ old: null, cur: null, type: "ctx", pieces: [{ text: "…" }] });
      }
      const remaining = limit - diff.length;
      if (remaining <= 0) break;
      const chunk = buildDiffRows(edits[i].oldText, edits[i].newText, remaining);
      diff.push(...chunk);
    }

    if (diff.length === 0) return null;
    return { variant: "Diff", filename, diff };
  }

  if (base === "write") {
    if (typeof args.content !== "string") return null;
    const filename = readFilename(args, toolName);
    const code = args.content;
    const lines = code.length === 0 ? [""] : code.replace(/\r\n/g, "\n").split("\n").slice(0, limit);
    return { variant: "Code", filename, lines, code };
  }

  return null;
}
