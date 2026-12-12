import type { AppState, Task } from "@shared/types";
import { createElement, type ComponentType } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { ExtRow } from "./ExtRow";
import {
  extDraftExt,
  extNeedsCount,
  extRowKey,
  extTaskParts,
  registerWebExtension,
  resetWebExtensions,
  rowRenderer,
  slotFilled,
  slotParts,
  type ExtEvent,
  type ExtRowProps,
  type WebExtension,
} from "./registry";
import { Slot } from "./Slot";

afterEach(resetWebExtensions);

// A slot of the test's own (not one of SlotProps), so it goes in through casts.
const SLOT = "test.slot" as never;
const slots = (part: ComponentType<{ label: string }>) => ({ "test.slot": part }) as WebExtension["slots"];
const html = (props: Record<string, unknown>) =>
  renderToStaticMarkup(
    createElement(Slot as unknown as ComponentType<Record<string, unknown>>, { name: SLOT, ...props }),
  );

const Badge = ({ label }: { label: string }) => createElement("b", null, label);
const Chip = ({ label }: { label: string }) => createElement("i", null, label);
const row = (over: Partial<ExtEvent> = {}): ExtEvent => ({
  kind: "ext",
  ext: "alpha",
  type: "job",
  text: "Job started",
  ...over,
});
const state = { tasks: [{}, {}] } as unknown as AppState;

describe("the web extension registry", () => {
  it("has nothing with no extension", () => {
    expect(slotParts("test.slot")).toEqual([]);
    expect(rowRenderer("alpha", "job")).toBeUndefined();
    expect(extNeedsCount(state, "nav")).toBe(0);
    expect(extNeedsCount(state, "dashboard")).toBe(0);
  });

  it("gives a slot every extension's part, in registration order", () => {
    registerWebExtension({ id: "beta", slots: slots(Chip) });
    registerWebExtension({ id: "alpha", slots: slots(Badge) });
    registerWebExtension({ id: "gamma" });
    expect(slotParts("test.slot")).toEqual([
      { id: "beta", Part: Chip },
      { id: "alpha", Part: Badge },
    ]);
    expect(slotParts("other.slot")).toEqual([]);
  });

  it("replaces an extension that registers again", () => {
    registerWebExtension({ id: "alpha", slots: slots(Badge), needsCount: { nav: () => 5 } });
    registerWebExtension({ id: "alpha", slots: slots(Chip) });
    expect(slotParts("test.slot")).toEqual([{ id: "alpha", Part: Chip }]);
    expect(extNeedsCount(state, "nav")).toBe(0);
  });

  it("finds a row renderer by extension and type only", () => {
    const Job = () => null;
    registerWebExtension({ id: "alpha", rows: { job: Job } });
    expect(rowRenderer("alpha", "job")).toBe(Job);
    expect(rowRenderer("alpha", "other")).toBeUndefined();
    expect(rowRenderer("alpha", "toString")).toBeUndefined();
    expect(rowRenderer("beta", "job")).toBeUndefined();
  });

  it("sums needsCount over the extensions", () => {
    registerWebExtension({ id: "alpha", needsCount: { nav: (s) => s.tasks.length } });
    registerWebExtension({ id: "beta", needsCount: { nav: () => 3 } });
    registerWebExtension({ id: "gamma" });
    expect(extNeedsCount(state, "nav")).toBe(5);
  });

  it("keys rows by extension and key", () => {
    expect(extRowKey(row())).toBeNull();
    expect(extRowKey(row({ key: "j1" }))).toBe(extRowKey(row({ key: "j1", type: "other", text: "Done" })));
    expect(extRowKey(row({ key: "j1" }))).not.toBe(extRowKey(row({ key: "j1", ext: "beta" })));
    expect(extRowKey(row({ key: "" }))).not.toBeNull();
  });
});

