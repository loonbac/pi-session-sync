import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findProbeBrowser } from "./helpers/app-probe.js";

// Geometry proof for the approval-card top-edge clip: after removing the
// outer frame, the floating card (shadow-card + ring-1, both painted
// OUTSIDE its border box) sat flush against the overflow-y-auto wrapper's
// scrollport edge, so its top ring/shadow were clipped. Padding on the
// wrapper insets the card and the ring renders fully.
const browser = findProbeBrowser();

function probe(wrapperPadding: string): number {
  const dir = mkdtempSync(join(tmpdir(), "approval-clip-"));
  const file = join(dir, "p.html");
  const html = `<!doctype html><html><body style="margin:0;height:100%;background:#222">
<div style="height:200px"></div>
<div id="wrap" style="max-height:300px;overflow-y:auto;${wrapperPadding}">
  <div id="card" style="height:420px;border-radius:12px;background:#333;box-shadow:0 0 0 1px #888,0 6px 18px rgba(0,0,0,.5)">CARD</div>
</div>
<script>const w=document.getElementById("wrap").getBoundingClientRect(),c=document.getElementById("card").getBoundingClientRect();
document.title="RESULT:"+Math.round(c.top-w.top);</script></body></html>`;
  writeFileSync(file, html);
  try {
    const dom = execFileSync(
      browser,
      ["--headless=new", "--disable-gpu", "--no-sandbox", "--window-size=390,800", "--virtual-time-budget=2000", "--dump-dom", `file://${file}`],
      { timeout: 30000 }
    ).toString();
    return Number(dom.match(/RESULT:(\d+)/)?.[1]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("a flush card in a scroll wrapper clips its top ring (the bug)", { skip: browser ? false : "compatible browser not available" }, () => {
  assert.equal(probe(""), 0, "sin padding la tarjeta queda pegada al borde del scrollport");
});

test("padding on the wrapper insets the card so the top ring renders", { skip: browser ? false : "compatible browser not available" }, () => {
  const inset = probe("padding:8px");
  assert.ok(inset >= 6, `con padding la tarjeta entra inset=${inset}px y el ring se ve completo`);
});
