import { describe, expect, it } from "vitest";
import { distanceFromBottom, nextStuck, STICK_PX } from "./stick";

// a 1000px tall conversation in a 400px scroller: the bottom is at scrollTop 600
const at = (top: number) => ({ top, height: 1000, client: 400 });

describe("distanceFromBottom", () => {
  it("is 0 at the bottom and while rubber-banding past it", () => {
    expect(distanceFromBottom(at(600))).toBe(0);
    expect(distanceFromBottom(at(640))).toBe(0);
    expect(distanceFromBottom(at(100))).toBe(500);
  });
});

describe("nextStuck", () => {
  it("sticks at the bottom, whatever it was (also when the browser clamps a shrinking log)", () => {
    expect(nextStuck(false, 700, at(600))).toBe(true);
    expect(nextStuck(false, 100, at(599.5))).toBe(true);
  });
  it("lets go as soon as the owner scrolls up, even a little", () => {
    expect(nextStuck(true, 600, at(590))).toBe(false);
  });
  it("sticks again when scrolling down to within the threshold", () => {
    expect(nextStuck(false, 400, at(600 - STICK_PX))).toBe(true);
    expect(nextStuck(false, 400, at(600 - STICK_PX - 1))).toBe(false);
  });
  it("keeps its state when the position didn't move (a resize)", () => {
    expect(nextStuck(true, 300, at(300))).toBe(true);
    expect(nextStuck(false, 580, at(580))).toBe(false);
  });
});
