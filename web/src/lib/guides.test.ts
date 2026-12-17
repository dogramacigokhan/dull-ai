import { describe, expect, it } from "vitest";
import {
  fillPlaceholders,
  GUIDE_INDEX,
  GUIDE_SOURCES,
  type GuideId,
  guideIdFromHref,
  guideText,
  guideTitle,
  guideVars,
  parseIndex,
  splitGuide,
} from "./guides";

const VARS = { serverUrl: "http://192.168.1.20:4281", port: "4281" };
const ids = Object.keys(GUIDE_SOURCES) as GuideId[];

describe("the bundled guides", () => {
  it("lists every guide once in the README, each with a title and a blurb", () => {
    expect(GUIDE_INDEX.map((e) => e.id).toSorted()).toEqual(ids.toSorted());
    for (const e of GUIDE_INDEX) {
      expect(e.title).not.toBe("");
      expect(e.blurb).not.toBe("");
    }
  });

  it("gives every guide a title and an In short section", () => {
    for (const id of ids) {
      const parts = splitGuide(GUIDE_SOURCES[id]);
      expect(parts.title, id).not.toBe("");
      expect(parts.short, id).toBeTruthy();
      expect(parts.body, id).not.toBe("");
      expect(guideTitle(id), id).not.toBe("");
    }
  });

  it("uses only placeholders the app fills, and links only to guides that exist", () => {
    for (const id of ids) {
      const filled = guideText(id, VARS);
      expect(filled, id).not.toMatch(/\{\{/);
      for (const [, href] of filled.matchAll(/\]\(([^)]+)\)/g))
        if (!/^https?:/.test(href!)) expect(guideIdFromHref(href), `${id} → ${href}`).not.toBeNull();
    }
  });
});

describe("guideText", () => {
  it("shows a link to a repository file outside the guides as plain text, keeps the others", () => {
    const text = guideText("claude-accounts", VARS);
    expect(GUIDE_SOURCES["claude-accounts"]).toContain("[LEGAL.md](../../LEGAL.md)");
    expect(text).not.toContain("](../");
    expect(text).toContain('read "Several Claude accounts" in LEGAL.md.');
    expect(text).toContain("[Data and secrets folders](secrets-folder.md)");
  });
});

describe("parseIndex", () => {
  it("reads the table rows in order and skips unknown guides and other lines", () => {
    const md = [
      "# Setup guides",
      "| Guide | When you need it |",
      "|---|---|",
      "| [Your password](password.md) | First run, change it. |",
      "| [Nope](nope.md) | Not a guide. |",
      "| [Keep Dull running](always-on.md) | Start with the computer. |",
    ].join("\n");
    expect(parseIndex(md)).toEqual([
      { id: "password", title: "Your password", blurb: "First run, change it." },
      { id: "always-on", title: "Keep Dull running", blurb: "Start with the computer." },
    ]);
  });
});

describe("splitGuide", () => {
  it("splits off the title and the In short section", () => {
    const md =
      "# Title\n\n## In short\nShort one.\nTwo.\n\n## Steps\n1. Do it\n\n## If it doesn't work\nAsk.\n";
    expect(splitGuide(md)).toEqual({
      title: "Title",
      short: "Short one.\nTwo.",
      body: "## Steps\n1. Do it\n\n## If it doesn't work\nAsk.",
    });
  });

  it("copes with CRLF files and guides without In short", () => {
    expect(splitGuide("# T\r\n\r\nBody\r\n")).toEqual({ title: "T", short: null, body: "Body" });
    expect(splitGuide("# T\n## In short\nAll of it")).toEqual({ title: "T", short: "All of it", body: "" });
  });
});

describe("placeholders and links", () => {
  it("fills serverUrl and port, leaves unknown names as written", () => {
    expect(fillPlaceholders("`{{serverUrl}}` on {{port}}, {{port}} · {{other}}", VARS)).toBe(
      "`http://192.168.1.20:4281` on 4281, 4281 · {{other}}",
    );
  });

  it("maps guide links to guides and README to the list", () => {
    expect(guideIdFromHref("password.md")).toBe("password");
    expect(guideIdFromHref("./fixed-address.md#dhcp")).toBe("fixed-address");
    expect(guideIdFromHref("README.md")).toBe("index");
    expect(guideIdFromHref("nope.md")).toBeNull();
    expect(guideIdFromHref("https://tailscale.com")).toBeNull();
    expect(guideIdFromHref("../MACHINES.md")).toBeNull();
    expect(guideIdFromHref(undefined)).toBeNull();
  });

  it("takes the server's best address and port, else the page's", () => {
    const page = { origin: "http://localhost:4280", port: "4280", protocol: "http:" };
    expect(
      guideVars({ urls: ["http://100.70.1.2:4280", "http://192.168.1.20:4280"], port: 4280 }, page),
    ).toEqual({
      serverUrl: "http://192.168.1.20:4280",
      port: "4280",
    });
    expect(
      guideVars(undefined, { origin: "http://localhost:4281", port: "4281", protocol: "http:" }),
    ).toEqual({
      serverUrl: "http://localhost:4281",
      port: "4281",
    });
    expect(
      guideVars(undefined, { origin: "https://pc.tail1.ts.net", port: "", protocol: "https:" }).port,
    ).toBe("443");
  });
});
