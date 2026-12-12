// The Dull agent's first message after a resume carries a changed system prompt (a resume keeps the session's own).
import { describe, expect, it } from "vitest";
import { registerDeliverer } from "../src/agentMessages.ts";
import { promptCatchUp } from "../src/dullAgent.ts";

registerDeliverer("dull", () => undefined); // dullAgent.ts's own deliverer would open a real SDK session

const NOTE = "[Dull] You just woke up …\n\n---\n\nhello";

describe("promptCatchUp", () => {
  it("a new session gets the prompt as its system prompt: the note alone, and its hash to keep", () => {
    const r = promptCatchUp(NOTE, "prompt v1", false, undefined);
    expect(r.text).toBe(NOTE);
    expect(r.hash).toMatch(/^[0-9a-f]{40}$/);
  });

  it("a resume with the same prompt sends the note alone", () => {
    const { hash } = promptCatchUp(NOTE, "prompt v1", false);
    expect(promptCatchUp(NOTE, "prompt v1", true, hash)).toEqual({ text: NOTE, hash });
  });

  it("a resume with a changed prompt sends it in full before the note, and the new hash", () => {
    const old = promptCatchUp(NOTE, "prompt v1", false).hash;
    const r = promptCatchUp(NOTE, "prompt v2", true, old);
    expect(r.hash).not.toBe(old);
    expect(r.text.startsWith("[Dull] Your instructions changed")).toBe(true);
    expect(r.text).toContain("replace your earlier system prompt");
    expect(r.text.indexOf("prompt v2")).toBeLessThan(r.text.indexOf(NOTE));
    expect(r.text.endsWith(`\n\n---\n\n${NOTE}`)).toBe(true);
    expect(promptCatchUp(NOTE, "prompt v2", true, r.hash).text).toBe(NOTE); // sent once
  });

  it("a session saved before hashes were kept gets the prompt once", () => {
    expect(promptCatchUp(NOTE, "prompt v1", true, undefined).text).toContain("prompt v1");
  });
});
