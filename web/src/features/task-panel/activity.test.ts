import type { TaskEvent, TaskEventEnvelope } from "@shared/types";
import { describe, expect, it } from "vitest";
import { activityRows } from "./activity";

const log = (...events: TaskEvent[]): TaskEventEnvelope[] =>
  events.map((event, i) => ({ seq: i + 1, taskId: "t1", at: `2026-12-11T10:00:0${i}.000Z`, event }));
const ext = (text: string, key?: string, id = "hello"): TaskEvent => ({
  kind: "ext",
  ext: id,
  type: "job",
  text,
  ...(key === undefined ? {} : { key }),
});
const shown = (rows: ReturnType<typeof activityRows>) =>
  rows.map((r) => `${r.key} ${r.at.slice(17, 19)} ${r.text}`);

describe("activityRows", () => {
  it("shows an extension's rows with one key as one row: at the first one's place, with the latest one's text", () => {
    const rows = activityRows(
      log(
        ext("Job 1 started", "j1"),
        { kind: "system", text: "Between" },
        ext("A note"),
        ext("Job 1 ended", "j1"),
        ext("Their job 1", "j1", "other"), // the same key of another extension: its own row
        ext("A note"), // no key: every row shows
      ),
      (id) => id,
      50,
    );
    expect(shown(rows)).toEqual([
      "6 05 A note",
      "5 04 Their job 1",
      "3 02 A note",
      "2 01 Between",
      "1 00 Job 1 ended",
    ]);
  });
});
