import { Check, ChevronRight, CornerDownRight, GitBranch, History, Layers, Split, X } from "lucide-react";
import { clock } from "@/lib/format";
import { cn } from "@/lib/utils";
import { AttentionMark } from "./AttentionMark";
import { Markdown } from "./Markdown";
import { ParallelRail } from "./ParallelRail";
import type { StepState } from "./status";
import { ScriptBadge } from "./StepKind";
import {
  childProgress,
  earlierSplit,
  fleetEvidence,
  scriptFailed,
  scriptOutcome,
  stageChunks,
  type RailAt,
  type StepLine,
} from "./steps";
import { LinkedText } from "./TaskRef";

const MARK: Record<StepState, string> = {
  done: "bg-[color-mix(in_oklab,var(--green)_16%,var(--surface))] text-green-ink shadow-none",
  now: "bg-surface text-accent-ink shadow-[inset_0_0_0_2px_var(--accent),0_0_0_4px_var(--accent-soft),0_0_18px_var(--accent-glow)]",
  wait: "bg-transparent shadow-[0_0_0_4px_color-mix(in_oklab,var(--amber)_18%,transparent)] [--icon:28px]",
  todo: "",
  fail: "bg-[color-mix(in_oklab,var(--red)_14%,var(--surface))] text-red-ink shadow-none",
  skip: "",
};

/** A nested routine's steps: smaller marks and rings (mock .tracker-kids). */
const KID_MARK: Record<StepState, string> = {
  ...MARK,
  now: "bg-surface text-accent-ink shadow-[inset_0_0_0_2px_var(--accent),0_0_0_3px_var(--accent-soft),0_0_14px_var(--accent-glow)]",
  wait: "bg-transparent shadow-[0_0_0_3px_color-mix(in_oklab,var(--amber)_18%,transparent)] [--icon:22px]",
};

const TITLE: Record<StepState, string> = {
  done: "",
  now: "font-[620] text-ink",
  wait: "font-[620] text-ink",
  todo: "text-ink-3",
  fail: "font-[620] text-ink",
  skip: "text-ink-3 line-through decoration-ink-4",
};

/**
 * The mock's .tracker (task chat, node panel): numbered marks on a rail, each step expandable to its diversion and
 * latest report. Current / waiting steps start open. A nested routine (docs/NESTED.md §4) is a group row (title,
 * Layers + routine + version, done/total, chevron) whose steps sit indented on a guide line, as deep as they go; it
 * is open while it holds the current step. Script steps carry a terminal badge, and an "agent took over" line
 * when the script failed; with `onScript` a tap on a script step opens its sheet instead of expanding the row. A
 * `fleet` step's reported evidence sits under its title ("Fleet: t-14" or why it stayed local). A parallel group
 * (docs/PARALLEL.md §5) gets a quiet header row (Split · "In parallel" · "1/3 done") with its members below it on the
 * parallel rail (the left gutter); each member behaves like any step. Flat step lists render exactly as before.
 * Archived steps (and, with `foldFinished`, the leading finished ones) sit in one closed "Earlier work" group row on
 * top, which opens to show them like a nested routine's steps.
 */
export function StepsTracker({
  steps,
  compact,
  foldFinished = false,
  onScript,
  className,
}: {
  steps: StepLine[];
  compact?: boolean;
  /** Fold the leading finished steps into the Earlier work row too (the task chat's toggle; view only). */
  foldFinished?: boolean;
  /** A script step was tapped (the caller opens the ScriptSheet). */
  onScript?: (stepId: string) => void;
  className?: string;
}) {
  const { earlier, current } = earlierSplit(steps, foldFinished);
  const tree = earlier.length > 0 || steps.some((s) => s.children?.length);
  return (
    <ol className={cn("flex flex-col", className)}>
      {earlier.length > 0 && (
        <li>
          <EarlierWork steps={earlier} last={current.length === 0} compact={compact} onScript={onScript} />
        </li>
      )}
      <TrackerSteps steps={current} depth={0} tree={tree} compact={compact} onScript={onScript} />
    </ol>
  );
}

