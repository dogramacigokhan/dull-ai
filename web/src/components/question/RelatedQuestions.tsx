import type { RelatedQuestion } from "@shared/types";
import type { ReactNode } from "react";
import { useAppState } from "@/lib/state";
import { TaskRef } from "../TaskRef";
import { TaskTitle } from "../TaskTitle";
import { firstLine } from "./model";

function useRelatedTask(taskId: string) {
  return useAppState((s) => {
    const t = s.tasks.find((x) => x.id === taskId);
    return t && { id: t.id, num: t.num, title: t.title, projectId: t.projectId };
  }).data;
}

/** What the owner answered on a related card, as one line: the own-words reply, else the picks. */
function answerLine(r: RelatedQuestion): string {
  const reply = r.reply?.trim();
  if (reply) return firstLine(reply);
  return r.questions.flatMap((q) => (q.answer ? [q.answer] : [])).join("; ");
}

/**
 * The card's line above its question rows (PendingRequest.related, open ones first): "d-0073 asked this too · answered:
 * Explicit helper" or "· still open", "+N more" for the rest. One line: the status is cut, never the ref or the count.
 */
export function RelatedLine({ first, more }: { first: RelatedQuestion; more: number }) {
  const task = useRelatedTask(first.taskId);
  const answer = answerLine(first);
  let status: ReactNode = "still open";
  if (first.answeredAt)
    status = answer ? (
      <>
        answered: <span className="font-[550] text-ink-2">{answer}</span>
      </>
    ) : (
      "answered"
    );
  return (
    <p className="flex min-w-0 items-center gap-1.5 text-[13px] text-ink-3">
      {task?.num ? (
        <TaskRef task={task} className="flex-none" />
      ) : (
        <span className="flex-none">A related task</span>
      )}
      <span className="min-w-0 truncate">asked this too · {status}</span>
      {more > 0 && <span className="num flex-none">+{more} more</span>}
    </p>
  );
}

/** The question form's related tasks' questions, under the context: each task, what they share, its questions. */
export function RelatedQuestions({ related }: { related: readonly RelatedQuestion[] }) {
  return (
    <section aria-label="Asked in related tasks" className="flex min-w-0 flex-col gap-2">
      <h3 className="text-[13px] font-[650] text-ink-2">Asked in related tasks</h3>
      <ul className="flex min-w-0 flex-col gap-3">
        {related.map((r) => (
          <RelatedEntry key={r.requestId} entry={r} />
        ))}
      </ul>
    </section>
  );
}

const LABEL = "text-ink-3";

function RelatedEntry({ entry }: { entry: RelatedQuestion }) {
  const task = useRelatedTask(entry.taskId);
  const reply = entry.reply?.trim();
  return (
    <li className="flex min-w-0 flex-col gap-1 border-l-2 border-ink-4 pl-3 text-[13px] text-ink-2">
      <p className="flex min-w-0 items-baseline gap-1.5">
        {task ? (
          <>
            <TaskRef task={task} className="flex-none" />
            <span className="min-w-0 truncate font-[550]">
              <TaskTitle task={task} />
            </span>
          </>
        ) : (
          <span className={LABEL}>A related task</span>
        )}
      </p>
      {entry.via.length > 0 && (
        <p className="truncate text-xs text-ink-3">
          Shares <span className="font-mono">{entry.via.join(" · ")}</span>
        </p>
      )}
      <ul className="flex min-w-0 flex-col gap-1">
        {entry.questions.map((q, i) => (
          <li key={i} className="flex min-w-0 flex-col">
            <p className="line-clamp-2 break-words">
              <span className={LABEL}>asked: </span>
              {firstLine(q.question)}
            </p>
            {q.answer ? (
              <p className="line-clamp-3 break-words">
                <span className={LABEL}>answered: </span>
                <span className="font-[550] text-ink">{q.answer}</span>
              </p>
            ) : !entry.answeredAt ? (
              <p className={LABEL}>still open</p>
            ) : (
              !reply && <p className={LABEL}>not answered</p>
            )}
          </li>
        ))}
      </ul>
      {reply && (
        <p className="line-clamp-3 break-words">
          <span className={LABEL}>your reply: </span>
          {reply}
        </p>
      )}
    </li>
  );
}
