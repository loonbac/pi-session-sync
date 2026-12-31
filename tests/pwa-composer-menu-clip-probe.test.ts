import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findProbeBrowser } from "./helpers/app-probe.js";

// Geometry proof for the composer-menu clip fix: the chat footer carried
// overflow-x-hidden, which per CSS spec computes overflow-y to auto and
// turns the footer into a scroll container that clips the slash/at menu
// (absolute bottom-full above the composer) — only its edge peeked out.
// overflow-x-clip clips only horizontally and leaves the menu visible.
const browser = findProbeBrowser();

function probe(footerOverflow: string): boolean {
  const dir = mkdtempSync(join(tmpdir(), "composer-clip-"));
  const file = join(dir, "p.html");
  const html = `<!doctype html><html><body style="margin:0;height:100%">
<div style="height:800px;display:flex;flex-direction:column">
<div style="flex:1 1 auto"></div>
<div id="footer" style="${footerOverflow}">
  <div id="anchor" style="position:relative;height:60px;margin:0 20px">
    <div id="menu" style="position:absolute;left:0;right:0;bottom:100%;height:180px;background:red">MENU</div>
    <div id="card" style="height:60px;background:#ccc"></div>
  </div>
</div>
</div>
<script>const m=document.getElementById("menu").getBoundingClientRect();
const hit=document.elementFromPoint(m.left+m.width/2, m.top+m.height/2);
document.title="RESULT:"+(hit && (hit.id==="menu"||hit.closest("#menu")) ? "visible" : "clipped");</script></body></html>`;
  writeFileSync(file, html);
  try {
    const dom = execFileSync(
      browser,
      ["--headless=new", "--disable-gpu", "--no-sandbox", "--window-size=390,800", "--virtual-time-budget=2000", "--dump-dom", `file://${file}`],
      { timeout: 30000 }
    ).toString();
    return dom.includes("RESULT:visible");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("overflow-x-hidden on the footer clips the menu above the composer (the bug)", { skip: browser ? false : "compatible browser not available" }, () => {
  assert.equal(probe("overflow-x:hidden"), false, "así se veía el bug: solo asomaba el borde");
});

test("overflow-x-clip leaves the menu fully visible above the composer", { skip: browser ? false : "compatible browser not available" }, () => {
  assert.equal(probe("overflow-x:clip"), true, "el menú queda visible sobre la tarjeta");
});
