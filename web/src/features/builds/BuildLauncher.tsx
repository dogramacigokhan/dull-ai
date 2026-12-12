import { isSafeBranch, usualBuildMs } from "@shared/params";
import type { Machine, Project, Routine, RoutineParam, StartBuildBody, Task } from "@shared/types";
import { useQuery } from "@tanstack/react-query";
import { Hammer, Package, Smartphone } from "lucide-react";
import { Fragment, useId, useState } from "react";
import { toast } from "sonner";
import { Card } from "@/components/Card";
import { Segmented } from "@/components/Segmented";
import { StartField } from "@/components/StartField";
import { StatusDot } from "@/components/StatusDot";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { machineBlock, machineStatus } from "@/lib/machines";
import { afterCandidates, atLabel, resolveStart, START_NOW, type StartPick } from "@/lib/schedule";
import { usePref } from "@/lib/usePref";
import { branchesQuery, useStartBuild } from "./api";
import { BranchField } from "./BranchField";
import { CommitField } from "./CommitField";
import {
  buildWhat,
  commitPrefKey,
  isCommitPicks,
  isStringRecord,
  launcherId,
  launcherValues,
  minutes,
  noBranchList,
  paramsPrefKey,
  pickedCommits,
  startCopy,
  withPick,
  type CommitPick,
} from "./model";

const EMPTY: Record<string, string> = {};
const NO_PICKS: Record<string, CommitPick> = {};

/**
 * One build routine's launcher (mock builds.html #launcher): a control per param (choice = segmented + the picked
 * option's hint, branch = the branch picker + which commit, toggle = a switch row after Start), Start (now / after a
 * task / at a time), the summary sentence and the primary button. The picks are remembered per routine on this device.
 */
