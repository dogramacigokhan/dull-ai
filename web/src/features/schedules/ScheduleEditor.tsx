import {
  cadenceError,
  MAX_MONTH_DAY,
  MAX_SCHEDULE_NOTES,
  nextOccurrence,
  WEEK_ORDER,
  WEEKDAYS,
} from "@shared/schedules";
import type { Schedule } from "@shared/types";
import { ChevronDown } from "lucide-react";
import { useId, useState } from "react";
import { Field, NativeSelect } from "@/components/Field";
import { MarkdownTextarea } from "@/components/MarkdownTextarea";
import { ResponsivePanel } from "@/components/ResponsivePanel";
import { Segmented } from "@/components/Segmented";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { machineById } from "@/lib/machines";
import { useAppState, useIntegrationMarks, useMachines } from "@/lib/state";
import { useNow } from "@/lib/useNow";
import { cn } from "@/lib/utils";
import { useCreateSchedule, useDeleteSchedule, usePatchSchedule } from "./api";
import {
  cadenceOf,
  draftOf,
  draftProblem,
  machineChoices,
  newDraft,
  routineChoices,
  toCreate,
  toggleDay,
  toPatch,
  whenLabel,
  type ScheduleDraft,
} from "./model";

const EVERY_OPTIONS = [
  { value: "day", label: "Daily" },
  { value: "week", label: "Weekly" },
  { value: "month", label: "Monthly" },
] as const;

const FINDINGS_OPTIONS = [
  { value: "queue", label: "Queue tasks" },
  { value: "draft", label: "Drafts for me" },
] as const;

const FINDINGS_HINT = {
  queue: "They start by themselves once the project is free",
  draft: "They wait as drafts until you start them",
} as const;

