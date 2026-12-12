import { useSyncExternalStore } from "react";

// Per-device UI preferences in localStorage ("dull.<key>", JSON). Storage can be missing, full or
// blocked (private mode), so every access is wrapped; the fallback is used whenever a value is unusable.

const PREFIX = "dull.";
const listeners = new Map<string, Set<() => void>>();

function storage(): Storage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

function readRaw(key: string): string | null {
  try {
    return storage()?.getItem(PREFIX + key) ?? null;
  } catch {
    return null;
  }
}

/** Parse a stored value; anything unparsable or rejected by `isValid` gives the fallback. */
export function parsePref<T>(raw: string | null, fallback: T, isValid?: (value: unknown) => value is T): T {
  if (raw === null) return fallback;
  try {
    const value: unknown = JSON.parse(raw);
    if (isValid) return isValid(value) ? value : fallback;
    return value === null || value === undefined ? fallback : (value as T);
  } catch {
    return fallback;
  }
}

export function readPref<T>(key: string, fallback: T, isValid?: (value: unknown) => value is T): T {
  return parsePref(readRaw(key), fallback, isValid);
}

/** Store a value (undefined removes it) and notify every usePref on that key. Never throws. */
export function writePref<T>(key: string, value: T | undefined) {
  try {
    const s = storage();
    if (value === undefined) s?.removeItem(PREFIX + key);
    else s?.setItem(PREFIX + key, JSON.stringify(value));
  } catch {
    // quota / blocked storage: the value just isn't remembered
  }
  listeners.get(key)?.forEach((fn) => fn());
}

function subscribe(key: string, onChange: () => void) {
  let set = listeners.get(key);
  if (!set) listeners.set(key, (set = new Set()));
  set.add(onChange);
  const onStorage = (e: StorageEvent) => {
    if (e.key === PREFIX + key) onChange();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    set.delete(onChange);
    window.removeEventListener("storage", onStorage);
  };
}

/**
 * A persisted UI preference: `const [view, setView] = usePref("tasks.view", "list", isView)`.
 * Pass `isValid` for anything that isn't a free-form value (localStorage is an untrusted boundary).
 */
export function usePref<T>(
  key: string,
  fallback: T,
  isValid?: (value: unknown) => value is T,
): [T, (value: T) => void] {
  const raw = useSyncExternalStore(
    (onChange) => subscribe(key, onChange),
    () => readRaw(key),
    () => null,
  );
  return [parsePref(raw, fallback, isValid), (value: T) => writePref(key, value)];
}

/** Guard factory for string-literal prefs: `oneOf(["system", "light", "dark"] as const)`. */
export const oneOf =
  <const T extends readonly string[]>(values: T) =>
  (value: unknown): value is T[number] =>
    typeof value === "string" && values.includes(value);
