import type { Project } from "@shared/types";
import { ChevronDown, RotateCw, Search } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Chip, ChipRow } from "@/components/Chip";
import { PROJECT_ICON } from "@/components/labels";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Input } from "@/components/ui/input";
import { TaskTitle } from "@/components/TaskTitle";
import { useDebounced } from "@/lib/useDebounced";
import { cn } from "@/lib/utils";
import { useMessageSearch } from "./api";
import { ConvLink, HitLink } from "./ConvRow";
import { filterInbox, matchesQuery, rowLine, searchWords, type ConvItem, type InboxView } from "./model";

/** The mock's .inbox-group-head: a quiet label with a count. */
function GroupHead({ label, count, children }: { label: string; count: number; children?: ReactNode }) {
  return (
    <>
      {label}
      <span className="inline-grid h-5 min-w-5 place-items-center rounded-full bg-[color-mix(in_oklab,var(--ink-3)_16%,transparent)] px-1.5 font-mono text-2xs font-semibold text-ink-2">
        {count}
      </span>
      {children}
    </>
  );
}

// a bit shorter from 1024px (the list pane and the To picker there)
const headClass =
  "flex min-h-8 w-full items-center gap-2 rounded-sm px-3 text-left text-[13px] font-semibold text-ink-3 lg:min-h-7";

/** A group's heading ("Coordinators 7"). */
export const GroupTitle = ({ label, count }: { label: string; count: number }) => (
  <h2 className={headClass}>
    <GroupHead label={label} count={count} />
  </h2>
);

/** The mock's .inbox-sub: the task a group of sub-agents belongs to. */
export const SubHead = ({ children }: { children: ReactNode }) => (
  <p className="truncate px-3 pt-2 pb-0.5 text-xs font-[550] text-ink-3 lg:pt-1.5">{children}</p>
);