/** New or edit a scheduled job (PRODUCT §44). Fresh state per opening (the panel unmounts its content when closed). */
export function ScheduleEditor({
  schedule,
  projectId,
  open,
  onOpenChange,
}: {
  /** Absent = a new one. */
  schedule?: Schedule;
  /** A new one's project (the only project, when there is one). */
  projectId?: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const formId = useId();
  const create = useCreateSchedule();
  const update = usePatchSchedule(schedule?.id ?? "");
  const pending = create.isPending || update.isPending;
  const close = () => onOpenChange(false);

  function save(d: ScheduleDraft, opened: ScheduleDraft) {
    if (pending || draftProblem(d)) return;
    if (!schedule) return create.mutate(toCreate(d), { onSuccess: close });
    const patch = toPatch(d, opened);
    if (Object.keys(patch).length === 0) return close();
    update.mutate(patch, { onSuccess: close });
  }

  return (
    <ResponsivePanel
      open={open}
      onOpenChange={onOpenChange}
      title={schedule ? `Edit ${schedule.name}` : "New schedule"}
      sub="A task in the project on a cadence; what it finds becomes tasks"
      tall
      footer={
        <>
          {schedule && <DeleteButton schedule={schedule} onDone={close} />}
          <span className="flex-1" />
          <Button variant="ghost" onClick={close}>
            Cancel
          </Button>
          <Button type="submit" form={formId} variant="primary" disabled={pending}>
            {schedule ? "Save" : "Create"}
          </Button>
        </>
      }
    >
      <ScheduleForm
        formId={formId}
        initial={schedule ? draftOf(schedule) : newDraft(projectId)}
        onSave={save}
      />
    </ResponsivePanel>
  );
}

function DeleteButton({ schedule, onDone }: { schedule: Schedule; onDone: () => void }) {
  const [confirm, setConfirm] = useState(false);
  const remove = useDeleteSchedule(schedule.id);
  return (
    <Button
      variant={confirm ? "danger" : "ghost"}
      disabled={remove.isPending}
      onClick={() => (confirm ? remove.mutate(undefined, { onSuccess: onDone }) : setConfirm(true))}
    >
      {confirm ? "Delete for good" : "Delete…"}
    </Button>
  );
}

function ScheduleForm({
  formId,
  initial,
  onSave,
}: {
  formId: string;
  initial: ScheduleDraft;
  /** `opened` = the draft as the form opened: the PATCH holds only what changed since. */
  onSave: (d: ScheduleDraft, opened: ScheduleDraft) => void;
}) {
  const id = useId();
  const now = useNow(60_000);
  const state = useAppState((s) => ({ projects: s.projects, routines: s.routines })).data;
  const machines = useMachines();
  const marks = useIntegrationMarks();
  const [opened] = useState(initial);
  const [d, setD] = useState(initial);
  const set = <K extends keyof ScheduleDraft>(key: K, value: ScheduleDraft[K]) =>
    setD((prev) => ({ ...prev, [key]: value }));

  const projects = (state?.projects ?? []).toSorted((a, b) => a.name.localeCompare(b.name));
  const project = projects.find((p) => p.id === d.projectId);
  const routines = routineChoices(state?.routines ?? [], project, marks);
  const known = [...routines.mine, ...routines.rest].some((r) => r.id === d.routineId);
  const computers = machineChoices(project);
  const cadence = cadenceOf(d);
  const cadenceProblem = cadenceError(cadence);
  const next = cadenceProblem ? null : nextOccurrence(cadence, now);

  // a computer without the new project's folder can't run it: back to Auto
  const pickProject = (projectId: string) =>
    setD((prev) => ({
      ...prev,
      projectId,
      machine:
        prev.machine === "auto" ||
        machineChoices(projects.find((p) => p.id === projectId)).includes(prev.machine)
          ? prev.machine
          : "auto",
    }));

  return (
    <form
      id={formId}
      className="flex flex-col gap-5"
      onSubmit={(e) => {
        e.preventDefault();
        onSave(d, opened);
      }}
    >
      <Field label="Name" htmlFor={`${id}-name`}>
        <Input
          id={`${id}-name`}
          value={d.name}
          onChange={(e) => set("name", e.target.value)}
          placeholder="Production health"
          maxLength={120}
          required
        />
      </Field>

      <Field label="Project" htmlFor={`${id}-project`}>
        <NativeSelect
          id={`${id}-project`}
          value={d.projectId}
          onChange={(e) => pickProject(e.target.value)}
          required
        >
          <option value="" disabled>
            Pick a project
          </option>
          {projects.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </NativeSelect>
      </Field>

      <Field
        label="What to check"
        htmlFor={`${id}-what`}
        hint="The run's task description; it files each finding as a task"
      >
        <MarkdownTextarea
          id={`${id}-what`}
          rows={5}
          value={d.description}
          onChange={(e) => set("description", e.target.value)}
          placeholder="New Sentry issues and crash-free rate since the last run, Supabase errors and slow queries. A finding = …"
          required
        />
      </Field>

      <Field label="Routine" htmlFor={`${id}-routine`} hint="Its latest version at each run">
        <NativeSelect
          id={`${id}-routine`}
          value={d.routineId}
          onChange={(e) => set("routineId", e.target.value)}
        >
          <option value="">Auto: the coordinator picks</option>
          {d.routineId && !known && <option value={d.routineId}>Missing routine</option>}
          {routines.mine.length > 0 && (
            <optgroup label={project?.name ?? "This project"}>
              {routines.mine.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
            </optgroup>
          )}
          {routines.mine.length > 0 ? (
            <optgroup label="All routines">
              {routines.rest.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
            </optgroup>
          ) : (
            routines.rest.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))
          )}
        </NativeSelect>
      </Field>

      <Field label="When">
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <Segmented
              label="How often"
              value={d.every}
              options={EVERY_OPTIONS}
              onChange={(v) => set("every", v)}
            />
            <Input
              type="time"
              aria-label="Time"
              value={d.at}
              onChange={(e) => set("at", e.target.value)}
              className="num w-[8.5rem]"
            />
          </div>
          {d.every === "week" && <WeekdayPicker days={d.days} onChange={(days) => set("days", days)} />}
          {d.every === "month" && (
            <label className="flex items-center gap-2.5 text-sm text-ink-2">
              On day
              <NativeSelect pill value={d.monthDay} onChange={(e) => set("monthDay", Number(e.target.value))}>
                {Array.from({ length: MAX_MONTH_DAY }, (_, i) => i + 1).map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </NativeSelect>
              of every month
            </label>
          )}
          {cadenceProblem ? (
            <p className="text-xs text-red-ink">{cadenceProblem}</p>
          ) : (
            <p className="text-xs text-ink-3">
              {next ? (
                <>
                  Next: <span className="num font-[550] text-ink-2">{whenLabel(next, now)}</span>
                  {!d.enabled && " (once it's on)"}
                </>
              ) : (
                "No run in the next two months"
              )}
            </p>
          )}
        </div>
      </Field>

      <Field
        label="Computer"
        htmlFor={`${id}-machine`}
        hint={
          d.machine === "auto"
            ? "Picks the project's usual computer, another online one if it's offline"
            : "Always runs there; waits while it's offline"
        }
      >
        <NativeSelect id={`${id}-machine`} value={d.machine} onChange={(e) => set("machine", e.target.value)}>
          <option value="auto">Auto</option>
          {computers.map((m) => (
            <option key={m} value={m}>
              {machineById(m, machines).name}
            </option>
          ))}
          {d.machine !== "auto" && !computers.includes(d.machine) && (
            <option value={d.machine}>{machineById(d.machine, machines).name} (no folder there)</option>
          )}
        </NativeSelect>
      </Field>

      <Field label="Findings" hint={FINDINGS_HINT[d.followUps]}>
        <Segmented
          label="Findings"
          value={d.followUps}
          options={FINDINGS_OPTIONS}
          onChange={(v) => set("followUps", v)}
        />
      </Field>

      <div className="flex min-h-11 items-center gap-3 text-[14px]">
        <label htmlFor={`${id}-on`} className="flex flex-1 flex-col gap-0.5">
          <span>On</span>
          <span className="text-xs text-ink-3">Off = no runs by the clock; Run now still works</span>
        </label>
        <Switch id={`${id}-on`} checked={d.enabled} onCheckedChange={(v) => set("enabled", v)} />
      </div>

      <NotesField id={`${id}-notes`} value={d.notes} onChange={(notes) => set("notes", notes)} />
    </form>
  );
}

/** Mon … Sun toggles in one row (seven fit a phone); at least one stays on. */
function WeekdayPicker({ days, onChange }: { days: number[]; onChange: (days: number[]) => void }) {
  return (
    <div role="group" aria-label="Weekdays" className="grid grid-cols-7 gap-1.5 lg:max-w-[420px]">
      {WEEK_ORDER.map((day) => (
        <button
          key={day}
          type="button"
          aria-pressed={days.includes(day)}
          onClick={() => onChange(toggleDay(days, day))}
          className="min-h-11 rounded-full bg-fill text-[13px] font-[550] text-ink-2 transition-colors duration-(--dur-1) hover:bg-fill-2 hover:text-ink aria-pressed:bg-primary aria-pressed:text-on-primary lg:min-h-9"
        >
          {WEEKDAYS[day]}
        </button>
      ))}
    </div>
  );
}

/** The job's memory between runs, folded away (the runs keep it current; the owner may correct it). */
function NotesField({ id, value, onChange }: { id: string; value: string; onChange: (v: string) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="flex flex-col gap-2">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className="flex min-h-11 cursor-pointer items-center gap-2 text-left text-sm font-[550] text-ink-2 [--icon:16px]"
      >
        Job notes
        <span className="num font-normal text-ink-3">
          {value.length
            ? `${value.length.toLocaleString()} / ${MAX_SCHEDULE_NOTES.toLocaleString()}`
            : "empty"}
        </span>
        <ChevronDown
          aria-hidden
          className={cn("ml-auto text-ink-3 transition-transform duration-(--dur-2)", open && "rotate-180")}
        />
      </button>
      {open && (
        <>
          <MarkdownTextarea
            id={id}
            rows={6}
            value={value}
            maxLength={MAX_SCHEDULE_NOTES}
            onChange={(e) => onChange(e.target.value)}
            placeholder="Known issues and the tasks filed for them, baselines, what was checked"
            className="font-mono text-[13px]"
          />
          <p className="text-xs text-ink-3">
            Its memory between runs: each run reads it and saves what the next should know.
          </p>
        </>
      )}
    </div>
  );
}
