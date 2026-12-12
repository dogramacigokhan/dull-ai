import { Plug } from "lucide-react";
import { integrationIconUrl, integrationName } from "@/lib/integrations";
import { useIntegrations } from "@/lib/state";
import { cn } from "@/lib/utils";

const SIZES = {
  sm: "size-[22px] [--icon:12px] after:-inset-[2px]",
  md: "size-7 [--icon:15px] after:-inset-[3px]",
  /** A settings row's icon (IconChip sm). */
  lg: "size-[30px] [--icon:16px] after:-inset-[3px]",
} as const;

/**
 * An integration's icon (its adapter folder's icon through the API, else a generic plug on a tinted tile), sized like
 * AgentAvatar with the same gap ring around it; `live` adds a working agent's breathing accent ring. `alt` defaults to
 * the integration's name.
 */
export function IntegrationIcon({
  integrationId,
  size = "md",
  live = false,
  alt,
  title,
  className,
}: {
  /** IntegrationInfo.id (FleetJob.integration); undefined for a job saved before integrations. */
  integrationId: string | undefined;
  size?: keyof typeof SIZES;
  live?: boolean;
  alt?: string;
  title?: string;
  className?: string;
}) {
  const list = useIntegrations();
  const info = integrationId ? list.find((i) => i.id === integrationId) : undefined;
  const label = alt ?? integrationName(integrationId, list);
  return (
    <span
      title={title}
      className={cn(
        "relative inline-block flex-none rounded-[23%] shadow-[0_0_0_2px_var(--surface)]",
        live &&
          "after:absolute after:animate-breathe-ring after:rounded-[inherit] after:shadow-[0_0_0_1.5px_var(--accent),0_0_10px_var(--accent-glow)] after:content-['']",
        SIZES[size],
        className,
      )}
    >
      {info?.hasIcon ? (
        <img
          src={integrationIconUrl(info.id)}
          alt={label}
          draggable={false}
          className="block size-full rounded-[inherit] object-cover"
        />
      ) : (
        <span
          {...(label ? { role: "img", "aria-label": label } : { "aria-hidden": true })}
          className="grid size-full place-items-center rounded-[inherit] bg-[color-mix(in_oklab,var(--ink-3)_15%,transparent)] text-ink-2"
        >
          <Plug aria-hidden />
        </span>
      )}
    </span>
  );
}
