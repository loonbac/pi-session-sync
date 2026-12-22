import test from "node:test";
import assert from "node:assert/strict";
import { cn } from "../client/src/lib/cn.ts";

test("cn merges Tailwind conflicts, conditional values, and falsy entries", () => {
  assert.equal(cn("px-2 py-1", "px-4"), "py-1 px-4");
  assert.equal(cn("text-sm", false && "hidden", undefined, null, "font-medium"), "text-sm font-medium");
  assert.equal(cn({ "bg-surface": true, "bg-inset": false }, "rounded-full"), "bg-surface rounded-full");
});
