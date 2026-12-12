import type { PendingRequest, Project, RespondBody, Task } from "@shared/types";
import { FileText, MessageCircle } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Link } from "react-router";
import { durationBetween, usd } from "@/lib/format";
import { taskChatPath } from "@/lib/nav";
import { useCompleteTask, useRespond } from "@/lib/taskActions";
import { planLines, stepProgress, summaryLine, type NeedsItem } from "@/lib/tasks";
import { cn } from "@/lib/utils";
import { AttentionMark } from "./AttentionMark";
import { CommandApproval, Marked } from "./CommandApproval";
import { IconChip } from "./IconChip";
import { needsKind, needsLook, PROJECT_ICON, projectBeside } from "./labels";
import { Markdown } from "./Markdown";
import { MarkdownTextarea } from "./MarkdownTextarea";
import { ProjectName } from "./ProjectName";
import { QuestionRequest } from "./question/QuestionRequest";
import { useQuestionDraft } from "./question/useQuestionDraft";
import { ResponsivePanel } from "./ResponsivePanel";
import { TaskTime } from "./TaskTime";
import { LinkedText, TaskRef } from "./TaskRef";
import { TaskTitle } from "./TaskTitle";
import { Button } from "./ui/button";

/** The needs-card surface: tinted by --tone (amber; green for a review, neutral for a pause), soft ring + glow. Also the docked tray. */
export const NEEDS_SURFACE =
  "shadow-[var(--shadow-md),0_0_0_1px_color-mix(in_oklab,var(--tone)_26%,transparent),0_10px_32px_-16px_color-mix(in_oklab,var(--tone)_55%,transparent)] bg-[linear-gradient(180deg,color-mix(in_oklab,var(--tone)_9%,var(--surface)),var(--surface)_70%)]";

/** A RespondBody without its requestId (the card adds it). */
type Answer = RespondBody extends infer B ? (B extends RespondBody ? Omit<B, "requestId"> : never) : never;

/**
 * The dashboard's .needs-card, a full-width row: one thing waiting on the owner, answerable in place: an approval
 * (Approve / Always / Deny), a question (its rows + Answer, which opens the question form in a panel), a plan (Approve /
 * + auto / Keep planning; the full plan in the task chat), a task to review (Mark done): one that stopped with failed
 * steps, or without steps and without reporting the task done (otherwise a task finishes by itself), a plain pause (its
 * summary and Open chat only: the coordinator waits for instructions, owner 2026-11-16). The kind, the task's title
 * and project give the context: a narrow left column from 1024px, the ask takes the rest (owner 2026-11-22); stacked
 * on phones. Results arrive by SSE; the card disappears then. The chats, the Tasks rows and the task panel show the
 * same bodies in the Needs-you tray (components/NeedsTray, `NeedsBody tray`).
 */
export function NeedsYouCard({
  item,
  project,
  agentName,
  now,
}: {
  item: NeedsItem;
  project: Project | undefined;
  /** The asking sub-agent's name (a coordinator's own requests have none). */
  agentName?: string;
  now: Date;
}) {
  const { task } = item;
  const review = item.kind === "review";
  const kind = needsKind(item);
  const look = needsLook(item);
  const detail = agentName ?? look.detail;
  const named = projectBeside(task, project);
  return (
    <article
      data-tone={look.tone}
      aria-label={`Needs you: ${kind.toLowerCase()}`}
      className={cn(
        "relative flex min-w-0 flex-col gap-3 rounded-lg p-4 lg:flex-row lg:gap-6",
        NEEDS_SURFACE,
        review &&
          "shadow-[var(--shadow-md),0_0_0_1px_color-mix(in_oklab,var(--green)_22%,transparent)] bg-[linear-gradient(180deg,color-mix(in_oklab,var(--green)_8%,var(--surface)),var(--surface)_70%)]",
      )}
    >
      <div className="flex min-w-0 flex-col gap-3 lg:w-64 lg:flex-none">
        <header className="flex min-h-[30px] min-w-0 items-center gap-2.5">
          {look.icon ? (
            <IconChip icon={look.icon} size="sm" tone={look.tone} />
          ) : (
            <AttentionMark className="mx-0.5 [--icon:22px]" />
          )}
          {/* a pause's head is longer and its time adds nothing ("Paused: 14:10"): it wraps instead of the time */}
          <span
            className={cn(
              "min-w-0 text-sm font-[650] text-tone-ink",
              item.kind === "paused" ? "line-clamp-2" : "truncate",
            )}
          >
            {kind}
            {detail && ` · ${detail}`}
          </span>
          {item.kind !== "paused" && <TaskTime task={task} now={now} compact className="ml-auto flex-none" />}
        </header>
        <Heading
          title={
            <>
              <TaskRef task={task} className="mr-1.5" />
              <TaskTitle task={task} />
            </>
          }
          project={named}
          context={review || item.kind === "paused" ? task.routine?.name : undefined}
        />
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-3">
        <NeedsBody item={item} project={named} agentName={agentName} />
      </div>
    </article>
  );
}

