import type { Capability, GuardConfig } from "@shared/types";
import {
  CircleCheck,
  FileKey,
  FolderLock,
  Pencil,
  ScanSearch,
  ShieldCheck,
  ShieldX,
  TriangleAlert,
  type LucideIcon,
} from "lucide-react";
import { useId, useState, type ReactNode } from "react";
import { Card } from "@/components/Card";
import { Field } from "@/components/Field";
import { InfoTip } from "@/components/InfoTip";
import { ResponsivePanel } from "@/components/ResponsivePanel";
import { StatusDot } from "@/components/StatusDot";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { errorMessage } from "@/lib/api";
import { commandName } from "@/lib/capabilities";
import { cn } from "@/lib/utils";
import { useCheckGuard, useUpdateGuard } from "./api";

/** The guard at a glance (mock .guard-hero): on/off, the one exception, protected rule count, global hook. */
export function GuardHero({
  guard,
  globalInstalled,
  capabilities,
}: {
  guard: GuardConfig;
  globalInstalled: boolean;
  capabilities: readonly Capability[];
}) {
  const credCapable = capabilities.filter((c) => c.usesCreds && c.enabled);
  const on = guard.enabled;
  return (
    <section
      aria-labelledby="guard-h"
      data-tone={on ? "green" : "red"}
      className="flex min-w-0 flex-col gap-4 rounded-xl bg-[linear-gradient(165deg,color-mix(in_oklab,var(--tone)_11%,var(--surface)),var(--surface)_64%)] p-4 shadow-md lg:flex-row lg:items-center lg:justify-between lg:gap-8 lg:bg-[linear-gradient(100deg,color-mix(in_oklab,var(--tone)_10%,var(--surface)),var(--surface)_48%)] lg:px-6 lg:py-5"
    >
      <div className="flex min-w-0 items-center gap-3">
        <span className="grid size-11 flex-none place-items-center rounded-[14px] bg-[linear-gradient(145deg,color-mix(in_oklab,var(--tone),#fff_12%),color-mix(in_oklab,var(--tone),#000_18%))] text-white shadow-[0_6px_16px_-8px_var(--tone)] [--icon:22px]">
          {on ? <ShieldCheck aria-hidden /> : <ShieldX aria-hidden />}
        </span>
        <div className="flex min-w-0 flex-col gap-0.5">
          <h2 id="guard-h" className="flex items-center gap-2.5 text-lg font-[650] tracking-[-0.015em]">
            Credentials guard
            <span className="inline-flex h-6 items-center gap-1.5 rounded-full bg-[color-mix(in_oklab,var(--tone)_15%,transparent)] pr-2.5 pl-2 text-xs font-semibold text-tone-ink">
              <StatusDot tone={on ? "green" : "red"} className="size-1.5" />
              {on ? "On" : "Off"}
            </span>
          </h2>
          <p className="flex items-center gap-1 text-sm text-ink-3">
            Every tool call · <span className="num">{credCapable.length}</span>{" "}
            {credCapable.length === 1 ? "exception" : "exceptions"}
            <InfoTip label="The exception">
              One unchained call of a credential-capable CLI
              {credCapable.length ? ` (${credCapable.map(commandName).join(", ")})` : ""} may receive a
              credential path as an argument. The CLI reads the key itself.
            </InfoTip>
          </p>
        </div>
      </div>
      <div className="grid grid-cols-3 lg:flex-none lg:grid-cols-[repeat(3,auto)]">
        <GuardFact
          value={
            <span className="num text-[17px]">
              {guard.protectedPaths.length + guard.protectedFiles.length}
            </span>
          }
        >
          protected rules
        </GuardFact>
        <GuardFact value={globalInstalled ? "Installed" : "Not installed"} ok={globalInstalled}>
          global hook
        </GuardFact>
        <GuardFact value="Scrubbed" ok>
          environment
        </GuardFact>
      </div>
    </section>
  );
}

