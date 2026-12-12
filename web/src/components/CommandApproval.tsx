import type { ApprovalCommand, CommandApproval as Approval, CommandReview } from "@shared/types";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import { Clamped } from "./ClampedMarkdown";

/** What the change is to, before its agent-chosen name ("Routine Nightly build · …", "Project Acme · Sets …"). */
const ASKED_BY = {
  save_routine: "Routine",
  add_tool: "New tool",
  update_tool: "Tool",
  set_project_check: "Project",
} as const satisfies Record<Approval["tool"], string>;

const VERDICT = { "looks fine": "Looks fine", concerns: "Concerns" } as const satisfies Record<
  CommandReview["verdict"],
  string
>;

const SHOW_ALL = ["Show all", "Show less"] as const;
const META = "text-[12.5px] leading-[1.4] text-ink-2 wrap-anywhere";
const PROSE = "text-sm leading-normal whitespace-pre-wrap text-ink-2 wrap-anywhere";

/**
 * A command approval's content (PendingRequest.approval, owner 2026-12-02): plain text the server built, never markdown
 * or links. Each command first and in full (verbatim, monospace, never clamped: long lines wrap with a hanging indent, so
 * a wrap never reads as a new line; the card or tray scrolls), with where and how it runs, where it ran before and the
 * command it replaces; then what asks (tool, name, the change), the agent's reason in its words and the reviewer's
 * opinion, labelled advisory (long texts cut with Show all; concerns always shown). The server marks hidden characters
 * (⟨U+202E⟩): they stand out in red.
 */
export function CommandApproval({ approval }: { approval: Approval }) {
  const { commands, review } = approval;
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <ol
        aria-label={commands.length === 1 ? "The command" : `The ${commands.length} commands`}
        className="flex min-w-0 flex-col gap-3"
      >
        {commands.map((c, i) => (
          <Command key={i} command={c} />
        ))}
      </ol>
      <p className="text-xs text-ink-3">
        Approving covers these command lines, not what the files they run hold.
      </p>
      <p className="text-[13px] leading-[1.4] text-ink-2 wrap-anywhere">
        <span className="font-[550] text-ink">
          {ASKED_BY[approval.tool]} <Marked text={approval.name} />
        </span>
        {approval.change && (
          <>
            {" · "}
            <Marked text={approval.change} />
          </>
        )}
      </p>
      <Section label="Why (the agent's words)">
        <Clamped clamp="max-h-[6.5em]" labels={SHOW_ALL}>
          <p className={PROSE}>
            <Marked text={approval.why} />
          </p>
        </Clamped>
      </Section>
      <Section label="Reviewer's opinion (advisory)">
        {"failed" in review ? (
          <>
            <p className="text-[13px] font-[650] text-amber-ink">Review failed: check it yourself</p>
            <p className={META}>
              <Marked text={review.failed} />
            </p>
          </>
        ) : (
          <Review review={review} />
        )}
      </Section>
    </div>
  );
}

function Command({ command }: { command: ApprovalCommand }) {
  return (
    <li className="flex min-w-0 flex-col gap-1">
      <Code text={command.run} />
      <p className={META}>
        <span className="font-mono text-ink-3">{command.shell}</span>
        {" · "}
        <Marked text={command.where} />
      </p>
      {command.wasWhere && (
        <p className={cn(META, "text-ink-3")}>
          Was: <Marked text={command.wasWhere} />
        </p>
      )}
      {command.replaces !== undefined && (
        <div className="flex min-w-0 flex-col gap-1">
          <span className="text-xs font-[550] text-ink-3">Replaces</span>
          <Code text={command.replaces} old />
        </div>
      )}
    </li>
  );
}

/** A command line verbatim: each real line a block with a hanging indent (wrapped parts sit 2ch in); empty lines keep their height. */
function Code({ text, old }: { text: string; old?: boolean }) {
  return (
    <pre
      className={cn(
        "min-w-0 rounded-sm bg-fill px-3.5 py-2.5 font-mono text-[13px] leading-normal tracking-[-0.01em] whitespace-pre-wrap wrap-anywhere [tab-size:4]",
        old ? "text-ink-3" : "font-medium text-ink",
      )}
    >
      {text.split("\n").map((line, i) => (
        <span key={i} className="block min-h-[1lh] pl-[2ch] [text-indent:-2ch]">
          <Marked text={line} />
        </span>
      ))}
    </pre>
  );
}

function Review({ review }: { review: CommandReview }) {
  const concerns = review.verdict === "concerns";
  return (
    <>
      {/* "looks fine" stays neutral: the reviewer read the agent's own reason and can be wrong */}
      <p
        className={cn(
          "text-[13px] font-[650]",
          !concerns ? "text-ink" : review.risk === "high" ? "text-red-ink" : "text-amber-ink",
        )}
      >
        {VERDICT[review.verdict]} · {review.risk} risk
      </p>
      {review.concerns.length > 0 && (
        <ul className="flex list-disc flex-col gap-0.5 pl-5 text-sm text-ink-2 marker:text-ink-3">
          {review.concerns.map((c, i) => (
            <li key={i} className="wrap-anywhere">
              <Marked text={c} />
            </li>
          ))}
        </ul>
      )}
      {review.description && (
        <Clamped clamp="max-h-[6.5em]" labels={SHOW_ALL}>
          <p className={PROSE}>
            <Marked text={review.description} />
          </p>
        </Clamped>
      )}
      <p className="text-xs text-ink-3">
        An AI read the agent's reason too and can be wrong: judge the commands above.
      </p>
    </>
  );
}

function Section({ label, children }: { label: string; children: ReactNode }) {
  return (
    <section className="flex min-w-0 flex-col gap-1">
      <h4 className="text-xs font-[550] text-ink-3">{label}</h4>
      {children}
    </section>
  );
}

/** The server's marker for a hidden character (server/src/commandReview.ts visible): ⟨U+202E⟩. */
const MARKER = /(⟨U\+[0-9A-F]{4,6}⟩)/;

/** Plain text with each marker standing out (split keeps them at odd indexes). */
export function Marked({ text }: { text: string }) {
  return text.split(MARKER).map((part, i) =>
    i % 2 ? (
      <mark
        key={i}
        className="rounded-[3px] bg-[color-mix(in_oklab,var(--red)_14%,transparent)] font-mono text-red-ink"
      >
        {part}
      </mark>
    ) : (
      part
    ),
  );
}
