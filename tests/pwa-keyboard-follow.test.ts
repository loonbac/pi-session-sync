import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Geometry proof for the keyboard-follow fix: scrolling the padded port to
// max reveals the last message above a simulated 300px keyboard, while
// scrolling a spacer that precedes the padding leaves it hidden. Technique
// from the read-only audit probe; headless Chromium is spec-level scroll
// geometry, which WebKit matches.
const chromium = spawnSync("sh", ["-c", "command -v chromium || command -v chromium-browser"])
  .stdout.toString()
  .trim();

function probe(scrollLastMessage: boolean): number {
  const dir = mkdtempSync(join(tmpdir(), "kb-follow-"));
  const file = join(dir, "p.html");
  const scroller = scrollLastMessage
    ? "box.scrollTop = box.scrollHeight;"
    : "bot.scrollIntoView({block:'end'});";
  const html = `<!doctype html><html><body style="margin:0;height:100%;overflow:hidden">
<div style="height:800px;display:flex;flex-direction:column;overflow:hidden">
<div id="box" style="flex:1 1 auto;min-height:0;overflow-y:auto;display:flex;flex-direction:column;gap:8px;padding-bottom:300px">
${"<div class='m' style='height:100px;flex:0 0 auto'></div>".repeat(7)}
<div id="bot" style="height:1px;flex:0 0 auto"></div>
</div></div>
<script>const box=document.getElementById("box"),bot=document.getElementById("bot"),m=[...document.querySelectorAll(".m")];
${scroller}document.title="RESULT:"+Math.round(m[m.length-1].getBoundingClientRect().bottom);</script></body></html>`;
  writeFileSync(file, html);
  try {
    const dom = execFileSync(
      chromium,
      ["--headless=new", "--disable-gpu", "--no-sandbox", "--window-size=390,800", "--virtual-time-budget=2000", "--dump-dom", `file://${file}`],
      { timeout: 30000 }
    ).toString();
    return Number(dom.match(/RESULT:(\d+)/)?.[1]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("the padded port scrolled to max reveals the last message", { skip: chromium ? false : "chromium not available" }, () => {
  const bottom = probe(true);
  assert.ok(Number.isFinite(bottom), "el probe midió algo");
  assert.ok(bottom <= 500, `el último mensaje queda sobre el teclado, bottom=${bottom}`);
});

test("a spacer scroll leaves the padding (and the message) hidden", { skip: chromium ? false : "chromium not available" }, () => {
  const bottom = probe(false);
  assert.ok(Number.isFinite(bottom), "el probe midió algo");
  assert.ok(bottom > 500, `así se veía el bug: bottom=${bottom}`);
});