function GuardFact({ value, ok, children }: { value: ReactNode; ok?: boolean; children: ReactNode }) {
  const Icon = ok === undefined ? null : ok ? CircleCheck : TriangleAlert;
  return (
    <div className="flex min-w-0 flex-col gap-0.5 px-3 py-0.5 first:pl-0 [&+&]:shadow-[inset_1px_0_0_var(--hairline)] lg:px-8 lg:last:pr-2">
      <b className="flex items-center gap-1.5 text-base font-[620] tracking-[-0.01em] text-ink [--icon:15px]">
        {Icon && <Icon aria-hidden className={ok ? "text-green-ink" : "text-amber-ink"} />}
        {value}
      </b>
      <span className="truncate text-xs text-ink-3">{children}</span>
    </div>
  );
}

const PREVIEW = { paths: 4, files: 8 };

/** What is protected (mock .protect): folders, file patterns, allowed exceptions, and a "test a path" box. */
export function ProtectedCard({ guard }: { guard: GuardConfig }) {
  const [editing, setEditing] = useState(false);
  return (
    <section aria-labelledby="prot-h" className="flex min-w-0 flex-col gap-3">
      <div className="flex min-h-8 items-center justify-between gap-3">
        <h2 id="prot-h" className="text-lg font-[650] tracking-[-0.015em]">
          Protected
        </h2>
        <Button size="sm" variant="ghost" onClick={() => setEditing(true)}>
          <Pencil aria-hidden />
          Edit
        </Button>
      </div>
      <Card className="flex flex-col gap-6">
        <PathGroup icon={FolderLock} label="Folders" items={guard.protectedPaths} preview={PREVIEW.paths} />
        <PathGroup
          icon={FileKey}
          label="File patterns"
          items={guard.protectedFiles}
          preview={PREVIEW.files}
        />
        <PathGroup
          icon={CircleCheck}
          label="Allowed"
          items={guard.allowPaths}
          preview={PREVIEW.files}
          allowed
        />
        <TestPath />
      </Card>
      <EditGuardPanel guard={guard} open={editing} onOpenChange={setEditing} />
    </section>
  );
}

function PathGroup({
  icon: Icon,
  label,
  items,
  preview,
  allowed,
}: {
  icon: LucideIcon;
  label: string;
  items: string[];
  preview: number;
  allowed?: boolean;
}) {
  const [all, setAll] = useState(false);
  const shown = all ? items : items.slice(0, preview);
  const chip =
    "inline-flex h-7 max-w-full items-center truncate rounded-full px-[11px] font-mono text-[12px] font-medium tracking-[-0.01em]";
  return (
    <div className="flex min-w-0 flex-col gap-2.5">
      <span className="flex items-center gap-1.5 text-xs font-[550] text-ink-3 [--icon:14px]">
        <Icon aria-hidden />
        {label} <span className="num text-ink-2">{items.length}</span>
      </span>
      <div className="flex min-w-0 flex-wrap gap-1.5">
        {items.length === 0 && <span className="text-sm text-ink-3">None</span>}
        {shown.map((p) => (
          <code
            key={p}
            data-tone={allowed ? "green" : undefined}
            className={cn(
              chip,
              allowed
                ? "bg-[color-mix(in_oklab,var(--tone)_13%,transparent)] text-tone-ink"
                : "bg-fill text-ink",
            )}
          >
            {p}
          </code>
        ))}
        {items.length > shown.length && (
          <button
            type="button"
            onClick={() => setAll(true)}
            className={cn(
              chip,
              "hit-44 font-sans font-semibold text-ink-2 shadow-[inset_0_0_0_1px_var(--hairline)] hover:bg-fill hover:text-ink",
            )}
          >
            +{items.length - shown.length} more
          </button>
        )}
      </div>
    </div>
  );
}

