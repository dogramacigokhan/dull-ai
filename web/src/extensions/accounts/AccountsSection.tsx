import { ACCOUNT_NAME_MAX, MAIN_ACCOUNT_NAME } from "@shared/extensions/accounts/accounts";
import type { ClaudeAccount } from "@shared/extensions/accounts/types";
import { Ellipsis, LogIn, Pencil, Plus, RefreshCw, Sparkles, Trash2, UserRound } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";
import { HelpButton } from "@/components/guide/HelpButton";
import { IconChip } from "@/components/IconChip";
import { ResponsivePanel } from "@/components/ResponsivePanel";
import { StatusDot } from "@/components/StatusDot";
import { Tag } from "@/components/Tag";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  EXTRA_ROLE_TEXT,
  isMainAccount,
  keepsReserve,
  limitText,
  LOGIN,
  MAIN_ROLE_TEXT,
  signInEnd,
  whoLine,
} from "./accounts";
import { useNow } from "@/lib/useNow";
import { AddAccountPanel } from "./AddAccountPanel";
import { useCheckAccount, useDeleteAccount, useUpdateAccount } from "./api";
import { Group, RenameForm } from "@/features/settings";

/**
 * Settings → Claude accounts: the main login (found automatically), then each extra account with its status (red "At
 * its limit · resets 17:00" while a logged-in account is at its plan limit), email · plan, Main's role and reserve
 * (keepsReserve) or an extra's note that Main does its pages and connectors, whether it is in Auto (2+ accounts), sign-in
 * end, folder and setup issues, and a menu. "Add an account" opens the panel (a fresh one per opening;
 * "Log in…" opens it at the login step), then the notice on using only your own accounts (the same words as
 * docs/guide/claude-accounts.md, which the "?" opens). Hidden on a server older than accounts.
 */
export function AccountsSection({ accounts, dataDir }: { accounts: ClaudeAccount[]; dataDir: string }) {
  const now = useNow(60_000);
  const [panel, setPanel] = useState<{ n: number; open: boolean; loginFor: string | null }>({
    n: 0,
    open: false,
    loginFor: null,
  });
  if (accounts.length === 0) return null;
  const reserve = keepsReserve(accounts, now);
  const openPanel = (loginFor: string | null) => setPanel((p) => ({ n: p.n + 1, open: true, loginFor }));

  return (
    <Group
      id="g-accounts"
      title={
        <>
          Claude accounts
          <HelpButton guide="claude-accounts" />
        </>
      }
    >
      {accounts.map((a) => (
        <AccountRow
          key={a.id}
          account={a}
          reserve={reserve && isMainAccount(a)}
          several={accounts.length >= 2}
          now={now}
          onLogin={() => openPanel(a.id)}
        />
      ))}
      <button
        type="button"
        onClick={() => openPanel(null)}
        className="relative flex min-h-14 w-full items-center gap-3 px-4 py-2.5 text-left transition-colors duration-(--dur-1) [--row-inset:58px] hover:bg-fill"
      >
        <IconChip icon={Plus} size="sm" />
        <span className="flex min-w-0 flex-col gap-px">
          <span className="text-[15px] font-[550]">Add an account</span>
          <span className="truncate text-[13px] text-ink-3">Another Claude login for your tasks</span>
        </span>
      </button>
      <p className="relative px-4 py-3 text-[13px] text-ink-3">
        Use only Claude accounts that are your own, never share one, and follow Anthropic&apos;s{" "}
        <PolicyLink href="https://www.anthropic.com/legal/consumer-terms">Consumer Terms</PolicyLink> and{" "}
        <PolicyLink href="https://code.claude.com/docs/en/legal-and-compliance">
          Claude Code&apos;s usage policy
        </PolicyLink>
        , including their usage limits. Dull isn&apos;t affiliated with Anthropic; how you use your accounts
        is your responsibility.
      </p>
      {panel.n > 0 && (
        <AddAccountPanel
          key={panel.n}
          open={panel.open}
          onOpenChange={(open) => setPanel((p) => ({ ...p, open }))}
          loginFor={panel.loginFor}
          accounts={accounts}
          dataDir={dataDir}
        />
      )}
    </Group>
  );
}

