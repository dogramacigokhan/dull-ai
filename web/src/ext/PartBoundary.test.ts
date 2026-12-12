import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PartBoundary } from "./PartBoundary";

afterEach(() => vi.restoreAllMocks());

// These tests have no DOM, and React runs error boundaries only in one: after the plain render, the boundary's two
// steps are called the way React calls them when a child throws (getDerivedStateFromError, then componentDidCatch).
describe("PartBoundary", () => {
  const what = "hello: slot test.slot";
  const thrown = (props: { fallback?: string }) => {
    const boundary = new PartBoundary({ what, children: "part", ...props });
    boundary.state = PartBoundary.getDerivedStateFromError();
    return boundary;
  };

  it("renders its part; once the part threw, the fallback, or nothing without one", () => {
    expect(
      renderToStaticMarkup(createElement(PartBoundary, { what, fallback: "plain", children: "part" })),
    ).toBe("part");
    expect(thrown({}).render()).toBeNull();
    expect(thrown({ fallback: "plain" }).render()).toBe("plain");
  });

  it("logs the throw once, with whose part it was", () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const error = new Error("boom");
    thrown({}).componentDidCatch(error, { componentStack: "\n    at Part" });
    expect(log.mock.calls).toEqual([
      ["Extension hello: slot test.slot failed to render:", error, "\n    at Part"],
    ]);
  });
});
