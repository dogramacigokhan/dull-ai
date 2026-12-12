import { useState } from "react";
import { useKeyboardOpen } from "@/lib/keyboard";

/** A tray's pager: the item shown of `count` ("1/3", only for 2+); `onGo(±1)` pages round. */
export interface TrayPager {
  index: number;
  count: number;
  onGo: (step: number) => void;
}

/**
 * A Needs-you tray's state over its items' `keys` (oldest first): the one shown (`index`, the `pager`) and whether the
 * body is open: the owner collapses it; while the keyboard is open it is collapsed unless the owner opens it then.
 */
export function useTrayState(keys: readonly string[]) {
  const keyboard = useKeyboardOpen();
  const [collapsed, setCollapsed] = useState(false);
  // shown while typing: only when the owner opens it with the keyboard up
  const [peek, setPeek] = useState(false);
  const [pick, setPick] = useState<string | null>(null);
  const index = Math.max(0, pick === null ? 0 : keys.indexOf(pick));
  const open = keyboard ? peek : !collapsed;
  const pager: TrayPager = {
    index,
    count: keys.length,
    onGo: (step) => setPick(keys[(index + step + keys.length) % keys.length] ?? null),
  };
  return { open, index, onToggle: () => (keyboard ? setPeek(!open) : setCollapsed(open)), pager };
}
