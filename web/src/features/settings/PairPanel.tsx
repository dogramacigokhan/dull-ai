import type { Machine, PairingCode, ServerPlatform } from "@shared/types";
import type { UseMutationResult } from "@tanstack/react-query";
import { Check, RefreshCw } from "lucide-react";
import { useId, useState } from "react";
import { Chip } from "@/components/Chip";
import { CommandLine } from "@/components/CommandLine";
import { Field } from "@/components/Field";
import { HelpButton } from "@/components/guide/HelpButton";
import { IconChip } from "@/components/IconChip";
import { ResponsivePanel } from "@/components/ResponsivePanel";
import { Segmented } from "@/components/Segmented";
import { StatusDot } from "@/components/StatusDot";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { errorMessage } from "@/lib/api";
import { pairedSince } from "@/lib/machines";
import {
  addressKind,
  cleanServerUrl,
  desktopOs,
  PLATFORM_LABEL,
  preferredUrl,
  profileName,
  rankUrls,
  runnerCommands,
} from "@/lib/setup";
import { useNow } from "@/lib/useNow";
import { Step } from "./Step";

/** Who the code is for: a new machine (machineId null) or a re-pair; `before` = the machines when it was made. */
export interface PairTarget {
  machineId: string | null;
  name: string | null;
  before: Machine[];
}

type Pairing = UseMutationResult<PairingCode, Error, string | null>;

const OS_OPTIONS = (["macos", "linux", "windows"] as const).map((value) => ({
  value,
  label: PLATFORM_LABEL[value],
}));

/**
 * Pair a machine. A new one: 1. install the runner (its system, the server address it uses, a profile when that
 * computer already runs a runner for another Dull server → the one-line installer), 2. `dull-runner pair` + the
 * one-time code (large, mono, with its countdown; "New code" once it expires). A re-pair shows only step 2. Once a
 * `machine` event shows the pairing: "Paired ✓ <name>" and the service command. The code comes from the section's
 * mutation and is never stored anywhere else. `urls` = the server's addresses (About.urls).
 */
export function PairPanel({
  target,
  pairing,
  machines,
  urls,
  onNewCode,
  onClose,
}: {
  target: PairTarget | null;
  pairing: Pairing;
  machines: Machine[];
  urls: readonly string[];
  onNewCode: () => void;
  onClose: () => void;
}) {
  // The last target stays on screen while the panel animates closed.
  const [shown, setShown] = useState(target);
  if (target !== null && target !== shown) setShown(target);
  const t = target ?? shown;
  return (
    <ResponsivePanel
      open={target !== null}
      onOpenChange={(open) => !open && onClose()}
      title={
        <span className="flex items-center gap-2">
          {t?.name ? `Pair ${t.name} again` : "Pair a new machine"}
          <HelpButton guide="pair-computer" />
        </span>
      }
      sub={t?.machineId ? "The code works once, for 10 minutes" : "Install the runner there, then pair it"}
    >
      {/* Mounted per opening (the panel's content unmounts once closed), so the choices start fresh each time. */}
      {t && (
        <PairSteps
          target={t}
          pairing={pairing}
          machines={machines}
          urls={urls}
          onNewCode={onNewCode}
          onClose={onClose}
        />
      )}
    </ResponsivePanel>
  );
}

