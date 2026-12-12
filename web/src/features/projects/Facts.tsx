import type { Capability, ProjectInspection, Routine } from "@shared/types";
import { FileText, Terminal, Workflow } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Link } from "react-router";
import { StatusDot } from "@/components/StatusDot";
import { Tag } from "@/components/Tag";
import type { Tone } from "@/components/status";
import { commandName } from "@/lib/capabilities";

const MAX_TAGS = 5;

const mcpTone = (status: string): Tone =>
  status === "connected" ? "green" : status === "failed" ? "red" : status === "pending" ? "amber" : "neutral";

/**
 * The mock's .facts: what an agent sees in the project (from Inspect) plus the app's own facts (tools scoped
 * to it, its default routine or else the one its tasks use most). Rows without data show "—".
 */
export function ProjectFacts({
  inspection,
  tools,
  routine,
  routineIsDefault,
}: {
  inspection: ProjectInspection | null;
  tools?: readonly Capability[];
  routine?: Routine | null;
  routineIsDefault?: boolean;
}) {
  return (
    <dl className="grid grid-cols-[88px_minmax(0,1fr)] items-start gap-x-3 gap-y-2 text-sm">
      {inspection && (
        <>
          <Fact label="Guidelines">{inspection.hasClaudeMd && <Tag icon={FileText}>CLAUDE.md</Tag>}</Fact>
          <Fact label="Skills">
            <Tags
              items={inspection.skills.map((s) => (
                <Tag key={s}>{s}</Tag>
              ))}
            />
          </Fact>
          <Fact label="Sub-agents">
            <Tags
              items={inspection.agents.map((a) => (
                <Tag key={a}>{a}</Tag>
              ))}
            />
          </Fact>
          <Fact label="MCP">
            <Tags
              items={inspection.mcpServers.map((m) => (
                <Tag key={m.name} title={m.status}>
                  <StatusDot tone={mcpTone(m.status)} className="size-1.5" />
                  {m.name}
                </Tag>
              ))}
            />
          </Fact>
        </>
      )}
      {tools && (
        <Fact label="Tools">
          <Tags
            items={tools.map((c) => (
              <Tag key={c.id} icon={c.kind === "cli" ? Terminal : undefined} title={c.name}>
                {commandName(c)}
              </Tag>
            ))}
          />
        </Fact>
      )}
      {routine !== undefined && (
        <Fact label="Routine">
          {routine && (
            <>
              <Link to={`/routines/${encodeURIComponent(routine.id)}`} className="max-w-full">
                <Tag
                  icon={Workflow}
                  title={routineIsDefault ? "Default for new tasks" : "Most used by this project's tasks"}
                >
                  {routine.name}
                </Tag>
              </Link>
              <span className="text-xs">{routineIsDefault ? "default" : "most used"}</span>
            </>
          )}
        </Fact>
      )}
    </dl>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  const empty = !children || (Array.isArray(children) && children.length === 0);
  return (
    <>
      <dt className="leading-6 text-ink-3">{label}</dt>
      <dd className="flex min-h-6 min-w-0 flex-wrap items-center gap-1.5 text-ink-3">
        {empty ? "—" : children}
      </dd>
    </>
  );
}

/** A tag list with the long tail behind "+N more". */
function Tags({ items }: { items: ReactNode[] }) {
  const [all, setAll] = useState(false);
  if (items.length === 0) return <>—</>;
  const shown = all ? items : items.slice(0, MAX_TAGS);
  return (
    <>
      {shown}
      {items.length > shown.length && (
        <button
          type="button"
          onClick={() => setAll(true)}
          className="hit-44 inline-flex h-5 items-center rounded-full px-2 text-[11px] font-semibold text-ink-2 shadow-[inset_0_0_0_1px_var(--hairline)] hover:bg-fill"
        >
          +{items.length - shown.length} more
        </button>
      )}
    </>
  );
}
