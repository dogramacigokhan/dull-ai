import type { Routine, RoutineStep } from "@shared/types";
import { joinedFlags, MAX_NESTING, routineAt, stageLabels } from "@shared/routineTree";
import { ArrowUpRight, ChevronRight, Hand, Layers } from "lucide-react";
import { Link } from "react-router";
import { Markdown } from "@/components/Markdown";
import { ParallelRail } from "@/components/ParallelRail";
import { ScriptBadge } from "@/components/StepKind";
import { Tag } from "@/components/Tag";
import { railPlaces, scriptFacts } from "@/components/steps";
import { subAgentIcon } from "@/components/step-editor";
import { modelLabel } from "@/lib/models";
import { useAppState } from "@/lib/state";
import { cn } from "@/lib/utils";

const SUB_ROLE = { coder: "coding", researcher: "research", mechanic: "mechanical" } as const;

/**
 * A routine's steps, read-only, as a tree (mock nested.html §7, .tracker-plain): number, title, flags as a sub line,
 * instructions behind a tap. A script step shows its command, shell, folder and timeout (a nested routine's scripts
 * behind a tap). A nested routine is a group (title, Layers + routine + version · latest or pinned, Open, chevron)
 * with its steps indented on a guide line, open at the top level. Steps are numbered by stage ("2a", docs/PARALLEL.md
 * §5) and a parallel group's members sit on the parallel rail in the left gutter.
 */
export function RoutineStepTree({ routine }: { routine: Routine }) {
  const routines = useAppState((s) => s.routines).data ?? [];
  return <StepList steps={routine.steps} routines={routines} chain={[routine.id]} />;
}