function PairSteps({
  target,
  pairing,
  machines,
  urls,
  onNewCode,
  onClose,
}: {
  target: PairTarget;
  pairing: Pairing;
  machines: Machine[];
  urls: readonly string[];
  onNewCode: () => void;
  onClose: () => void;
}) {
  const repair = target.machineId !== null;
  const where = target.name ?? "the other computer";
  const [os, setOs] = useState<ServerPlatform>(
    () => desktopOs(navigator.userAgent, navigator.maxTouchPoints) ?? "macos",
  );
  const [address, setAddress] = useState(() => preferredUrl(urls, window.location.origin));
  const [second, setSecond] = useState(false);
  const [profile, setProfile] = useState("");
  const serverUrl = cleanServerUrl(address);
  const name = second ? profileName(profile) : "";
  const cmds = runnerCommands(os, serverUrl ?? "", name);
  const paired = pairing.isSuccess
    ? pairedSince(machines, {
        machineId: target.machineId,
        sinceMs: pairing.submittedAt,
        before: target.before,
      })
    : null;

  if (paired)
    return (
      <div className="flex flex-col items-center gap-3 py-4 text-center">
        <IconChip icon={Check} tone="green" size="lg" />
        <p className="text-xl font-[650] tracking-[-0.015em]">Paired ✓ {paired.name}</p>
        {paired.os && <p className="text-sm text-ink-3">{paired.os}</p>}
        {!repair && (
          <div className="mt-2 flex w-full flex-col gap-2 text-left text-[15px] leading-[1.45]">
            <p>Start it with the computer:</p>
            <CommandLine text={cmds.service} label="Copy the service command" />
            <p className="text-[13px] text-ink-3">Then give a project a folder on it: Projects → Edit.</p>
          </div>
        )}
        <Button variant="primary" className="mt-2" onClick={onClose}>
          Done
        </Button>
      </div>
    );

  const pairStep = (
    <>
      On {where}, run
      <div className="mt-2.5 flex flex-col gap-2.5">
        <CommandLine text={cmds.pair} label="Copy the pair command" />
        <span>and type this code</span>
        <CodeBox pairing={pairing} onNewCode={onNewCode} />
        <span className="flex items-center gap-2 text-[13px] text-ink-3">
          {pairing.isSuccess && <StatusDot tone="accent" live />}
          {pairing.isSuccess
            ? `Keep this open until it says Paired · waiting for ${where}…`
            : "Keep this open until it says Paired"}
        </span>
      </div>
    </>
  );

  if (repair)
    return (
      <ol className="flex flex-col gap-5">
        <Step n={1}>{pairStep}</Step>
      </ol>
    );

  return (
    <ol className="flex flex-col gap-5">
      <Step n={1}>
        Install the runner on the other computer
        <div className="mt-2.5 flex flex-col gap-4">
          <Segmented label="Its system" value={os} options={OS_OPTIONS} onChange={setOs} />
          <AddressField urls={urls} address={address} serverUrl={serverUrl} onChange={setAddress} />
          <SecondRunner
            on={second}
            onToggle={setSecond}
            profile={profile}
            onProfile={setProfile}
            name={name}
          />
          {serverUrl && (!second || name) && (
            <div className="flex flex-col gap-2">
              <CommandLine text={cmds.install} label="Copy the install command" />
              <p className="text-[13px] leading-[1.4] text-ink-3">
                {os === "windows"
                  ? "Paste it into PowerShell there (not as Administrator)."
                  : "Paste it into a terminal there, as your own user (not root)."}{" "}
                Then open a new window, so the {name ? `dull-runner-${name}` : "dull-runner"} command is
                found.
              </p>
            </div>
          )}
        </div>
      </Step>
      <Step n={2}>{pairStep}</Step>
    </ol>
  );
}

