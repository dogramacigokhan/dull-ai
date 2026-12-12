import type { Project } from "@shared/types";
import { cn } from "@/lib/utils";
import { BRAND_KIND } from "./labels";

/**
 * A project's name as text, followed by its small logo for a brand kind (Unity, React Native): two projects may share a
 * name ("App"), the logo tells them apart. Inline, so a truncating parent still ends in an ellipsis.
 */
export function ProjectName({
  project,
  className,
}: {
  project: Pick<Project, "name" | "kind">;
  className?: string;
}) {
  const brand = BRAND_KIND[project.kind];
  if (!brand) return project.name;
  const Logo = brand.logo;
  return (
    <>
      {project.name}
      <Logo
        role="img"
        aria-label={brand.label}
        className={cn("ml-[0.3em] inline-block size-[0.85em] align-[-0.1em]", className)}
      />
    </>
  );
}
