import type { NotificationSettings, NotifyEvent, NotifyLevel } from "@shared/types";
import { BellRing, CircleCheck, CircleX, EyeOff, Flag, Link2, Lock, Moon, Send } from "lucide-react";
import { useId, useState } from "react";
import { toast } from "sonner";
import { AttentionMark } from "@/components/AttentionMark";
import { Field, NativeSelect } from "@/components/Field";
import { HelpButton } from "@/components/guide/HelpButton";
import { InfoTip } from "@/components/InfoTip";
import { ResponsivePanel } from "@/components/ResponsivePanel";
import { Tag } from "@/components/Tag";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { errorMessage } from "@/lib/api";
import { preferredUrl } from "@/lib/setup";
import { useSetPushover, useTestNotification, useUpdateSettings } from "./api";
import { EVENTS, LEVELS } from "./model";
import { Group, SettingRow } from "./SettingRow";
import { WebPushGroup } from "./WebPushGroup";

const EVENT_ICON = { needsYou: null, failed: CircleX, done: CircleCheck, milestone: Flag } as const;
const EVENT_TONE = { needsYou: "amber", failed: "red", done: "green", milestone: undefined } as const;
const DEFAULT_QUIET = { from: "23:00", to: "07:00" };

/**
 * Settings → Pushover (its switch; keys are write-only), Push to this device (web push, d-0150; either channel or
 * both) and When to notify (per-event level, quiet hours, link base; for both). `urls` = the server's addresses
 * (About.urls): the link base's example is the best of them.
 */
export function NotificationsSection({ n, urls }: { n: NotificationSettings; urls: readonly string[] }) {
  const [keysOpen, setKeysOpen] = useState(false);
  const test = useTestNotification();
  const update = useUpdateSettings();
  // No quietHours = off (from == to also means none); PATCH null turns it off.
  const quiet = n.quietHours && n.quietHours.from !== n.quietHours.to ? n.quietHours : null;
  const setQuiet = (q: { from: string; to: string } | null) =>
    update.mutate({ notifications: { quietHours: q } });
  // An older server sends neither (Pushover on by default, no devices).
  const pushoverOn = n.configured && n.pushover !== false;
  const devices = n.devices ?? [];

  return (
    <>
      <Group
        id="g-push"
        title={
          <>
            Notifications · Pushover
            <HelpButton guide="notifications" />
          </>
        }
      >
        <SettingRow
          icon={BellRing}
          tone={pushoverOn ? "green" : undefined}
          title="Pushover"
          sub={!n.configured ? "Not set up: add the keys below" : pushoverOn ? "On" : "Off · keys kept"}
          end={
            <Switch
              aria-label="Pushover"
              checked={pushoverOn}
              disabled={!n.configured || update.isPending}
              onCheckedChange={(pushover) => update.mutate({ notifications: { pushover } })}
            />
          }
        />
        <SettingRow
          icon={Lock}
          title={
            <>
              App token + user key
              <Tag icon={EyeOff}>Never shown</Tag>
            </>
          }
          sub="Stored by the server outside its data folder"
          end={
            <Button
              size="sm"
              variant={n.configured ? "default" : "primary"}
              onClick={() => setKeysOpen(true)}
            >
              {n.configured ? "Replace" : "Set up"}
            </Button>
          }
        />
        <SettingRow
          icon={Send}
          title="Test"
          sub={
            test.isError ? (
              <span className="text-red-ink">{errorMessage(test.error)}</span>
            ) : test.isSuccess ? (
              "Sent · check your devices"
            ) : (
              "A short message through Pushover"
            )
          }
          end={
            <Button
              size="sm"
              disabled={!n.configured || test.isPending}
              onClick={() =>
                test.mutate(undefined, { onSuccess: () => toast.success("Test notification sent") })
              }
            >
              <Send aria-hidden />
              {test.isPending ? "Sending…" : "Send test"}
            </Button>
          }
        />
      </Group>

      <WebPushGroup devices={devices} />

      <Group
        id="g-when"
        title={
          <>
            When to notify
            <InfoTip label="Priority levels">
              <b>High</b> rings, even in quiet hours. <b>Normal</b> rings. <b>Quiet</b> arrives silently.
              iPhone push can't be silent: Quiet still rings there, use a Focus to mute it.
            </InfoTip>
          </>
        }
      >
        {EVENTS.map(({ event, label }) => (
          <EventRow
            key={event}
            event={event}
            label={label}
            level={n.events[event]}
            disabled={update.isPending}
            onChange={(level) =>
              update.mutate({ notifications: { events: { ...n.events, [event]: level } } })
            }
          />
        ))}
        <SettingRow
          icon={Moon}
          title="Quiet hours"
          end={
            <>
              {quiet && (
                <span className="flex items-center gap-1 font-mono text-[13px]">
                  <TimeInput
                    label="Quiet from"
                    value={quiet.from}
                    onCommit={(from) => setQuiet({ ...quiet, from })}
                  />
                  –
                  <TimeInput
                    label="Quiet until"
                    value={quiet.to}
                    onCommit={(to) => setQuiet({ ...quiet, to })}
                  />
                </span>
              )}
              <Switch
                aria-label="Quiet hours"
                checked={!!quiet}
                disabled={update.isPending}
                onCheckedChange={(on) => setQuiet(on ? DEFAULT_QUIET : null)}
              />
            </>
          }
        />
        <SettingRow
          icon={Link2}
          title="Link base"
          sub="Pushover's “Open task” link goes here"
          stack
          end={
            <Input
              aria-label="Public URL for notification links"
              key={n.publicUrl}
              defaultValue={n.publicUrl}
              placeholder={preferredUrl(urls, window.location.origin)}
              spellCheck={false}
              className="min-h-9 rounded-full py-0 font-mono text-[13px] min-[700px]:w-64"
              onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
              onBlur={(e) => {
                const url = e.currentTarget.value.trim().replace(/\/+$/, "");
                if (url !== n.publicUrl) update.mutate({ notifications: { publicUrl: url } });
              }}
            />
          }
        />
      </Group>

      <PushoverPanel open={keysOpen} onOpenChange={setKeysOpen} replacing={n.configured} />
    </>
  );
}