/** The address the runner uses: editable, the server's other addresses as chips, a warning for localhost. */
function AddressField({
  urls,
  address,
  serverUrl,
  onChange,
}: {
  urls: readonly string[];
  address: string;
  serverUrl: string | null;
  onChange: (address: string) => void;
}) {
  const id = useId();
  const candidates = rankUrls([...urls, window.location.origin]).filter((u) => addressKind(u) !== "loopback");
  const problem =
    serverUrl === null
      ? { tone: "red", text: "Use an address like http://192.168.1.20:4280." }
      : addressKind(serverUrl) === "loopback"
        ? {
            tone: "amber",
            text: "localhost only works on this computer: pick an address the other one can reach.",
          }
        : null;
  return (
    <Field
      label="Server address"
      htmlFor={id}
      hint={
        problem ? (
          <span role="alert" data-tone={problem.tone} className="text-tone-ink">
            {problem.text}
          </span>
        ) : (
          "One that computer can reach: same network (192.168…) or Tailscale (100.…)."
        )
      }
    >
      <Input
        id={id}
        value={address}
        onChange={(e) => onChange(e.target.value)}
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        inputMode="url"
        className="font-mono text-[13px]"
      />
      {candidates.length > 1 && (
        <div role="group" aria-label="The server's addresses" className="flex flex-wrap gap-2">
          {candidates.map((u) => (
            <Chip key={u} pressed={u === serverUrl} onClick={() => onChange(u)}>
              {u.replace(/^https?:\/\//, "")}
            </Chip>
          ))}
        </div>
      )}
    </Field>
  );
}

/** "Already runs a runner for another Dull server" → a profile name: the runner's own folders, command and service. */
function SecondRunner({
  on,
  onToggle,
  profile,
  onProfile,
  name,
}: {
  on: boolean;
  onToggle: (on: boolean) => void;
  profile: string;
  onProfile: (profile: string) => void;
  /** The cleaned profile name ("" = none yet). */
  name: string;
}) {
  const id = useId();
  return (
    <div className="flex flex-col gap-2.5">
      <div className="flex items-center gap-3">
        <label htmlFor={`${id}-on`} className="min-w-0 flex-1 text-[14px] leading-[1.4] text-ink-2">
          This computer already runs a runner for another Dull server
        </label>
        <Switch id={`${id}-on`} checked={on} onCheckedChange={onToggle} />
      </div>
      {on && (
        <Field
          label="A name for this one"
          htmlFor={`${id}-name`}
          hint={
            name ? (
              <>
                Its command: <code className="font-mono">dull-runner-{name}</code>
              </>
            ) : (
              "Letters, digits and dashes, e.g. work"
            )
          }
        >
          <Input
            id={`${id}-name`}
            value={profile}
            onChange={(e) => onProfile(e.target.value)}
            placeholder="work"
            maxLength={30}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            className="font-mono text-[13px]"
          />
        </Field>
      )}
    </div>
  );
}

function CodeBox({ pairing, onNewCode }: { pairing: Pairing; onNewCode: () => void }) {
  if (pairing.isError)
    return (
      <div className="flex flex-col items-start gap-2">
        <p role="alert" className="text-sm text-red-ink">
          {errorMessage(pairing.error)}
        </p>
        <NewCodeButton onClick={onNewCode} />
      </div>
    );
  if (!pairing.data) return <Skeleton className="h-[72px] w-full rounded-md" />;
  return <Code code={pairing.data} onNewCode={onNewCode} />;
}

function Code({ code, onNewCode }: { code: PairingCode; onNewCode: () => void }) {
  const now = useNow(1000);
  const leftS = Math.max(0, Math.ceil((Date.parse(code.expiresAt) - now.getTime()) / 1000));
  const expired = leftS === 0;
  return (
    <div className="flex flex-col gap-2 rounded-md bg-fill px-4 py-3">
      <output
        aria-label="Pairing code"
        className={
          expired
            ? "font-mono text-[30px] leading-tight font-semibold tracking-[0.06em] text-ink-4 line-through"
            : "font-mono text-[30px] leading-tight font-semibold tracking-[0.06em] text-ink"
        }
      >
        {code.code}
      </output>
      <div className="flex min-h-8 items-center justify-between gap-3 text-[13px]">
        {expired ? (
          <>
            <span className="text-ink-3">Expired</span>
            <NewCodeButton onClick={onNewCode} />
          </>
        ) : (
          <span className="num text-ink-3">
            Valid for {Math.floor(leftS / 60)}:{String(leftS % 60).padStart(2, "0")}
          </span>
        )}
      </div>
    </div>
  );
}

function NewCodeButton({ onClick }: { onClick: () => void }) {
  return (
    <Button size="sm" onClick={onClick}>
      <RefreshCw aria-hidden />
      New code
    </Button>
  );
}
