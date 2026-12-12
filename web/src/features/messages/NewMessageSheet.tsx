import { Check, Search } from "lucide-react";
import { RadioGroup } from "radix-ui";
import { useState } from "react";
import { useNavigate } from "react-router";
import { Composer } from "@/components/Composer";
import { ResponsivePanel } from "@/components/ResponsivePanel";
import { TaskTitle } from "@/components/TaskTitle";
import { Input } from "@/components/ui/input";
import { modelLabel } from "@/lib/models";
import { useAppState } from "@/lib/state";
import { cn } from "@/lib/utils";
import { useSendMessage } from "./api";
import { ConvIcon, ConvName, ConvText } from "./ConvRow";
import { GroupTitle, SubAgentsGroup, SubHead } from "./ConversationList";
import {
  convName,
  filterInbox,
  matchesQuery,
  pickerLine,
  DULL_ID,
  threadPath,
  type ConvItem,
  type Inbox,
} from "./model";

/**
 * New message (mock messages.html#compose): a searchable To picker (Dull pre-selected) and the composer; sending
 * opens that agent's thread. Mount it with a fresh key per opening (state resets).
 */
export function NewMessageSheet({
  inbox,
  open,
  onOpenChange,
}: {
  inbox: Inbox;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [query, setQuery] = useState("");
  const [to, setTo] = useState(DULL_ID);
  const models = useAppState((s) => s.models).data ?? [];
  const send = useSendMessage();
  const navigate = useNavigate();

  const shown = filterInbox(inbox, (item) => matchesQuery(item, query));
  const all = [inbox.dull, ...inbox.coordinators, ...inbox.subAgents.flatMap((g) => g.items)];
  const target = all.find((i) => i.conv.agentId === to) ?? inbox.dull;
  const targetName = target.ref.kind === "coordinator" ? "the coordinator" : convName(target, models);
  const subCount = shown.subAgents.reduce((n, g) => n + g.items.length, 0);
  const nothing = !shown.dull && shown.coordinators.length === 0 && subCount === 0;

  const row = (item: ConvItem) => {
    const model = item.agent ? modelLabel(item.agent, models) : "";
    return (
      <RadioGroup.Item
        key={item.conv.agentId}
        value={item.conv.agentId}
        className={cn(
          "grid min-h-[52px] w-full grid-cols-[auto_minmax(0,1fr)_16px] items-center gap-3 rounded-lg px-3 py-2 text-left transition-colors duration-(--dur-1) [--conv-ring:var(--pop)] hover:bg-fill",
          "data-[state=checked]:bg-[color-mix(in_oklab,var(--accent)_12%,var(--pop))] data-[state=checked]:[--conv-ring:color-mix(in_oklab,var(--accent)_12%,var(--pop))]",
        )}
      >
        <ConvIcon item={item} size="sm" />
        <ConvText name={<ConvName item={item} models={models} />} line={pickerLine(item, model)} small />
        <RadioGroup.Indicator className="text-accent-ink [--icon:16px]">
          <Check aria-hidden />
        </RadioGroup.Indicator>
      </RadioGroup.Item>
    );
  };

  return (
    <ResponsivePanel
      open={open}
      onOpenChange={onOpenChange}
      title="New message"
      sub="Sending opens the agent's thread"
      tall
      footer={
        <Composer
          className="min-w-0 flex-1"
          label={`Message ${targetName}`}
          placeholder={target.status === "asleep" ? "Message · wakes it up" : undefined}
          pending={send.isPending}
          // one draft for the sheet (whoever it goes to): closing it by mistake loses nothing
          draftKey="new-message"
          onSend={async (text, attachments) => {
            await send.mutateAsync({ agentId: target.conv.agentId, text, attachments });
            onOpenChange(false);
            void navigate(threadPath(target.conv.agentId));
          }}
        />
      }
    >
      <div className="flex flex-col gap-4">
        <label className="relative flex items-center">
          <Search aria-hidden className="pointer-events-none absolute left-3.5 text-ink-3" />
          <span className="sr-only">Search agents</span>
          <Input
            type="search"
            placeholder="Search agents"
            autoComplete="off"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className="rounded-full pl-[42px]"
          />
        </label>

        <RadioGroup.Root aria-label="To" value={to} onValueChange={setTo} className="flex flex-col gap-4">
          {shown.dull && <div className="flex flex-col">{row(shown.dull)}</div>}
          {shown.coordinators.length > 0 && (
            <div className="flex flex-col gap-0.5">
              <GroupTitle label="Coordinators" count={shown.coordinators.length} />
              {shown.coordinators.map(row)}
            </div>
          )}
          {subCount > 0 && (
            <SubAgentsGroup count={subCount} forceOpen={!!query.trim() || to.startsWith("sub:")}>
              {shown.subAgents.map((group) => (
                <div key={group.taskId} className="flex flex-col gap-0.5">
                  <SubHead>{group.task ? <TaskTitle task={group.task} /> : group.title}</SubHead>
                  {group.items.map(row)}
                </div>
              ))}
            </SubAgentsGroup>
          )}
          {nothing && (
            <p className="flex flex-col items-center gap-1 py-6 text-center text-sm text-ink-3">
              <b className="text-[15px] font-semibold text-ink">No agent matches</b>
              Try a task, project or model name
            </p>
          )}
        </RadioGroup.Root>
      </div>
    </ResponsivePanel>
  );
}
