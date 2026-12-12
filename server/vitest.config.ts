import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { defineConfig } from "vitest/config";

// Unit tests never touch the real data/: store.ts reads DULL_DATA at import. Fresh folder per run, and one inside it per
// test file (test/setup.ts).
const data = path.join(os.tmpdir(), "dull-unit-data");
fs.rmSync(data, { recursive: true, force: true });
fs.mkdirSync(data, { recursive: true });
// ...nor the real Pushover keys: notify.ts reads DULL_SECRETS_DIR at call time (no "creds" in the path: the guard).
const secrets = path.join(os.tmpdir(), "dull-unit-secrets");
fs.rmSync(secrets, { recursive: true, force: true });
// ...nor a real Claude config folder: claudeLogin.ts claudeConfigDir() / globalConfigFile() read CLAUDE_CONFIG_DIR.
const claude = path.join(os.tmpdir(), "dull-unit-claude");
fs.rmSync(claude, { recursive: true, force: true });
fs.mkdirSync(claude, { recursive: true });

export default defineConfig({
  test: {
    // Real-git tests make many git calls: on Windows under load one takes over the 5 s default.
    include: ["test/**/*.test.ts"], setupFiles: ["test/setup.ts"], testTimeout: 30_000,
    env: { DULL_DATA: data, DULL_SECRETS_DIR: secrets, CLAUDE_CONFIG_DIR: claude },
  },
});