export function BuildLauncher({
  routine,
  project,
  machine,
  machines,
  tasks,
  now,
}: {
  routine: Routine;
  project: Project | undefined;
  /** The build computer. */
  machine: Machine;
  machines: readonly Machine[];
  tasks: readonly Task[];
  now: Date;
}) {
  const params = routine.params ?? [];
  const [stored, setStored] = usePref(paramsPrefKey(routine.id), EMPTY, isStringRecord);
  const values = launcherValues(params, stored);
  const set = (key: string, value: string) => setStored({ ...values, [key]: value });

  const [pick, setPick] = useState<StartPick>(START_NOW);
  const candidates = afterCandidates(tasks, routine.build?.projectId ?? "");
  const choice = resolveStart(pick, candidates, now);
  const { when } = pick;
  const { after, atDate } = choice;

  const usual = usualBuildMs(tasks, routine, values);
  const copy = startCopy(
    when === "now"
      ? { when, readyAt: usual === null ? null : new Date(now.getTime() + usual) }
      : when === "after"
        ? { when, afterTitle: after?.title ?? null }
        : { when, at: atDate },
    now,
  );
  const branches = useQuery({
    ...branchesQuery(routine.id),
    enabled: params.some((p) => p.kind === "branch"),
  });
  // Typed branches (no list on this PC) build their latest: a remembered pick doesn't count then.
  const listed = !noBranchList(branches);
  const [picks, setPicks] = usePref(commitPrefKey(routine.id), NO_PICKS, isCommitPicks);
  const commits = listed ? pickedCommits(params, values, picks) : EMPTY;
  const pickCommit = (key: string, sha: string | null) =>
    setPicks(withPick(picks, key, sha ? { branch: values[key] ?? "", sha } : null));

  const what = buildWhat(params, values, commits);
  const branchOk = params.every((p) => p.kind !== "branch" || isSafeBranch(values[p.key] ?? ""));
  const start = useStartBuild(routine.id);
  const status = machineStatus(machine, now);

  const submit = () => {
    const body: StartBuildBody = { params: values };
    if (Object.keys(commits).length) body.commits = commits;
    if (choice.startAfter) body.startAfter = choice.startAfter;
    if (choice.startAt) body.startAt = choice.startAt;
    start.mutate(body, {
      onSuccess: () => {
        setPicks(NO_PICKS); // the next build starts from "Latest when it starts" again
        toast.success(
          when === "after"
            ? "Build waits for that task"
            : when === "at" && atDate
              ? `Build scheduled for ${atLabel(atDate, new Date())}`
              : machineBlock(machine)
                ? `Build waits for ${machine.name}`
                : `Build started on ${machine.name}`,
        );
      },
    });
  };

  const fields = params.filter((p) => p.kind !== "toggle");
  const toggles = params.filter((p) => p.kind === "toggle");
  const Icon = /\b(ios|iphone|ipad|android|mobile)\b/i.test(routine.name) ? Smartphone : Package;

  return (
    <Card
      id={launcherId(routine.id)}
      aria-label={`Start ${routine.name}`}
      className="flex scroll-mt-6 flex-col gap-[18px] p-[18px] lg:p-[18px]"
    >
      <div className="flex items-start gap-3">
        <span className="grid size-11 flex-none place-items-center rounded-[14px] bg-[linear-gradient(145deg,color-mix(in_oklab,var(--ink-3),#fff_12%),color-mix(in_oklab,var(--ink-3),#000_18%))] text-white shadow-[0_6px_16px_-8px_var(--ink-3)] [--icon:22px]">
          <Icon aria-hidden />
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-[3px]">
          <h3 className="truncate text-[17px] font-[680] tracking-[-0.015em]">{routine.name}</h3>
          <p className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-sm text-ink-3">
            <span className="inline-flex items-center gap-1.5" title={status.label}>
              <StatusDot tone={status.tone} />
              {machine.name}
            </span>
            {usual !== null && (
              <span>
                usually <b className="num font-semibold text-ink-2">{minutes(usual)}</b>
              </span>
            )}
          </p>
        </div>
      </div>

      {fields.map((p) =>
        p.kind === "branch" ? (
          <Fragment key={p.key}>
            <BranchField
              routineId={routine.id}
              param={p}
              value={values[p.key] ?? p.default}
              onChange={(v) => set(p.key, v)}
              machine={machine}
              now={now}
            />
            <CommitField
              routineId={routine.id}
              branch={values[p.key] ?? p.default}
              sha={commits[p.key] ?? null}
              onPick={(sha) => pickCommit(p.key, sha)}
              disabled={!listed}
              now={now}
            />
          </Fragment>
        ) : (
          <ChoiceField
            key={p.key}
            param={p}
            value={values[p.key] ?? p.default}
            onChange={(v) => set(p.key, v)}
          />
        ),
      )}

      <StartField
        noun="build"
        pick={pick}
        onPick={setPick}
        choice={choice}
        candidates={candidates}
        project={project}
        machine={machine}
        machines={machines}
        now={now}
      />

      {toggles.map((p) => (
        <ToggleRow
          key={p.key}
          param={p}
          on={values[p.key] === "on"}
          onChange={(on) => set(p.key, on ? "on" : "off")}
        />
      ))}

      <div className="flex flex-col gap-2.5 pt-3.5 shadow-[0_-1px_0_var(--hairline)]">
        <p className="text-[13.5px] leading-normal text-ink-2 [&_b]:font-[650] [&_b]:text-ink">
          <b>{what.choices || routine.name}</b>
          {what.branch && (
            <>
              {" from "}
              <b className="font-mono text-[13px]">
                {what.commit ? `${what.branch} @ ${what.commit}` : what.branch}
              </b>
            </>
          )}
          {what.toggles.length > 0 && (
            <>
              {" with "}
              <b>{what.toggles.join(", ")}</b>
            </>
          )}
          {`, ${copy.start}`}
          {copy.ready && (
            <>
              {", ready about "}
              <b className="num">{copy.ready}</b>
            </>
          )}
          {". Then you get a push."}
        </p>
        <Button
          variant="primary"
          size="lg"
          block
          disabled={!branchOk || !choice.ok || start.isPending}
          onClick={submit}
        >
          <Hammer aria-hidden />
          {copy.button}
        </Button>
      </div>
    </Card>
  );
}

/** A choice param: a full-width segmented control with the picked option's hint (else the param's) under it. */
function ChoiceField({
  param,
  value,
  onChange,
}: {
  param: RoutineParam;
  value: string;
  onChange: (value: string) => void;
}) {
  const options = (param.options ?? []).map((o) => ({ value: o.value, label: o.label }));
  const hint = param.options?.find((o) => o.value === value)?.hint ?? param.hint;
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <span className="text-sm font-[550] text-ink-2">{param.label}</span>
      <Segmented label={param.label} block value={value} options={options} onChange={onChange} />
      {hint && <p className="text-[12.5px] leading-[1.45] text-ink-3">{hint}</p>}
    </div>
  );
}

/** A toggle param: label + hint, switch at the end (mock .switch-row). */
function ToggleRow({
  param,
  on,
  onChange,
}: {
  param: RoutineParam;
  on: boolean;
  onChange: (on: boolean) => void;
}) {
  const id = useId();
  return (
    <div className="flex min-h-11 items-center gap-3">
      <label htmlFor={id} className="flex min-w-0 flex-1 cursor-pointer flex-col gap-0.5">
        <span className="text-[14px] font-semibold text-ink">{param.label}</span>
        {param.hint && <span className="text-[12.5px] leading-[1.45] text-ink-3">{param.hint}</span>}
      </label>
      <Switch id={id} checked={on} onCheckedChange={onChange} />
    </div>
  );
}
