import type { Project, Routine, Task, VersionAuthor } from "@shared/types";
import { Pencil, RotateCcw, Sparkles } from "lucide-react";
import type { ReactNode } from "react";
import { Link } from "react-router";
import { Card } from "@/components/Card";
import { InfoTip } from "@/components/InfoTip";
import { projectBeside } from "@/components/labels";
import { List, Row } from "@/components/List";
import { Markdown } from "@/components/Markdown";
import { ProjectName } from "@/components/ProjectName";
import { Section } from "@/components/Section";
import { TaskStatusPill } from "@/components/StatusPill";
import { Tag } from "@/components/Tag";
import { TagInput } from "@/components/TagInput";
import { TaskTitle } from "@/components/TaskTitle";
import { Button } from "@/components/ui/button";
import { taskChatPath } from "@/features/messages";
import { stamp } from "@/lib/format";
import { cn } from "@/lib/utils";
import { useRestoreRoutine, useUpdateRoutine } from "./api";
import { CategoryPicker } from "./CategoryPicker";
import { authorLine, type AuthorLine } from "./model";

const EditButton = ({ label, onClick }: { label: string; onClick: () => void }) => (
  <Button size="icon-sm" aria-label={label} onClick={onClick}>
    <Pencil aria-hidden />
  </Button>
);

/** When to use + category + tags (category and tags save at once; they aren't versioned). */
export function WhenToUse({ routine, onEdit }: { routine: Routine; onEdit: () => void }) {
  const update = useUpdateRoutine(routine.id);
  const updateTags = useUpdateRoutine(routine.id);
  const tags = (updateTags.isPending && updateTags.variables?.tags) || (routine.tags ?? []);
  return (
    <Section id="use-h" title="When to use" action={<EditButton label="Edit when to use" onClick={onEdit} />}>
      <Card className="flex flex-col gap-4">
        {routine.whenToUse ? (
          <Markdown className="text-[15px] leading-normal">{routine.whenToUse}</Markdown>
        ) : (
          <p className="text-[15px] leading-normal text-ink-3">Not described yet</p>
        )}
        <div className="flex flex-col gap-1.5">
          <span className="text-sm font-[550] text-ink-2">Category</span>
          <CategoryPicker
            value={(update.isPending && update.variables?.category) || routine.category}
            onChange={(category) => category !== routine.category && update.mutate({ category })}
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <span className="flex items-center gap-1.5 text-sm font-[550] text-ink-2">
            Tags
            <TagsTip />
          </span>
          <TagInput label="Tags" value={tags} onChange={(next) => updateTags.mutate({ tags: next })} />
        </div>
        <p className="flex items-center gap-2 text-[13px] text-ink-3 [--icon:15px]">
          <Sparkles aria-hidden className="text-accent-ink" />
          <span>Opus reads these when it suggests a routine</span>
        </p>
      </Card>
    </Section>
  );
}

/** What tags are for (routine detail, new routine). */
export const TagsTip = () => (
  <InfoTip label="About tags">
    Projects and specializations this routine is tied to, e.g. mygame, unity, app-store. None = general.
    Agents read them to decide whether to change a routine or make a new one, and keep them up to date.
  </InfoTip>
);

const guidelineLines = (text: string) =>
  text
    .split("\n")
    .map((l) => l.trim().replace(/^[-*]\s+/, ""))
    .filter(Boolean);

