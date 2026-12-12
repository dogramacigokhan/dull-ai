import { useSyncExternalStore } from "react";

// "Keyboard open" on phones = an element that brings up the on-screen keyboard has focus, on a coarse pointer.
// focusin / focusout behave the same on iOS (whose keyboard doesn't resize the layout viewport) and on Android.
// Mirrored as <html data-keyboard> for CSS (the `keyboard:` variant in index.css): the tab bar hides and chat docks
// drop the tab bar's room meanwhile, the one exception to DESIGN §4 rule 7. AppShell keeps it tracked
// (`trackKeyboard`); `useKeyboardOpen` is for components that need the value in JS.

/** Input types that don't bring up a keyboard (iOS / Android show no keyboard or their own picker). */
const NO_KEYBOARD = new Set([
  "button",
  "checkbox",
  "color",
  "file",
  "hidden",
  "image",
  "radio",
  "range",
  "reset",
  "submit",
]);

/** What `opensKeyboard` reads of a focused element (an HTMLElement fits). */
export interface FocusTarget {
  tagName: string;
  type?: string;
  readOnly?: boolean;
  disabled?: boolean;
  isContentEditable?: boolean;
}

/** Whether focusing this element brings up the on-screen keyboard. */
export function opensKeyboard(el: FocusTarget | null | undefined): boolean {
  if (!el) return false;
  if (el.isContentEditable) return true;
  if (el.disabled || el.readOnly) return false;
  if (el.tagName === "TEXTAREA") return true;
  if (el.tagName === "INPUT") return !NO_KEYBOARD.has((el.type || "text").toLowerCase());
  return false;
}

let open = false;
let users = 0;
const listeners = new Set<() => void>();

function update(target: EventTarget | null) {
  const next =
    target instanceof HTMLElement && opensKeyboard(target) && window.matchMedia("(pointer: coarse)").matches;
  if (next === open) return;
  open = next;
  document.documentElement.toggleAttribute("data-keyboard", open);
  for (const fn of listeners) fn();
}

const onFocusIn = (e: FocusEvent) => update(e.target);
// relatedTarget = the element taking focus (none: focus left for the page), so moving between fields never flickers
const onFocusOut = (e: FocusEvent) => update(e.relatedTarget);

/** Start tracking (ref-counted); returns the stop function. */
export function trackKeyboard(): () => void {
  if (users++ === 0) {
    document.addEventListener("focusin", onFocusIn);
    document.addEventListener("focusout", onFocusOut);
    update(document.activeElement);
  }
  let stopped = false;
  return () => {
    if (stopped) return;
    stopped = true;
    if (--users > 0) return;
    document.removeEventListener("focusin", onFocusIn);
    document.removeEventListener("focusout", onFocusOut);
    update(null);
  };
}

function subscribe(onChange: () => void) {
  listeners.add(onChange);
  const stop = trackKeyboard();
  return () => {
    listeners.delete(onChange);
    stop();
  };
}

/** True while the on-screen keyboard is (most likely) open. Always false on fine pointers. */
export function useKeyboardOpen(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => open,
    () => false,
  );
}
