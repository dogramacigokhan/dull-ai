import type { FleetJob, IntegrationInfo, IntegrationReport } from "@shared/types";
import { describe, expect, it } from "vitest";
import {
  canRetry,
  dataAdapterFolder,
  fieldsLine,
  integrationStatus,
  integrationWork,
  integrationWorkTitle,
  jobsCount,
  reportMissingLine,
} from "./integrations";

const AT = "2026-12-02T10:00:00.000Z";
const LIST = [
  { id: "example", name: "Example fleet" },
  { id: "cloud", name: "Cloud agent" },
];
const job = (id: string, integration: string | undefined, over: Partial<FleetJob> = {}): FleetJob => ({
  id,
  ...(integration ? { integration } : {}),
  title: id,
  state: "doing",
  by: "task:t1",
  sentAt: AT,
  seenAt: AT,
  ...over,
});
const report: IntegrationReport = { at: AT, used: "j-1", worked: "", didnt: "", improve: "" };

describe("integrationWork", () => {
  it("groups jobs by integration in send order, then reports and missing reports", () => {
    const work = integrationWork(
      {
        fleet: [job("j-1", "cloud"), job("j-2", "example"), job("j-3", "cloud")],
        integrationReports: { example: report },
        integrationReportMissing: { cloud: AT, gone: AT },
      },
      LIST,
    );
    expect(work.map((w) => [w.name, w.jobs.map((j) => j.id), !!w.report, w.missing])).toEqual([
      ["Cloud agent", ["j-1", "j-3"], false, AT],
      ["Example fleet", ["j-2"], true, undefined],
      ["gone", [], false, AT],
    ]);
    expect(integrationWorkTitle(work)).toBe("Integrations");
    expect(integrationWorkTitle(work.slice(1, 2))).toBe("Example fleet");
  });

  it("is empty without work; a report wins over a stale missing flag", () => {
    expect(integrationWork({}, LIST)).toEqual([]);
    const [w] = integrationWork(
      { integrationReports: { example: report }, integrationReportMissing: { example: AT } },
      LIST,
    );
    expect(w?.missing).toBeUndefined();
  });
});

describe("lines", () => {
  it("names the missing report with its article", () => {
    expect(reportMissingLine("Example fleet")).toBe("Ended without an Example fleet report");
    expect(reportMissingLine("Cloud agent")).toBe("Ended without a Cloud agent report");
  });

  it("counts jobs on one integration by name, across several as jobs", () => {
    expect(jobsCount([], LIST)).toBeNull();
    expect(jobsCount([job("j-1", "example"), job("j-2", "example")], LIST)).toEqual({
      n: 2,
      label: "on Example fleet",
    });
    expect(jobsCount([job("j-1", "example"), job("j-2", "cloud")], LIST)).toEqual({ n: 2, label: "jobs" });
  });

  it("puts the send fields in one line, leaving out objects and empty values", () => {
    expect(fieldsLine({ needs: ["android", "ios"], priority: "high", meta: { a: 1 }, note: " " })).toBe(
      "needs: android, ios · priority: high",
    );
    expect(fieldsLine(undefined)).toBeNull();
    expect(fieldsLine({ brief: "x".repeat(80) })).toBe(`brief: ${"x".repeat(59)}…`);
  });
});

describe("Settings › Integrations", () => {
  const info = (over: Partial<IntegrationInfo>): IntegrationInfo => ({
    id: "example",
    name: "Example fleet",
    description: "",
    hasIcon: false,
    source: "repo",
    available: true,
    enabled: true,
    on: true,
    state: "ready",
    ops: [],
    reportRequired: false,
    sendRepo: false,
    returns: [],
    ...over,
  });

  it("puts an invalid manifest first, then why it is off, else the connection state", () => {
    expect(integrationStatus(info({ problem: "id is missing", on: false, state: "off" }))).toEqual({
      label: "Invalid integration.json",
      tone: "red",
      line: "id is missing",
    });
    expect(
      integrationStatus(info({ on: false, enabled: false, state: "off", line: "switched off" })),
    ).toEqual({
      label: "Off",
      tone: "neutral",
      line: "Switched off",
    });
    expect(integrationStatus(info({ on: false, state: "off", line: "unavailable" })).tone).toBe("amber");
    expect(integrationStatus(info({ state: "refused", line: "not signed in" }))).toEqual({
      label: "Refused",
      tone: "amber",
      line: "Not signed in",
    });
    expect(canRetry(info({ state: "error" }))).toBe(true);
    expect(canRetry(info({ state: "ready" }))).toBe(false);
    expect(canRetry(info({ on: false, state: "off" }))).toBe(false);
  });

  it("names the owner's adapter folder with the data folder's own separator", () => {
    expect(dataAdapterFolder("/home/me/dull/data")).toBe("/home/me/dull/data/integrations");
    expect(dataAdapterFolder("D:\\Dull\\data\\")).toBe("D:\\Dull\\data\\integrations");
    expect(dataAdapterFolder("D:/Dull/data")).toBe("D:/Dull/data/integrations");
  });
});