export function Guidelines({ routine, onEdit }: { routine: Routine; onEdit: () => void }) {
  const lines = guidelineLines(routine.guidelines);
  return (
    <Section
      id="guide-h"
      title="Guidelines"
      count={lines.length || undefined}
      action={<EditButton label="Edit guidelines" onClick={onEdit} />}
    >
      <Card>
        {lines.length ? (
          <ul className="flex flex-col gap-2 text-[14px] leading-[1.45]">
            {lines.map((line, i) => (
              <li key={i} className="flex gap-2.5">
                <span aria-hidden className="mt-[9px] size-1.5 flex-none rounded-full bg-ink-4" />
                <Markdown inline>{line}</Markdown>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-[14px] text-ink-3">No guidelines. The project's CLAUDE.md still applies.</p>
        )}
      </Card>
    </Section>
  );
}

/**
 * Versions timeline (mock .timeline, nested.html §7): a pending proposal, the current version, then history with
 * notes. A version an agent or the optimizer made carries the sparkle and the task it came from; every older version
 * has Restore (the server saves it as a new version).
 */
export function Versions({
  routine,
  tasks,
  proposed,
  now,
}: {
  routine: Routine;
  tasks: readonly Task[];
  proposed: boolean;
  now: Date;
}) {
  const restore = useRestoreRoutine();
  const items: {
    key: string;
    label: string;
    tag?: ReactNode;
    author?: VersionAuthor;
    note?: string;
    time: string;
    tone?: "accent";
    /** History rows: the version Restore brings back. */
    restore?: number;
  }[] = [
    ...(proposed
      ? [
          {
            key: "next",
            label: `v${routine.version + 1}`,
            tag: <Tag>proposed</Tag>,
            note: "Optimizer proposal below",
            time: "",
          },
        ]
      : []),
    {
      key: "current",
      label: `v${routine.version}`,
      tag: <Tag tone="accent">current</Tag>,
      author: routine.versionAuthor,
      note: routine.versionNote,
      time: stamp(routine.versionAt ?? routine.updatedAt, now),
      tone: "accent" as const,
    },
    ...routine.history.map((h) => ({
      key: `v${h.version}`,
      label: `v${h.version}`,
      author: h.author,
      note: h.note,
      time: stamp(h.at, now),
      restore: h.version,
    })),
  ];
  return (
    <Section id="ver-h" title="Versions">
      <Card>
        <ol className="flex flex-col">
          {items.map((item, i) => {
            const by = authorLine(item.author, tasks);
            return (
              <li
                key={item.key}
                data-tone={item.tone}
                className={cn(
                  "relative grid grid-cols-[20px_minmax(0,1fr)_auto] items-start gap-3 py-2",
                  i < items.length - 1 &&
                    "before:absolute before:top-[26px] before:-bottom-1.5 before:left-[9px] before:w-0.5 before:rounded-[2px] before:bg-fill-2 before:content-['']",
                )}
              >
                <span className="grid size-5 place-items-center">
                  <span className="size-2.5 rounded-full bg-surface shadow-[inset_0_0_0_2px_var(--tone,var(--ink-4))]" />
                </span>
                <span className="min-w-0 text-[14px]">
                  <span className="flex flex-wrap items-center gap-1.5">
                    <b className="font-semibold">{item.label}</b>
                    {item.tag}
                  </span>
                  {by.ai && <AuthorText line={by} />}
                  {(item.note || (!by.ai && by.text)) && (
                    <p className="text-[13px] text-ink-3">
                      <Markdown inline>{[!by.ai && by.text, item.note].filter(Boolean).join(" · ")}</Markdown>
                    </p>
                  )}
                  {item.restore !== undefined && (
                    <Button
                      size="sm"
                      className="mt-2"
                      disabled={restore.isPending}
                      onClick={() => restore.mutate({ routineId: routine.id, version: item.restore! })}
                    >
                      <RotateCcw aria-hidden />
                      Restore {item.label}
                    </Button>
                  )}
                </span>
                <span className="pt-0.5 font-mono text-[12px] font-medium text-ink-3">{item.time}</span>
              </li>
            );
          })}
        </ol>
      </Card>
    </Section>
  );
}

/** The mock's .by-agent: sparkle + "by agent · from <task>" / "Improved after <task>" / "by the Dull agent". */
function AuthorText({ line }: { line: AuthorLine }) {
  return (
    <p className="flex min-w-0 items-center gap-[5px] text-[13px] text-ink-3 [--icon:13px]">
      <Sparkles aria-hidden className="flex-none text-accent-ink" />
      <span className="min-w-0 truncate">
        {line.text}
        {line.task && (
          <>
            {" "}
            <Link
              to={taskChatPath(line.task.id)}
              className="font-[550] text-ink-2 hover:text-ink hover:underline"
            >
              <TaskTitle task={line.task} />
            </Link>
          </>
        )}
      </span>
    </p>
  );
}

/** The routine's latest tasks. */
export function RecentRuns({ tasks, projects }: { tasks: readonly Task[]; projects: readonly Project[] }) {
  if (tasks.length === 0) return null;
  const projectOf = (id: string | null) => projects.find((p) => p.id === id);
  return (
    <Section id="runs-h" title="Recent runs">
      <Card flush>
        <List>
          {tasks.map((t) => {
            const project = projectBeside(t, projectOf(t.projectId));
            const version = t.routine?.baseVersion
              ? `v${t.routine.baseVersion}${t.routine.modified ? " edited" : ""}`
              : null;
            return (
              <Row
                key={t.id}
                to={taskChatPath(t.id)}
                title={<TaskTitle task={t} />}
                sub={
                  (project || version) && (
                    <>
                      {project && <ProjectName project={project} />}
                      {project && version && " · "}
                      {version}
                    </>
                  )
                }
                end={<TaskStatusPill task={t} />}
              />
            );
          })}
        </List>
      </Card>
    </Section>
  );
}
