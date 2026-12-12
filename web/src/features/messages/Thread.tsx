import { CircleX, MessageCircle, RotateCw, SearchX } from "lucide-react";
import type { ThreadEntry } from "@shared/types";
import { useCallback, useEffect, useRef } from "react";
import { Link, useSearchParams } from "react-router";
import { ChatScreen } from "@/components/chat/ChatScreen";
import { showRow } from "@/components/chat/jump";
import { Composer } from "@/components/Composer";
import { ContextChip } from "@/components/ContextChip";
import { EmptyState } from "@/components/EmptyState";
import { NeedsTray } from "@/components/NeedsTray";
import { StatusDot } from "@/components/StatusDot";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { ApiError, errorMessage } from "@/lib/api";
import { dayStart } from "@/lib/format";
import { modelName } from "@/lib/models";
import { useAppState } from "@/lib/state";
import { trayItems } from "@/lib/tasks";
import { useNow } from "@/lib/useNow";
import { useSendMessage, useThread } from "./api";
import { BackButton } from "./BackButton";
import { BriefButton } from "./BriefSheet";
import { ConvIcon, ConvName } from "./ConvRow";
import { DullTray } from "./DullTray";
import { AGENT_STATE, convItemFor, convName, speakerName, threadItems, type ConvItem } from "./model";
import { AsleepRow, ThreadRow, WorkingRow } from "./ThreadRows";
import { useReadMarks } from "./useReadMarks";

/** "Asleep · wakes on message · app-wide · Opus · xhigh" */
function statusText(item: ConvItem, model: string | null) {
  const scope = item.ref.kind === "dull" ? "app-wide" : "via coordinator";
  const state = item.status === "asleep" ? "Asleep · wakes on message" : AGENT_STATE[item.status].label;
  return (
    <>
      {state} · {scope}
      {model && ` · ${model}`}
    </>
  );
}

/**
 * The Dull agent's or a sub-agent's thread (mock .thread; a coordinator's is the task chat, features/run) as a chat
 * screen: head with the Brief chip, the rows (newest at the bottom, kept in view by the screen), the dock: a sub-agent's
 * Needs-you tray (what it asked) or the Dull agent's (its command cards, DullTray) and the composer (the unsent draft
 * kept per agent). Marks the thread read
 * while it is open and visible. Phones: the whole screen; desktop: MessagesPage's right pane.
 */
