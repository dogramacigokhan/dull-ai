import { CircleX, RotateCw, SquarePen } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Outlet, useMatch } from "react-router";
import { EmptyState } from "@/components/EmptyState";
import { PageHeader } from "@/components/PageHeader";
import { StatusDot } from "@/components/StatusDot";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { errorMessage } from "@/lib/api";
import { useAppState } from "@/lib/state";
import { DESKTOP, useMediaQuery } from "@/lib/useMediaQuery";
import { useNow } from "@/lib/useNow";
import { cn } from "@/lib/utils";
import { ConversationList } from "./ConversationList";
import { buildInbox, DULL_ID } from "./model";
import { NewMessageSheet } from "./NewMessageSheet";

/**
 * /messages and /messages/:agentId (mock messages.html): the conversation list beside the open thread on
 * desktop (two panes, flush with the shell); on phones the list (a padded page), or the thread alone.
 */
export function MessagesPage() {
  const match = useMatch("/messages/:agentId");
  const currentId = match?.params.agentId;
  const desktop = useMediaQuery(DESKTOP);
  const state = useAppState((s) => ({
    inbox: buildInbox({
      conversations: s.conversations,
      agents: s.agents,
      tasks: s.tasks,
      projects: s.projects,
    }),
    projects: s.projects,
  }));
  const now = useNow();
  const inbox = state.data?.inbox;
  // A fresh sheet per opening: search cleared, Dull pre-selected.
  const [compose, setCompose] = useState({ open: false, n: 0 });
  const openCompose = () => setCompose((c) => ({ open: true, n: c.n + 1 }));
  const meta = inbox && (
    <>
      <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
        <StatusDot status="working" />
        <b className="num font-semibold text-ink">{inbox.awake}</b> awake
      </span>
      <span className="whitespace-nowrap">
        <b className="num font-semibold text-ink">{inbox.unread}</b> unread
      </span>
    </>
  );

  return (
    // ≥1024px: two panes at full height (the route's `flush` handle drops the shell's padding, mock .main-flush), each
    // scrolling on its own; the thread is a chat screen (phones: the whole screen). The list pane is compact there
    // (narrow, tight spacing, one-line header) so the thread gets the room.
    <div className="lg:grid lg:h-dvh lg:grid-cols-[320px_minmax(0,1fr)]">
      <section
        aria-labelledby="messages-title"
        className={cn(
          "flex min-w-0 flex-col gap-6 lg:gap-3 lg:overflow-y-auto lg:bg-bg-2 lg:px-3 lg:py-4",
          currentId && "max-lg:hidden",
        )}
      >
        {desktop ? (
          <PaneHeader meta={meta} onCompose={inbox && openCompose} />
        ) : (
          <PageHeader
            title={<span id="messages-title">Messages</span>}
            meta={meta}
            actions={
              inbox && (
                <Button variant="primary" onClick={openCompose}>
                  <SquarePen aria-hidden />
                  New message
                </Button>
              )
            }
          />
        )}
        {inbox ? (
          <ConversationList
            inbox={inbox}
            projects={state.data?.projects ?? []}
            // desktop /messages shows the Dull thread beside the list
            currentId={currentId ?? (desktop ? DULL_ID : undefined)}
            now={now}
          />
        ) : state.isError ? (
          <EmptyState
            icon={CircleX}
            tone="red"
            title="Couldn't load messages"
            action={
              <Button onClick={() => void state.refetch()}>
                <RotateCw aria-hidden />
                Retry
              </Button>
            }
          >
            {errorMessage(state.error)}
          </EmptyState>
        ) : (
          <ListSkeleton />
        )}
      </section>
      <div className={cn("min-w-0", !currentId && "max-lg:hidden")}>
        <Outlet />
      </div>
      {inbox && compose.n > 0 && (
        <NewMessageSheet
          key={compose.n}
          inbox={inbox}
          open={compose.open}
          onOpenChange={(open) => setCompose((c) => ({ ...c, open }))}
        />
      )}
    </div>
  );
}

/** ≥1024px: the list pane's one-line header (title, the awake / unread counts, New message). */
function PaneHeader({ meta, onCompose }: { meta: ReactNode; onCompose: (() => void) | undefined }) {
  return (
    <header className="flex min-h-9 items-center gap-2 pl-3">
      <div className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-3 gap-y-0.5">
        <h1 id="messages-title" className="text-lg font-semibold tracking-[-0.015em]">
          Messages
        </h1>
        {meta && <div className="flex items-center gap-2.5 text-xs text-ink-3">{meta}</div>}
      </div>
      {onCompose && (
        <Button
          variant="outline"
          size="icon-sm"
          aria-label="New message"
          title="New message"
          onClick={onCompose}
        >
          <SquarePen aria-hidden />
        </Button>
      )}
    </header>
  );
}

/** Matches the list rows (ConvLink): 68px on phones, 56px from 1024px. */
function ListSkeleton() {
  return (
    <div className="flex flex-col gap-2 lg:gap-0.5" aria-busy>
      {[0, 1, 2, 3].map((i) => (
        <div
          key={i}
          className="grid min-h-[68px] grid-cols-[44px_minmax(0,1fr)] items-center gap-3 px-3 lg:min-h-14 lg:grid-cols-[36px_minmax(0,1fr)] lg:gap-2.5"
        >
          <Skeleton className="size-11 rounded-full lg:size-9" />
          <div className="flex flex-col gap-2 lg:gap-1.5">
            <Skeleton className="w-2/5" />
            <Skeleton className="w-4/5" />
          </div>
        </div>
      ))}
    </div>
  );
}