/**
 * What one needs-you item asks, with its actions (the host shows the task). Dashboard card (default): a plan links to
 * the task chat, question rows wrap. Tray (`tray`; chats, Tasks rows, task panel): a plan shows ≤3 lines, Review plan
 * (the full plan in a sheet: Approve / + auto / Keep planning with feedback) and a quick Approve; a review has no Report
 * link; question rows take one line each. A plain pause: its summary line and Open chat.
 */
export function NeedsBody({
  item,
  project,
  agentName,
  tray,
}: {
  item: NeedsItem;
  /** The project to name (projectBeside: none when the task's title already starts with it). */
  project?: Project;
  agentName?: string;
  tray?: boolean;
}) {
  const { task } = item;
  switch (item.kind) {
    case "request":
      return item.request.kind === "question" ? (
        <CardQuestion
          key={item.request.id}
          task={task}
          request={item.request}
          panelSub={questionSub(tray ? undefined : project, agentName)}
        />
      ) : (
        <RequestBody task={task} request={item.request} tray={tray} />
      );
    case "review":
      return <ReviewBody task={task} tray={tray} />;
    case "paused":
      return <PausedBody task={task} />;
    case "waiting":
      return <WaitingBody task={task} />;
  }
}

function questionSub(project: Project | undefined, agentName: string | undefined): ReactNode {
  if (!project && !agentName) return undefined;
  return (
    <>
      {project && <ProjectName project={project} />}
      {project && agentName && " · "}
      {agentName}
    </>
  );
}

/** A question with its draft (kept per request id). The tray owns the draft itself (its header shows the progress). */
function CardQuestion({
  task,
  request,
  panelSub,
}: {
  task: Task;
  request: PendingRequest;
  panelSub?: ReactNode;
}) {
  const draft = useQuestionDraft(request.id);
  return <QuestionRequest task={task} request={request} draft={draft} panelSub={panelSub} />;
}

const TITLE = "text-base leading-[1.3] font-[650] tracking-[-0.01em]";

function Heading({
  title,
  project,
  context,
}: {
  title: ReactNode;
  project: Project | undefined;
  context?: ReactNode;
}) {
  const Icon = project && PROJECT_ICON[project.kind];
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <h3 className={TITLE}>{title}</h3>
      {(project || context) && (
        <p className="flex min-w-0 items-center gap-1.5 text-sm text-ink-3 [--icon:14px]">
          {Icon && <Icon aria-hidden />}
          <span className="truncate">
            {project?.name}
            {project && context && " · "}
            {context}
          </span>
        </p>
      )}
    </div>
  );
}

/** Full-width buttons on phones; their own size from 1024px (the card and the tray are wide rows there). */
function Actions({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div
      className={cn(
        "mt-auto flex flex-wrap gap-2 [&>*]:flex-1 lg:[&>*]:min-w-[120px] lg:[&>*]:flex-none",
        className,
      )}
    >
      {children}
    </div>
  );
}

const toolPrompt = (toolName: string) =>
  toolName === "Bash" ? "$" : toolName.replace(/^mcp__/, "").replaceAll("__", " ");

