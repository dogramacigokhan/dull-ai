import type { Routine, RoutineStep, StepScript, StepUse } from "@shared/types";
import { stepKind, type StepKind } from "@shared/routineTree";
import { Bot, Hand, Layers, Send, Split, SquareTerminal } from "lucide-react";
import { useId } from "react";
import { modelLabel } from "@/lib/models";
import { useAnyIntegrationOn, useAppState } from "@/lib/state";
import { Field, NativeSelect } from "../Field";
import { InfoTip } from "../InfoTip";
import { MarkdownTextarea } from "../MarkdownTextarea";
import { Segmented } from "../Segmented";
import { StepCountsLine } from "../StepKind";
import { Input } from "../ui/input";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import { DEFAULT_TIMEOUT_SEC, type StepPatch } from "./model";
import { SUB_AGENTS } from "./subAgents";

/** Nested routines may be picked; the routine being edited is left out of the picker. */
export interface Nesting {
  selfId: string | null;
}

const TIMEOUTS = [60, 300, DEFAULT_TIMEOUT_SEC, 1800, 3600];
const minutes = (sec: number) => (sec % 60 === 0 ? `${sec / 60}m` : `${sec}s`);

/**
 * The expanded step (mock .step-detail): its kind (Agent | Script | Routine; docs/NESTED.md §4), its title, and the
 * kind's fields. Agent: instructions, ask, sub-agent and (with an integration on) fleet. Script: the command, shell,
 * timeout, folder and what the agent does if it fails. Routine (only with `nesting`): the routine it nests, following the latest version or pinned. Any
 * kind but the first step: "Runs in parallel with the step above" (docs/PARALLEL.md §5), with the group's hint.
 */
export function StepDetail({
  step,
  nesting,
  parallel,
  onPatch,
  onKind,
}: {
  step: RoutineStep;
  nesting?: Nesting;
  /** The parallel switch (not on the first step): on, the hint while on ("Starts together with step 2a; …"). */
  parallel?: { on: boolean; hint?: string; onChange: (on: boolean) => void };
  onPatch: (patch: StepPatch) => void;
  /** Switch the kind; a routine step starts with `routineId` (the picker's first routine). */
  onKind: (kind: StepKind, routineId?: string) => void;
}) {
  const id = useId();
  const routines = useAppState((s) => s.routines).data ?? [];
  const pickable = routines
    .filter((r) => !r.archived && r.id !== nesting?.selfId)
    .toSorted((a, b) => a.name.localeCompare(b.name));
  const kind = stepKind(step);

  return (
    <div className="col-[1/-1] flex flex-col gap-3 px-2 pt-0.5 pb-3.5 min-[700px]:col-[3/-1] min-[700px]:pt-0 min-[700px]:pr-3 min-[700px]:pl-1">
      <Segmented
        block
        label="Step kind"
        value={kind}
        onChange={(k) => onKind(k, pickable[0]?.id)}
        options={[
          { value: "agent", label: "Agent", icon: Bot },
          { value: "script", label: "Script", icon: SquareTerminal },
          ...(nesting ? [{ value: "routine" as const, label: "Routine", icon: Layers }] : []),
        ]}
        className="[&>button]:px-2"
      />
      <Field label="Title" htmlFor={`${id}-title`}>
        <Input
          id={`${id}-title`}
          value={step.title}
          onChange={(e) => onPatch({ title: e.target.value })}
          aria-invalid={!step.title.trim() || undefined}
          className="font-[550]"
        />
      </Field>
      {step.script ? (
        <ScriptFields id={id} step={step} script={step.script} onPatch={onPatch} />
      ) : step.use ? (
        <RoutineFields id={id} use={step.use} routines={routines} pickable={pickable} onPatch={onPatch} />
      ) : (
        <AgentFields id={id} step={step} onPatch={onPatch} />
      )}
      {parallel && (
        <div className="flex flex-col">
          <label className="flex min-h-11 items-center gap-3 text-[14px] text-ink">
            <span className="flex min-w-0 flex-1 items-center gap-2 [--icon:16px] [&_svg]:text-ink-3">
              <Split aria-hidden />
              Runs in parallel with the step above
            </span>
            <Switch checked={parallel.on} onCheckedChange={parallel.onChange} />
          </label>
          {parallel.on && parallel.hint && (
            <p className="-mt-1 pl-6 text-[12.5px] text-ink-3">{parallel.hint}</p>
          )}
        </div>
      )}
    </div>
  );
}

