import { cn } from "@/lib/utils";
import { statusInfo, type Status, type Tone } from "./status";

/** The mock's .dot: live statuses glow and breathe, queued / asleep / idle are hollow. */
export function StatusDot({
  status,
  tone,
  live,
  className,
  title,
}: {
  status?: Status;
  /** Without a status: a plain dot in this tone. */
  tone?: Tone;
  live?: boolean;
  className?: string;
  title?: string;
}) {
  const info = status ? statusInfo(status) : undefined;
  const isLive = live ?? info?.mark === "live";
  const hollow = info?.mark === "hollow";
  return (
    <span
      data-tone={tone ?? info?.tone ?? "neutral"}
      title={title}
      aria-hidden={title ? undefined : true}
      className={cn(
        "inline-block size-2 flex-none rounded-full bg-tone",
        isLive &&
          "animate-breathe shadow-[0_0_0_3px_color-mix(in_oklab,var(--tone)_22%,transparent),0_0_10px_1px_var(--tone)]",
        hollow && "bg-transparent shadow-[inset_0_0_0_1.5px_var(--ink-3)]",
        className,
      )}
    />
  );
}