describe("<Slot>", () => {
  it("renders the fallback, or nothing, when no extension fills it", () => {
    expect(html({ label: "x" })).toBe("");
    expect(html({ label: "x", fallback: createElement("span", null, "default") })).toBe(
      "<span>default</span>",
    );
  });

  it("renders every part with the slot's props instead of the fallback", () => {
    registerWebExtension({ id: "alpha", slots: slots(Badge) });
    registerWebExtension({ id: "beta", slots: slots(Chip) });
    expect(html({ label: "x", fallback: createElement("span", null, "default") })).toBe("<b>x</b><i>x</i>");
  });
});

describe("<ExtRow>", () => {
  const props = { row: row(), at: "2026-01-01T00:00:00Z", taskId: "t_1", where: "run" as const };
  const render = () => renderToStaticMarkup(createElement(ExtRow, { ...props, fallback: "plain" }));

  it("shows the fallback for a type without a renderer", () => {
    registerWebExtension({ id: "alpha", rows: { other: () => null } });
    expect(render()).toBe("plain");
  });

  it("hands the row to its renderer", () => {
    const Job = ({ row: r, taskId, where }: ExtRowProps) =>
      createElement("p", null, `${r.text} · ${taskId} · ${where}`);
    registerWebExtension({ id: "alpha", rows: { job: Job } });
    expect(render()).toBe("<p>Job started · t_1 · run</p>");
    expect(renderToStaticMarkup(createElement(ExtRow, { ...props, fallback: "plain", wrap: "li" }))).toBe(
      "<li><p>Job started · t_1 · run</p></li>",
    );
  });
});

describe("the pure hooks", () => {
  const state = {} as AppState;
  const task = { id: "t1" } as Task;

  it("says whether a slot is filled", () => {
    expect(slotFilled("task.badge")).toBe(false);
    registerWebExtension({ id: "a", slots: { "task.badge": () => null } });
    expect(slotFilled("task.badge")).toBe(true);
    expect(slotFilled("task.notice")).toBe(false);
  });

  it("counts each place only where an extension counts it", () => {
    const cards = { "dashboard.needs": () => null };
    registerWebExtension({ id: "a", slots: cards, needsCount: { dashboard: () => 2 } });
    registerWebExtension({ id: "b", needsCount: { nav: () => 1 } });
    registerWebExtension({ id: "c", slots: cards, needsCount: { nav: () => 4, dashboard: () => 3 } });
    expect(extNeedsCount(state, "nav")).toBe(5);
    expect(extNeedsCount(state, "dashboard")).toBe(5);
  });

  it("counts nothing on the dashboard for an extension without its cards", () => {
    registerWebExtension({ id: "a", needsCount: { nav: () => 1, dashboard: () => 2 } });
    expect(extNeedsCount(state, "nav")).toBe(1);
    expect(extNeedsCount(state, "dashboard")).toBe(0);
  });

  it("shows a task part when any extension does", () => {
    expect(extTaskParts(task, state)).toEqual({ badge: false, notice: false });
    registerWebExtension({ id: "a", taskParts: () => ({ badge: true }) });
    registerWebExtension({ id: "b", taskParts: (t) => ({ notice: t.id === "t1" }) });
    registerWebExtension({ id: "c" });
    expect(extTaskParts(task, state)).toEqual({ badge: true, notice: true });
    expect(extTaskParts({ id: "t2" } as Task, state)).toEqual({ badge: true, notice: false });
  });

  it("builds a draft's ext: each extension's draftExt, a part without the hook as it is", () => {
    expect(extDraftExt({ a: 1 }, { local: true })).toBeUndefined();
    registerWebExtension({
      id: "a",
      draftExt: (value, { local }) => (local && value !== undefined ? { n: value } : undefined),
    });
    registerWebExtension({ id: "b" });
    expect(extDraftExt({}, { local: true })).toBeUndefined();
    expect(extDraftExt({ a: 1, b: { x: 2 } }, { local: true })).toEqual({ a: { n: 1 }, b: { x: 2 } });
    expect(extDraftExt({ a: 1 }, { local: false })).toBeUndefined();
  });
});