function RequestBody({ task, request, tray }: { task: Task; request: PendingRequest; tray?: boolean }) {
  const respond = useRespond(task.id);
  const busy = respond.isPending;
  const send = (body: Answer) => respond.mutate({ ...body, requestId: request.id } as RespondBody);

  if (request.kind === "plan")
    return <PlanBody task={task} request={request} tray={tray} busy={busy} send={send} />;

  return (
    <ApprovalBody
      request={request}
      busy={busy}
      onAllow={() => send({ decision: "allow" })}
      onAlways={() => send({ decision: "allow_always" })}
      onDeny={() => send({ decision: "deny" })}
    />
  );
}

/**
 * An approval: its title, then a command approval's `approval` in full (CommandApproval: the commands first, plain
 * text) or the command line (summary), then Approve / Always / Deny (Always only with `onAlways` and when the request
 * offers it). A task's cards and trays, and the Dull agent's thread (features/messages DullTray).
 */
export function ApprovalBody({
  request,
  busy,
  onAllow,
  onAlways,
  onDeny,
}: {
  request: PendingRequest;
  busy: boolean;
  onAllow: () => void;
  onAlways?: () => void;
  onDeny: () => void;
}) {
  const { approval } = request;
  return (
    <>
      {/* a command card's title is server-built plain text (it may quote the command): no links */}
      <h3 className={cn(TITLE, "wrap-anywhere")}>
        {approval ? <Marked text={request.title} /> : <LinkedText text={request.title} />}
      </h3>
      {approval ? (
        <CommandApproval key={request.id} approval={approval} />
      ) : (
        request.summary && (
          <code className="block overflow-x-auto rounded-sm bg-fill px-3.5 py-2.5 font-mono text-[13px] leading-normal font-medium tracking-[-0.01em] whitespace-nowrap text-ink scrollbar-none [mask-image:linear-gradient(90deg,var(--ink)_78%,transparent)]">
            <span className="mr-2 text-ink-3 select-none">{toolPrompt(request.toolName)}</span>
            {request.summary}
          </code>
        )
      )}
      <Actions>
        <Button size="sm" variant="primary" disabled={busy} onClick={onAllow}>
          Approve
        </Button>
        {onAlways && request.canAlwaysAllow && (
          <Button size="sm" disabled={busy} title="Allow this from now on" onClick={onAlways}>
            Always
          </Button>
        )}
        <Button size="sm" variant="ghost" disabled={busy} onClick={onDeny}>
          Deny
        </Button>
      </Actions>
    </>
  );
}

