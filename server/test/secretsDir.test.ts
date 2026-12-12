// The server's secrets folder (util.secretsDir): absolute DULL_SECRETS_DIR > the pre-Dull Windows folder > ~/creds/dull,
// never from a file in data/ (agents can write there).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { checkToolCall } from "../../scripts/creds-guard.mjs";
import { preDullSecretsDir } from "../src/legacy.ts";
import { agentGuard, db } from "../src/store.ts";
import { secretsDir, secretsDirWarnings } from "../src/util.ts";

const HOME = path.resolve(os.tmpdir(), "home-me");
const none = () => null;
const ROOT = path.parse(os.tmpdir()).root;
const OLD = path.resolve(path.join(ROOT, "creds", "routines"));
const old = () => OLD;

describe("secretsDir", () => {
  it("defaults to ~/creds/dull, and ignores an install.json in the data folder", () => {
    const data = fs.mkdtempSync(path.join(os.tmpdir(), "dull-install-"));
    fs.writeFileSync(path.join(data, "install.json"), JSON.stringify({ secretsDir: path.join(data, "planted") }));
    expect(secretsDir({ DULL_DATA: data }, HOME, none)).toBe(path.join(HOME, "creds", "dull"));
  });

  it("takes an absolute DULL_SECRETS_DIR (or the pre-Dull ROUTINES_SECRETS_DIR), ~ expanded; empty = not set", () => {
    const abs = path.resolve(os.tmpdir(), "elsewhere");
    expect(secretsDir({ DULL_SECRETS_DIR: abs }, HOME, old)).toBe(abs);
    expect(secretsDir({ DULL_SECRETS_DIR: "~/creds/dull-work" }, HOME, old)).toBe(path.join(HOME, "creds", "dull-work"));
    expect(secretsDir({ ROUTINES_SECRETS_DIR: "~/old" }, HOME, none)).toBe(path.join(HOME, "old"));
    expect(secretsDir({ DULL_SECRETS_DIR: " " }, HOME, none)).toBe(path.join(HOME, "creds", "dull"));
  });

  it("ignores a relative DULL_SECRETS_DIR, with a boot warning", () => {
    expect(secretsDir({ DULL_SECRETS_DIR: "secrets" }, HOME, none)).toBe(path.join(HOME, "creds", "dull"));
    expect(secretsDirWarnings({ DULL_SECRETS_DIR: "secrets" }, HOME, none)).toEqual([expect.stringMatching(/not an absolute path/)]);
  });

  it("falls back to the pre-Dull folder before ~/creds/dull", () => {
    expect(secretsDir({}, HOME, old)).toBe(OLD);
  });

  it("warns at boot when the folder isn't under a creds/ folder", () => {
    expect(secretsDirWarnings({}, HOME, none)).toEqual([]);
    expect(secretsDirWarnings({}, HOME, old)).toEqual([]);
    expect(secretsDirWarnings({ DULL_SECRETS_DIR: "~/keys/dull" }, HOME, none)).toEqual([expect.stringMatching(/not under a creds\/ folder/)]);
  });
});

describe("agentGuard (the guard config for this server's agents)", () => {
  it("protects the secrets folder, also when DULL_SECRETS_DIR is outside any creds/ folder", () => {
    const dir = process.env.DULL_SECRETS_DIR!; // vitest.config.ts: a temp folder, no "creds" in its path
    expect(secretsDir()).toBe(path.resolve(dir));
    const auth = path.join(dir, "auth.json");
    expect(checkToolCall("Read", { file_path: auth }, HOME, db.guard).allowed).toBe(true); // the saved rules alone miss it
    expect(checkToolCall("Read", { file_path: auth }, HOME, agentGuard()).allowed).toBe(false);
    expect(checkToolCall("Bash", { command: `cat "${auth}"` }, HOME, agentGuard()).allowed).toBe(false);
  });

  it("adds nothing when a rule already covers the folder", () => {
    expect(agentGuard(path.join(HOME, "creds", "dull"))).toBe(db.guard);
  });
});

describe("preDullSecretsDir", () => {
  it("only on Windows, and only when <drive>/creds/routines holds auth.json", () => {
    const has = (file: string) => file === path.join(ROOT, "creds", "routines", "auth.json");
    expect(preDullSecretsDir("win32", has, ROOT)).toBe(OLD);
    expect(preDullSecretsDir("win32", () => false, ROOT)).toBeNull();
    expect(preDullSecretsDir("darwin", has, ROOT)).toBeNull();
  });
});