/** The Earlier work group row (History · "Earlier work" · "N steps" · chevron), closed until tapped. */
function EarlierWork({
  steps,
  last,
  compact,
  onScript,
}: {
  steps: StepLine[];
  last: boolean;
  compact?: boolean;
  onScript?: (stepId: string) => void;
}) {
  return (
    <details
      className={cn(
        "relative",
        !last &&
          "after:absolute after:top-9 after:-bottom-2 after:left-[23px] after:w-0.5 after:rounded-[2px] after:bg-[color-mix(in_oklab,var(--green)_45%,transparent)] after:content-['']",
        "open:after:absolute open:after:top-10 open:after:bottom-1.5 open:after:left-[23px] open:after:w-0.5 open:after:rounded-[2px] open:after:bg-fill-2 open:after:content-['']",
      )}
    >
      <summary
        className={cn(
          "relative grid cursor-pointer list-none grid-cols-[28px_minmax(0,1fr)_auto_16px] items-center gap-3 rounded-sm px-2.5 py-1 transition-colors duration-(--dur-1) hover:bg-fill [&::-webkit-details-marker]:hidden",
          compact ? "min-h-10" : "min-h-11",
        )}
      >
        <span
          className={cn(
            "relative z-[1] grid size-7 place-items-center rounded-full [--icon:15px] [&>svg]:[stroke-width:2.2]",
            MARK.done,
          )}
        >
          <History aria-hidden />
        </span>
        <span className={cn("truncate font-medium text-ink-2", compact ? "text-[14px]" : "text-[15px]")}>
          Earlier work
        </span>
        <span className="font-mono text-[12.5px] font-medium tracking-[-0.02em] text-ink-3">
          {steps.length} {steps.length === 1 ? "step" : "steps"}
        </span>
        <ChevronRight
          aria-hidden
          className="text-ink-3 transition-transform duration-(--dur-2) [--icon:16px] [details[open]>summary>&]:rotate-90"
        />
      </summary>
      <ol className="relative -mt-0.5 mb-1.5 ml-[30px] flex flex-col">
        <TrackerSteps steps={steps} depth={1} tree compact={compact} onScript={onScript} />
      </ol>
    </details>
  );
}

/** One sibling list's items: a step per line, a parallel group as one item (its header, then its members). */
function TrackerSteps({
  steps,
  depth,
  tree,
  compact,
  onScript,
}: {
  steps: StepLine[];
  depth: number;
  tree: boolean;
  compact?: boolean;
  onScript?: (stepId: string) => void;
}) {
  const lastId = steps.at(-1)?.id;
  const kid = depth > 0;
  const item = (step: StepLine, rail?: RailAt) => (
    <TrackerStep
      step={step}
      last={step.id === lastId}
      depth={depth}
      tree={tree}
      compact={compact}
      onScript={onScript}
      rail={rail}
    />
  );
  return stageChunks(steps).map((chunk) => {
    const first = chunk[0]!;
    if (chunk.length === 1) return <li key={first.id}>{item(first)}</li>;
    const done = chunk.filter((s) => s.state === "done" || s.state === "skip").length;
    return (
      <li key={first.id}>
        <div
          className={cn(
            "relative grid min-h-8 items-center text-[12.5px] font-medium text-ink-3",
            // the timeline runs on through the header to the first member's mark
            "after:absolute after:top-0 after:-bottom-2 after:w-0.5 after:rounded-[2px] after:bg-fill-2 after:content-['']",
            kid
              ? "grid-cols-[22px_minmax(0,1fr)_auto_16px] gap-2.5 pr-2.5 pl-2 after:left-[18px]"
              : cn(
                  "gap-3 px-2.5 after:left-[23px]",
                  tree ? "grid-cols-[28px_minmax(0,1fr)_auto_16px]" : "grid-cols-[28px_minmax(0,1fr)_auto]",
                ),
          )}
        >
          <ParallelRail at="first" className={kid ? "left-[3px]" : "left-1"} />
          <span
            className={cn(
              "relative z-[1] grid place-items-center justify-self-center rounded-full bg-surface text-ink-3 [&>svg]:[stroke-width:2.2]",
              kid ? "size-5 [--icon:12px]" : "size-6 [--icon:14px]",
            )}
          >
            <Split aria-hidden />
          </span>
          <span className="truncate">In parallel</span>
          <span className="font-mono text-[12px] tracking-[-0.02em]">
            {done}/{chunk.length} done
          </span>
          {(tree || kid) && <span />}
        </div>
        <ol
          aria-label={`In parallel: ${chunk.map((s) => s.label ?? s.title).join(", ")}`}
          className="flex flex-col"
        >
          {chunk.map((step, i) => (
            <li key={step.id} className="relative">
              {item(step, i === chunk.length - 1 ? "last" : "mid")}
            </li>
          ))}
        </ol>
      </li>
    );
  });
}

