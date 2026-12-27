/**
 * Minimal session-text markdown for the phone chat.
 *
 * Security order is the whole design: escape the raw session text FIRST,
 * then emit only our own tags. Untrusted text can never become markup;
 * links we generate carry rel="noopener". Anything we do not recognize
 * stays visible as plain text instead of leaking symbols.
 */

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function inlineSpans(escaped: string): string {
  // Fenced blocks are extracted before this runs; inline code first so its
  // contents never match the other rules.
  const code: string[] = [];
  let out = escaped.replace(/`([^`\n]+)`/g, (_, inner: string) => {
    code.push(`<code>${inner}</code>`);
    return `\u0000${code.length - 1}\u0000`;
  });
  out = out.replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '<a href="$2" rel="noopener">$1</a>');
  out = out.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  out = out.replace(/(^|[^*\w])\*([^*\n]+)\*/g, "$1<em>$2</em>");
  out = out.replace(/~~([^~]+)~~/g, "<del>$1</del>");
  return out.replace(/\u0000(\d+)\u0000/g, (_, index: string) => code[Number(index)]);
}

function isFence(line: string): boolean {
  return line.trimStart().startsWith("```");
}

type ColumnAlign = "left" | "center" | "right";

function splitTableRow(line: string): string[] | null {
  const trimmed = line.trim();
  if (!trimmed.includes("|")) return null;
  let inner = trimmed;
  if (inner.startsWith("|")) inner = inner.slice(1);
  if (inner.endsWith("|") && !inner.endsWith("\\|")) inner = inner.slice(0, -1);
  const cells: string[] = [];
  let current = "";
  for (let i = 0; i < inner.length; i += 1) {
    if (inner[i] === "\\" && inner[i + 1] === "|") {
      current += "|";
      i += 1;
    } else if (inner[i] === "|") {
      cells.push(current.trim());
      current = "";
    } else {
      current += inner[i];
    }
  }
  cells.push(current.trim());
  return cells.length > 0 ? cells : null;
}

function parseTableSeparator(line: string, expectedCols: number): ColumnAlign[] | null {
  const cells = splitTableRow(line);
  if (!cells || cells.length !== expectedCols) return null;
  const aligns: ColumnAlign[] = [];
  for (const cell of cells) {
    if (!/^:?-{1,}:?$/.test(cell)) return null;
    const left = cell.startsWith(":");
    const right = cell.endsWith(":");
    aligns.push(left && right ? "center" : right ? "right" : "left");
  }
  return aligns;
}

function alignAttr(align: ColumnAlign): string {
  if (align === "right") return ' class="md-align-right"';
  if (align === "center") return ' class="md-align-center"';
  return "";
}

/** Render session markdown to a safe HTML fragment (no outer wrapper). */
export function renderMarkdown(raw: string): string {
  const lines = escapeHtml(raw).split("\n");
  const parts: string[] = [];
  let paragraph: string[] = [];
  let list: "ul" | "ol" | null = null;
  let fence: string[] | null = null;

  const flushParagraph = () => {
    if (paragraph.length > 0) {
      parts.push(`<p>${inlineSpans(paragraph.join("<br>"))}</p>`);
      paragraph = [];
    }
  };
  const flushList = () => {
    if (list) {
      parts.push(`</${list}>`);
      list = null;
    }
  };

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (fence) {
      if (isFence(line)) {
        parts.push(`<pre><code>${fence.join("\n")}</code></pre>`);
        fence = null;
      } else {
        fence.push(line);
      }
      continue;
    }
    if (isFence(line)) {
      flushParagraph();
      flushList();
      fence = [];
      continue;
    }
    if (i + 1 < lines.length) {
      const headerCells = splitTableRow(line);
      const aligns = headerCells ? parseTableSeparator(lines[i + 1], headerCells.length) : null;
      if (headerCells && aligns) {
        flushParagraph();
        flushList();
        const thead = `<thead><tr>${headerCells
          .map((cell, idx) => `<th${alignAttr(aligns[idx])}>${inlineSpans(cell)}</th>`)
          .join("")}</tr></thead>`;
        const bodyRows: string[] = [];
        let j = i + 2;
        while (j < lines.length) {
          const rowLine = lines[j];
          if (rowLine.trim() === "" || isFence(rowLine) || !rowLine.includes("|")) break;
          const rowCells = splitTableRow(rowLine);
          if (!rowCells) break;
          const normalized = headerCells.map((_, idx) => rowCells[idx] ?? "");
          bodyRows.push(
            `<tr>${normalized
              .map((cell, idx) => `<td${alignAttr(aligns[idx])}>${inlineSpans(cell)}</td>`)
              .join("")}</tr>`
          );
          j += 1;
        }
        const tbody = bodyRows.length > 0 ? `<tbody>${bodyRows.join("")}</tbody>` : "";
        parts.push(
          `<div class="md-table-wrap" role="region" aria-label="Tabla" tabindex="0"><table class="md-table">${thead}${tbody}</table></div>`
        );
        i = j - 1;
        continue;
      }
    }
    const heading = line.match(/^(#{1,3})\s+(.*)$/);
    if (heading) {
      flushParagraph();
      flushList();
      const level = heading[1].length + 2;
      parts.push(`<h${level}>${inlineSpans(heading[2])}</h${level}>`);
      continue;
    }
    if (line.trimStart().startsWith("&gt; ")) {
      flushParagraph();
      flushList();
      parts.push(`<blockquote>${inlineSpans(line.trimStart().slice(5))}</blockquote>`);
      continue;
    }
    const bullet = line.match(/^\s*[-*]\s+(.*)$/);
    const ordered = line.match(/^\s*\d+[.)]\s+(.*)$/);
    if (bullet || ordered) {
      flushParagraph();
      const kind = bullet ? "ul" : "ol";
      if (list !== kind) {
        flushList();
        parts.push(`<${kind}>`);
        list = kind;
      }
      parts.push(`<li>${inlineSpans((bullet ?? ordered)![1])}</li>`);
      continue;
    }
    if (line.trim() === "") {
      flushParagraph();
      flushList();
      continue;
    }
    paragraph.push(line);
  }
  if (fence) {
    // Cercado sin cerrar: se muestra como código en vez de comerse el texto.
    parts.push(`<pre><code>${fence.join("\n")}</code></pre>`);
  }
  flushParagraph();
  flushList();
  return parts.join("");
}
