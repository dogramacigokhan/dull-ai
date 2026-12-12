import type { PullRequestInfo } from "@shared/types";
import { GitPullRequest, PanelLeftClose, PanelLeftOpen, Plus, Radar } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Link, NavLink, useLocation } from "react-router";
import { StatusDot } from "@/components/StatusDot";
import type { Status, Tone } from "@/components/status";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { PrList, PrRefresh, usePullRequests } from "@/features/prs";
import { useLiveStatus, type LiveStatus } from "@/lib/sse";
import { useLocalName } from "@/lib/state";
import { cn } from "@/lib/utils";
import { NAV, type NavItem } from "@/lib/nav";
import { useNavCounts } from "@/lib/useNavCounts";
import { SidebarFoot } from "./SidebarFoot";

export function BrandMark({ className }: { className?: string }) {
  return (
    <span
      className={cn(
        "grid size-[30px] flex-none place-items-center rounded-[10px] bg-(image:--brand-gradient) text-on-accent shadow-(--brand-shadow) [--icon:17px]",
        className,
      )}
    >
      <Radar aria-hidden />
    </span>
  );
}

const LIVE = {
  open: { status: "running", title: "Server online" },
  connecting: { status: "queued", title: "Connecting…" },
  down: { status: "failed", title: "Server offline" },
} as const satisfies Record<LiveStatus, { status: Status; title: string }>;

/**
 * Desktop sidebar (≥1024px), mock .sidebar. Collapsed (the toggle in the brand row; AppShell remembers it per device):
 * one centred column of icons with their numbers on the corners, the PRs behind one icon and compact usage rows.
 * One tree for both, so the toggle button stays mounted and keeps its focus.
 */
export function Sidebar({
  collapsed,
  onCollapsedChange,
}: {
  collapsed: boolean;
  onCollapsedChange: (collapsed: boolean) => void;
}) {
  const counts = useNavCounts();
  const live = LIVE[useLiveStatus()];
  const localName = useLocalName();
  const prs = usePullRequests();
  return (
    <aside
      aria-label="Main"
      className={cn(
        "sticky top-0 hidden h-dvh flex-col gap-4 overflow-y-auto pt-[calc(var(--safe-t)+20px)] pb-[calc(var(--safe-b)+16px)] lg:flex",
        collapsed ? "items-center px-2" : "pr-3.5 pl-4",
      )}
    >
      <div className={collapsed ? "flex flex-col items-center gap-1" : "flex items-center gap-2.5"}>
        {collapsed ? (
          <Link to="/" title="Dull" className="relative rounded-[10px] py-1.5">
            <BrandMark />
            <span className="sr-only">Dull</span>
            <span className="absolute top-0.5 -right-1 grid rounded-full bg-bg p-0.5">
              <StatusDot status={live.status} title={live.title} />
            </span>
          </Link>
        ) : (
          <Link
            to="/"
            className="flex items-center gap-2.5 px-2 py-1.5 text-base font-[650] tracking-[-0.015em]"
          >
            <BrandMark />
            Dull
          </Link>
        )}
        {!collapsed && <StatusDot className="ml-auto" status={live.status} title={live.title} />}
        <SidebarToggle collapsed={collapsed} onToggle={() => onCollapsedChange(!collapsed)} />
      </div>
      {collapsed ? (
        <Button asChild variant="primary" size="icon">
          <Link to="/new" aria-label="New task" aria-keyshortcuts="n" title="New task (N)">
            <Plus aria-hidden />
          </Link>
        </Button>
      ) : (
        <Button asChild variant="primary" block>
          <Link to="/new">
            <Plus aria-hidden />
            New task
            <kbd className="ml-0.5 rounded-[6px] bg-[color-mix(in_oklab,currentColor_14%,transparent)] px-1.5 py-px font-mono text-[11px]">
              N
            </kbd>
          </Link>
        </Button>
      )}
      <nav className={cn("flex flex-col gap-0.5", collapsed && "items-center")}>
        <SideLink item={NAV.dashboard} end compact={collapsed} />
        <SideLink item={NAV.tasks} badge={counts?.needsYou} tone="amber" compact={collapsed} />
        <SideLink item={NAV.messages} badge={counts?.unread} tone="accent" compact={collapsed} />
        {prs.length > 0 &&
          (collapsed ? (
            <>
              <NavLabel compact>PRs</NavLabel>
              <PrsButton prs={prs} />
            </>
          ) : (
            <>
              <NavLabel count={prs.length} action={<PrRefresh className="-my-0.5 ml-1" />}>
                PRs
              </NavLabel>
              <PrList prs={prs} variant="side" />
            </>
          ))}
        <NavLabel compact={collapsed}>Library</NavLabel>
        <SideLink item={NAV.routines} count={counts?.routines} compact={collapsed} />
        <SideLink item={NAV.projects} count={counts?.projects} compact={collapsed} />
        <SideLink item={NAV.tools} compact={collapsed} />
        <SideLink item={NAV.builds} compact={collapsed} />
        <SideLink item={NAV.schedules} compact={collapsed} />
        <NavLabel compact={collapsed}>{localName}</NavLabel>
        <SideLink item={NAV.system} compact={collapsed} />
        <SideLink item={NAV.settings} compact={collapsed} />
      </nav>
      <SidebarFoot usage={counts?.usage} compact={collapsed} />
    </aside>
  );
}