function TrackerStep({
  step,
  last,
  depth,
  tree,
  compact,
  onScript,
  rail,
}: {
  step: StepLine;
  last: boolean;
  /** 0 = the routine's own steps. */
  depth: number;
  /** Some step nests a routine: rows get the chevron column. */
  tree: boolean;
  compact?: boolean;
  onScript?: (stepId: string) => void;
  /** A parallel group's member (below the group's header): mid = the rail runs past it, last = down to its mark. */
  rail?: RailAt;
}) {
  const kid = depth > 0;
  const kids = step.children?.length ? step.children : null;
  const progress = kids ? childProgress(step) : null;
  const hasMore = Boolean(kids || step.report || step.diverted);
  const fallback = step.kind === "script" && step.via === "agent";
  // the server's latest run of a script step ("exit 0 · 12s"); after a fallback the agent's time shows instead
  const run = step.kind === "script" && !fallback ? step.script : undefined;
  const openSheet = step.kind === "script" ? onScript : undefined;
  const evidence = step.fleet ? fleetEvidence(step.fleet) : "";
  return (
    <>
      {/* on the member's <li>: a closed <details> hides everything but its summary */}
      {rail === "mid" && <ParallelRail at="mid" className={kid ? "left-[3px]" : "left-1"} />}
      <details
        open={step.state === "now" || step.state === "wait"}
        data-state={step.state}
        className={cn(
          "relative",
          // the rail between marks; an open group's guide line runs down beside its steps
          !last &&
            (kid
              ? "after:absolute after:top-[31px] after:-bottom-1 after:left-[18px] after:w-0.5 after:rounded-[2px] after:bg-fill-2 after:content-['']"
              : "after:absolute after:top-9 after:-bottom-2 after:left-[23px] after:w-0.5 after:rounded-[2px] after:bg-fill-2 after:content-['']"),
          !last && step.state === "done" && "after:bg-[color-mix(in_oklab,var(--green)_45%,transparent)]",
          kids &&
            "open:after:absolute open:after:w-0.5 open:after:rounded-[2px] open:after:bg-fill-2 open:after:content-['']",
          kids &&
            (kid
              ? "open:after:top-[34px] open:after:bottom-1 open:after:left-[18px]"
              : "open:after:top-10 open:after:bottom-1.5 open:after:left-[23px]"),
        )}
      >
        <summary
          aria-haspopup={openSheet ? "dialog" : undefined}
          onClick={
            openSheet
              ? (e) => {
                  e.preventDefault();
                  openSheet(step.id);
                }
              : undefined
          }
          className={cn(
            "relative grid list-none items-center rounded-sm transition-colors duration-(--dur-1) [&::-webkit-details-marker]:hidden",
            kid
              ? "min-h-10 gap-2.5 py-0.5 pr-2.5 pl-2"
              : cn("gap-3 px-2.5 py-1", compact ? "min-h-10" : "min-h-11"),
            kid
              ? "grid-cols-[22px_minmax(0,1fr)_auto_16px]"
              : tree
                ? "grid-cols-[28px_minmax(0,1fr)_auto_16px]"
                : "grid-cols-[28px_minmax(0,1fr)_auto]",
            kids && (kid ? "min-h-[46px]" : "min-h-[52px]"),
            hasMore || openSheet ? "cursor-pointer hover:bg-fill" : "cursor-default",
          )}
        >
          {rail === "last" && <ParallelRail at="last" className={kid ? "left-[3px]" : "left-1"} />}
          <span
            className={cn(
              "relative z-[1] grid place-items-center rounded-full bg-surface font-mono font-semibold text-ink-3 shadow-[inset_0_0_0_1.5px_var(--fill-2)]",
              kid ? "size-[22px] text-[11px] [--icon:13px]" : "size-7 text-[12px] [--icon:15px]",
              (kid ? KID_MARK : MARK)[step.state],
            )}
          >
            <StepMark step={step} kid={kid} />
          </span>
          <span className="flex min-w-0 flex-col gap-px">
            <span
              className={cn(
                "flex min-w-0 items-center gap-2 font-medium text-ink-2",
                kid || compact ? "text-[14px]" : "text-[15px]",
                TITLE[step.state],
              )}
            >
              <span className="truncate">
                <LinkedText text={step.title} />
              </span>
              {step.kind === "script" && <ScriptBadge />}
            </span>
            {step.nest && (
              <span className="flex min-w-0 items-center gap-[5px] overflow-hidden text-[12.5px] font-medium whitespace-nowrap text-ink-3 [--icon:13px]">
                <Layers aria-label="nested routine" className="flex-none" />
                <span className="truncate">{step.nest.name}</span>
                {step.nest.version && (
                  <span className="font-mono text-[11.5px] tracking-[-0.01em]">v{step.nest.version}</span>
                )}
              </span>
            )}
            {evidence && (
              <span title={evidence} className="line-clamp-2 text-[13px] text-ink-3 [overflow-wrap:anywhere]">
                {evidence}
              </span>
            )}
            {fallback && (
              <span className="flex min-w-0 items-center gap-1.5 text-[13px] text-ink-3 [--icon:14px]">
                <CornerDownRight aria-hidden className="flex-none" />
                <span className="truncate">
                  script failed
                  {step.script?.exitCode != null && (
                    <span className="ml-1 font-mono text-[12px] font-semibold tracking-[-0.02em] text-red-ink">
                      exit {step.script.exitCode}
                    </span>
                  )}{" "}
                  · <b className="font-[550] text-ink-2">agent took over</b>
                </span>
              </span>
            )}
          </span>
          <span
            className={cn(
              "font-mono text-[12.5px] font-medium tracking-[-0.02em] text-ink-3",
              step.state === "now" && "text-accent-ink",
              run && scriptFailed(run.outcome) && "text-red-ink",
            )}
          >
            {progress ? `${progress.done}/${progress.total}` : run ? scriptOutcome(run) : step.end}
          </span>
          {(tree || kid) &&
            (kids ? (
              <ChevronRight
                aria-hidden
                className="text-ink-3 transition-transform duration-(--dur-2) [--icon:16px] [details[open]>summary>&]:rotate-90"
              />
            ) : (
              <span />
            ))}
        </summary>
        {step.diverted && (
          <p
            className={cn(
              "-mt-1 mr-2.5 mb-1 flex min-h-7 items-center gap-2 text-[13px] text-ink-3 [--icon:14px]",
              kid ? "ml-10" : "ml-[50px]",
            )}
          >
            <GitBranch aria-hidden />
            <b className="font-[550] text-ink-2">{step.diverted.kind}</b>
            <Markdown inline>{step.diverted.reason}</Markdown>
          </p>
        )}
        {step.report && (
          <p
            className={cn(
              "mr-2.5 mb-2 -mt-0.5 flex justify-between gap-2.5 rounded-sm bg-fill px-3 py-2 text-[13px] text-ink-2",
              kid ? "ml-10" : "ml-[50px]",
            )}
          >
            <Markdown inline>{step.report}</Markdown>
            {step.at && <span className="flex-none font-mono text-[12px] text-ink-3">{clock(step.at)}</span>}
          </p>
        )}
        {kids && (
          <ol className={cn("relative -mt-0.5 mb-1.5 flex flex-col", kid ? "ml-[26px]" : "ml-[30px]")}>
            <TrackerSteps steps={kids} depth={depth + 1} tree compact={compact} onScript={onScript} />
          </ol>
        )}
      </details>
    </>
  );
}

function StepMark({ step, kid }: { step: StepLine; kid: boolean }) {
  switch (step.state) {
    case "done":
      return <Check aria-label="done" />;
    case "wait":
      return <AttentionMark label="needs you" />;
    case "fail":
      return <X aria-label="failed" />;
    case "now":
      return (
        <span
          className={cn("animate-breathe-ring rounded-full bg-accent", kid ? "size-1.5" : "size-2")}
          role="img"
          aria-label="now"
        />
      );
    default:
      return step.label ?? <GitBranch aria-label="added" className="text-accent-ink" />;
  }
}
