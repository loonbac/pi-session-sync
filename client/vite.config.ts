import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

const here = dirname(fileURLToPath(import.meta.url));

// Scaffold stage: builds into client/dist, which nothing serves yet. The live
// shell in pwa/ keeps serving until the React app takes over screen by
// screen; only then does the output move under pwa/ with deterministic names
// so the marker tests keep meaning something.
export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: { alias: { "@": resolve(here, "src") } },
  build: {
    outDir: "dist",
    emptyOutDir: true
  }
});
