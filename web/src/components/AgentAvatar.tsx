import type { AgentInfo } from "@shared/types";
import { Bot, CodeXml, Hammer, Radar, ScanEye, Sparkles, Telescope, type LucideIcon } from "lucide-react";
import type { CSSProperties } from "react";
import { cn } from "@/lib/utils";

/** Sub-agent type → icon (mock: coder = code, Explore/researcher = telescope, builder/mechanic = hammer). */
const SUB_ICON: Record<string, LucideIcon> = {
  coder: CodeXml,
  researcher: Telescope,
  explore: Telescope,
  mechanic: Hammer,
  builder: Hammer,
  reviewer: ScanEye,
};

const ROLE_ICON: Record<AgentInfo["role"], LucideIcon | null> = {
  coordinator: Sparkles,
  dull: Radar,
  subagent: null,
};

const SIZES = {
  sm: "size-[22px] [--icon:12px] after:-inset-[2px]",
  md: "size-7 [--icon:15px] after:-inset-[3px]",
  lg: "size-11 [--icon:22px] after:-inset-[3px]",
} as const;

/**
 * The mock's .avatar: an agent as a round icon. Coordinator = accent gradient, the Dull agent =
 * primary, sub-agents neutral; working agents get a breathing accent ring. `ring` = the colour of the
 * gap around it (the surface it sits on).
 */
export function AgentAvatar({
  agent,
  size = "md",
  ring = "var(--surface)",
  className,
}: {
  agent: Pick<AgentInfo, "role" | "subagentType" | "name" | "status">;
  size?: keyof typeof SIZES;
  ring?: string;
  className?: string;
}) {
  const Icon = ROLE_ICON[agent.role] ?? SUB_ICON[(agent.subagentType ?? agent.name).toLowerCase()] ?? Bot;
  return (
    <span
      title={agent.name}
      style={{ "--avatar-ring": ring } as CSSProperties}
      className={cn(
        "relative inline-grid flex-none place-items-center rounded-full bg-[color-mix(in_oklab,var(--ink)_9%,var(--surface))] text-ink-2 shadow-[0_0_0_2px_var(--avatar-ring)]",
        agent.role === "coordinator" && "bg-(image:--coord-gradient) text-on-accent",
        agent.role === "dull" && "bg-primary text-on-primary",
        agent.status === "working" &&
          "after:absolute after:animate-breathe-ring after:rounded-full after:shadow-[0_0_0_1.5px_var(--accent),0_0_10px_var(--accent-glow)] after:content-['']",
        SIZES[size],
        className,
      )}
    >
      <Icon aria-hidden />
    </span>
  );
}