function SidebarToggle({ collapsed, onToggle }: { collapsed: boolean; onToggle: () => void }) {
  const label = collapsed ? "Expand sidebar" : "Collapse sidebar";
  const Icon = collapsed ? PanelLeftOpen : PanelLeftClose;
  return (
    <Button size="icon-sm" aria-label={label} title={label} aria-expanded={!collapsed} onClick={onToggle}>
      <Icon aria-hidden />
    </Button>
  );
}

/** A group heading; compact (collapsed sidebar): a short hairline between the icon groups. */
function NavLabel({
  children,
  count,
  action,
  compact,
  className,
}: {
  children: string;
  count?: number;
  action?: ReactNode;
  compact?: boolean;
  className?: string;
}) {
  if (compact) return <div aria-hidden className="my-2 h-px w-5 bg-hairline" />;
  return (
    <div
      className={cn("flex items-center px-2.5 pt-[18px] pb-1.5 text-xs font-medium text-ink-3", className)}
    >
      {children}
      {action}
      {count !== undefined && <span className="ml-auto font-mono">{count}</span>}
    </div>
  );
}

const LINK =
  "items-center rounded-sm text-ink-2 transition-colors duration-(--dur-1) [--icon:18px] hover:bg-fill hover:text-ink";
const CURRENT =
  "aria-[current=page]:bg-surface aria-[current=page]:text-ink aria-[current=page]:shadow-sm aria-[current=page]:[&_svg]:text-accent-ink";
/** The collapsed sidebar's 40px icon square (its label for screen readers and the tooltip). */
const ICON_LINK = "group relative flex size-10 justify-center";

function SideLink({
  item,
  end,
  badge,
  tone,
  count,
  compact,
}: {
  item: NavItem;
  end?: boolean;
  /** Attention / unread number (hidden at 0). */
  badge?: number;
  tone?: Tone;
  /** Quiet total (library sizes); not shown compact. */
  count?: number;
  /** Collapsed sidebar: the icon alone, the badge on its corner. */
  compact?: boolean;
}) {
  const Icon = item.icon;
  if (compact)
    return (
      <NavLink to={item.to} end={end} title={item.label} className={cn(LINK, CURRENT, ICON_LINK)}>
        <Icon aria-hidden />
        <span className="sr-only">{item.label}</span>
        {badge ? <CornerBadge tone={tone}>{badge}</CornerBadge> : null}
      </NavLink>
    );
  return (
    <NavLink
      to={item.to}
      end={end}
      className={cn(LINK, CURRENT, "flex h-9 gap-3 px-2.5 text-[14px] font-medium")}
    >
      <Icon aria-hidden />
      {item.label}
      {badge ? (
        <span
          data-tone={tone}
          className="ml-auto h-5 min-w-5 rounded-full bg-[color-mix(in_oklab,var(--tone)_16%,transparent)] px-1.5 text-center font-mono text-[11px] leading-5 font-semibold text-tone-ink"
        >
          {badge}
        </span>
      ) : count !== undefined ? (
        <span className="ml-auto font-mono text-xs font-medium text-ink-3">{count}</span>
      ) : null}
    </NavLink>
  );
}

/**
 * A number on an icon's top-right corner (counts stay numbers, DESIGN rule 4), cut out of the icon by a ring in the
 * colour behind it: amber = needs you, accent = unread, no tone = a quiet total.
 */
function CornerBadge({ tone, children }: { tone?: Tone; children: number }) {
  return (
    <span
      className={cn(
        "absolute top-0 right-0 h-4 min-w-4 rounded-full px-1 text-center font-mono text-[10px] leading-4 font-bold shadow-[0_0_0_2px_var(--bg)] group-aria-[current=page]:shadow-[0_0_0_2px_var(--surface)]",
        tone === "amber"
          ? "bg-amber text-on-amber"
          : tone === "accent"
            ? "bg-accent text-on-accent"
            : "bg-[color-mix(in_oklab,var(--ink)_10%,var(--bg))] text-ink-2",
      )}
    >
      {children}
    </span>
  );
}

/**
 * Collapsed sidebar: the PRs group behind one icon (the count as a quiet badge); a click opens the same heading and
 * list to the right (the rows' hover cards still open beside it).
 */
function PrsButton({ prs }: { prs: PullRequestInfo[] }) {
  // Open for the page it was opened on: navigating from inside (a task ref, a chat button) closes it.
  const { key } = useLocation();
  const [openAt, setOpenAt] = useState<string | null>(null);
  return (
    <Popover open={openAt === key} onOpenChange={(open) => setOpenAt(open ? key : null)}>
      <PopoverTrigger
        title="PRs"
        className={cn(LINK, ICON_LINK, "data-[state=open]:bg-fill data-[state=open]:text-ink")}
      >
        <GitPullRequest aria-hidden />
        <span className="sr-only">PRs</span>
        <CornerBadge>{prs.length}</CornerBadge>
      </PopoverTrigger>
      <PopoverContent
        side="right"
        align="start"
        sideOffset={10}
        collisionPadding={12}
        className="max-h-(--radix-popover-content-available-height) gap-0 overflow-y-auto p-2"
      >
        <NavLabel count={prs.length} action={<PrRefresh className="-my-0.5 ml-1" />} className="pt-1">
          PRs
        </NavLabel>
        <PrList prs={prs} variant="side" />
      </PopoverContent>
    </Popover>
  );
}
