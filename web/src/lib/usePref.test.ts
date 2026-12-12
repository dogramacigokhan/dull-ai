import { afterEach, describe, expect, it, vi } from "vitest";
import { oneOf, parsePref, readPref, writePref } from "./usePref";

const isTheme = oneOf(["system", "light", "dark"] as const);

function fakeStorage(): Storage {
  const data = new Map<string, string>();
  return {
    get length() {
      return data.size;
    },
    clear: () => data.clear(),
    getItem: (k) => data.get(k) ?? null,
    key: (i) => [...data.keys()][i] ?? null,
    removeItem: (k) => void data.delete(k),
    setItem: (k, v) => void data.set(k, v),
  };
}

afterEach(() => vi.unstubAllGlobals());

describe("parsePref", () => {
  it("falls back on missing, broken or rejected values", () => {
    expect(parsePref(null, "system")).toBe("system");
    expect(parsePref("{not json", "system")).toBe("system");
    expect(parsePref('"purple"', "system", isTheme)).toBe("system");
    expect(parsePref('"dark"', "system", isTheme)).toBe("dark");
  });
});

describe("readPref / writePref", () => {
  it("round-trips JSON under the dull. prefix and removes on undefined", () => {
    const storage = fakeStorage();
    vi.stubGlobal("localStorage", storage);
    writePref("theme", "dark");
    expect(storage.getItem("dull.theme")).toBe('"dark"');
    expect(readPref("theme", "system", isTheme)).toBe("dark");
    writePref("theme", undefined);
    expect(readPref("theme", "system", isTheme)).toBe("system");
  });

  it("never throws when storage is blocked", () => {
    vi.stubGlobal("localStorage", {
      getItem: () => {
        throw new Error("SecurityError");
      },
      setItem: () => {
        throw new Error("QuotaExceededError");
      },
    });
    expect(() => writePref("theme", "dark")).not.toThrow();
    expect(readPref("theme", "system")).toBe("system");
  });
});