function StepList({
  steps,
  routines,
  chain,
}: {
  steps: RoutineStep[];
  routines: Routine[];
  /** Routine ids from the top down to this list (depth + cycle guard). */
  chain: string[];
}) {
  const models = useAppState((s) => s.settings.models).data;
  const options = useAppState((s) => s.models).data ?? [];
  const subModel = (name: string) => {
    const role = SUB_ROLE[name as keyof typeof SUB_ROLE];
    return role && models ? modelLabel(models[role], options) : null;
  };
  const depth = chain.length - 1;
  const kid = depth > 0;
  const joined = joinedFlags(steps);
  const labels = stageLabels(joined);
  const rails = railPlaces(joined);

  return (
    <ol
      className={cn(
        "flex flex-col",
        kid && "-mt-0.5 mb-1.5",
        depth === 1 ? "ml-[30px]" : depth > 1 && "ml-[26px]",
      )}
    >
      {steps.map((step, i) => {
        const nested = step.use ? routines.find((r) => r.id === step.use?.routineId) : undefined;
        const open =
          nested && step.use && !chain.includes(nested.id) && chain.length <= MAX_NESTING
            ? routineAt(nested, step.use.version)
            : null;
        const sub = step.flags?.subAgent;
        const SubIcon = sub ? subAgentIcon(sub) : null;
        const mark = (
          <span
            className={cn(
              "relative z-[1] grid flex-none place-items-center rounded-full bg-surface font-mono font-semibold text-ink-3 shadow-[inset_0_0_0_1.5px_var(--fill-2)]",
              kid ? "size-[22px] text-[11px]" : "size-7 text-[12px]",
            )}
          >
            {labels[i]}
          </span>
        );
        // from / to the middle of a one-line row (its details hang below it)
        const at = rails[i]?.at;
        const rail = (
          <ParallelRail
            at={at}
            className={cn(
              kid ? "left-[3px]" : "left-1",
              at === "first" && (kid ? "top-5" : "top-[22px]"),
              at === "last" && (kid ? "bottom-auto h-5" : "bottom-auto h-[22px]"),
            )}
          />
        );
        const name = (
          <span className="flex min-w-0 flex-1 flex-col gap-0.5 py-1">
            <span
              className={cn(
                "flex min-w-0 items-center gap-2 font-medium text-ink",
                kid ? "text-[14px]" : "text-[15px]",
              )}
            >
              <span className="truncate">{step.title}</span>
              {step.script && <ScriptBadge />}
              {step.flags?.fleet && (
                <Tag title="Fleet: goes to an integration, or says why it stays here">fleet</Tag>
              )}
            </span>
            {step.use && (
              <span className="flex min-w-0 items-center gap-[5px] text-[12.5px] font-medium whitespace-nowrap text-ink-3 [--icon:13px]">
                <Layers aria-label="nested routine" className="flex-none" />
                <span className="truncate">{nested?.name ?? step.use.routineId}</span>
                {open && <span className="font-mono text-[11.5px] tracking-[-0.01em]">v{open.version}</span>}
                <span>{nested ? (step.use.version ? "· pinned" : "· latest") : "· not found"}</span>
              </span>
            )}
            {(sub || step.flags?.askBeforeContinuing) && (
              <span className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[13px] text-ink-3 [--icon:14px]">
                {sub && SubIcon && (
                  <span className="inline-flex items-center gap-1.5">
                    <SubIcon aria-hidden />
                    <b className="font-[550] text-ink-2">{sub}</b>
                    {subModel(sub)}
                  </span>
                )}
                {step.flags?.askBeforeContinuing && (
                  <span className="inline-flex items-center gap-1.5">
                    <Hand aria-hidden />
                    <b className="font-[550] text-ink-2">Asks you</b>before continuing
                  </span>
                )}
              </span>
            )}
          </span>
        );
        const row = cn(
          "flex items-center rounded-sm",
          kid ? "min-h-10 gap-2.5 py-0.5 pr-2.5 pl-2" : "min-h-11 gap-3 px-2.5 py-1",
        );
        const summary = cn(row, "cursor-pointer list-none hover:bg-fill [&::-webkit-details-marker]:hidden");
        const indent = kid ? "ml-10" : "ml-[50px]";

        if (open && nested)
          return (
            <li key={step.id} className="relative">
              {rail}
              <details
                open={!kid}
                className={cn(
                  "relative open:after:absolute open:after:w-0.5 open:after:rounded-[2px] open:after:bg-fill-2 open:after:content-['']",
                  kid
                    ? "open:after:top-[34px] open:after:bottom-1 open:after:left-[18px]"
                    : "open:after:top-10 open:after:bottom-1.5 open:after:left-[23px]",
                )}
              >
                <summary className={summary}>
                  {mark}
                  {name}
                  <Link
                    to={`/routines/${encodeURIComponent(nested.id)}`}
                    onClick={(e) => e.stopPropagation()}
                    className="relative inline-flex min-h-8 flex-none items-center gap-0.5 rounded-full px-1.5 text-[13px] font-[550] text-ink-2 [--icon:15px] after:absolute after:-inset-x-0.5 after:-inset-y-1.5 after:content-[''] hover:bg-fill-2 hover:text-ink"
                  >
                    Open
                    <ArrowUpRight aria-hidden />
                  </Link>
                  <ChevronRight
                    aria-hidden
                    className="flex-none text-ink-3 transition-transform duration-(--dur-2) [--icon:16px] [details[open]>summary>&]:rotate-90"
                  />
                </summary>
                {step.detail.trim() && <Detail className={indent}>{step.detail}</Detail>}
                <StepList steps={open.steps} routines={routines} chain={[...chain, nested.id]} />
              </details>
            </li>
          );

        const command = step.script && (
          <div className={cn("mr-2.5 mb-2.5 flex flex-col gap-1.5", indent)}>
            <pre className="m-0 rounded-sm bg-fill px-3.5 py-2.5 font-mono text-[12.5px] leading-normal font-medium tracking-[-0.01em] break-all whitespace-pre-wrap text-ink">
              {step.script.run}
            </pre>
            <p className="flex flex-wrap gap-x-3.5 gap-y-0.5 text-[12px] text-ink-3">
              {scriptFacts(step.script).map((f) => (
                <span key={f.label}>
                  {f.label}
                  <b className="ml-[5px] font-mono font-medium tracking-[-0.01em] text-ink-2">{f.value}</b>
                </span>
              ))}
            </p>
          </div>
        );
        // a nested routine's script commands stay behind a tap; the routine's own show at once
        const hidden = [
          step.detail.trim() && (
            <Detail key="detail" className={indent}>
              {step.detail}
            </Detail>
          ),
          kid && command,
        ].filter(Boolean);
        return (
          <li key={step.id} className="relative">
            {rail}
            {hidden.length ? (
              <details>
                <summary className={summary}>
                  {mark}
                  {name}
                </summary>
                {hidden}
              </details>
            ) : (
              <div className={row}>
                {mark}
                {name}
              </div>
            )}
            {!kid && command}
          </li>
        );
      })}
    </ol>
  );
}

function Detail({ className, children }: { className: string; children: string }) {
  return (
    <Markdown className={cn("mr-2.5 mb-2 rounded-sm bg-fill px-3 py-2 text-[13px] text-ink-2", className)}>
      {children}
    </Markdown>
  );
}
