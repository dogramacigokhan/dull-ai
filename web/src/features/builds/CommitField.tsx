import type { BuildCommit, BuildCommits } from "@shared/types";
import { useQuery, type UseQueryResult } from "@tanstack/react-query";
import { ChevronDown, GitCommitHorizontal } from "lucide-react";
import { useId, useState, type ReactNode } from "react";
import { ResponsivePanel } from "@/components/ResponsivePanel";
import { Tag } from "@/components/Tag";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { errorMessage } from "@/lib/api";
import { ago } from "@/lib/format";
import { commitsQuery } from "./api";

const short = (sha: string) => sha.slice(0, 7);
const byLine = (c: BuildCommit, now: Date) => `${c.author} · ${ago(c.at, now)}`;

/**
 * Which commit a branch param builds (under its branch picker, the same button shape): "Latest when it starts" (default:
 * the build pulls the branch's newest commit right before building) or a commit picked in the commit sheet (the branch's
 * newest 50 on GitHub, loaded when the sheet opens). Disabled without the branch list on this PC (free text).
 */
export function CommitField({
  routineId,
  branch,
  sha,
  onPick,
  disabled,
  now,
}: {
  routineId: string;
  branch: string;
  /** The picked commit (full sha); null = the latest when it starts. */
  sha: string | null;
  onPick: (sha: string | null) => void;
  disabled: boolean;
  now: Date;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  // Lazy: the list loads when the sheet opens (then stays cached a minute, so the button can name the pick).
  const commits = useQuery({ ...commitsQuery(routineId, branch), enabled: open });
  const picked = sha ? commits.data?.commits.find((c) => c.sha === sha) : undefined;

  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <label htmlFor={id} className="text-sm font-[550] text-ink-2">
        Commit
      </label>
      <button
        id={id}
        type="button"
        aria-haspopup="dialog"
        disabled={disabled}
        onClick={() => setOpen(true)}
        className="flex min-h-[52px] w-full min-w-0 items-center gap-2.5 rounded-sm bg-fill px-3 py-2 text-left text-ink transition-colors duration-(--dur-1) [--icon:18px] hover:bg-fill-2 focus-visible:shadow-[inset_0_0_0_1.5px_var(--accent),0_0_0_4px_var(--accent-soft)] focus-visible:outline-none disabled:cursor-default disabled:opacity-60 disabled:hover:bg-fill"
      >
        <GitCommitHorizontal aria-hidden className="flex-none text-ink-3" />
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="truncate text-[14px] font-semibold tracking-[-0.01em]">
            {sha ? (
              <>
                <span className="font-mono">{short(sha)}</span>
                {picked && ` · ${picked.subject}`}
              </>
            ) : (
              "Latest when it starts"
            )}
          </span>
          <span className="truncate text-xs text-ink-3">
            {!sha
              ? `Pulls ${branch}'s newest commit right before building`
              : picked
                ? byLine(picked, now)
                : `Builds this commit even if ${branch} moves on`}
          </span>
        </span>
        <ChevronDown aria-hidden className="flex-none text-ink-3" />
      </button>
      {disabled && (
        <p className="text-xs text-ink-3">Needs the branch list on this computer to pick a commit.</p>
      )}
      {!disabled && (
        <ResponsivePanel
          open={open}
          onOpenChange={setOpen}
          tall
          title="Commit"
          sub={`${branch} on GitHub, newest first`}
          footer={
            <>
              <span className="min-w-0 flex-1 text-xs text-ink-3">The newest 50 commits.</span>
              <Button variant="primary" onClick={() => setOpen(false)}>
                Done
              </Button>
            </>
          }
        >
          <CommitList query={commits} branch={branch} sha={sha} onPick={onPick} now={now} />
        </ResponsivePanel>
      )}
    </div>
  );
}

/** The sheet's radio list: Latest first, then the commits (skeleton rows while they load, the error, or none yet). */
function CommitList({
  query,
  branch,
  sha,
  onPick,
  now,
}: {
  query: UseQueryResult<BuildCommits>;
  branch: string;
  sha: string | null;
  onPick: (sha: string | null) => void;
  now: Date;
}) {
  const name = useId();
  const list = query.data?.commits;
  const olderPick = sha && list && !list.some((c) => c.sha === sha) ? sha : null;
  const row = (value: string | null, main: ReactNode, sub: string, tag?: ReactNode) => (
    <label
      key={value ?? "latest"}
      className="flex min-h-14 cursor-pointer items-center gap-2.5 rounded-xs px-1 py-2 hover:bg-fill [&+&]:shadow-[0_-1px_0_var(--hairline)]"
    >
      <input
        type="radio"
        name={name}
        value={value ?? "latest"}
        checked={value === sha}
        onChange={() => onPick(value)}
        className="size-4 flex-none accent-(--accent)"
      />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate text-[14px] font-semibold tracking-[-0.01em]">{main}</span>
        <span className="truncate text-xs text-ink-3">{sub}</span>
      </span>
      {tag}
    </label>
  );
  const shaText = (s: string) => <span className="font-mono">{short(s)}</span>;

  return (
    <div className="flex flex-col gap-1">
      {query.data?.fetchError && (
        <p className="px-1 pb-1 text-xs text-amber-ink">
          Couldn't refresh from GitHub: {query.data.fetchError}
        </p>
      )}
      <div role="radiogroup" aria-label={`Commit on ${branch}`} className="flex flex-col">
        {row(null, "Latest when it starts", `Whatever is newest on ${branch} when the build starts`)}
        {olderPick && row(olderPick, shaText(olderPick), "Picked earlier · older than the newest 50")}
        {list?.map((c, i) =>
          row(
            c.sha,
            <>
              {shaText(c.sha)} · {c.subject}
            </>,
            byLine(c, now),
            i === 0 ? <Tag>latest now</Tag> : undefined,
          ),
        )}
      </div>
      {list ? (
        list.length === 0 && (
          <p className="px-1 py-6 text-center text-sm text-ink-3">No commits on GitHub for {branch} yet.</p>
        )
      ) : query.isError ? (
        <div className="flex flex-col items-start gap-2 px-1 py-4">
          <p className="text-sm text-red-ink">Couldn't load the commits: {errorMessage(query.error)}</p>
          <Button size="sm" onClick={() => void query.refetch()}>
            Try again
          </Button>
        </div>
      ) : (
        <div role="status" aria-label="Loading commits" className="flex flex-col">
          {Array.from({ length: 6 }, (_, i) => (
            <div key={i} className="flex min-h-14 items-center gap-2.5 px-1 py-2">
              <Skeleton className="size-4 rounded-full" />
              <span className="flex min-w-0 flex-1 flex-col gap-1.5">
                <Skeleton className="h-3.5 w-3/4" />
                <Skeleton className="h-3 w-1/3" />
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