/** Dry-run: would the guard let an agent read this path? (POST /api/guard/check as a Read call.) */
function TestPath() {
  const id = useId();
  const [path, setPath] = useState("");
  const check = useCheckGuard();
  const run = () => path.trim() && check.mutate({ toolName: "Read", input: { file_path: path.trim() } });
  const verdict = check.data;
  return (
    <div className="flex flex-col items-start gap-2.5 pt-6 shadow-[inset_0_1px_0_var(--hairline)]">
      <label htmlFor={id} className="flex items-center gap-1.5 text-xs font-[550] text-ink-3 [--icon:14px]">
        <ScanSearch aria-hidden />
        Test a path
      </label>
      <div className="flex w-full items-center gap-2">
        <Input
          id={id}
          value={path}
          onChange={(e) => {
            setPath(e.target.value);
            check.reset();
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              run();
            }
          }}
          placeholder="~/creds/asc/AuthKey.p8"
          spellCheck={false}
          autoComplete="off"
          className="flex-1 font-mono text-[13px]"
        />
        <Button onClick={run} disabled={!path.trim() || check.isPending}>
          Test
        </Button>
      </div>
      <div role="status" className="contents">
        {verdict && (
          <span
            data-tone={verdict.allowed ? "green" : "red"}
            className="inline-flex min-h-6 max-w-full items-center gap-1.5 rounded-full bg-[color-mix(in_oklab,var(--tone)_15%,transparent)] py-0.5 pr-2.5 pl-2 text-xs font-semibold text-tone-ink [--icon:13px]"
          >
            {verdict.allowed ? <ShieldCheck aria-hidden /> : <ShieldX aria-hidden />}
            <span className="min-w-0">
              {verdict.allowed ? "Allowed" : `Blocked · ${verdict.reason ?? "protected"}`}
            </span>
          </span>
        )}
        {check.isError && <span className="text-xs text-red-ink">{errorMessage(check.error)}</span>}
      </div>
    </div>
  );
}

const lines = (text: string) =>
  text
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);

/** Edit the guard's lists, one entry per line (PATCH /api/guard). */
function EditGuardPanel({
  guard,
  open,
  onOpenChange,
}: {
  guard: GuardConfig;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const formId = useId();
  const update = useUpdateGuard();
  return (
    <ResponsivePanel
      open={open}
      onOpenChange={onOpenChange}
      title="Protected"
      sub="One entry per line · globs allowed"
      tall
      footer={
        <>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <span className="flex-1" />
          <Button type="submit" form={formId} variant="primary" disabled={update.isPending}>
            Save
          </Button>
        </>
      }
    >
      <form
        id={formId}
        className="flex flex-col gap-5"
        onSubmit={(e) => {
          e.preventDefault();
          const data = new FormData(e.currentTarget);
          const list = (name: string) => lines(String(data.get(name) ?? ""));
          update.mutate(
            {
              protectedPaths: list("protectedPaths"),
              protectedFiles: list("protectedFiles"),
              allowPaths: list("allowPaths"),
              passEnv: list("passEnv"),
            },
            { onSuccess: () => onOpenChange(false) },
          );
        }}
      >
        <GuardList
          id={`${formId}-paths`}
          name="protectedPaths"
          label="Folders and files"
          value={guard.protectedPaths}
        />
        <GuardList
          id={`${formId}-files`}
          name="protectedFiles"
          label="File patterns (anywhere)"
          value={guard.protectedFiles}
        />
        <GuardList
          id={`${formId}-allow`}
          name="allowPaths"
          label="Allowed exceptions"
          value={guard.allowPaths}
        />
        <GuardList
          id={`${formId}-env`}
          name="passEnv"
          label="Secret-looking env vars agents still get"
          value={guard.passEnv}
        />
      </form>
    </ResponsivePanel>
  );
}

function GuardList({ id, name, label, value }: { id: string; name: string; label: string; value: string[] }) {
  return (
    <Field label={label} htmlFor={id}>
      <Textarea
        id={id}
        name={name}
        rows={4}
        defaultValue={value.join("\n")}
        spellCheck={false}
        className="font-mono text-[13px]"
      />
    </Field>
  );
}
