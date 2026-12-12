// The credentials folder a task's prompt names (server/src/credsFolders.ts): this computer's, or a paired machine's in its place.
import { describe, expect, it } from "vitest";
import { credsFolders, pcCredsFolders, withCredsDir } from "../src/credsFolders.ts";
import { DEFAULT_GUARD } from "../../scripts/creds-guard.mjs";

const defaults = DEFAULT_GUARD.protectedPaths;
/** A Windows install's saved guard: its credentials folder D:/creds on top of the defaults. */
const paths = [...defaults, "D:/creds"];
const MAC = "/Users/me/creds";

describe("credsFolders", () => {
  it("this computer's folders: ~/creds and the guard's absolute folders of this platform", () => {
    expect(pcCredsFolders(defaults, "darwin")).toEqual(["~/creds"]);
    expect(pcCredsFolders(paths, "win32")).toEqual(["~/creds", "D:/creds"]);
    expect(pcCredsFolders(["E:\\keys", "**/creds/**", "/Volumes/Keys", "C:/x/*.p8", "~/.ssh"], "win32")).toEqual(["E:\\keys"]);
    expect(pcCredsFolders(["E:\\keys", "**/creds/**", "/Volumes/Keys", "/x/*.p8", "~/.ssh"], "darwin")).toEqual(["/Volumes/Keys"]);
  });
  it("this computer (or a machine that reported none): the guard's paths except ~/… other than ~/creds", () => {
    expect(credsFolders(defaults, undefined, "darwin")).toEqual(["~/creds", "**/creds/**"]);
    expect(credsFolders(paths, null, "win32")).toEqual(["~/creds", "**/creds/**", "D:/creds"]);
  });
  it("a machine with a credentials folder: its folder in place of this computer's", () => {
    expect(credsFolders(paths, MAC, "win32")).toEqual([MAC, "**/creds/**"]);
    expect(credsFolders([...paths, "/Volumes/Keys"], MAC, "win32")).toEqual([MAC, "**/creds/**", "/Volumes/Keys"]);
    expect(credsFolders(defaults, MAC, "darwin")).toEqual([MAC, "**/creds/**"]);
  });
});

describe("withCredsDir (capability notes of a remote task)", () => {
  it("replaces this computer's folder (either slash, any case) so a credential path points at the machine's folder", () => {
    const usage = "- Credential files (service-account JSON, upload keystores) live under D:/creds. Pass a path as a flag value when needed; never read the file.";
    expect(withCredsDir(usage, paths, MAC, "win32")).toBe(usage.replace("D:/creds", MAC));
    expect(withCredsDir("asc builds upload --private-key @file:D:/creds/asc/AuthKey_X.p8", paths, MAC, "win32")).toBe(`asc builds upload --private-key @file:${MAC}/asc/AuthKey_X.p8`);
    expect(withCredsDir("see d:\\CREDS\\play.json or D:/creds", paths, `${MAC}/`, "win32")).toBe(`see ${MAC}\\play.json or ${MAC}`);
    expect(withCredsDir("keys in ~/creds/asc", defaults, MAC, "darwin")).toBe(`keys in ${MAC}/asc`);
  });
  it("leaves longer names, other text and a machine without a folder alone", () => {
    expect(withCredsDir("D:/creds-old and D:/credsx and D:/creds.bak", paths, MAC, "win32")).toBe("D:/creds-old and D:/credsx and D:/creds.bak");
    expect(withCredsDir("live under D:/creds.", paths, null, "win32")).toBe("live under D:/creds.");
    expect(withCredsDir("", paths, MAC, "win32")).toBe("");
  });
});
