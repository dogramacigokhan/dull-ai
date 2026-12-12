import { oneOf, usePref } from "./usePref";

// Theme + accent (Settings → Appearance, More). Stored per device; applied as <html data-theme / data-accent>.
// index.html applies the saved values before first paint with the same keys.

export const THEMES = ["system", "light", "dark"] as const;
export const ACCENTS = ["iris", "azure", "orchid"] as const;
export type ThemeMode = (typeof THEMES)[number];
export type AccentName = (typeof ACCENTS)[number];

const isTheme = oneOf(THEMES);
const isAccent = oneOf(ACCENTS);

function apply(attr: "theme" | "accent", value: string | undefined) {
  const root = document.documentElement;
  if (value === undefined) delete root.dataset[attr];
  else root.dataset[attr] = value;
}

// --bg per theme (index.css). The theme-color metas (index.html) colour the phone's status bar / browser bar.
const BAR_COLOR = { light: "#f3f4f6", dark: "#08090b" } as const;

/** A forced theme sets both theme-color metas to its colour; "system" restores one per scheme. */
function applyBarColor(mode: ThemeMode) {
  for (const meta of document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')) {
    meta.content = BAR_COLOR[mode === "system" ? (meta.media.includes("dark") ? "dark" : "light") : mode];
  }
}

export function useAppearance() {
  const [theme, saveTheme] = usePref<ThemeMode>("theme", "system", isTheme);
  const [accent, saveAccent] = usePref<AccentName>("accent", "iris", isAccent);
  return {
    theme,
    accent,
    setTheme(mode: ThemeMode) {
      saveTheme(mode);
      apply("theme", mode === "system" ? undefined : mode);
      applyBarColor(mode);
    },
    setAccent(name: AccentName) {
      saveAccent(name);
      apply("accent", name === "iris" ? undefined : name);
    },
  };
}

/** The theme actually shown (system resolved), for a one-tap light/dark toggle. */
export const resolvedDark = (theme: ThemeMode) =>
  theme === "dark" || (theme === "system" && window.matchMedia("(prefers-color-scheme: dark)").matches);
