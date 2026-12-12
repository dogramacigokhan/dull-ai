import { MAX_SCHEDULE_DAYS } from "@shared/params";
import type { Machine, Project, Task } from "@shared/types";
import { useId, type ReactNode } from "react";
import { Chip } from "@/components/Chip";
import { Field } from "@/components/Field";
import { ProjectName } from "@/components/ProjectName";
import { Segmented } from "@/components/Segmented";
import { StatusDot } from "@/components/StatusDot";
import { TaskTitle } from "@/components/TaskTitle";
import { Input } from "@/components/ui/input";
import { until } from "@/lib/format";
import { machineById, theMachine, waitHint } from "@/lib/machines";
import {
  atChips,
  atLabel,
  atProblem,
  fromLocalInput,
  progressLine,
  toLocalInput,
  type AtChip,
  type AtPick,
  type StartChoice,
  type StartPick,
  type StartWhen,
} from "@/lib/schedule";

const WHEN_OPTIONS: { value: StartWhen; label: string }[] = [
  { value: "now", label: "Now" },
  { value: "after", label: "After a task" },
  { value: "at", label: "At a time" },
];

const HINT = "text-[12.5px] leading-[1.45] text-ink-3 [&_b]:font-semibold [&_b]:text-ink-2";

/**
 * When a task starts (Task.startAt / startAfter): Now / After a task (pick an unfinished task) / At a time (chips + a
 * date and time). The Builds launcher and the New task page; the picks live in the parent (lib/schedule.ts StartPick,
 * resolved with resolveStart).
 */
export function StartField({
  noun,
  pick,
  onPick,
  choice,
  candidates,
  project,
  machine,
  machines,
  extraChips,
  now,
}: {
  /** What starts: the words around it ("the build is cancelled", "this task is cancelled"). */
  noun: "task" | "build";
  pick: StartPick;
  onPick: (pick: StartPick) => void;
  /** resolveStart(pick, candidates, now). */
  choice: StartChoice;
  /** afterCandidates: the tasks it can wait for. */
  candidates: readonly Task[];
  project: Project | undefined;
  /** The computer it runs on. */
  machine: Machine;
  machines: readonly Machine[];
  /** More chips after the usual ones under At a time (New task: "Usage resets 17:00"): it renders each with `render`. */
  extraChips?: (render: (chip: AtChip) => ReactNode) => ReactNode;
  now: Date;
}) {
  const name = useId();
  const runner = theMachine(machine);
  // a new task says it under its project (MachineHint)
  const blocked = noun === "build" ? waitHint(machine)?.replace("the task", "the build") : null;
  return (
    <Field label="Start" className="gap-2.5">
      <Segmented
        label="Start"
        block
        value={pick.when}
        options={WHEN_OPTIONS}
        onChange={(when) => onPick({ ...pick, when })}
      />
      {pick.when === "now" && (
        <p className={HINT}>
          {project?.exclusive ? (
            <>
              Starts right away. If another <ProjectName project={project} /> task is using {runner.low}, it
              starts when that one ends.
            </>
          ) : (
            "Starts right away."
          )}
        </p>
      )}
      {pick.when === "after" && (
        <>
          {candidates.length ? (
            <div role="radiogroup" aria-label="Start after" className="flex flex-col gap-1.5">
              {candidates.map((t) => {
                const line = progressLine(t, machineById(t.machineId ?? "local", machines).name);
                return (
                  <label
                    key={t.id}
                    className="grid cursor-pointer grid-cols-[20px_minmax(0,1fr)] items-start gap-x-2.5 gap-y-0.5 rounded-sm bg-fill px-3 py-2.5 transition-colors duration-(--dur-1) hover:bg-fill-2 has-checked:bg-accent-soft has-checked:shadow-[inset_0_0_0_1.5px_var(--accent)]"
                  >
                    <input
                      type="radio"
                      name={name}
                      value={t.id}
                      checked={t.id === choice.after?.id}
                      onChange={() => onPick({ ...pick, afterId: t.id })}
                      className="mt-0.5 size-4 accent-(--accent)"
                    />
                    <span className="truncate text-[13.5px] font-semibold">
                      <TaskTitle task={t} />
                    </span>
                    <span className="col-start-2 flex min-w-0 items-center gap-2 text-xs text-ink-3">
                      <StatusDot tone={line.tone} live={line.tone === "accent"} />
                      <span className="truncate">{line.text}</span>
                    </span>
                  </label>
                );
              })}
            </div>
          ) : (
            <p className="rounded-sm bg-fill px-3 py-3 text-[13px] text-ink-3">
              No unfinished tasks to wait for.
            </p>
          )}
          {noun === "build" ? (
            <p className={HINT}>
              Starts when that task is <b>done</b> or <b>ready for review</b>, so it builds what the task
              pushed. If the task fails or you stop it, the build is cancelled and you get a push.
            </p>
          ) : (
            <p className={HINT}>
              Starts when that task is <b>done</b> or <b>ready for review</b>. If it fails or you stop it,
              this task is cancelled and you get a push.
            </p>
          )}
        </>
      )}
      {pick.when === "at" && (
        <AtPanel
          atPick={pick.at}
          atDate={choice.atDate}
          onAt={(at) => onPick({ ...pick, at })}
          chips={atChips(now)}
          extraChips={extraChips}
          runner={runner.low}
          now={now}
        />
      )}
      {blocked && <p className="text-[12.5px] text-amber-ink">{blocked}.</p>}
    </Field>
  );
}

function AtPanel({
  atPick,
  atDate,
  onAt,
  chips,
  extraChips,
  runner,
  now,
}: {
  atPick: AtPick;
  atDate: Date | null;
  onAt: (pick: AtPick) => void;
  chips: readonly AtChip[];
  extraChips?: (render: (chip: AtChip) => ReactNode) => ReactNode;
  /** "the Mac" / "this PC". */
  runner: string;
  now: Date;
}) {
  const problem = atDate ? atProblem(atDate, now) : "Pick a time.";
  const max = new Date(now.getTime() + MAX_SCHEDULE_DAYS * 24 * 60 * 60_000);
  const chip = (c: AtChip) => (
    <Chip
      key={c.id}
      pressed={atPick.chip === c.id}
      onClick={() => {
        // the time as of the tap ("In 1 hour" from now, not from the last re-render); a fixed time stays
        const fresh = atChips(new Date()).find((x) => x.id === c.id);
        onAt({ chip: c.id, at: fresh?.at ?? c.at });
      }}
    >
      {c.label}
    </Chip>
  );
  return (
    <>
      <div role="group" aria-label="Start at" className="flex flex-wrap gap-1.5">
        {chips.map(chip)}
        {extraChips?.(chip)}
      </div>
      <Input
        type="datetime-local"
        aria-label="Start at"
        value={atDate ? toLocalInput(atDate) : ""}
        min={toLocalInput(now)}
        max={toLocalInput(max)}
        onChange={(e) => onAt({ chip: null, at: fromLocalInput(e.target.value) })}
        aria-invalid={problem ? true : undefined}
      />
      {atDate && !problem ? (
        <p className={HINT}>
          Starts <b>{atLabel(atDate, now)}</b>, {until(atDate, now)}. If {runner} is busy or asleep then, it
          starts as soon as it can.
        </p>
      ) : (
        <p className="text-[12.5px] text-red-ink">{problem}</p>
      )}
    </>
  );
}
