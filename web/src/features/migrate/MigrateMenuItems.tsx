import { ArrowRightLeft, FolderPen, X } from "lucide-react";
import { Link } from "react-router";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import type { MigrateItem } from "@/lib/migration";
import { useCancelMigration } from "@/lib/taskActions";

/**
 * The migration items of a task menu (Run header; the task panel's dimmed migrate icon), from `migrateItem`: "Migrate to
 * Mac…" / "Migrate to…" (opens the sheet); the same item disabled with why under it, plus "Set folder on Mac…" (the
 * project's edit panel) when a folder is all it lacks; or "Cancel migration" while one can be called off.
 */
export function MigrateMenuItems({
  taskId,
  item,
  onMigrate,
}: {
  taskId: string;
  item: MigrateItem;
  onMigrate: () => void;
}) {
  const cancel = useCancelMigration(taskId);
  switch (item.kind) {
    case "cancel":
      return (
        <DropdownMenuItem disabled={cancel.isPending} onSelect={() => cancel.mutate()}>
          <X aria-hidden />
          Cancel migration
        </DropdownMenuItem>
      );
    case "move":
      return (
        <DropdownMenuItem onSelect={onMigrate}>
          <ArrowRightLeft aria-hidden />
          {item.label}
        </DropdownMenuItem>
      );
    case "blocked":
      return (
        <>
          {/* dimmed like any disabled item, the reason kept readable */}
          <DropdownMenuItem disabled className="items-start py-2 data-disabled:opacity-100">
            <ArrowRightLeft aria-hidden className="mt-0.5 opacity-50" />
            <span className="flex min-w-0 flex-col gap-0.5">
              <span className="opacity-50">{item.label}</span>
              <span className="text-[12.5px] leading-tight font-normal text-ink-3">{item.reason}</span>
            </span>
          </DropdownMenuItem>
          {item.fix && (
            <DropdownMenuItem asChild>
              <Link to={`/projects?edit=${encodeURIComponent(item.fix.projectId)}`}>
                <FolderPen aria-hidden />
                {item.fix.label}
              </Link>
            </DropdownMenuItem>
          )}
        </>
      );
  }
}