function PlanBody({
  task,
  request,
  tray,
  busy,
  send,
}: {
  task: Task;
  request: PendingRequest;
  tray?: boolean;
  busy: boolean;
  send: (body: Answer) => void;
}) {
  const [full, setFull] = useState(false);
  // the sheet's "Keep planning" feedback (null = the actions show)
  const [feedback, setFeedback] = useState<string | null>(null);
  const { lines, total } = planLines(request.plan, tray ? 3 : 5);
  const approve = (
    <Button
      size="sm"
      variant="primary"
      disabled={busy}
      title="Approve (ask for edits)"
      onClick={() => send({ decision: "allow" })}
    >
      Approve
    </Button>
  );
  const auto = (
    <Button
      size="sm"
      disabled={busy}
      title="Approve + switch to auto mode"
      onClick={() => send({ decision: "allow_always" })}
    >
      + auto
    </Button>
  );
  const fullLabel = (
    <>
      <FileText aria-hidden />
      Full plan{total > lines.length && ` · ${total} lines`}
    </>
  );

  return (
    <>
      <h3 className={TITLE}>
        <LinkedText text={request.title} />
      </h3>
      {lines.length > 0 && (
        <ol className="flex list-decimal flex-col gap-1.5 pl-5 text-sm marker:font-mono marker:text-xs marker:text-ink-3">
          {lines.map((l, i) => (
            <li key={i} className="truncate">
              <Markdown inline>{l}</Markdown>
            </li>
          ))}
        </ol>
      )}
      {tray ? (
        <Actions>
          <Button size="sm" onClick={() => setFull(true)}>
            <FileText aria-hidden />
            Review plan
          </Button>
          {approve}
        </Actions>
      ) : (
        <>
          <Link
            to={taskChatPath(task.id)}
            className="inline-flex min-h-7 items-center gap-1 self-start text-sm font-[550] text-ink-2 [--icon:16px] hover:text-ink"
          >
            {fullLabel}
          </Link>
          <Actions>
            {approve}
            {auto}
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => send({ decision: "deny" })}>
              Keep planning
            </Button>
          </Actions>
        </>
      )}
      {tray && (
        <ResponsivePanel
          open={full}
          onOpenChange={(open) => {
            setFull(open);
            if (!open) setFeedback(null);
          }}
          title={request.title}
          sub="Plan"
          tall
          wide
          footer={
            feedback === null ? (
              <Actions className="w-full lg:justify-end">
                {approve}
                {auto}
                <Button size="sm" variant="ghost" disabled={busy} onClick={() => setFeedback("")}>
                  Keep planning
                </Button>
              </Actions>
            ) : (
              <form
                className="flex w-full flex-col gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  send({ decision: "deny", message: feedback.trim() || undefined });
                }}
              >
                <MarkdownTextarea
                  autoFocus
                  rows={2}
                  aria-label="What to change in the plan"
                  placeholder="What should change? (optional)"
                  value={feedback}
                  onChange={(e) => setFeedback(e.target.value)}
                  className="min-h-16"
                />
                <div className="flex justify-end gap-2">
                  <Button type="button" size="sm" variant="ghost" onClick={() => setFeedback(null)}>
                    Cancel
                  </Button>
                  <Button type="submit" size="sm" variant="primary" disabled={busy}>
                    Send back to planning
                  </Button>
                </div>
              </form>
            )
          }
        >
          <Markdown className="text-[15px] leading-normal">{request.plan ?? ""}</Markdown>
        </ResponsivePanel>
      )}
    </>
  );
}

function ReviewBody({ task, tray }: { task: Task; tray?: boolean }) {
  const complete = useCompleteTask(task.id);
  const { done, total } = stepProgress(task);
  const line = summaryLine(task);
  return (
    <>
      {line && (
        <p className="line-clamp-2 text-sm text-ink-2">
          <Markdown inline>{line}</Markdown>
        </p>
      )}
      <p className="flex flex-wrap gap-x-3.5 gap-y-1 text-[13px] text-ink-2">
        {total > 0 && (
          <span>
            <b className="num font-semibold text-ink">{`${done}/${total}`}</b> steps
          </span>
        )}
        {task.startedAt && task.finishedAt && (
          <b className="num font-semibold text-ink">{durationBetween(task.startedAt, task.finishedAt)}</b>
        )}
        {task.costUsd > 0 && <b className="num font-semibold text-ink">{usd(task.costUsd)}</b>}
      </p>
      <Actions>
        <Button size="sm" variant="primary" disabled={complete.isPending} onClick={() => complete.mutate()}>
          Mark done
        </Button>
        {!tray && (
          <Button size="sm" asChild>
            <Link to={taskChatPath(task.id)}>Report</Link>
          </Button>
        )}
      </Actions>
    </>
  );
}

/** No Mark done or any other CTA (owner, 2026-11-16): the owner reads the thread and tells it how to carry on. */
function PausedBody({ task }: { task: Task }) {
  const line = summaryLine(task);
  return (
    <>
      {line && (
        <p className="line-clamp-2 text-sm text-ink-2">
          <Markdown inline>{line}</Markdown>
        </p>
      )}
      <Actions>
        <Button size="sm" asChild>
          <Link to={taskChatPath(task.id)}>
            <MessageCircle aria-hidden />
            Open chat
          </Link>
        </Button>
      </Actions>
    </>
  );
}

function WaitingBody({ task }: { task: Task }) {
  return (
    <Actions>
      <Button size="sm" variant="primary" asChild>
        <Link to={taskChatPath(task.id)}>
          <MessageCircle aria-hidden />
          Open chat
        </Link>
      </Button>
    </Actions>
  );
}
