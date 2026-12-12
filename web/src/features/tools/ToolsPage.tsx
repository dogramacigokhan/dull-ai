import { Lock, Plus, RefreshCw, TriangleAlert, Wrench } from "lucide-react";
import { useState } from "react";
import { Card } from "@/components/Card";
import { EmptyState } from "@/components/EmptyState";
import { Page, PageHeader } from "@/components/PageHeader";
import { Section } from "@/components/Section";
import { StatusDot } from "@/components/StatusDot";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { errorMessage } from "@/lib/api";
import { machinesOf } from "@/lib/machines";
import { useAppState } from "@/lib/state";
import { useNow } from "@/lib/useNow";
import { useDetect } from "./api";
import { CapabilityPanel } from "./CapabilityForm";
import { CapabilityRow } from "./CapabilityRow";
import { GuardHero, ProtectedCard } from "./GuardPanel";
import { RecentBlocks } from "./RecentBlocks";

/** /tools (mock tools.html): the credentials guard at a glance, capabilities, recent blocks, protected paths. */
export function ToolsPage() {
  const state = useAppState((s) => ({
    capabilities: s.capabilities,
    guard: s.guard,
    globalGuardInstalled: s.globalGuardInstalled,
    guardBlocks: s.guardBlocks,
    projects: s.projects,
    tasks: s.tasks,
    machines: machinesOf(s),
  }));
  const now = useNow(60_000);
  const [adding, setAdding] = useState(false);
  const detect = useDetect();

  if (state.isPending || state.isError) {
    return (
      <Page>
        <PageHeader title="Tools" />
        {state.isPending ? (
          <>
            <Skeleton className="h-28 rounded-xl" />
            <Skeleton className="h-64 rounded-lg" />
          </>
        ) : (
          <Card>
            <EmptyState
              icon={TriangleAlert}
              tone="red"
              title="Couldn't load tools"
              action={<Button onClick={() => void state.refetch()}>Retry</Button>}
            >
              {errorMessage(state.error)}
            </EmptyState>
          </Card>
        )}
      </Page>
    );
  }

  const { capabilities, guard, globalGuardInstalled, guardBlocks, projects, tasks, machines } = state.data;
  const clis = capabilities.filter((c) => c.kind === "cli");
  const credCount = capabilities.filter((c) => c.usesCreds).length;
  const recheckAll = () => detect.mutate(clis.map((c) => c.id));

  return (
    <Page>
      <PageHeader
        title="Tools"
        meta={
          <>
            <span>
              <b className="num">{clis.filter((c) => c.enabled).length}</b> CLIs
            </span>
            <span className="inline-flex items-center gap-1.5">
              <StatusDot tone={guard.enabled ? "green" : "red"} />
              Guard {guard.enabled ? "on" : "off"}
            </span>
          </>
        }
        actions={
          <>
            <Button
              size="icon"
              className="bg-fill lg:hidden"
              aria-label="Re-check all"
              disabled={detect.isPending || !clis.length}
              onClick={recheckAll}
            >
              <RefreshCw aria-hidden className={detect.isPending ? "animate-spin" : undefined} />
            </Button>
            <Button
              className="max-lg:hidden"
              disabled={detect.isPending || !clis.length}
              onClick={recheckAll}
            >
              <RefreshCw aria-hidden className={detect.isPending ? "animate-spin" : undefined} />
              Re-check all
            </Button>
            <Button variant="primary" onClick={() => setAdding(true)}>
              <Plus aria-hidden />
              <span className="lg:hidden">Add</span>
              <span className="max-lg:hidden">Add capability</span>
            </Button>
          </>
        }
      />

      <GuardHero guard={guard} globalInstalled={globalGuardInstalled} capabilities={capabilities} />

      <div className="grid min-w-0 gap-8 min-[1240px]:grid-cols-[minmax(0,1fr)_380px] min-[1240px]:items-start min-[1240px]:gap-10">
        <div className="flex min-w-0 flex-col gap-8">
          <Section
            id="caps-h"
            title="Capabilities"
            count={capabilities.length}
            action={
              credCount > 0 && (
                <span className="inline-flex items-center gap-1.5 text-sm text-ink-3 [--icon:14px]">
                  <Lock aria-hidden />
                  <span className="num">{credCount}</span> use credentials
                </span>
              )
            }
          >
            <Card flush>
              {capabilities.length === 0 ? (
                <EmptyState
                  icon={Wrench}
                  title="No capabilities yet"
                  action={<Button onClick={() => setAdding(true)}>Add capability</Button>}
                >
                  CLIs and notes agents can use on this computer.
                </EmptyState>
              ) : (
                capabilities.map((c) => (
                  <CapabilityRow
                    key={c.id}
                    capability={c}
                    projects={projects}
                    machines={machines}
                    now={now}
                  />
                ))
              )}
            </Card>
          </Section>

          <RecentBlocks blocks={guardBlocks} tasks={tasks} projects={projects} now={now} />
        </div>

        <ProtectedCard guard={guard} />
      </div>

      <CapabilityPanel open={adding} onOpenChange={setAdding} />
    </Page>
  );
}
