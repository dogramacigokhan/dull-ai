import type { RoutineCategory } from "@shared/types";
import { Chip } from "@/components/Chip";
import { CATEGORY_ICON } from "./icons";
import { CATEGORIES, CATEGORY_LABEL } from "./model";

/**
 * A routine's group as wrapping chips (icon + label): six groups don't fit a segmented control on a phone. Routine
 * detail (saves at once), new routine, the custom routine popup.
 */
export function CategoryPicker({
  value,
  onChange,
}: {
  value: RoutineCategory;
  onChange: (category: RoutineCategory) => void;
}) {
  return (
    <div role="group" aria-label="Category" className="flex flex-wrap gap-2">
      {CATEGORIES.map((c) => (
        <Chip key={c} pressed={value === c} onClick={() => onChange(c)} icon={CATEGORY_ICON[c]}>
          {CATEGORY_LABEL[c]}
        </Chip>
      ))}
    </div>
  );
}