/** A link in the notice, styled like the guides' inline links; opens in a new tab. */
function PolicyLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="font-[550] text-ink-2 underline decoration-ink-4 decoration-1 underline-offset-2 hover:text-ink hover:decoration-ink-2"
    >
      {children}
    </a>
  );
}

/** several: 2+ accounts (the Auto line shows only then). */
function AccountRow({
  account: a,
  reserve,
  several,
  now,
  onLogin,
}: {
  account: ClaudeAccount;
  reserve: boolean;
  several: boolean;
  now: Date;
  onLogin: () => void;
}) {
  const [renaming, setRenaming] = useState(false);
  const check = useCheckAccount();
  const main = isMainAccount(a);
  const login = LOGIN[a.status.login];
  const limit = a.status.login === "ok" ? limitText(a, now) : null;
  const tone = limit ? "red" : login.tone;
  const problem = tone === "amber" || tone === "red";
  const who = whoLine(a.status);
  const ends = signInEnd(a.status.loginExpiresAt, now);
  const issues = a.status.issues.length;

  return (
    <div className="relative flex min-w-0 items-start gap-3 px-4 py-3 [--row-inset:58px]">
      <IconChip icon={UserRound} size="sm" className="mt-0.5" />
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        {renaming ? (
          <AccountRename account={a} onDone={() => setRenaming(false)} />
        ) : (
          <span className="flex min-w-0 items-center gap-2">
            <span className="truncate text-[15px] font-[550]">{a.name}</span>
            {main && a.name !== MAIN_ACCOUNT_NAME && <Tag>{MAIN_ACCOUNT_NAME}</Tag>}
          </span>
        )}
        <span
          data-tone={problem ? tone : undefined}
          className={
            problem
              ? "flex min-w-0 items-center gap-1.5 text-[13px] text-tone-ink"
              : "flex min-w-0 items-center gap-1.5 text-[13px] text-ink-2"
          }
        >
          <StatusDot tone={tone} live={login.live} />
          <span className="truncate" title={a.status.error ?? undefined}>
            {limit ??
              (a.status.login === "error" && a.status.error
                ? `${login.label} · ${a.status.error}`
                : login.label)}
          </span>
        </span>
        {who ? (
          <span className="truncate text-[13px] text-ink-2">{who}</span>
        ) : (
          main && (
            <span className="truncate text-[13px] text-ink-3">This computer&apos;s own Claude login</span>
          )
        )}
        {reserve && <span className="text-[13px] text-ink-3">{MAIN_ROLE_TEXT}</span>}
        {!main && <span className="text-[13px] text-ink-3">{EXTRA_ROLE_TEXT}</span>}
        {several && <span className="text-[13px] text-ink-3">{autoLine(a)}</span>}
        {ends && (
          <span
            data-tone={ends.warn ? "amber" : undefined}
            className={ends.warn ? "text-[13px] text-tone-ink" : "text-[13px] text-ink-3"}
          >
            {ends.text}
          </span>
        )}
        {a.configDir && (
          <span className="truncate font-mono text-[12px] text-ink-3" title={a.configDir}>
            {a.configDir}
          </span>
        )}
        {issues > 0 && (
          <span className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-[13px]">
            <span className="text-amber-ink">
              {issues} shared {issues === 1 ? "file needs" : "files need"} repair
            </span>
            <Button size="sm" disabled={check.isPending} onClick={() => check.mutate(a.id)}>
              Repair
            </Button>
          </span>
        )}
      </div>
      <AccountMenu
        account={a}
        checking={check.isPending}
        onCheck={() => check.mutate(a.id)}
        onRename={() => setRenaming(true)}
        onLogin={onLogin}
      />
    </div>
  );
}

/** The row's Auto line: an extra outside Auto runs only the tasks pinned to it (Main stays the fallback for the rest). */
const autoLine = (a: ClaudeAccount) =>
  a.useInAuto ? "In Auto" : isMainAccount(a) ? "Not in Auto" : "Not in Auto · only tasks pinned to it";