/** Sub-agents are collapsed by default (open while one of them is the open thread). */
export function SubAgentsGroup({
  count,
  forceOpen,
  children,
}: {
  count: number;
  forceOpen: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const isOpen = open || forceOpen;
  return (
    <Collapsible open={isOpen} onOpenChange={setOpen} className="flex flex-col gap-0.5">
      <CollapsibleTrigger className={cn(headClass, "transition-colors hover:bg-fill")}>
        <GroupHead label="Sub-agents" count={count}>
          <ChevronDown
            aria-hidden
            className={cn(
              "ml-auto transition-transform duration-(--dur-2) [--icon:16px]",
              isOpen && "rotate-180",
            )}
          />
        </GroupHead>
      </CollapsibleTrigger>
      <CollapsibleContent className="flex flex-col gap-0.5">{children}</CollapsibleContent>
    </Collapsible>
  );
}

/**
 * The Messages list (mock .inbox-list groups): a search field, the Dull agent pinned, project chips (All or one project),
 * Coordinators, Sub-agents grouped by task. `currentId` = the open thread (highlighted). While searching: the rows whose
 * names match (instantly, here), then "In messages": rows of every thread whose text matches (the server's index).
 */
export function ConversationList({
  inbox: all,
  projects,
  currentId,
  now,
}: {
  inbox: InboxView;
  projects: readonly Project[];
  currentId: string | undefined;
  now: Date;
}) {
  const [picked, setPicked] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const projectId = projects.some((p) => p.id === picked) ? picked : null;
  const words = searchWords(query);
  const searching = words.length > 0;
  const inProject = (item: ConvItem) => !projectId || item.task?.projectId === projectId;
  const inbox = filterInbox(all, (item) => inProject(item) && matchesQuery(item, query));
  const dull = all.dull && matchesQuery(all.dull, query) ? all.dull : null;
  const row = (item: ConvItem, extra: { pinned?: boolean; small?: boolean } = {}) => (
    <ConvLink
      key={item.conv.agentId}
      item={item}
      line={rowLine(item)}
      current={item.conv.agentId === currentId}
      now={now}
      {...extra}
    />
  );
  const subCount = inbox.subAgents.reduce((n, g) => n + g.items.length, 0);

  const search = useMessageSearch(useDebounced(searching ? words.join(" ") : "", 120));
  const known = new Map(
    [all.dull, ...all.coordinators, ...all.subAgents.flatMap((g) => g.items)].flatMap((i) =>
      i ? [[i.conv.agentId, i] as const] : [],
    ),
  );
  const hits = searching
    ? (search.data?.hits ?? []).flatMap((hit) => {
        const item = known.get(hit.agentId);
        return item && inProject(item) ? [{ hit, item }] : [];
      })
    : [];
  const capped = !!search.data && search.data.total > search.data.hits.length;
  const nameHits = (dull ? 1 : 0) + inbox.coordinators.length + subCount;

  return (
    // ≥1024px: compact (the list pane is narrow; the open thread gets the room)
    <div className="flex flex-col gap-6 lg:gap-3">
      <div className="flex flex-col gap-4 lg:gap-2.5">
        <label className="relative flex items-center">
          <Search
            aria-hidden
            className="pointer-events-none absolute left-3.5 text-ink-3 lg:left-3 lg:size-4"
          />
          <span className="sr-only">Search titles and messages</span>
          <Input
            type="search"
            enterKeyHint="search"
            placeholder="Search titles and messages"
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="off"
            spellCheck={false}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            // phones: Search closes the keyboard so the results show
            onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
            className="rounded-full pl-[42px] lg:min-h-9 lg:py-2 lg:pl-9 lg:text-[13px]"
          />
        </label>
        {dull && <div className="flex flex-col">{row(dull, { pinned: !searching })}</div>}
        {projects.length > 0 && (
          <ChipRow label="Filter by project" className="lg:gap-1.5 lg:px-3">
            <Chip pressed={projectId === null} onClick={() => setPicked(null)} dense>
              All
            </Chip>
            {projects.map((p) => (
              <Chip
                key={p.id}
                pressed={projectId === p.id}
                onClick={() => setPicked(projectId === p.id ? null : p.id)}
                icon={PROJECT_ICON[p.kind]}
                dense
              >
                {p.name}
              </Chip>
            ))}
          </ChipRow>
        )}
      </div>

      {!searching && projectId && inbox.coordinators.length === 0 && inbox.subAgents.length === 0 && (
        <p className="px-3 text-[13px] text-ink-3">No conversations in this project.</p>
      )}

      {inbox.coordinators.length > 0 && (
        <section aria-label="Coordinators" className="flex flex-col gap-0.5">
          <GroupTitle label="Coordinators" count={inbox.coordinators.length} />
          {inbox.coordinators.map((item) => row(item))}
        </section>
      )}

      {subCount > 0 && (
        <SubAgentsGroup count={subCount} forceOpen={searching || !!currentId?.startsWith("sub:")}>
          {inbox.subAgents.map((group) => (
            <div key={group.taskId} className="flex flex-col gap-0.5">
              <SubHead>{group.task ? <TaskTitle task={group.task} /> : group.title}</SubHead>
              {group.items.map((item) => row(item, { small: true }))}
            </div>
          ))}
        </SubAgentsGroup>
      )}

      {searching && (
        <section aria-label="In messages" aria-busy={search.isFetching} className="flex flex-col gap-0.5">
          {hits.length > 0 && <GroupTitle label="In messages" count={hits.length} />}
          {hits.map(({ hit, item }) => (
            <HitLink key={`${hit.agentId}:${hit.seq}`} item={item} hit={hit} words={words} now={now} />
          ))}
          {query.trim().length < 2 ? (
            !nameHits && <SearchNote>Type one more letter to search the messages.</SearchNote>
          ) : search.isError ? (
            <div className="flex items-center gap-3 pr-3">
              <SearchNote>Couldn&apos;t search the messages.</SearchNote>
              <Button size="sm" onClick={() => void search.refetch()}>
                <RotateCw aria-hidden />
                Retry
              </Button>
            </div>
          ) : search.isPending ? (
            <SearchNote>Searching messages…</SearchNote>
          ) : hits.length === 0 ? (
            !search.isPlaceholderData && (
              <SearchNote>
                {nameHits ? "No messages match." : `Nothing matches “${query.trim()}”.`}
              </SearchNote>
            )
          ) : (
            capped && (
              <SearchNote>
                The newest {search.data?.hits.length} of {search.data?.total}. Add a word to narrow it down.
              </SearchNote>
            )
          )}
        </section>
      )}
    </div>
  );
}

const SearchNote = ({ children }: { children: ReactNode }) => (
  <p className="px-3 pt-1 text-[13px] text-ink-3">{children}</p>
);
