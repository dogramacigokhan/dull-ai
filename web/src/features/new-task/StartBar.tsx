import type { EffortLevel, ModelChoice, ModelOption, PermissionChoice, Task } from "@shared/types";
import { CalendarClock, ChevronsUpDown, Play } from "lucide-react";
import { Segmented } from "@/components/Segmented";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Slot } from "@/ext";
import { modelName } from "@/lib/models";
import { permissionLabel, PERMISSIONS } from "@/lib/permissions";
import { useNow } from "@/lib/useNow";
import { useUpdateTask } from "./api";
import { ActionBar } from "./Flow";
import { coordinatorChoice, scheduledStart } from "./model";

/** Plain aliases while the model list loads (AppState.models can be empty for ~1s after boot). */
const FALLBACK: ModelOption[] = [
  { value: "opus", label: "Opus", description: "" },
  { value: "sonnet", label: "Sonnet", description: "" },
  { value: "haiku", label: "Haiku", description: "" },
];

const ITEM = "min-h-10 rounded-[10px] px-3 pr-8 text-[14px] font-medium text-ink";

/**
 * The mock's start bar (.actionbar + .model-chip): "Coordinator · Opus 5.5 · xhigh" with a menu to override
 * the model, effort and permission mode for this task (PATCH /api/tasks/:id; an extension may add items of its own:
 * the "newTask.menu" slot), and Start ("Schedule · tonight 22:00" / "Start after task" when the draft has a start
 * time or a task to wait for).
 */
export function StartBar({
  task,
  coordinator,
  models,
  canStart,
  starting,
  onStart,
}: {
  task: Task;
  /** settings.models.coordinator */
  coordinator: ModelChoice;
  models: ModelOption[];
  canStart: boolean;
  starting: boolean;
  onStart: () => void;
}) {
  const update = useUpdateTask(task.id);
  const now = useNow();
  const scheduled = scheduledStart(task, now);
  const options = models.length > 0 ? models : FALLBACK;
  const choice = coordinatorChoice(task, coordinator);
  const efforts = options.find((o) => o.value === choice.model)?.efforts ?? [];

  const setModel = (model: string) => {
    const supported = options.find((o) => o.value === model)?.efforts ?? [];
    update.mutate({
      model: model === coordinator.model ? null : model,
      // keep the effort only when the new model supports it
      ...(task.effort && !supported.includes(task.effort) ? { effort: null } : {}),
    });
  };
  const setEffort = (effort: EffortLevel) =>
    update.mutate({ effort: effort === coordinator.effort && !task.model ? null : effort });

  return (
    <ActionBar>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            aria-label="Coordinator model, effort and permissions"
            className="inline-flex min-h-11 max-w-full min-w-0 flex-[0_1_auto] items-center gap-1.5 rounded-full pr-2.5 pl-3 text-[13px] text-ink-2 transition-colors duration-(--dur-1) [--icon:15px] hover:bg-fill"
          >
            <span className="truncate">
              Coordinator · <b className="font-semibold text-ink">{modelName(choice.model, options)}</b>
              {choice.effort && ` · ${choice.effort}`}
              <span className="max-sm:hidden"> · {permissionLabel(task.permissionMode)}</span>
            </span>
            <ChevronsUpDown aria-hidden className="flex-none" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent side="top" align="start" className="min-w-[264px]">
          <DropdownMenuLabel className="px-3 pt-2 pb-1 text-xs text-ink-3">
            Coordinator model
          </DropdownMenuLabel>
          <DropdownMenuRadioGroup value={choice.model} onValueChange={setModel}>
            {options.map((o) => (
              <DropdownMenuRadioItem
                key={o.value}
                value={o.value}
                className={ITEM}
                disabled={update.isPending}
              >
                {o.label}
                {o.value === coordinator.model && <span className="ml-auto text-xs text-ink-3">default</span>}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
          {efforts.length > 0 && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuLabel className="px-3 pt-2 pb-1 text-xs text-ink-3">Effort</DropdownMenuLabel>
              <div className="px-1.5 pb-1.5">
                <Segmented
                  block
                  label="Effort"
                  value={choice.effort ?? ""}
                  options={efforts.map((e) => ({ value: e, label: e }))}
                  onChange={(e) => e && setEffort(e as EffortLevel)}
                />
              </div>
            </>
          )}
          <DropdownMenuSeparator />
          <DropdownMenuLabel className="px-3 pt-2 pb-1 text-xs text-ink-3">Permissions</DropdownMenuLabel>
          <DropdownMenuRadioGroup
            value={task.permissionMode}
            onValueChange={(v) => update.mutate({ permissionMode: v as PermissionChoice })}
          >
            {PERMISSIONS.map((p) => (
              <DropdownMenuRadioItem
                key={p.value}
                value={p.value}
                className={ITEM}
                disabled={update.isPending}
              >
                {p.label}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
          <Slot name="newTask.menu" task={task} />
        </DropdownMenuContent>
      </DropdownMenu>
      <span className="flex-auto" />
      <Button variant="primary" className="min-h-11 px-5" disabled={!canStart || starting} onClick={onStart}>
        {scheduled ? (
          <>
            <CalendarClock aria-hidden />
            <span className="max-sm:hidden">{scheduled.button}</span>
            <span className="sm:hidden">{scheduled.short}</span>
          </>
        ) : (
          <>
            <Play aria-hidden />
            Start
          </>
        )}
      </Button>
    </ActionBar>
  );
}
