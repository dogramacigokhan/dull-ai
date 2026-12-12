import { describe, expect, it } from "vitest";
import { commandName, shortVersion } from "./capabilities";

describe("capability labels", () => {
  it("names a CLI by its command, without path, extension or release suffix", () => {
    const cli = (command: string) => commandName({ kind: "cli", command, name: "App Store Connect CLI" });
    expect(cli("C:/Users/x/AppData/Local/asc/bin/asc_6.6.1_windows_amd64.exe")).toBe("asc");
    expect(cli("gplay")).toBe("gplay");
    expect(cli("D:\\tools\\keytool.exe")).toBe("keytool");
    expect(cli("")).toBe("App Store Connect CLI");
    expect(commandName({ kind: "note", command: "", name: "Unity MCP" })).toBe("Unity MCP");
  });

  it("keeps only the version number", () => {
    expect(shortVersion("6.6.1 (commit: d8ccc60, date: 2026-11-11T06:44:05+05:30)")).toBe("6.6.1");
    expect(shortVersion("v1.0.0 (commit: aa553c0)")).toBe("1.0.0");
    expect(shortVersion("2.3.0-beta.1")).toBe("2.3.0-beta.1");
    expect(shortVersion("dev build")).toBe("dev");
  });
});