export function Thread({ agentId }: { agentId: string }) {
  const state = useAppState((s) => {
    const item = convItemFor(s, agentId);
    const taskId = item?.task?.id;
    // narrow slices: structural sharing keeps them identical across unrelated live updates
    return { item, models: s.models, agents: taskId ? s.agents.filter((a) => a.taskId === taskId) : [] };
  });
  const item = state.data?.item;
  const now = useNow();
  // Rows derived in the query's select: once per log change or day ("Today" labels), unchanged rows keep identity.
  const day = dayStart(now);
  const toRows = useCallback((entries: ThreadEntry[]) => threadItems(entries, new Date(day)), [day]);
  const thread = useThread(agentId, toRows);
  const send = useSendMessage();
  useReadMarks(agentId, item?.conv.unread ?? 0);

  const pending = item?.task?.pending;
  const items = (thread.data ?? []).filter(
    (row) => row.kind !== "question" || !pending?.some((p) => p.id === row.request.id),
  );
  // ?seq=N (a search hit): once loaded, the row in the middle of the screen, outlined for a moment
  const [params] = useSearchParams();
  const seq = params.get("seq");
  const target = seq ? `${agentId}:${seq}` : null;
  const loaded = thread.isSuccess;
  const rowsRef = useRef<HTMLDivElement>(null);
  const jumped = useRef<string | null>(null);
  useEffect(() => {
    if (!target || !loaded || jumped.current === target) return;
    jumped.current = target;
    // one element per row (ThreadRow); a row past the loaded 500 is not there
    showRow(rowsRef.current?.children[items.findIndex((row) => row.key === target)]);
  }, [target, loaded, items]);

  const working = item?.status === "working";

  const missing = (state.data && !item) || (thread.error instanceof ApiError && thread.error.status === 404);
  const models = state.data?.models ?? [];
  const name = item ? convName(item, models) : "";
  const speaker = item ? speakerName(item) : "";
  const model =
    item?.agent && [modelName(item.agent.model, models), item.agent.effort].filter(Boolean).join(" · ");

  const header = (
    <div className="flex min-w-0 items-center gap-2">
      <BackButton />
      <div className="flex min-w-0 flex-1 items-center gap-3">
        {item ? (
          <ConvIcon item={item} size="md" bare />
        ) : (
          !missing && <Skeleton className="size-9 rounded-full" />
        )}
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-lg font-[650] tracking-[-0.015em] lg:text-[15px] lg:leading-5 lg:font-semibold">
            {item && name ? <ConvName item={item} models={models} /> : missing ? "Messages" : " "}
          </h2>
          {item && (
            <p className="flex items-center gap-1.5 text-[13px] whitespace-nowrap text-ink-3 lg:text-xs">
              <StatusDot status={item.status} live={false} />
              <span className="truncate">
                {statusText(item, item.status === "asleep" ? null : model || null)}
              </span>
              <ContextChip context={item.agent?.context} />
            </p>
          )}
        </div>
      </div>
      {item && <BriefButton agentId={agentId} name={<ConvName item={item} models={models} />} />}
    </div>
  );

  const dock = item && !missing && (
    <>
      {item.ref.kind === "subagent" && item.task && (
        <NeedsTray items={trayItems(item.task, agentId)} agents={state.data?.agents ?? []} now={now} />
      )}
      {item.ref.kind === "dull" && <DullTray requests={item.agent?.pending ?? []} now={now} />}
      <Composer
        label={`Message ${speaker}`}
        placeholder={
          item.ref.kind === "subagent"
            ? "Message · relayed by its coordinator"
            : item.status === "asleep"
              ? "Message · wakes it up"
              : undefined
        }
        pending={send.isPending}
        draftKey={agentId}
        onSend={(text, attachments) => send.mutateAsync({ agentId, text, attachments })}
      />
    </>
  );

  return (
    <ChatScreen
      label={`Conversation with ${name || "agent"}`}
      header={header}
      dock={dock}
      count={items.length + (working ? 1 : 0)}
    >
      {missing ? (
        <NotFound />
      ) : thread.isPending ? (
        <ThreadSkeleton />
      ) : thread.isError ? (
        <EmptyState
          icon={CircleX}
          tone="red"
          title="Couldn't load the thread"
          className="my-auto"
          action={
            <Button onClick={() => void thread.refetch()}>
              <RotateCw aria-hidden />
              Retry
            </Button>
          }
        >
          {errorMessage(thread.error)}
        </EmptyState>
      ) : items.length === 0 ? (
        <EmptyState icon={MessageCircle} title="No messages yet" className="my-auto">
          {item?.ref.kind === "subagent"
            ? "Its coordinator relays what you write."
            : "Ask anything; an asleep agent wakes up and reads its brief first."}
        </EmptyState>
      ) : (
        item && (
          <div ref={rowsRef} className="mt-auto flex flex-col gap-4">
            {items.map((row) => (
              <ThreadRow
                key={row.key}
                item={row}
                role={item.ref.kind}
                subagentType={item.agent?.subagentType}
                speaker={speaker}
              />
            ))}
            {working && <WorkingRow activity={item.agent?.activity} />}
            {item.status === "asleep" && item.agent?.statusSince && (
              <AsleepRow since={item.agent.statusSince} now={now} />
            )}
          </div>
        )
      )}
    </ChatScreen>
  );
}

function NotFound() {
  return (
    <EmptyState
      icon={SearchX}
      title="No such agent"
      className="my-auto"
      action={
        <Button asChild>
          <Link to="/messages">Back to messages</Link>
        </Button>
      }
    >
      Its task may have been deleted.
    </EmptyState>
  );
}

function ThreadSkeleton() {
  return (
    <div className="mt-auto flex flex-col gap-5" aria-busy>
      <Skeleton className="h-10 w-1/2 self-end rounded-[20px]" />
      <div className="grid grid-cols-[28px_minmax(0,1fr)] gap-3">
        <Skeleton className="size-7 rounded-full" />
        <div className="flex flex-col gap-2">
          <Skeleton className="w-1/4" />
          <Skeleton className="w-4/5" />
          <Skeleton className="w-3/5" />
        </div>
      </div>
    </div>
  );
}
