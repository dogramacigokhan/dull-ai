import { Plus } from "lucide-react";
import { Link, useLocation } from "react-router";
import { cn } from "@/lib/utils";
import { MORE_PATHS, NAV, type NavItem } from "@/lib/nav";
import { useNavCounts } from "@/lib/useNavCounts";

const under = (pathname: string, base: string) => pathname === base || pathname.startsWith(`${base}/`);

/**
 * Phone tab bar (<1024px): floating glass pill, always visible (DESIGN §4 rule 7), mock .tabbar; hidden only while the
 * on-screen keyboard is open (the rule's one exception: `keyboard:` variant, lib/keyboard.ts).
 */
export function TabBar() {
  const { pathname } = useLocation();
  const counts = useNavCounts();
  return (
    <nav
      aria-label="Tabs"
      className="fixed inset-x-3 bottom-[calc(var(--tabbar-gap)+var(--safe-b))] z-[70] mx-auto grid h-(--tabbar-h) max-w-[480px] grid-cols-5 items-center rounded-full bg-glass px-1.5 shadow-(--tabbar-shadow) backdrop-blur-[28px] backdrop-saturate-[1.9] [-webkit-touch-callout:none] [view-transition-name:app-tabbar] keyboard:hidden lg:hidden"
    >
      <Tab item={NAV.dashboard} active={pathname === "/"} />
      <Tab item={NAV.tasks} active={under(pathname, "/tasks")} badge={counts?.needsYou} />
      <Link
        to="/new"
        aria-label="New task"
        aria-current={pathname === "/new" ? "page" : undefined}
        className="grid h-[50px] place-items-center"
      >
        <span className="grid size-[50px] place-items-center rounded-full bg-accent text-on-accent shadow-(--tab-new-shadow) [--icon:24px]">
          <Plus aria-hidden />
        </span>
      </Link>
      <Tab item={NAV.messages} active={under(pathname, "/messages")} badge={counts?.unread} accentBadge />
      <Tab item={NAV.more} active={MORE_PATHS.some((p) => under(pathname, p))} />
    </nav>
  );
}

function Tab({
  item,
  active,
  badge,
  accentBadge,
}: {
  item: NavItem;
  active: boolean;
  badge?: number;
  accentBadge?: boolean;
}) {
  const Icon = item.icon;
  return (
    <Link
      to={item.to}
      aria-current={active ? "page" : undefined}
      className="relative flex h-[50px] flex-col items-center justify-center gap-[3px] rounded-full text-[10.5px] leading-none font-semibold tracking-[0.005em] text-ink-3 transition-colors duration-(--dur-1) [--icon:22px] aria-[current=page]:bg-fill-2 aria-[current=page]:text-ink"
    >
      <Icon aria-hidden />
      {item.label}
      {badge ? (
        <b
          className={cn(
            "absolute top-[3px] left-[calc(50%+5px)] h-[17px] min-w-[17px] rounded-full px-[5px] text-center font-mono text-[10px] leading-[17px] font-bold shadow-[0_0_0_2px_var(--glass)]",
            accentBadge ? "bg-accent text-on-accent" : "bg-amber text-on-amber",
          )}
        >
          {badge}
        </b>
      ) : null}
    </Link>
  );
}
