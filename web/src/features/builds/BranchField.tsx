import { isSafeBranch } from "@shared/params";
import type { BuildBranch, Machine, RoutineParam } from "@shared/types";
import { useQuery } from "@tanstack/react-query";
import { ChevronDown, CloudOff, GitBranch } from "lucide-react";
import { useId, useState } from "react";
import { ResponsivePanel } from "@/components/ResponsivePanel";
import { Tag } from "@/components/Tag";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { errorMessage } from "@/lib/api";
import { ago } from "@/lib/format";
import { theMachine } from "@/lib/machines";
import { branchesQuery } from "./api";
import { groupBranches, noBranchList } from "./model";

const commitLine = (b: BuildBranch, now: Date) => `${b.sha} · ${b.subject} · ${ago(b.at, now)}`;

/**
 * A branch param: a button with the branch and its head commit that opens the branch sheet (search; Main / Releases /
 * Others, newest first); free text when this PC can't list the branches. An amber line when this PC has commits on
 * that branch that aren't pushed (the build machine builds what is on GitHub).
 */
export function BranchField({
  routineId,
  param,
  value,
  onChange,
  machine,
  now,
}: {
  routineId: string;
  param: RoutineParam;
  value: string;
  onChange: (value: string) => void;
  machine: Machine;
  now: Date;
}) {
  const id = useId();
  const branches = useQuery(branchesQuery(routineId));
  const [open, setOpen] = useState(false);
  const list = branches.data?.branches ?? [];
  const picked = list.find((b) => b.name === value);
  const unpushed = branches.data?.unpushed[value] ?? 0;
  const freeText = noBranchList(branches);
  const invalid = !isSafeBranch(value);
  const builder = theMachine(machine);

  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <label htmlFor={id} className="text-sm font-[550] text-ink-2">
        {param.label}
      </label>
      {freeText ? (
        <Input
          id={id}
          value={value}
          onChange={(e) => onChange(e.target.value.trim())}
          placeholder={param.default}
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          aria-invalid={invalid || undefined}
          className="font-mono text-[14px]"
        />
      ) : (
        <button
          id={id}
          type="button"
          aria-haspopup="dialog"
          onClick={() => setOpen(true)}
          className="flex min-h-[52px] w-full min-w-0 items-center gap-2.5 rounded-sm bg-fill px-3 py-2 text-left text-ink transition-colors duration-(--dur-1) [--icon:18px] hover:bg-fill-2 focus-visible:shadow-[inset_0_0_0_1.5px_var(--accent),0_0_0_4px_var(--accent-soft)] focus-visible:outline-none"
        >
          <GitBranch aria-hidden className="flex-none text-ink-3" />
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="truncate font-mono text-[14px] font-semibold tracking-[-0.01em]">{value}</span>
            <span className="truncate text-xs text-ink-3">
              {picked
                ? commitLine(picked, now)
                : branches.isPending
                  ? "Loading branches…"
                  : "Not on GitHub yet"}
            </span>
          </span>
          <ChevronDown aria-hidden className="flex-none text-ink-3" />
        </button>
      )}
      {invalid ? (
        <p className="text-xs text-red-ink">
          {value ? "Not a branch name git takes." : "Type the branch name."}
        </p>
      ) : freeText ? (
        <p className="text-xs text-ink-3">
          {branches.isError
            ? `Couldn't list the branches (${errorMessage(branches.error)}): type the branch name.`
            : "No folder on this computer to list the branches from: type the branch name."}
        </p>
      ) : (
        param.hint && <p className="text-xs text-ink-3">{param.hint}</p>
      )}
      {unpushed > 0 && (
        <p className="flex items-start gap-2 rounded-xs bg-[color-mix(in_oklab,var(--amber)_14%,transparent)] px-2.5 py-2 text-[12.5px] leading-[1.45] text-ink [--icon:15px]">
          <CloudOff aria-hidden className="mt-px flex-none text-amber-ink" />
          <span>
            <b className="font-semibold">
              {unpushed} {unpushed === 1 ? "commit on this computer is" : "commits on this computer are"} not
              pushed yet.
            </b>{" "}
            {builder.cap} builds what is on GitHub, so {unpushed === 1 ? "it won't" : "they won't"} be in this
            build.
          </span>
        </p>
      )}
      {!freeText && (
        <BranchSheet
          open={open}
          onOpenChange={setOpen}
          name={`branch-${routineId}`}
          title={param.label}
          branches={list}
          mainName={param.default}
          value={value}
          onPick={onChange}
          fetchError={branches.data?.fetchError}
          builder={builder.cap}
          now={now}
        />
      )}
    </div>
  );
}

function BranchSheet({
  open,
  onOpenChange,
  name,
  title,
  branches,
  mainName,
  value,
  onPick,
  fetchError,
  builder,
  now,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The radio group's name. */
  name: string;
  title: string;
  branches: BuildBranch[];
  mainName: string;
  value: string;
  onPick: (name: string) => void;
  fetchError: string | undefined;
  /** "The Mac" / "This PC". */
  builder: string;
  now: Date;
}) {
  const [query, setQuery] = useState("");
  const groups = groupBranches(branches, mainName, query);
  return (
    <ResponsivePanel
      open={open}
      onOpenChange={onOpenChange}
      tall
      title={title}
      sub="Branches on GitHub, newest first"
      footer={
        <>
          <span className="min-w-0 flex-1 text-xs text-ink-3">{builder} builds what is on GitHub.</span>
          <Button variant="primary" onClick={() => onOpenChange(false)}>
            Done
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-1">
        <Input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Find a branch"
          aria-label="Find a branch"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
        />
        {fetchError && (
          <p className="px-1 pt-2 text-xs text-amber-ink">Couldn't refresh from GitHub: {fetchError}</p>
        )}
        {groups.length === 0 && (
          <p className="px-1 py-6 text-center text-sm text-ink-3">No branch matches.</p>
        )}
        {groups.map((g) => (
          <div key={g.id} role="radiogroup" aria-label={g.title} className="flex flex-col">
            <div className="px-1 pt-3 pb-1 text-xs font-semibold tracking-[0.06em] text-ink-3 uppercase">
              {g.title}
            </div>
            {g.branches.map((b) => (
              <label
                key={b.name}
                className="flex min-h-14 cursor-pointer items-center gap-2.5 rounded-xs px-1 py-2 hover:bg-fill [&+&]:shadow-[0_-1px_0_var(--hairline)]"
              >
                <input
                  type="radio"
                  name={name}
                  value={b.name}
                  checked={b.name === value}
                  onChange={() => onPick(b.name)}
                  className="size-4 flex-none accent-(--accent)"
                />
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="truncate font-mono text-[14px] font-semibold tracking-[-0.01em]">
                    {b.name}
                  </span>
                  <span className="truncate text-xs text-ink-3">{commitLine(b, now)}</span>
                </span>
                {b.name === mainName && <Tag>default</Tag>}
              </label>
            ))}
          </div>
        ))}
      </div>
    </ResponsivePanel>
  );
}
