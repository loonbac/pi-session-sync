import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const scriptPath = join(repoRoot, "scripts", "vps-deploy.sh");

describe("scripts/vps-deploy.sh frontend-only hot-swap", () => {
  it("passes bash syntax check and hot-swaps pwa/ without restarting pi-session-sync.service when no backend files changed", () => {
    execFileSync("bash", ["-n", scriptPath]);
    const src = readFileSync(scriptPath, "utf8");
    assert.match(src, /needs_backend_restart=0/, "detects frontend-only changes");
    assert.match(
      src,
      /\^\(src\/\|bin\/\|package\\\.json\$\|package-lock\\\.json\$\|tsconfig\\\.json\$\)/,
      "only backend/runtime paths trigger service restart"
    );
    assert.match(src, /hot-swapped frontend/, "logs frontend hot-swap without restart");
    assert.match(
      src,
      /health check failed after frontend hot-swap[\s\S]*?rollback[\s\S]*?systemctl restart "\$SERVICE" \|\| true/,
      "restarts the service if the post-swap health check fails so an outage is not left down"
    );
  });
});
