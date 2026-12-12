import type { RoutineCategory } from "@shared/types";
import { GitPullRequest, Plus, Search, SearchX, TriangleAlert, Workflow } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Card } from "@/components/Card";
import { Chip, ChipRow } from "@/components/Chip";
import { EmptyState } from "@/components/EmptyState";
import { Page, PageHeader } from "@/components/PageHeader";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { errorMessage } from "@/lib/api";
import { useAppState } from "@/lib/state";
import { useNow } from "@/lib/useNow";
import { AgentChanges } from "./AgentChanges";
import { FavoritesRow } from "./FavoritesRow";
import { CATEGORIES, CATEGORY_LABEL, routineNumbers } from "./model";
import { RoutineCard } from "./RoutineCard";
import { RoutineFormPanel } from "./RoutineForm";

type Filter = "all" | RoutineCategory | "suggestions";

/**
 * /routines: the library (mock routines.html): recent changes by agents (nested.html §6), search, the favorites row,
 * group / suggestion filters, compact routine cards.
 */
export function RoutinesPage() {
  const state = useAppState((s) => ({ routines: s.routines.filter((r) => !r.archived), tasks: s.tasks }));
  const now = useNow(60_000);
  const [filter, setFilter] = useState<Filter>("all");
  const [query, setQuery] = useState("");
  const [creating, setCreating] = useState(false);

  const header = (meta?: ReactNode) => (
    <PageHeader
      title="Routines"
      meta={meta}
      actions={
        <Button variant="primary" onClick={() => setCreating(true)}>
          <Plus aria-hidden />
          New routine
        </Button>
      }
    />
  );

  if (state.isPending) {
    return (
      <Page>
        {header()}
        <div className="grid grid-cols-1 gap-3 min-[700px]:grid-cols-2 min-[700px]:gap-4 min-[1280px]:grid-cols-3">
          {[0, 1, 2, 3, 4, 5].map((i) => (
            <Skeleton key={i} className="h-[62px] rounded-lg" />
          ))}
        </div>
      </Page>
    );
  }
  if (state.isError) {
    return (
      <Page>
        {header()}
        <Card>
          <EmptyState
            icon={TriangleAlert}
            tone="red"
            title="Couldn't load routines"
            action={<Button onClick={() => void state.refetch()}>Retry</Button>}
          >
            {errorMessage(state.error)}
          </EmptyState>
        </Card>
      </Page>
    );
  }

  const { routines, tasks } = state.data;
  const rows = routines.map((routine) => ({ routine, numbers: routineNumbers(routine, tasks) }));
  const suggestions = rows.reduce((n, r) => n + r.numbers.suggestions, 0);
  const q = query.trim().toLowerCase();
  const shown = rows
    .filter(({ routine, numbers }) =>
      filter === "all"
        ? true
        : filter === "suggestions"
          ? numbers.suggestions > 0
          : routine.category === filter,
    )
    .filter(
      ({ routine }) =>
        !q ||
        [routine.name, routine.whenToUse, ...(routine.tags ?? []), ...routine.steps.map((s) => s.title)].some(
          (t) => t.toLowerCase().includes(q),
        ),
    )
    .toSorted((a, b) => CATEGORIES.indexOf(a.routine.category) - CATEGORIES.indexOf(b.routine.category));

  return (
    <Page>
      {header(
        <>
          <span>
            <b className="num">{routines.length}</b> routines
          </span>
          {suggestions > 0 && (
            <button type="button" onClick={() => setFilter("suggestions")} className="hover:text-ink">
              <b className="num">{suggestions}</b> {suggestions === 1 ? "suggestion" : "suggestions"}
            </button>
          )}
        </>,
      )}

      {routines.length === 0 ? (
        <Card>
          <EmptyState
            icon={Workflow}
            title="No routines yet"
            action={
              <Button variant="primary" onClick={() => setCreating(true)}>
                <Plus aria-hidden />
                New routine
              </Button>
            }
          >
            A routine is a reusable list of steps an agent follows.
          </EmptyState>
        </Card>
      ) : (
        <div className="flex flex-col gap-4">
          <AgentChanges routines={routines} tasks={tasks} now={now} />
          <div className="flex min-w-0 flex-col gap-3 lg:flex-row lg:flex-wrap lg:items-center lg:gap-x-4">
            <label className="relative flex items-center lg:flex-[0_0_280px]">
              <Search aria-hidden className="pointer-events-none absolute left-3.5 text-ink-3" />
              <span className="sr-only">Search routines</span>
              <Input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search routines"
                className="rounded-full pl-[42px]"
              />
            </label>
            {/* right above the group filters: on desktop the line above search + filters */}
            <FavoritesRow routines={routines} className="-my-1.5 lg:order-first lg:basis-full" />
            <ChipRow label="Filter routines" className="lg:min-w-0 lg:flex-auto">
              <Chip pressed={filter === "all"} onClick={() => setFilter("all")} count={rows.length}>
                All
              </Chip>
              {CATEGORIES.map((c) => (
                <Chip
                  key={c}
                  pressed={filter === c}
                  onClick={() => setFilter(c)}
                  count={rows.filter((r) => r.routine.category === c).length}
                >
                  {CATEGORY_LABEL[c]}
                </Chip>
              ))}
              {suggestions > 0 && (
                <Chip
                  pressed={filter === "suggestions"}
                  onClick={() => setFilter("suggestions")}
                  icon={GitPullRequest}
                  count={suggestions}
                >
                  Suggestions
                </Chip>
              )}
            </ChipRow>
          </div>

          {shown.length === 0 ? (
            <Card>
              <EmptyState
                icon={SearchX}
                title="Nothing matches"
                action={
                  <Button
                    onClick={() => {
                      setQuery("");
                      setFilter("all");
                    }}
                  >
                    Show all
                  </Button>
                }
              />
            </Card>
          ) : (
            <div
              aria-label="Routine library"
              className="grid grid-cols-1 gap-3 min-[700px]:grid-cols-2 min-[700px]:gap-4 min-[1280px]:grid-cols-3"
            >
              {shown.map(({ routine, numbers }) => (
                <RoutineCard key={routine.id} routine={routine} numbers={numbers} now={now} />
              ))}
            </div>
          )}
        </div>
      )}

      <RoutineFormPanel open={creating} onOpenChange={setCreating} />
    </Page>
  );
}
