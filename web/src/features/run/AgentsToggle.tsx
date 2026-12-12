import { isScriptOnly } from "@shared/params";
import type { AgentInfo, Task } from "@shared/types";
import { Bot } from "lucide-react";
import { AttentionMark } from "@/components/AttentionMark";
import { Button } from "@/components/ui/button";

/**
 * Desktop task header: shows / hides the agents panel (ChatScreen's aside). Badge: an amber ! when one of the task's
 * agents needs the owner, else how many are working (none: no badge). Pressed look while the panel is open.
 */
export function AgentsToggle({
  task,
  agents,
  open,
  controls,
  onToggle,
}: {
  task: Task;
  /** This task's agents. */
  agents: AgentInfo[];
  open: boolean;
  /** The panel's id. */
  controls: string;
  onToggle: () => void;
}) {
  const mine = isScriptOnly(task) ? [] : agents;
  const asking = mine.filter((a) => a.status === "needs-you").length;
  const needsYou = asking > 0;
  const working = mine.filter((a) => a.status === "working").length;
  const state = needsYou
    ? `${asking} ${asking === 1 ? "needs" : "need"} you`
    : working > 0
      ? `${working} working`
      : null;
  const label = open ? "Hide agents" : state ? `Agents: ${state}. Show agents` : "Show agents";
  return (
    <Button
      size="icon-sm"
      aria-label={label}
      title={open ? "Hide agents" : "Show agents"}
      aria-expanded={open}
      aria-controls={controls}
      onClick={onToggle}
      className="size-7 bg-fill [--icon:16px] aria-expanded:bg-primary aria-expanded:text-on-primary"
    >
      <Bot aria-hidden />
      {needsYou ? (
        <AttentionMark className="absolute -top-1 -right-1 size-3.5" />
      ) : (
        working > 0 && (
          <b className="absolute -top-1 -right-1 h-3.5 min-w-3.5 rounded-full bg-accent px-[3px] text-center font-mono text-[9.5px] leading-3.5 font-bold text-on-accent">
            {working > 9 ? "9+" : working}
          </b>
        )
      )}
    </Button>
  );
}