function AccountRename({ account, onDone }: { account: ClaudeAccount; onDone: () => void }) {
  const rename = useUpdateAccount(account.id);
  return (
    <RenameForm
      name={account.name}
      label="Account name"
      maxLength={ACCOUNT_NAME_MAX}
      saving={rename.isPending}
      onSave={(name) => rename.mutate({ name }, { onSuccess: onDone })}
      onDone={onDone}
    />
  );
}

/**
 * Rename · Check again · Use in Auto (turning it on asks first: Auto then moves tasks to the account, also at another
 * account's limit; LEGAL.md) · Log in… (a logged-out extra) · Remove… (extras; a second tap confirms, the menu stays open).
 */
function AccountMenu({
  account: a,
  checking,
  onCheck,
  onRename,
  onLogin,
}: {
  account: ClaudeAccount;
  checking: boolean;
  onCheck: () => void;
  onRename: () => void;
  onLogin: () => void;
}) {
  const [confirm, setConfirm] = useState(false);
  const [askAuto, setAskAuto] = useState(false);
  const update = useUpdateAccount(a.id);
  const remove = useDeleteAccount(a.id);
  // Rename focuses its field: don't hand the focus back to the menu button.
  const keepFocus = useRef(false);
  const main = isMainAccount(a);
  const inAuto =
    update.isPending && update.variables.useInAuto !== undefined ? update.variables.useInAuto : a.useInAuto;

  return (
    <>
      <DropdownMenu onOpenChange={(open) => !open && setConfirm(false)}>
        <DropdownMenuTrigger asChild>
          <Button size="icon-sm" aria-label={`Actions for ${a.name}`} className="-mr-1.5 bg-fill">
            <Ellipsis aria-hidden />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="end"
          onCloseAutoFocus={(e) => {
            if (keepFocus.current) e.preventDefault();
            keepFocus.current = false;
          }}
        >
          <DropdownMenuItem
            onSelect={() => {
              keepFocus.current = true;
              onRename();
            }}
          >
            <Pencil aria-hidden />
            Rename
          </DropdownMenuItem>
          <DropdownMenuItem disabled={checking} onSelect={onCheck}>
            <RefreshCw aria-hidden />
            Check again
          </DropdownMenuItem>
          <DropdownMenuCheckboxItem
            checked={inAuto}
            disabled={update.isPending}
            onCheckedChange={(on) => {
              if (on !== true) update.mutate({ useInAuto: false });
              else {
                keepFocus.current = true;
                setAskAuto(true);
              }
            }}
          >
            <Sparkles aria-hidden />
            Use in Auto
          </DropdownMenuCheckboxItem>
          {!main && a.status.login === "logged_out" && (
            <DropdownMenuItem onSelect={onLogin}>
              <LogIn aria-hidden />
              Log in…
            </DropdownMenuItem>
          )}
          {!main && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                variant="destructive"
                disabled={remove.isPending}
                onSelect={(e) => {
                  if (!confirm) {
                    e.preventDefault();
                    setConfirm(true);
                  } else remove.mutate();
                }}
              >
                <Trash2 aria-hidden />
                {confirm ? "Tap again to remove" : "Remove…"}
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      <ResponsivePanel
        open={askAuto}
        onOpenChange={setAskAuto}
        title={`Use ${a.name} in Auto?`}
        footer={
          <>
            <Button variant="ghost" onClick={() => setAskAuto(false)}>
              Cancel
            </Button>
            <span className="flex-1" />
            <Button
              variant="primary"
              disabled={update.isPending}
              onClick={() => update.mutate({ useInAuto: true }, { onSuccess: () => setAskAuto(false) })}
            >
              <Sparkles aria-hidden />
              Turn on
            </Button>
          </>
        }
      >
        <p className="text-[14px] text-ink-2">
          Auto moves tasks to this account when it has more room, including when another account reaches its
          usage limit. Anthropic&apos;s terms forbid getting around their protective measures, and moving work
          because an account reached its limit may count as that. Turn this on only if your agreements with
          Anthropic, and your employer&apos;s, allow it.
        </p>
      </ResponsivePanel>
    </>
  );
}
