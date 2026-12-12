import type {
  AutoPullSettings,
  ContextResetSettings,
  NotificationSettings,
  PermissionChoice,
  Project,
  PullEvery,
} from "@shared/types";
import {
  ChevronRight,
  Gauge,
  Layers,
  LockKeyhole,
  Moon,
  Palette,
  RefreshCcw,
  ShieldQuestion,
  SunMoon,
  Timer,
  TriangleAlert,
} from "lucide-react";
import { useEffect } from "react";
import { Link, useLocation } from "react-router";
import { Card } from "@/components/Card";
import { EmptyState } from "@/components/EmptyState";
import { GuideOpener, HelpButton } from "@/components/guide/HelpButton";
import { NativeSelect } from "@/components/Field";
import { InfoTip } from "@/components/InfoTip";
import { Page, PageHeader } from "@/components/PageHeader";
import { ProjectName } from "@/components/ProjectName";
import { Segmented } from "@/components/Segmented";
import { StatusDot } from "@/components/StatusDot";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Slot } from "@/ext";
import { errorMessage } from "@/lib/api";
import { tokens } from "@/lib/context";
import { machinesOf } from "@/lib/machines";
import { PULL_EVERY, pullLine } from "@/lib/pull";
import { useAppState } from "@/lib/state";
import { ACCENTS, useAppearance, type AccentName, type ThemeMode } from "@/lib/useAppearance";
import { useNow } from "@/lib/useNow";
import { AccessSection } from "./AccessSection";
import { useRestartServer, useUpdateSettings } from "./api";
import { ClaudeLoginRow } from "./ClaudeLoginRow";
import { IntegrationsSection } from "./IntegrationsSection";
import {
  IDLE_HOURS_OPTIONS,
  IDLE_MIN_OPTIONS,
  IDLE_OPTIONS,
  PARALLEL_OPTIONS,
  RESET_TOKEN_OPTIONS,
} from "./model";
import { JiraSection } from "./JiraSection";
import { MachinesSection } from "./MachinesSection";
import { ModelsSection } from "./ModelsSection";
import { NotificationsSection } from "./NotificationsSection";
import { RoutineReviewSection } from "./RoutineReviewSection";
import { Group, SettingRow } from "./SettingRow";