function EventRow({
  event,
  label,
  level,
  disabled,
  onChange,
}: {
  event: NotifyEvent;
  label: string;
  level: NotifyLevel;
  disabled: boolean;
  onChange: (level: NotifyLevel) => void;
}) {
  const id = useId();
  const Icon = EVENT_ICON[event];
  return (
    <div className="relative flex min-h-14 min-w-0 items-center gap-3 px-4 py-2.5 [--row-inset:58px]">
      <span
        data-tone={EVENT_TONE[event]}
        className="grid size-[30px] flex-none place-items-center rounded-[10px] bg-[color-mix(in_oklab,var(--tone,var(--ink-3))_15%,transparent)] text-tone-ink [--icon:16px]"
      >
        {Icon ? <Icon aria-hidden /> : <AttentionMark />}
      </span>
      <label htmlFor={id} className="min-w-0 flex-1 text-[15px] font-[550]">
        {label}
      </label>
      <NativeSelect
        pill
        id={id}
        value={level}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value as NotifyLevel)}
      >
        {LEVELS.map((l) => (
          <option key={l.value} value={l.value}>
            {l.label}
          </option>
        ))}
      </NativeSelect>
    </div>
  );
}

/** HH:MM, saved when it loses focus (a time input fires change for every typed segment). */
function TimeInput({
  label,
  value,
  onCommit,
}: {
  label: string;
  value: string;
  onCommit: (v: string) => void;
}) {
  return (
    <input
      type="time"
      aria-label={label}
      key={value}
      defaultValue={value}
      onBlur={(e) => {
        const v = e.currentTarget.value;
        if (/^\d\d:\d\d$/.test(v) && v !== value) onCommit(v);
      }}
      className="min-h-9 rounded-full bg-fill px-2.5 text-ink outline-none focus:shadow-[inset_0_0_0_1.5px_var(--accent)]"
    />
  );
}

/**
 * Enter the Pushover keys. Write-only: the fields never get pre-filled, nothing is kept after the panel closes
 * (component state + a mutation with gcTime 0), and the server answers only `configured`.
 */
function PushoverPanel({
  open,
  onOpenChange,
  replacing,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  replacing: boolean;
}) {
  return (
    <ResponsivePanel
      open={open}
      onOpenChange={onOpenChange}
      title={replacing ? "Replace Pushover keys" : "Set up Pushover"}
      sub="From pushover.net: your user key and an application's API token"
    >
      <PushoverForm onDone={() => onOpenChange(false)} />
    </ResponsivePanel>
  );
}

function PushoverForm({ onDone }: { onDone: () => void }) {
  const id = useId();
  const [token, setToken] = useState("");
  const [user, setUser] = useState("");
  const save = useSetPushover();
  const ready = token.trim() && user.trim();
  return (
    <form
      className="flex flex-col gap-5"
      autoComplete="off"
      onSubmit={(e) => {
        e.preventDefault();
        if (!ready || save.isPending) return;
        save.mutate(
          { token: token.trim(), user: user.trim() },
          {
            onSuccess: () => {
              toast.success("Pushover keys saved");
              onDone();
            },
          },
        );
      }}
    >
      <Field label="App token" htmlFor={`${id}-token`}>
        <Input
          id={`${id}-token`}
          type="password"
          autoComplete="off"
          spellCheck={false}
          value={token}
          onChange={(e) => setToken(e.target.value)}
          className="font-mono text-[13px]"
        />
      </Field>
      <Field label="User key" htmlFor={`${id}-user`}>
        <Input
          id={`${id}-user`}
          type="password"
          autoComplete="off"
          spellCheck={false}
          value={user}
          onChange={(e) => setUser(e.target.value)}
          className="font-mono text-[13px]"
        />
      </Field>
      {save.isError && <p className="text-sm text-red-ink">{errorMessage(save.error)}</p>}
      <p className="flex items-center gap-2 text-[13px] text-ink-3 [--icon:15px]">
        <EyeOff aria-hidden />
        <span>The server keeps them; they are never shown again, here or to agents.</span>
      </p>
      <div className="flex items-center gap-3">
        <Button variant="ghost" onClick={onDone}>
          Cancel
        </Button>
        <span className="flex-1" />
        <Button type="submit" variant="primary" disabled={!ready || save.isPending}>
          Save keys
        </Button>
      </div>
    </form>
  );
}
