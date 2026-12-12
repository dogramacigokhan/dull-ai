import type { PushDevice } from "@shared/types";
import { BellOff, Check, Monitor, Send, Smartphone, Trash2 } from "lucide-react";
import { useState, type ReactNode } from "react";
import { toast } from "sonner";
import { GuideLink, HelpButton } from "@/components/guide/HelpButton";
import { IconChip } from "@/components/IconChip";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { errorMessage } from "@/lib/api";
import { dayClock } from "@/lib/format";
import {
  askPermission,
  currentEnv,
  isMobileName,
  pushSupport,
  thisDeviceName,
  type PushEnv,
} from "@/lib/push";
import { useNow } from "@/lib/useNow";
import { useDisablePush, useEnablePush, useRemovePushDevice, useTestWebPush, useThisPushDevice } from "./api";
import { Group, SettingRow } from "./SettingRow";

/** A red line that wraps on a phone (a row's sub line truncates otherwise). */
const Problem = ({ children }: { children: ReactNode }) => (
  <span className="whitespace-normal text-red-ink">{children}</span>
);

/**
 * Settings → Push to this device (d-0150): this browser's switch and test once it can get push, else the steps it
 * still needs (https, the Home Screen app on an iPhone, the permission); then every other device, removable.
 */
export function WebPushGroup({ devices }: { devices: readonly PushDevice[] }) {
  // Fixed for the page's life: its address and how it was opened.
  const [env] = useState(currentEnv);
  const support = pushSupport(env);
  const self = useThisPushDevice(support === "ready");
  const now = useNow(60_000);
  const thisId = self.data?.id ?? null;
  return (
    <Group
      id="g-webpush"
      title={
        <>
          Notifications · Push to this device
          <HelpButton guide="notifications" />
        </>
      }
    >
      {support === "ready" ? (
        <ThisDevice
          device={devices.find((d) => d.id === thisId) ?? null}
          permission={self.data?.permission ?? "default"}
          ios={env.ios}
          checking={self.isPending}
        />
      ) : support === "unsupported" ? (
        <SettingRow icon={BellOff} title="This browser can't receive push" sub="iPhone: iOS 16.4 or later" />
      ) : (
        <SetupSteps env={env} />
      )}
      {devices
        .filter((d) => d.id !== thisId)
        .map((d) => (
          <OtherDevice key={d.id} device={d} now={now} />
        ))}
    </Group>
  );
}

function ThisDevice({
  device,
  permission,
  ios,
  checking,
}: {
  /** This browser's entry in the server's list; null = push is off here. */
  device: PushDevice | null;
  permission: NotificationPermission;
  ios: boolean;
  /** Still reading this browser's subscription. */
  checking: boolean;
}) {
  const enable = useEnablePush();
  const disable = useDisablePush();
  const test = useTestWebPush();
  const name = thisDeviceName();
  const on = device !== null;
  const blocked = permission === "denied";
  const sub = blocked ? (
    <Problem>
      {ios
        ? `Blocked: allow Dull in ${name} Settings → Notifications`
        : "Blocked: allow notifications for this site in the browser's settings"}
    </Problem>
  ) : enable.isError ? (
    <Problem>{errorMessage(enable.error)}</Problem>
  ) : device?.lastError ? (
    <Problem>{device.lastError}</Problem>
  ) : on ? (
    "On · pushes arrive here"
  ) : (
    "Off"
  );
  return (
    <>
      <SettingRow
        icon={isMobileName(name) ? Smartphone : Monitor}
        tone={on ? "green" : undefined}
        title={`This ${name}`}
        sub={sub}
        end={
          <Switch
            aria-label="Push to this device"
            // shows where it is going while the change runs
            checked={enable.isPending || (on && !disable.isPending)}
            disabled={checking || enable.isPending || disable.isPending || (blocked && !on)}
            // askPermission runs here, inside the tap: iOS prompts only from a gesture
            onCheckedChange={(next) => (next ? enable.mutate(askPermission()) : disable.mutate())}
          />
        }
      />
      <SettingRow
        icon={Send}
        title="Test"
        sub={
          test.isError ? (
            <Problem>{errorMessage(test.error)}</Problem>
          ) : test.isSuccess ? (
            "Sent · check this device"
          ) : (
            "A short push to this device"
          )
        }
        end={
          <Button
            size="sm"
            disabled={!device || test.isPending}
            onClick={() =>
              device && test.mutate(device.id, { onSuccess: () => toast.success("Test push sent") })
            }
          >
            <Send aria-hidden />
            {test.isPending ? "Sending…" : "Send test"}
          </Button>
        }
      />
    </>
  );
}

/** What this browser still needs, as a checklist (iPhone: https, the Home Screen app, the permission). */
function SetupSteps({ env }: { env: PushEnv }) {
  // The http Home Screen icon is another app than the https one: step 2 counts only at the https address.
  const homeScreen = env.secure && env.standalone;
  return (
    <>
      <StepRow
        step={1}
        done={env.secure}
        title="Secure address (https)"
        sub={
          <>
            This page is {window.location.origin}: push needs https. Give Dull an https address with Tailscale
            Serve (<GuideLink guide="notifications">guide</GuideLink>), then open Dull there.
          </>
        }
      />
      {env.ios && (
        <StepRow
          step={2}
          done={homeScreen}
          title="Opened from the Home Screen"
          sub={
            env.secure
              ? "In Safari: Share → Add to Home Screen, then open Dull from that icon."
              : "At the https address, in Safari: Share → Add to Home Screen, then open Dull from that icon."
          }
        />
      )}
      <StepRow
        step={env.ios ? 3 : 2}
        done={false}
        title="Allow notifications"
        sub="Turn it on here once the steps above are done."
        end={<Switch aria-label="Allow notifications" checked={false} disabled />}
      />
    </>
  );
}

/** A checklist row: a green check when done, else the step number and what to do (wrapping, never truncated). */
function StepRow({
  step,
  done,
  title,
  sub,
  end,
}: {
  step: number;
  done: boolean;
  title: string;
  sub: ReactNode;
  end?: ReactNode;
}) {
  return (
    <div className="relative flex min-h-14 min-w-0 items-center gap-3 px-4 py-2.5 [--row-inset:58px]">
      {done ? (
        <IconChip icon={Check} tone="green" size="sm" />
      ) : (
        <span
          aria-hidden
          className="grid size-[30px] flex-none place-items-center rounded-[10px] bg-fill text-[14px] font-semibold text-ink-2 tabular-nums"
        >
          {step}
        </span>
      )}
      <span className="flex min-w-0 flex-1 flex-col gap-px">
        <span className="text-[15px] font-[550]">
          <span className="sr-only">{done ? "Done: " : `Step ${step}: `}</span>
          {title}
        </span>
        {!done && <span className="text-[13px] text-ink-3">{sub}</span>}
      </span>
      {end && <span className="flex flex-none items-center">{end}</span>}
    </div>
  );
}

/** Another browser or Home Screen app that gets push: when it was added (or its last failure) and Remove. */
function OtherDevice({ device, now }: { device: PushDevice; now: Date }) {
  const remove = useRemovePushDevice();
  return (
    <SettingRow
      icon={isMobileName(device.name) ? Smartphone : Monitor}
      title={device.name}
      sub={
        device.lastError ? <Problem>{device.lastError}</Problem> : `Added ${dayClock(device.addedAt, now)}`
      }
      end={
        <Button
          size="icon-sm"
          aria-label={`Remove ${device.name}`}
          disabled={remove.isPending}
          onClick={() => remove.mutate(device.id)}
        >
          <Trash2 aria-hidden />
        </Button>
      }
    />
  );
}
