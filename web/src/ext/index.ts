// The extension seam's public API (docs/EXTENSIONS.md): what an extension's web part and the core's slots import.
export { ExtRow } from "./ExtRow";
export {
  extDraftExt,
  extNeedsCount,
  extRowKey,
  extTaskParts,
  registerWebExtension,
  slotFilled,
  type ExtEvent,
  type ExtRowProps,
  type NeedsWhere,
  type SlotName,
  type SlotProps,
  type TaskParts,
  type UsageFootRow,
  type WebExtension,
} from "./registry";
export { Slot } from "./Slot";
export { useExtState } from "./useExtState";
