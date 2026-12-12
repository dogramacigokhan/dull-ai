import { ChevronRight, ExternalLink, Ticket } from "lucide-react";
import { Link } from "react-router";
import { IconChip } from "@/components/IconChip";
import { useAppState } from "@/lib/state";
import { jiraKeys } from "./model";

const BANNER =
  "group flex min-h-10 min-w-0 items-center gap-2.5 rounded-md bg-[color-mix(in_oklab,var(--tone)_8%,transparent)] py-1.5 pr-3 pl-1.5 ring-1 ring-[color-mix(in_oklab,var(--tone)_20%,transparent)] transition-colors duration-(--dur-1) ring-inset hover:bg-[color-mix(in_oklab,var(--tone)_14%,transparent)] pointer-coarse:min-h-12";

/**
 * The Jira tickets named in a PR title, one banner each, opening the ticket in a new tab. Without Settings.jiraUrl
 * each banner leads to Settings › Jira instead.
 */
export function JiraTickets({ title, onNavigate }: { title: string; onNavigate: () => void }) {
  const site = useAppState((s) => s.settings.jiraUrl).data ?? "";
  const keys = jiraKeys(title);
  if (keys.length === 0) return null;
  return (
    <ul aria-label="Jira tickets" className="flex flex-col gap-1.5 pointer-coarse:gap-2">
      {keys.map((key) => {
        const body = (action: string, Icon: typeof ExternalLink) => (
          <>
            <IconChip icon={Ticket} tone="accent" size="sm" />
            <span className="min-w-0 flex-1 truncate font-mono font-semibold text-tone-ink">{key}</span>
            <span className="flex flex-none items-center gap-1.5 text-xs text-ink-3 group-hover:text-tone-ink">
              {action}
              <Icon aria-hidden className="size-3.5" />
            </span>
          </>
        );
        return (
          <li key={key}>
            {site ? (
              <a
                href={`${site}/browse/${key}`}
                target="_blank"
                rel="noreferrer"
                data-tone="accent"
                className={BANNER}
              >
                {body("Open in Jira", ExternalLink)}
              </a>
            ) : (
              <Link to="/settings#g-jira" onClick={onNavigate} data-tone="accent" className={BANNER}>
                {body("Set Jira site", ChevronRight)}
              </Link>
            )}
          </li>
        );
      })}
    </ul>
  );
}
