import { describe, expect, it } from "vitest";
import { contextLines, contextPercent, contextTone, tokens } from "./context";

const at = "2026-11-13T14:02:00.000Z";
const c = (used: number, max = 1_000_000) => ({ used, max, at });

describe("context chip values", () => {
  it("tokens", () => {
    expect([tokens(950), tokens(412_345), tokens(1_000_000), tokens(1_250_000)]).toEqual([
      "950",
      "412k",
      "1M",
      "1.25M",
    ]);
  });
  it("percent of the window", () => {
    expect(contextPercent(c(312_000))).toBe(31);
    expect(contextPercent(c(5, 0))).toBe(0);
    expect(contextPercent(c(2_000_000))).toBe(100);
  });
  it("tone: amber near the reset or 80% of the window, red near the window", () => {
    expect(contextTone(c(100_000), 400_000)).toBeUndefined();
    expect(contextTone(c(370_000), 400_000)).toBe("amber");
    expect(contextTone(c(170_000, 200_000), 0)).toBe("amber");
    expect(contextTone(c(195_000, 200_000), 400_000)).toBe("red");
  });
  it("popover lines", () => {
    const l = contextLines(c(312_000), 400_000);
    expect(l.usage).toMatch(/^312k \/ 1M tokens · approx · updated \d\d:\d\d$/);
    expect(l.reset).toBe("Fresh session at 400k");
    expect(contextLines(c(10_000, 200_000), 400_000).reset).toContain("auto-compaction acts first");
    expect(contextLines(c(10_000), 0).reset).toBe("No automatic context reset");
  });
});
