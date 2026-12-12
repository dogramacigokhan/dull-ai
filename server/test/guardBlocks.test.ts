// Recent guard blocks: one-line rows (a path or a command, clipped) and the newest-first ring of 100.
import { describe, expect, it } from "vitest";
import type { GuardBlock } from "../../shared/types.ts";
import { MAX_BLOCKS, toBlock, withBlock } from "../src/guardBlocks.ts";

const AT = "2026-11-13T14:00:00.000Z";

describe("toBlock", () => {
  it("keeps who, which tool and the call's target summary", () => {
    expect(toBlock({ taskId: "t1", agentId: "sub:t1:a1", tool: "Read", input: { file_path: "D:\\creds\\asc\\key.p8" }, reason: "Credentials guard: protected path" }, AT))
      .toEqual({ at: AT, taskId: "t1", agentId: "sub:t1:a1", tool: "Read", reason: "Credentials guard: protected path", target: "D:/creds/asc/key.p8" });
  });
  it("one line, commands clipped to 200 chars; a missing reason says Blocked", () => {
    const b = toBlock({ taskId: null, agentId: "dull", tool: "Bash", input: { command: `cat a\n${"x".repeat(400)}` }, reason: null }, AT);
    expect(b.target).not.toContain("\n");
    expect(b.target.length).toBe(200);
    expect(b.reason).toBe("Blocked.");
  });
});

describe("withBlock", () => {
  it("newest first, capped at 100", () => {
    let list: GuardBlock[] = [];
    for (let i = 0; i < MAX_BLOCKS + 5; i++) list = withBlock(list, { ...toBlock({ taskId: null, agentId: "dull", tool: "Read", input: {}, reason: null }, AT), target: `#${i}` });
    expect(list).toHaveLength(MAX_BLOCKS);
    expect(list[0]!.target).toBe(`#${MAX_BLOCKS + 4}`);
    expect(list.at(-1)!.target).toBe("#5");
  });
});
