import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, URL } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import type { Plugin } from "vite";
import { defineConfig } from "vitest/config";

const shared = fileURLToPath(new URL("../shared", import.meta.url));
// The setup guides (docs/guide/*.md), shown in the app behind its "?" buttons (lib/guides.ts imports them with ?raw).
const guide = fileURLToPath(new URL("../docs/guide", import.meta.url));

/**
 * Each build that went through records the commit it was built from in dist/.built-from (one line): after a pull or a
 * merge, auto-pull (server/src/autoPull.ts builtFrom) rebuilds when web/ or shared/ changed since. No git: no stamp.
 */
function builtFrom(): Plugin {
  let root = "", outDir = "";
  return {
    name: "dull-built-from",
    apply: "build",
    configResolved(c) {
      root = c.root;
      outDir = path.resolve(c.root, c.build.outDir);
    },
    writeBundle() {
      try {
        const head = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, stdio: ["ignore", "pipe", "ignore"], windowsHide: true });
        fs.writeFileSync(path.join(outDir, ".built-from"), `${head.toString().trim()}\n`);
      } catch {
        // not a git checkout (or no git): no stamp, auto-pull decides from the pulled files alone
      }
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), builtFrom()],
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
      "@shared": shared,
      "@guide": guide,
    },
  },
  server: {
    port: 5173,
    strictPort: true,
    host: true,
    fs: { allow: [fileURLToPath(new URL(".", import.meta.url)), shared, guide] },
    proxy: {
      "/api": {
        target: "http://localhost:4280",
        changeOrigin: false,
        // X-Forwarded-For: the server then sees a phone on :5173 as the phone, not as this PC (password setup
        // is allowed from this PC only, and the sign-in limiter counts per device).
        xfwd: true,
        // Keep Server-Sent Events unbuffered through the dev proxy.
        configure: (proxy) => {
          proxy.on("proxyRes", (proxyRes) => {
            if (String(proxyRes.headers["content-type"] ?? "").includes("text/event-stream")) {
              proxyRes.headers["cache-control"] = "no-cache, no-transform";
              proxyRes.headers["x-accel-buffering"] = "no";
            }
          });
        },
      },
    },
  },
  build: { outDir: "dist", sourcemap: false },
  test: { include: ["src/**/*.test.ts"], environment: "node" },
});
