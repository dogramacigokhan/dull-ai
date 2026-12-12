import { BookOpen, SunMoon } from "lucide-react";
import { Card } from "@/components/Card";
import { GuideOpener } from "@/components/guide/HelpButton";
import { List, Row } from "@/components/List";
import { Page, PageHeader } from "@/components/PageHeader";
import { Segmented } from "@/components/Segmented";
import { StatusDot } from "@/components/StatusDot";
import { useBuildCounts } from "@/features/builds";
import { PrList, PrRefresh, usePullRequests } from "@/features/prs";
import { useScheduleCounts } from "@/features/schedules";
import { duration } from "@/lib/format";
import { NAV } from "@/lib/nav";
import { useNavCounts } from "@/lib/useNavCounts";
import { useSystemLatest } from "@/lib/state";
import { useAppearance, type ThemeMode } from "@/lib/useAppearance";

const THEME_OPTIONS: { value: ThemeMode; label: string }[] = [
  { value: "system", label: "System" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
];

/** /more (phone): the library and this-PC pages, the setup guides, plus Appearance. Mock more.html. */
export function MorePage() {
  const counts = useNavCounts();
  const sample = useSystemLatest();
  const builds = useBuildCounts();
  const schedules = useScheduleCounts();
  const { theme, setTheme } = useAppearance();
  const prs = usePullRequests();
  return (
    <Page narrow>
      <PageHeader title="More" />
      {prs.length > 0 && (
        <section aria-labelledby="prs-h" className="flex flex-col gap-2">
          <div className="flex items-center gap-1.5 px-1">
            <h2 id="prs-h" className="text-[13px] font-semibold text-ink-3">
              PRs
            </h2>
            <PrRefresh className="-my-0.5" />
          </div>
          <Card flush>
            <PrList prs={prs} variant="list" />
          </Card>
        </section>
      )}
      <nav aria-label="More">
        <Card flush>
          <List>
            <Row
              to={NAV.routines.to}
              icon={NAV.routines.icon}
              title="Routines"
              end={
                <>
                  {counts && <span className="num">{counts.routines}</span>}
                  {counts?.openSuggestions ? (
                    <span
                      data-tone="accent"
                      className="inline-flex h-5 items-center gap-1 rounded-full bg-[color-mix(in_oklab,var(--tone)_14%,transparent)] px-2 text-[11px] font-semibold text-tone-ink"
                    >
                      <span className="num">{counts.openSuggestions}</span> suggestions
                    </span>
                  ) : null}
                </>
              }
            />
            <Row
              to={NAV.projects.to}
              icon={NAV.projects.icon}
              title="Projects"
              end={counts && <span className="num">{counts.projects}</span>}
            />
            <Row
              to={NAV.tools.to}
              icon={NAV.tools.icon}
              title="Tools"
              end={
                counts && (
                  <span className="inline-flex items-center gap-1.5">
                    <span className="num">{counts.clis}</span> CLIs
                    <span className="text-ink-4">·</span>
                    <StatusDot tone={counts.guardOn ? "green" : "red"} />
                    guard {counts.guardOn ? "on" : "off"}
                  </span>
                )
              }
            />
            <Row
              to={NAV.builds.to}
              icon={NAV.builds.icon}
              title="Builds"
              end={
                builds &&
                builds.routines > 0 && (
                  <span className="inline-flex items-center gap-1.5">
                    <span className="num">{builds.building}</span> building
                    <span className="text-ink-4">·</span>
                    <span className="num">{builds.waiting}</span> waiting
                  </span>
                )
              }
            />
            <Row
              to={NAV.schedules.to}
              icon={NAV.schedules.icon}
              title="Schedules"
              end={
                schedules &&
                schedules.on + schedules.off > 0 && (
                  <span>
                    <span className="num">{schedules.on}</span> on
                  </span>
                )
              }
            />
            <Row
              to={NAV.system.to}
              icon={NAV.system.icon}
              title="System"
              end={
                sample && (
                  <span className="inline-flex items-center gap-1.5">
                    CPU <span className="num">{Math.round(sample.cpu)}%</span>
                    {sample.uptimeS !== undefined && (
                      <>
                        <span className="text-ink-4">·</span>
                        up <span className="num">{duration(sample.uptimeS * 1000)}</span>
                      </>
                    )}
                  </span>
                )
              }
            />
            <Row to={NAV.settings.to} icon={NAV.settings.icon} title="Settings" />
            <GuideOpener guide="index">
              {(open) => <Row onClick={open} icon={BookOpen} title="Setup guides" />}
            </GuideOpener>
          </List>
        </Card>
      </nav>
      <section aria-labelledby="appearance-h" className="flex flex-col gap-2">
        <h2 id="appearance-h" className="px-1 text-[13px] font-semibold text-ink-3">
          Appearance
        </h2>
        <Card flush>
          <List>
            <Row
              icon={SunMoon}
              title="Theme"
              end={<Segmented label="Theme" value={theme} options={THEME_OPTIONS} onChange={setTheme} />}
            />
          </List>
        </Card>
      </section>
    </Page>
  );
}