const THEME_OPTIONS: { value: ThemeMode; label: string }[] = [
  { value: "system", label: "System" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
];
const ACCENT_OPTIONS = ACCENTS.map((value) => ({
  value,
  label: value[0]!.toUpperCase() + value.slice(1),
})) satisfies {
  value: AccentName;
  label: string;
}[];
const MODE_LABEL = {
  default: "Ask before edits",
  plan: "Plan first",
  auto: "Auto",
} as const satisfies Record<PermissionChoice, string>;

/**
 * /settings (mock settings.html): notifications, models, Jira, concurrency, machines, integrations, an extension's
 * group, context, routine review, access, appearance, about. `#g-machines` (any group id) scrolls to that group.
 */
export function SettingsPage() {
  const state = useAppState((s) => ({
    settings: s.settings,
    models: s.models,
    usage: s.usage,
    about: s.about,
    projects: s.projects,
    machines: machinesOf(s),
    // the largest context window an agent has reported (0 = none yet)
    contextWindow: Math.max(0, ...s.agents.map((a) => a.context?.max ?? 0)),
  }));
  const { hash } = useLocation();
  const loaded = state.data !== undefined;
  useEffect(() => {
    if (loaded && hash) document.getElementById(decodeURIComponent(hash.slice(1)))?.scrollIntoView();
  }, [loaded, hash]);

  if (state.isPending || state.isError) {
    return (
      <Page narrow>
        <PageHeader title="Settings" />
        {state.isPending ? (
          <Skeleton className="h-64 rounded-lg" />
        ) : (
          <Card>
            <EmptyState
              icon={TriangleAlert}
              tone="red"
              title="Couldn't load settings"
              action={<Button onClick={() => void state.refetch()}>Retry</Button>}
            >
              {errorMessage(state.error)}
            </EmptyState>
          </Card>
        )}
      </Page>
    );
  }

  const { settings, models, usage, about, projects, machines, contextWindow } = state.data;
  return (
    <Page className="max-w-[680px] min-[1240px]:max-w-[1120px]">
      <PageHeader title="Settings" meta={<NotifyMeta n={settings.notifications} />} />
      <div className="grid min-w-0 gap-8 min-[1240px]:grid-cols-2 min-[1240px]:items-start">
        <div className="flex min-w-0 flex-col gap-8">
          <NotificationsSection n={settings.notifications} urls={about.urls} />
          <ModelsSection
            models={settings.models}
            options={models}
            usage={usage}
            autoAskAi={settings.autoAskAi}
          />
          <JiraSection jiraUrl={settings.jiraUrl} />
        </div>
        <div className="flex min-w-0 flex-col gap-8">
          <Concurrency
            idleCloseMinutes={settings.idleCloseMinutes}
            maxParallel={settings.maxParallel}
            mode={settings.defaultPermissionMode}
            exclusive={projects.filter((p) => p.exclusive)}
            perMachine={machines.length > 1}
          />
          <MachinesSection
            machines={machines}
            projects={projects}
            urls={about.urls}
            platform={about.platform}
          />
          <IntegrationsSection dataDir={about.dataDir} />
          <Slot name="settings.section" dataDir={about.dataDir} />
          <ContextSection reset={settings.contextReset} window={contextWindow} />
          <RoutineReviewSection curation={settings.curation} />
          <AccessSection urls={about.urls} />
          <Appearance />
          <Group id="g-about" title="About">
            <Slot name="about.login" usage={usage} fallback={<ClaudeLoginRow usage={usage} />} />
            <SettingRow title="Version" end={<span className="num">{about.version}</span>} />
            <RestartRow supervised={about.supervised} />
            <PullRow autoPull={settings.autoPull} supervised={about.supervised} />
            <SettingRow
              title={
                <>
                  Data folder
                  <HelpButton guide="several-servers" />
                </>
              }
              sub={
                <span className="font-mono" title={about.dataDir}>
                  {about.dataDir}
                </span>
              }
            />
            <SettingRow
              title={
                <>
                  Secrets folder
                  <HelpButton guide="secrets-folder" />
                </>
              }
              sub={
                <span className="font-mono" title={about.secretsDir}>
                  {about.secretsDir}
                </span>
              }
            />
            <GuideOpener guide="index">
              {(open) => (
                <button
                  type="button"
                  onClick={open}
                  className="relative flex min-h-14 w-full min-w-0 items-center gap-3 px-4 py-2.5 text-left transition-colors duration-(--dur-1) hover:bg-fill"
                >
                  <span className="flex min-w-0 flex-1 flex-col gap-px">
                    <span className="text-[15px] font-[550]">Setup guides</span>
                    <span className="truncate text-[13px] text-ink-3">
                      Phone, other computers, away from home, always on
                    </span>
                  </span>
                  <ChevronRight aria-hidden className="flex-none text-ink-4" />
                </button>
              )}
            </GuideOpener>
          </Group>
        </div>
      </div>
    </Page>
  );
}

/** The header's notifications line, both channels: "Pushover on · 1 push device", "Notifications not set up". */
function NotifyMeta({ n }: { n: NotificationSettings }) {
  // an older server sends neither field
  const devices = n.devices?.length ?? 0;
  const pushoverOn = n.configured && n.pushover !== false;
  const parts = [
    n.configured && `Pushover ${pushoverOn ? "on" : "off"}`,
    devices > 0 && `${devices} push ${devices === 1 ? "device" : "devices"}`,
  ].filter(Boolean);
  return (
    <span className="inline-flex items-center gap-1.5">
      <StatusDot tone={pushoverOn || devices > 0 ? "green" : "neutral"} />
      {parts.length ? parts.join(" · ") : "Notifications not set up"}
    </span>
  );
}

/** Settings → About → Server: restart to load server changes (needs the supervisor, `bun start`). */
function RestartRow({ supervised }: { supervised: boolean }) {
  const restart = useRestartServer();
  return (
    <SettingRow
      title={
        <>
          Server
          <HelpButton guide="always-on" />
        </>
      }
      stack={restart.isError}
      sub={
        restart.isError ? (
          <span className="block max-h-48 overflow-auto font-mono text-xs whitespace-pre-wrap text-red-ink">
            {errorMessage(restart.error)}
          </span>
        ) : restart.isPending ? (
          "Checking the new code…"
        ) : supervised ? (
          "Restart to load server changes. Running tasks pause and resume by themselves."
        ) : (
          "Started without the supervisor: run bun start to restart it from here."
        )
      }
      end={
        <Button size="sm" disabled={!supervised || restart.isPending} onClick={() => restart.mutate()}>
          Restart
        </Button>
      }
    />
  );
}

/** Settings → About → Pull updates: how often the server pulls Dull's own repo, and what the last check did. */
function PullRow({ autoPull, supervised }: { autoPull: AutoPullSettings | undefined; supervised: boolean }) {
  const update = useUpdateSettings();
  const now = useNow(60_000);
  const line = pullLine(autoPull, supervised, now);
  return (
    <SettingRow
      title={
        <>
          Pull updates
          <InfoTip label="How pulling updates works">
            Fetches the branch this copy of Dull tracks, from your clone&apos;s remote. When it can
            fast-forward, it waits until no task is working, pulls, installs or builds what changed and
            restarts the server if its code changed; tasks resume by themselves. When it can&apos;t, the Dull
            agent starts a task to merge.
          </InfoTip>
        </>
      }
      sub={
        <span data-tone={line.tone} className={line.tone && "text-tone-ink"} title={line.text}>
          {line.text}
        </span>
      }
      end={
        <NativeSelect
          pill
          aria-label="Pull updates"
          value={autoPull?.every ?? "hourly"}
          disabled={update.isPending || !supervised}
          onChange={(e) => update.mutate({ autoPull: { every: e.target.value as PullEvery } })}
        >
          {(Object.keys(PULL_EVERY) as PullEvery[]).map((every) => (
            <option key={every} value={every}>
              {PULL_EVERY[every].label}
            </option>
          ))}
        </NativeSelect>
      }
    />
  );
}

function Concurrency({
  idleCloseMinutes,
  maxParallel,
  mode,
  exclusive,
  perMachine,
}: {
  idleCloseMinutes: number;
  maxParallel: number;
  mode: PermissionChoice;
  exclusive: Project[];
  /** Paired machines exist: the limit counts per machine. */
  perMachine: boolean;
}) {
  const update = useUpdateSettings();
  const idleOptions = IDLE_OPTIONS.some((o) => o.minutes === idleCloseMinutes)
    ? IDLE_OPTIONS
    : [...IDLE_OPTIONS, { minutes: idleCloseMinutes, label: `${idleCloseMinutes} min` }];
  const parallelOptions = PARALLEL_OPTIONS.some((o) => o.value === maxParallel)
    ? PARALLEL_OPTIONS
    : [...PARALLEL_OPTIONS, { value: maxParallel, label: String(maxParallel) }];
  return (
    <Group id="g-conc" title="Concurrency">
      <SettingRow
        icon={Layers}
        title={
          <>
            Tasks working at once
            <InfoTip label="What counts as working">
              Only tasks whose agent is busy count; ones waiting on you or on another agent's reply don't.
              Only new tasks wait for a slot; messages always go through.
            </InfoTip>
          </>
        }
        sub={perMachine ? "Per machine; new tasks beyond it wait" : "New tasks beyond it wait as queued"}
        end={
          <NativeSelect
            pill
            aria-label="Tasks working at once"
            value={maxParallel}
            disabled={update.isPending}
            onChange={(e) => update.mutate({ maxParallel: Number(e.target.value) })}
          >
            {parallelOptions.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </NativeSelect>
        }
      />
      <SettingRow
        icon={Timer}
        title="Close idle agents after"
        sub="Sessions stay resumable"
        end={
          <NativeSelect
            pill
            aria-label="Close idle agents after"
            value={idleCloseMinutes}
            disabled={update.isPending}
            onChange={(e) => update.mutate({ idleCloseMinutes: Number(e.target.value) })}
          >
            {idleOptions.map((o) => (
              <option key={o.minutes} value={o.minutes}>
                {o.label}
              </option>
            ))}
          </NativeSelect>
        }
      />
      <SettingRow
        icon={ShieldQuestion}
        title="New tasks start with"
        stack
        end={
          <NativeSelect
            pill
            aria-label="Default permission mode"
            value={mode}
            disabled={update.isPending}
            onChange={(e) => update.mutate({ defaultPermissionMode: e.target.value as PermissionChoice })}
          >
            {(Object.keys(MODE_LABEL) as PermissionChoice[]).map((m) => (
              <option key={m} value={m}>
                {MODE_LABEL[m]}
              </option>
            ))}
          </NativeSelect>
        }
      />
      <SettingRow
        icon={LockKeyhole}
        title={
          <>
            Exclusive projects
            <InfoTip label="What exclusive means">
              One task at a time; the rest queue. Unity allows one editor per project.
            </InfoTip>
          </>
        }
        stack
        end={
          exclusive.length ? (
            exclusive.map((p) => (
              <Link
                key={p.id}
                to="/projects"
                className="inline-flex min-h-[34px] items-center rounded-full bg-fill px-3.5 text-[13px] font-[550] text-ink-2 hover:bg-fill-2 hover:text-ink"
              >
                <ProjectName project={p} />
              </Link>
            ))
          ) : (
            <span className="text-ink-3">None</span>
          )
        }
      />
    </Group>
  );
}

/** A select over number choices, keeping a stored value that isn't one of them. */
function NumberSelect({
  label,
  value,
  options,
  format,
  disabled,
  onChange,
}: {
  label: string;
  value: number;
  options: readonly number[];
  format: (n: number) => string;
  disabled: boolean;
  onChange: (n: number) => void;
}) {
  const all = options.includes(value) ? options : [...options, value];
  return (
    <NativeSelect
      pill
      aria-label={label}
      value={value}
      disabled={disabled}
      onChange={(e) => onChange(Number(e.target.value))}
    >
      {all.map((n) => (
        <option key={n} value={n}>
          {format(n)}
        </option>
      ))}
    </NativeSelect>
  );
}

/** Settings.contextReset: when a coordinator / the Dull agent continues in a fresh session from its diary. */
function ContextSection({ reset, window }: { reset: ContextResetSettings; window: number }) {
  const update = useUpdateSettings();
  const set = (patch: Partial<ContextResetSettings>) => update.mutate({ contextReset: patch });
  const over = reset.tokens > 0 && window > 0 && reset.tokens >= window;
  return (
    <Group
      id="g-context"
      title={
        <>
          Context
          <InfoTip label="Why reset the context">
            A resumed session re-sends its whole history; once the cache expires a big session costs its full
            size on every wake, and old context goes stale. The agent updates its diary first, then a fresh
            session continues from it.
          </InfoTip>
        </>
      }
    >
      <SettingRow
        icon={RefreshCcw}
        tone={over ? "amber" : undefined}
        title="Fresh session at"
        sub={
          over ? (
            <span className="text-amber-ink">
              At or above the model's {tokens(window)} window: auto-compaction acts first
            </span>
          ) : (
            "After a turn, once the context is this big"
          )
        }
        end={
          <NumberSelect
            label="Fresh session at"
            value={reset.tokens}
            options={RESET_TOKEN_OPTIONS}
            format={(n) => (n ? `${tokens(n)} tokens` : "Never")}
            disabled={update.isPending}
            onChange={(n) => set({ tokens: n })}
          />
        }
      />
      <SettingRow
        icon={Moon}
        title="Idle hand-over after"
        sub="A later wake starts fresh from the diary"
        end={
          <NumberSelect
            label="Idle hand-over after"
            value={reset.idleHours}
            options={IDLE_HOURS_OPTIONS}
            format={(n) => (n ? `${n} h` : "Never")}
            disabled={update.isPending}
            onChange={(n) => set({ idleHours: n })}
          />
        }
      />
      <SettingRow
        icon={Gauge}
        title="Hand over sessions from"
        sub="Smaller sessions just resume"
        end={
          <NumberSelect
            label="Hand over sessions from"
            value={reset.idleMinTokens}
            options={IDLE_MIN_OPTIONS}
            format={(n) => `${tokens(n)} tokens`}
            disabled={update.isPending}
            onChange={(n) => set({ idleMinTokens: n })}
          />
        }
      />
    </Group>
  );
}

function Appearance() {
  const { theme, setTheme, accent, setAccent } = useAppearance();
  return (
    <Group id="g-look" title="Appearance">
      <SettingRow
        icon={SunMoon}
        title="Theme"
        end={<Segmented label="Theme" value={theme} options={THEME_OPTIONS} onChange={setTheme} />}
      />
      <SettingRow
        icon={Palette}
        title="Accent"
        end={<Segmented label="Accent" value={accent} options={ACCENT_OPTIONS} onChange={setAccent} />}
      />
    </Group>
  );
}
