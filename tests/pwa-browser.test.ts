import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { extractSseBlocks, mapClientPointToViewport } from "../client/src/lib/browser.js";

describe("mapClientPointToViewport", () => {
  it("maps scaled rendered rect coordinates to remote viewport pixels", () => {
    const point = mapClientPointToViewport(
      350,
      250,
      { left: 100, top: 50, width: 500, height: 400 },
      { width: 1280, height: 800 }
    );
    assert.deepEqual(point, { x: 640, y: 400 });
  });

  it("clamps coordinates outside the image bounds", () => {
    const point = mapClientPointToViewport(
      9999,
      -50,
      { left: 10, top: 10, width: 200, height: 100 },
      { width: 1280, height: 800 }
    );
    assert.deepEqual(point, { x: 1280, y: 0 });
  });
});

describe("extractSseBlocks", () => {
  it("parses complete status and frame SSE blocks while preserving incomplete tail", () => {
    const raw =
      ": keepalive\n\n" +
      'event: status\ndata: {"state":{"kind":"live"}}\n\n' +
      'event: frame\ndata: {"type":"frame","data":"ABC"}\n\n' +
      "event: frame\ndata: {\"partial\":true";
    const { events, rest } = extractSseBlocks(raw);
    assert.equal(events.length, 2);
    assert.equal(events[0]?.event, "status");
    assert.equal(events[1]?.event, "frame");
    assert.ok(rest.includes("partial"));
  });
});
