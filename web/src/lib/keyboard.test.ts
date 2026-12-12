import { describe, expect, it } from "vitest";
import { opensKeyboard } from "./keyboard";

describe("opensKeyboard", () => {
  it("is true for text fields, textareas and editable content", () => {
    expect(opensKeyboard({ tagName: "TEXTAREA" })).toBe(true);
    expect(opensKeyboard({ tagName: "INPUT", type: "text" })).toBe(true);
    expect(opensKeyboard({ tagName: "INPUT", type: "" })).toBe(true);
    for (const type of ["search", "password", "number", "email", "url"])
      expect(opensKeyboard({ tagName: "INPUT", type })).toBe(true);
    expect(opensKeyboard({ tagName: "DIV", isContentEditable: true })).toBe(true);
  });
  it("is false for controls without a keyboard, read-only or disabled fields and the rest", () => {
    for (const type of ["checkbox", "radio", "range", "button", "submit", "file", "color"])
      expect(opensKeyboard({ tagName: "INPUT", type })).toBe(false);
    expect(opensKeyboard({ tagName: "TEXTAREA", readOnly: true })).toBe(false);
    expect(opensKeyboard({ tagName: "INPUT", type: "text", disabled: true })).toBe(false);
    expect(opensKeyboard({ tagName: "BUTTON" })).toBe(false);
    expect(opensKeyboard({ tagName: "SELECT" })).toBe(false);
    expect(opensKeyboard(null)).toBe(false);
  });
});