function AgentFields({
  id,
  step,
  onPatch,
}: {
  id: string;
  step: RoutineStep;
  onPatch: (patch: StepPatch) => void;
}) {
  const models = useAppState((s) => s.settings.models).data;
  const options = useAppState((s) => s.models).data ?? [];
  const sub = step.flags?.subAgent;
  const known = SUB_AGENTS.some((a) => a.value === sub);
  const optionLabel = (a: (typeof SUB_AGENTS)[number]) =>
    a.role && models ? `${a.value} · ${modelLabel(models[a.role], options)}` : `${a.value} · built-in`;

  return (
    <>
      <Field label="Instructions" htmlFor={`${id}-detail`} optional>
        <MarkdownTextarea
          id={`${id}-detail`}
          rows={3}
          value={step.detail}
          onChange={(e) => onPatch({ detail: e.target.value })}
        />
      </Field>
      <AskToggle step={step} onPatch={onPatch} />
      <label className="flex min-h-11 items-center gap-3 text-[14px] text-ink">
        <span className="flex min-w-0 flex-1 items-center gap-2 [--icon:16px] [&_svg]:text-ink-3">
          <Bot aria-hidden />
          Use sub-agent
        </span>
        <Switch
          checked={!!sub}
          onCheckedChange={(on) =>
            onPatch({ flags: { ...step.flags, subAgent: on ? SUB_AGENTS[0]!.value : undefined } })
          }
        />
      </label>
      {sub && (
        <NativeSelect
          aria-label="Sub-agent"
          value={sub}
          onChange={(e) => onPatch({ flags: { ...step.flags, subAgent: e.target.value } })}
        >
          {SUB_AGENTS.map((a) => (
            <option key={a.value} value={a.value}>
              {optionLabel(a)}
            </option>
          ))}
          {!known && <option value={sub}>{sub}</option>}
        </NativeSelect>
      )}
      <FleetToggle step={step} onPatch={onPatch} />
    </>
  );
}

/** Script fields: plain data until the script runner lands (docs/NESTED.md §8 M2). */
function ScriptFields({
  id,
  step,
  script,
  onPatch,
}: {
  id: string;
  step: RoutineStep;
  script: StepScript;
  onPatch: (patch: StepPatch) => void;
}) {
  const set = (patch: Partial<StepScript>) => onPatch({ script: { ...script, ...patch } });
  const timeout = script.timeoutSec ?? DEFAULT_TIMEOUT_SEC;
  return (
    <>
      <Field label="Command" htmlFor={`${id}-run`}>
        <Textarea
          id={`${id}-run`}
          rows={4}
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          value={script.run}
          onChange={(e) => set({ run: e.target.value })}
          aria-invalid={!script.run.trim() || undefined}
          placeholder="npm run build"
          className="min-h-[72px] font-mono text-[13px] leading-[1.5]"
        />
      </Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Shell" htmlFor={`${id}-shell`}>
          <NativeSelect
            id={`${id}-shell`}
            value={script.shell ?? "bash"}
            onChange={(e) => set({ shell: e.target.value === "pwsh" ? "pwsh" : "bash" })}
          >
            <option value="bash">bash</option>
            <option value="pwsh">pwsh</option>
          </NativeSelect>
        </Field>
        <Field label="Timeout" htmlFor={`${id}-timeout`}>
          <NativeSelect
            id={`${id}-timeout`}
            value={timeout}
            onChange={(e) => set({ timeoutSec: Number(e.target.value) })}
          >
            {(TIMEOUTS.includes(timeout) ? TIMEOUTS : [...TIMEOUTS, timeout].toSorted((a, b) => a - b)).map(
              (sec) => (
                <option key={sec} value={sec}>
                  {minutes(sec)}
                </option>
              ),
            )}
          </NativeSelect>
        </Field>
      </div>
      <Field label="Folder" htmlFor={`${id}-cwd`} optional>
        <Input
          id={`${id}-cwd`}
          value={script.cwd ?? ""}
          onChange={(e) => set({ cwd: e.target.value })}
          spellCheck={false}
          autoCapitalize="off"
          placeholder="the task's folder"
          className="font-mono text-[13px]"
        />
      </Field>
      <Field
        label={
          <>
            If it fails
            <InfoTip label="About the fallback">
              The agent does the step itself with these instructions, then reports it.
            </InfoTip>
          </>
        }
        htmlFor={`${id}-detail`}
      >
        <MarkdownTextarea
          id={`${id}-detail`}
          rows={2}
          value={step.detail}
          onChange={(e) => onPatch({ detail: e.target.value })}
          placeholder="How to do it by hand"
        />
      </Field>
      <AskToggle step={step} onPatch={onPatch} />
    </>
  );
}

