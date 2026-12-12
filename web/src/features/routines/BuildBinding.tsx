import type { Machine, Project, Routine, RoutineParam } from "@shared/types";
import { GitBranch, Package } from "lucide-react";
import { Link } from "react-router";
import { Card } from "@/components/Card";
import { ProjectName } from "@/components/ProjectName";
import { Section } from "@/components/Section";
import { Tag } from "@/components/Tag";
import { Button } from "@/components/ui/button";
import { machineById } from "@/lib/machines";

/**
 * Routine detail, read-only: where a build routine runs ("Build: MyGame on Mac · before: …") and the routine's
 * params with their options and defaults. Agents change both (save_routine); nothing when the routine has neither.
 */
export function BuildBinding({
  routine,
  projects,
  machines,
}: {
  routine: Routine;
  projects: readonly Project[];
  machines: readonly Machine[];
}) {
  const { build } = routine;
  const params = routine.params ?? [];
  if (!build && params.length === 0) return null;
  const project = build && projects.find((p) => p.id === build.projectId);
  return (
    <Section
      id="build-h"
      title={build ? "Build" : "Params"}
      count={params.length || undefined}
      action={
        build && (
          <Button size="sm" variant="ghost" asChild>
            <Link to="/builds">
              <Package aria-hidden />
              Builds
            </Link>
          </Button>
        )
      }
    >
      <Card className="flex flex-col gap-3">
        {build && (
          <p className="min-w-0 text-[14px] leading-normal text-ink-2 [&_b]:font-semibold [&_b]:text-ink">
            Build: <b>{project ? <ProjectName project={project} /> : "Unknown project"}</b> on{" "}
            <b>{machineById(build.machineId ?? "local", machines).name}</b>
            {build.before && (
              <>
                {" · before: "}
                <code className="font-mono text-[12.5px] break-all text-ink">{build.before.run}</code>
              </>
            )}
          </p>
        )}
        {params.length > 0 && (
          <ul className="flex flex-col gap-2.5">
            {params.map((p) => (
              <ParamLine key={p.key} param={p} />
            ))}
          </ul>
        )}
      </Card>
    </Section>
  );
}

function ParamLine({ param: p }: { param: RoutineParam }) {
  return (
    <li className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1.5 text-[13px]">
      <span className="font-[550] text-ink">{p.label}</span>
      <span className="font-mono text-[11.5px] text-ink-3">{p.key}</span>
      {p.kind === "choice" ? (
        (p.options ?? []).map((o) => (
          <Tag
            key={o.value}
            tone={o.value === p.default ? "accent" : undefined}
            title={o.hint}
            className="font-medium"
          >
            {o.label}
            {o.value === p.default && " · default"}
          </Tag>
        ))
      ) : p.kind === "branch" ? (
        <Tag icon={GitBranch} className="font-mono font-medium">
          {p.default}
        </Tag>
      ) : (
        <Tag className="font-medium">{p.default === "on" ? "On" : "Off"} by default</Tag>
      )}
    </li>
  );
}
