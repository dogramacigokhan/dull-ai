// Tags on routines and tools (owner, 2026-11-14): shared/tags.ts normalization and the one-time capability backfill.
import { describe, expect, it } from "vitest";
import type { Capability } from "../../shared/types.ts";
import { MAX_TAGS, MAX_TAG_LENGTH, normalizeTag, normalizeTags } from "../../shared/tags.ts";
import { migrateCapabilities, newCapability } from "../src/capabilities.ts";

describe("normalizeTag", () => {
  it("makes lowercase kebab-case with letters, digits, - and . only", () => {
    expect(normalizeTag(" App Store ")).toBe("app-store");
    expect(normalizeTag("react_native")).toBe("react-native");
    expect(normalizeTag("iOS/TestFlight")).toBe("ios-testflight");
    expect(normalizeTag("Three.js!")).toBe("three.js");
    expect(normalizeTag("--a  --  b--")).toBe("a-b");
    expect(normalizeTag("!!!")).toBe("");
  });

  it("caps the length without leaving a trailing dash", () => {
    expect(normalizeTag("a".repeat(40))).toHaveLength(MAX_TAG_LENGTH);
    expect(normalizeTag(`${"a".repeat(MAX_TAG_LENGTH - 1)}-b`)).toBe("a".repeat(MAX_TAG_LENGTH - 1));
  });
});

describe("normalizeTags", () => {
  it("drops empties and duplicates (first wins, order kept), caps the count, splits a string on commas", () => {
    expect(normalizeTags(["Unity", "unity", " ", "MyGame", 3, null])).toEqual(["unity", "mygame"]);
    expect(normalizeTags("ios, App Store,ios")).toEqual(["ios", "app-store"]);
    expect(normalizeTags(Array.from({ length: 12 }, (_, i) => `t${i}`))).toHaveLength(MAX_TAGS);
    expect(normalizeTags(undefined)).toEqual([]);
    expect(normalizeTags({ tags: ["x"] })).toEqual([]);
  });
});

describe("migrateCapabilities", () => {
  /** A capability as saved before tags existed (or with these raw tags). */
  const old = (id: string, tags?: unknown): Capability => {
    const { tags: _, ...c } = newCapability({ name: id, command: id }, []);
    return { ...c, id, ...(tags !== undefined ? { tags } : {}) } as Capability;
  };

  it("backfills the seeds' default tags once (tags missing), normalizes the rest, never overrides the owner's tags", () => {
    const caps = [old("asc"), old("gplay"), old("mine"), old("asc2", ["Unity", "unity"])];
    expect(migrateCapabilities(caps)).toBe(true);
    expect(caps.map((c) => c.tags)).toEqual([["ios", "app-store", "testflight"], ["android", "google-play"], [], ["unity"]]);
    caps[0].tags = []; // the owner cleared them: stays cleared
    expect(migrateCapabilities(caps)).toBe(false);
    expect(caps[0].tags).toEqual([]);
  });
});