function RoutineFields({
  id,
  use,
  routines,
  pickable,
  onPatch,
}: {
  id: string;
  use: StepUse;
  routines: Routine[];
  pickable: Routine[];
  onPatch: (patch: StepPatch) => void;
}) {
  const routine = routines.find((r) => r.id === use.routineId);
  const listed = pickable.some((r) => r.id === use.routineId);
  const versions = routine
    ? [
        ...new Set([
          routine.version,
          ...routine.history.map((h) => h.version),
          use.version ?? routine.version,
        ]),
      ]
        .filter((v) => v > 0)
        .toSorted((a, b) => b - a)
    : [];
  return (
    <>
      <Field label="Routine" htmlFor={`${id}-routine`}>
        <NativeSelect
          id={`${id}-routine`}
          value={use.routineId}
          onChange={(e) => onPatch({ use: { routineId: e.target.value } })}
          aria-invalid={!use.routineId || undefined}
        >
          {!use.routineId && (
            <option value="" disabled>
              Pick a routine
            </option>
          )}
          {use.routineId && !listed && (
            <option value={use.routineId}>{`${routine?.name ?? use.routineId} (not available)`}</option>
          )}
          {pickable.map((r) => (
            <option key={r.id} value={r.id}>
              {`${r.name} · ${r.steps.length} ${r.steps.length === 1 ? "step" : "steps"}`}
            </option>
          ))}
        </NativeSelect>
        {routine && <StepCountsLine steps={routine.steps} />}
      </Field>
      {routine && (
        <Field label="Version">
          <div className="flex min-w-0 items-center gap-2">
            <Segmented
              block
              label="Version"
              value={use.version ? "pin" : "latest"}
              onChange={(v) =>
                onPatch({
                  use:
                    v === "pin"
                      ? { routineId: routine.id, version: routine.version }
                      : { routineId: routine.id },
                })
              }
              options={[
                { value: "latest", label: "Latest" },
                { value: "pin", label: `Pin v${use.version ?? routine.version}` },
              ]}
              className="min-w-0 flex-1"
            />
            {use.version && versions.length > 1 && (
              <NativeSelect
                pill
                aria-label="Pinned version"
                value={use.version}
                onChange={(e) => onPatch({ use: { routineId: routine.id, version: Number(e.target.value) } })}
              >
                {versions.map((v) => (
                  <option key={v} value={v}>
                    {v === routine.version ? `v${v} · latest` : `v${v}`}
                  </option>
                ))}
              </NativeSelect>
            )}
          </div>
        </Field>
      )}
    </>
  );
}

function AskToggle({ step, onPatch }: { step: RoutineStep; onPatch: (patch: StepPatch) => void }) {
  return (
    <label className="flex min-h-11 items-center gap-3 text-[14px] text-ink">
      <span className="flex min-w-0 flex-1 items-center gap-2 [--icon:16px] [&_svg]:text-ink-3">
        <Hand aria-hidden />
        Ask me before continuing
      </span>
      <Switch
        checked={!!step.flags?.askBeforeContinuing}
        onCheckedChange={(on) => onPatch({ flags: { ...step.flags, askBeforeContinuing: on } })}
      />
    </label>
  );
}

/**
 * StepFlags.fleet: a piece for an integration (the coordinator reports the job it sent, or why it stayed here). Only
 * while an integration is on here, or to turn off a flag the step already has.
 */
function FleetToggle({ step, onPatch }: { step: RoutineStep; onPatch: (patch: StepPatch) => void }) {
  const integrations = useAnyIntegrationOn();
  if (!integrations && !step.flags?.fleet) return null;
  return (
    <label className="flex min-h-11 items-center gap-3 text-[14px] text-ink">
      <span className="flex min-w-0 flex-1 items-center gap-2 [--icon:16px] [&_svg]:text-ink-3">
        <Send aria-hidden />
        Send to an integration
      </span>
      <Switch
        checked={!!step.flags?.fleet}
        onCheckedChange={(on) => onPatch({ flags: { ...step.flags, fleet: on } })}
      />
    </label>
  );
}
