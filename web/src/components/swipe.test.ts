import { describe, expect, it } from "vitest";
import { swipeEnd, swipeOffset } from "./swipe";

describe("swipe to delete", () => {
  it("keeps the row between its rest and its full width", () => {
    expect(swipeOffset(30, 390)).toBe(0);
    expect(swipeOffset(-120, 390)).toBe(-120);
    expect(swipeOffset(-500, 390)).toBe(-390);
  });

  it("closes, opens or deletes on release", () => {
    expect(swipeEnd(-69, 390)).toBe("closed");
    expect(swipeEnd(-70, 390)).toBe("open");
    expect(swipeEnd(-214, 390)).toBe("open");
    expect(swipeEnd(-215, 390)).toBe("delete");
  });
});
