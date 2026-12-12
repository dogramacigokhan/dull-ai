import type { ReactNode } from "react";
import { PartBoundary } from "./PartBoundary";
import { slotParts, type SlotName, type SlotProps } from "./registry";

/**
 * A place in the core that extensions can fill: renders what each loaded extension registered for `name`, every one
 * with the slot's props. With none registered it renders `fallback`: the core's own default where the slot replaces
 * one, nothing otherwise. A part that throws shows nothing and leaves the others and the page standing (PartBoundary);
 * not the fallback, which is the core's way without the extension.
 */
export function Slot<N extends SlotName>(props: { name: N; fallback?: ReactNode } & SlotProps[N]) {
  // read through the wide type: the rest of a generic SlotProps[N] can't be spread
  const { name, fallback = null, ...rest } = props as { name: string; fallback?: ReactNode };
  const parts = slotParts(name);
  if (!parts.length) return fallback;
  return parts.map(({ id, Part }) => (
    <PartBoundary key={id} what={`${id}: slot ${name}`}>
      <Part {...rest} />
    </PartBoundary>
  ));
}
