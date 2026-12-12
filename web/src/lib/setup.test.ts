import { describe, expect, it } from "vitest";
import {
  addressKind,
  cleanServerUrl,
  desktopOs,
  preferredUrl,
  profileName,
  rankUrls,
  runnerCommands,
} from "./setup";

const LAN = "http://192.168.1.20:4280";

describe("addresses", () => {
  it("tells LAN, VPN, loopback and other addresses apart", () => {
    expect(addressKind(LAN)).toBe("lan");
    expect(addressKind("http://10.0.0.5:4280")).toBe("lan");
    expect(addressKind("http://172.16.4.2:4280")).toBe("lan");
    expect(addressKind("http://172.31.255.1:4280")).toBe("lan");
    expect(addressKind("http://studio.local:4280")).toBe("lan");
    expect(addressKind("http://100.64.0.1:4280")).toBe("vpn");
    expect(addressKind("http://100.127.255.1:4280")).toBe("vpn");
    expect(addressKind("http://203.0.113.7:4280")).toBe("other");
    expect(addressKind("https://pc.tail1234.ts.net")).toBe("vpn");
    expect(addressKind("http://localhost:4280")).toBe("loopback");
    expect(addressKind("http://127.0.0.1:4280")).toBe("loopback");
    expect(addressKind("http://[::1]:4280")).toBe("loopback");
    expect(addressKind("http://pc:4280")).toBe("other");
    expect(addressKind("not a url")).toBe("other");
  });

  it("ranks LAN IPs, .local names, other names, VPN, then loopback; unique, without trailing slashes", () => {
    expect(
      rankUrls([
        "http://127.0.0.1:4280",
        "http://100.101.102.103:4280",
        "http://studio.local:4280",
        `${LAN}/`,
        "http://pc:4280",
        LAN,
        " ",
      ]),
    ).toEqual([
      LAN,
      "http://studio.local:4280",
      "http://pc:4280",
      "http://100.101.102.103:4280",
      "http://127.0.0.1:4280",
    ]);
  });

  it("prefers the server's LAN address over a localhost page, else falls back to the page", () => {
    expect(preferredUrl([LAN], "http://localhost:4280")).toBe(LAN);
    expect(preferredUrl([], "http://localhost:4280")).toBe("http://localhost:4280");
    expect(preferredUrl(["http://100.70.1.2:4280"], "http://studio.local:4280")).toBe(
      "http://studio.local:4280",
    );
  });
});

describe("cleanServerUrl", () => {
  it("adds http://, trims and drops trailing slashes", () => {
    expect(cleanServerUrl(" 192.168.1.20:4280/ ")).toBe(LAN);
    expect(cleanServerUrl("studio.local:4281")).toBe("http://studio.local:4281");
    expect(cleanServerUrl("https://pc.tail1234.ts.net/")).toBe("https://pc.tail1234.ts.net");
    expect(cleanServerUrl("http://[fd7a::1]:4280")).toBe("http://[fd7a::1]:4280");
    expect(cleanServerUrl("http://host:4280/dull")).toBe("http://host:4280/dull");
  });

  it("refuses anything a shell would treat specially inside quotes, and non-http schemes", () => {
    for (const bad of [
      "",
      "   ",
      'http://x"; rm -rf ~; echo "',
      "http://$(id):4280",
      "http://a`whoami`:4280",
      "http://host:4280/?a=1&b=2",
      "http://user@host:4280",
      "http://host name:4280",
      "http://host:4280/a b",
      "http://host:4280/$HOME",
      "http://host:4280/#x",
      "ftp://host",
      "javascript://alert(1)",
    ])
      expect(cleanServerUrl(bad), bad).toBeNull();
  });
});

describe("desktopOs", () => {
  it("reads the desktop OS from the user agent", () => {
    expect(
      desktopOs("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36"),
    ).toBe("windows");
    expect(
      desktopOs("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.1 Safari"),
    ).toBe("macos");
    expect(desktopOs("Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0")).toBe("linux");
    expect(desktopOs("Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 Chrome/131.0")).toBe(
      "linux",
    );
  });

  it("is null on phones, tablets (an iPad asking for the desktop site too) and unknown agents", () => {
    expect(
      desktopOs("Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) Mobile/15E148 Safari/604.1"),
    ).toBeNull();
    expect(
      desktopOs("Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 Chrome/131.0 Mobile"),
    ).toBeNull();
    expect(desktopOs("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Version/18.1 Safari", 5)).toBeNull();
    expect(desktopOs("curl/8.0")).toBeNull();
  });
});

describe("runner commands", () => {
  it("builds the sh and PowerShell one-liners with the server address in the query", () => {
    expect(runnerCommands("macos", LAN)).toEqual({
      install: `curl -fsSL "${LAN}/runner/install.sh?url=${LAN}" | sh`,
      pair: "dull-runner pair",
      service: "dull-runner service install",
    });
    expect(runnerCommands("linux", LAN).install).toBe(
      `curl -fsSL "${LAN}/runner/install.sh?url=${LAN}" | sh`,
    );
    expect(runnerCommands("windows", LAN).install).toBe(`irm "${LAN}/runner/install.ps1?url=${LAN}" | iex`);
  });

  it("adds a profile as &profile= and names the command after it", () => {
    expect(runnerCommands("windows", LAN, " Work ")).toEqual({
      install: `irm "${LAN}/runner/install.ps1?url=${LAN}&profile=work" | iex`,
      pair: "dull-runner-work pair",
      service: "dull-runner-work service install",
    });
    expect(runnerCommands("linux", LAN, "   ").pair).toBe("dull-runner pair");
  });

  it("keeps typed profile names shell-safe", () => {
    expect(profileName("Work Laptop")).toBe("work-laptop");
    expect(profileName("work; rm -rf ~")).toBe("work-rm-rf");
    expect(profileName("$(whoami)")).toBe("whoami");
    expect(profileName('"x" | sh')).toBe("x-sh");
    expect(profileName("--home--")).toBe("home");
    expect(profileName("a".repeat(40))).toHaveLength(20);
    const cmd = runnerCommands("macos", LAN, "`id`&x=1").install;
    expect(cmd).toBe(`curl -fsSL "${LAN}/runner/install.sh?url=${LAN}&profile=idx1" | sh`);
  });

  it("percent-encodes the address in the query but keeps : and / readable", () => {
    expect(runnerCommands("macos", "http://[fd7a::1]:4280").install).toBe(
      'curl -fsSL "http://[fd7a::1]:4280/runner/install.sh?url=http://%5Bfd7a::1%5D:4280" | sh',
    );
  });
});
