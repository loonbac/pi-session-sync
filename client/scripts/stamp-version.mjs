/**
 * Stamp the build number into client/src/version.ts BEFORE vite builds, so
 * the bundle carries the current number instead of the previous one.
 * (Stamping after the build left every bundle one behind — vdev forever.)
 * Runs as `predeploy`, which npm executes automatically before `deploy`.
 * Dev trees without git keep the placeholder.
 */
import { writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { execSync } from "node:child_process";

const here = dirname(fileURLToPath(import.meta.url));

try {
  const count = execSync("git rev-list --count HEAD", {
    cwd: join(here, "..", ".."),
    encoding: "utf8"
  }).trim();
  writeFileSync(
    join(here, "..", "src", "version.ts"),
    `// Written by client/scripts/stamp-version.mjs on every deploy (commit count).\n// The list view prints it so a stale phone is one glance away.\nexport const APP_VERSION = "${count}";\n`
  );
  console.log(`stamped v${count}`);
} catch {
  console.log("no git count available, keeping placeholder");
}
