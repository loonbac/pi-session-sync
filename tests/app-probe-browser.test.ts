import test from "node:test";
import assert from "node:assert/strict";
import { delimiter, join } from "node:path";
import { findProbeBrowser } from "./helpers/app-probe.js";

test("findProbeBrowser prefers helium when available in PATH", () => {
  const dirs = ["/custom/bin", "/usr/bin"];
  const available = new Set([join("/usr/bin", "chromium"), join("/custom/bin", "helium")]);
  const found = findProbeBrowser(dirs.join(delimiter), (candidate) => available.has(candidate));
  assert.equal(found, join("/custom/bin", "helium"));
});

test("findProbeBrowser falls back across chromium, chromium-browser and google-chrome", () => {
  const dirs = ["/usr/local/bin", "/usr/bin"];
  assert.equal(
    findProbeBrowser(dirs.join(delimiter), (candidate) => candidate === join("/usr/bin", "chromium")),
    join("/usr/bin", "chromium")
  );
  assert.equal(
    findProbeBrowser(
      dirs.join(delimiter),
      (candidate) => candidate === join("/usr/local/bin", "chromium-browser")
    ),
    join("/usr/local/bin", "chromium-browser")
  );
  assert.equal(
    findProbeBrowser(
      dirs.join(delimiter),
      (candidate) => candidate === join("/usr/bin", "google-chrome")
    ),
    join("/usr/bin", "google-chrome")
  );
});

test("findProbeBrowser returns empty string when no compatible browser is installed", () => {
  assert.equal(findProbeBrowser("/usr/bin", () => false), "");
  assert.equal(findProbeBrowser("", () => true), "");
});
