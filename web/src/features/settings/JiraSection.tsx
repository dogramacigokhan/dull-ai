import { Ticket } from "lucide-react";
import { Input } from "@/components/ui/input";
import { useUpdateSettings } from "./api";
import { Group, SettingRow } from "./SettingRow";

/** Settings › Jira: the site that ticket keys in PR titles link to (while "" the banners lead here). */
export function JiraSection({ jiraUrl }: { jiraUrl: string }) {
  const update = useUpdateSettings();
  return (
    <Group id="g-jira" title="Jira">
      <SettingRow
        icon={Ticket}
        tone="accent"
        title="Jira site"
        sub="Ticket keys in PR titles open here"
        stack
        end={
          <Input
            aria-label="Jira site"
            key={jiraUrl}
            defaultValue={jiraUrl}
            placeholder="https://acme.atlassian.net"
            inputMode="url"
            autoCapitalize="none"
            spellCheck={false}
            className="min-h-9 rounded-full py-0 font-mono text-[13px] min-[700px]:w-64"
            onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
            onBlur={(e) => {
              const url = e.currentTarget.value.trim().replace(/\/+$/, "");
              if (url !== jiraUrl) update.mutate({ jiraUrl: url });
            }}
          />
        }
      />
    </Group>
  );
}
