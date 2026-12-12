import type { RoutineStep } from "@shared/types";
import { useState } from "react";
import { useAnyIntegrationOn, useAppState } from "@/lib/state";
import { Popover, PopoverContent, PopoverTrigger } from "../ui/popover";
import { Textarea } from "../ui/textarea";
import { stepKey } from "./model";
import type { Nesting } from "./StepDetail";
import { stepsToText, textToSteps, type TextOptions } from "./text";

const PLACEHOLDER = `1. Understand the code
Read CLAUDE.md before changing anything.

2. Build it [coder]

3. Show me the result [ask]`;

const sameSteps = (a: readonly RoutineStep[], b: readonly RoutineStep[]) =>
  a.length === b.length && a.every((s, i) => stepKey(s) === stepKey(b[i]!));

/**
 * Text mode of the StepEditor: the steps as one numbered list (format: ./text.ts), problems under it. The text is this
 * editor's own state; each edit parses it and hands the host the steps. When the host's steps change otherwise (reset,
 * revert) so that they no longer match the text, the text is written again from them.
 */
export function StepText({
  steps,
  onChange,
  original,
  label,
  nesting,
}: {
  steps: RoutineStep[];
  onChange: (steps: RoutineStep[]) => void;
  original?: readonly RoutineStep[];
  label: string;
  nesting?: Nesting;
}) {
  const routines = useAppState((s) => s.routines).data;
  const routineIds =
    nesting && routines
      ? routines
          .filter((r) => !r.archived && r.id !== nesting.selfId)
          .map((r) => r.id)
          .toSorted((a, b) => a.localeCompare(b))
      : undefined;
  const opts: TextOptions = { nesting: !!nesting, routineIds, original };

  const [text, setText] = useState(() => stepsToText(steps));
  // The steps the text was last checked against (adjusting state on a prop change during render, not an effect).
  const [synced, setSynced] = useState(steps);
  const parsed = textToSteps(text, steps, opts);
  if (steps !== synced) {
    setSynced(steps);
    if (!sameSteps(parsed.steps, steps)) setText(stepsToText(steps));
  }

  function edit(value: string) {
    const next = textToSteps(value, steps, opts).steps;
    setText(value);
    setSynced(next);
    onChange(next);
  }

  return (
    <div className="flex flex-col gap-1.5">
      <Textarea
        aria-label={label}
        value={text}
        onChange={(e) => edit(e.target.value)}
        placeholder={PLACEHOLDER}
        autoCapitalize="sentences"
        // 16px on phones (iOS zooms into smaller fields); taller than a plain field before it scrolls inside
        className="min-h-[180px] max-h-[calc(var(--vvh,100dvh)*0.6)] max-lg:text-[16px]!"
      />
      <p className="flex flex-wrap items-baseline gap-x-2 text-[12.5px] text-ink-3">
        <span>
          <span className="font-mono text-[12px] text-ink-2">1. Title [ask]</span> — details on the next lines
        </span>
        <FormatHelp routineIds={routineIds} nesting={!!nesting} />
      </p>
      {parsed.problems.length > 0 && (
        <ul aria-live="polite" className="flex flex-col gap-0.5 text-[12.5px] text-amber-ink">
          {parsed.problems.map((problem, i) => (
            <li key={i}>{problem}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

const TAGS: readonly [tag: string, meaning: string][] = [
  ["[ask]", "ask me before going on"],
  ["[coder] [researcher] [mechanic] [Explore]", "hand it to a sub-agent; another one: [agent: name]"],
  [
    "[script]",
    "run the command in the ``` block under the title; the text after it is what to do by hand if it fails",
  ],
  ["[pwsh] [cwd: folder] [5 min]", "script options (default: bash, the task's folder, 10 min)"],
];

/** Tap-to-open format help (a popover, so it works on phones). */
function FormatHelp({ routineIds, nesting }: { routineIds?: readonly string[]; nesting: boolean }) {
  const integrations = useAnyIntegrationOn();
  return (
    <Popover>
      <PopoverTrigger className="relative font-[550] text-accent-ink after:absolute after:-inset-2 after:content-[''] hover:underline">
        Format
      </PopoverTrigger>
      <PopoverContent
        side="top"
        align="start"
        sideOffset={8}
        className="z-70 w-[min(340px,calc(100vw-32px))] gap-2 rounded-sm bg-primary px-3.5 py-3 text-[12.5px] leading-[1.45] font-medium text-on-primary shadow-lg ring-0"
      >
        <p>
          A numbered line starts a step; the lines under it are its details. Without numbers, blank lines
          separate steps.
        </p>
        <p>
          <span className="font-mono text-[12px]">2a. 2b.</span>{" "}
          <span className="opacity-75">
            run at the same time (a letter after the step above's number); 3. waits for both
          </span>
        </p>
        <p className="opacity-75">Tags at the end of the title, comma-separated:</p>
        <ul className="flex flex-col gap-1.5">
          {TAGS.map(([tag, meaning]) => (
            <li key={tag}>
              <span className="font-mono text-[12px]">{tag}</span>{" "}
              <span className="opacity-75">{meaning}</span>
            </li>
          ))}
          {integrations && (
            <li>
              <span className="font-mono text-[12px]">[fleet]</span>{" "}
              <span className="opacity-75">
                a piece for an integration: send it there, or say why it stays here
              </span>
            </li>
          )}
          {nesting && (
            <li>
              <span className="font-mono text-[12px]">[routine: id v2]</span>{" "}
              <span className="opacity-75">run another routine (v2 pins a version)</span>
            </li>
          )}
        </ul>
        <p>
          e.g. <span className="font-mono text-[12px]">4. Build [script, 60 min, ask]</span>
        </p>
        {nesting && routineIds && routineIds.length > 0 && (
          <p className="max-h-24 overflow-y-auto opacity-75">
            Routines: <span className="font-mono text-[12px]">{routineIds.join(", ")}</span>
          </p>
        )}
      </PopoverContent>
    </Popover>
  );
}
