import { ACCOUNT_NAME_MAX, FOLDER_CHARS_TEXT, plainFolder } from "@shared/extensions/accounts/accounts";
import type { ClaudeAccount, CreateAccountBody } from "@shared/extensions/accounts/types";
import type { UseMutationResult } from "@tanstack/react-query";
import { Check, RefreshCw } from "lucide-react";
import { useEffect, useId, useState, type ReactNode } from "react";
import { CommandLine } from "@/components/CommandLine";
import { Field } from "@/components/Field";
import { IconChip } from "@/components/IconChip";
import { ResponsivePanel } from "@/components/ResponsivePanel";
import { Segmented } from "@/components/Segmented";
import { StatusDot } from "@/components/StatusDot";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  folderFor,
  freshest,
  LOGIN,
  loginCommands,
  ODD_FOLDER_TEXT,
  serverOnWindows,
  type LoginShell,
} from "./accounts";
import { ApiError, errorMessage } from "@/lib/api";
import { capitalize } from "@/lib/format";
import { useAccountStatus, useCheckAccount, useCreateAccount } from "./api";
import { Step } from "@/features/settings";

const POLL_MS = 5000;
const SHELLS = [
  { value: "posix", label: "macOS / Linux" },
  { value: "powershell", label: "Windows (PowerShell)" },
] as const satisfies readonly { value: LoginShell; label: string }[];
const notFound = (e: unknown) => e instanceof ApiError && e.status === 404;

/**
 * Add an account in numbered steps: 1 name and folder, Create (the server prepares the folder and reads the login),
 * 2 the login commands for the server's OS, 3 "Waiting for login…" while it reads the status every 5 s, then
 * "Logged in as …". `loginFor` opens it at step 2 for an existing account. Closing early keeps the account (its row
 * offers Log in…). Mounted with a fresh key per opening, so nothing carries over.
 */
export function AddAccountPanel({
  open,
  onOpenChange,
  loginFor,
  accounts,
  dataDir,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  loginFor: string | null;
  accounts: ClaudeAccount[];
  dataDir: string;
}) {
  const create = useCreateAccount();
  const check = useCheckAccount();
  const retry = useAccountStatus();
  const { mutateAsync: readStatus } = useAccountStatus();
  const [answer, setAnswer] = useState<ClaudeAccount | null>(null);
  const [gone, setGone] = useState(false);
  const [seen, setSeen] = useState(false);
  const id = loginFor ?? create.data?.id ?? null;
  const listed = accounts.find((a) => a.id === id);
  if (listed && !seen) setSeen(true);
  const removed = gone || (seen && !listed);
  const account = id ? freshest(listed, answer, create.data) : null;
  const waiting = open && !removed && account !== null && account.status.login !== "ok";
  const close = () => onOpenChange(false);
  const checkAgain = (a: ClaudeAccount) => {
    const handlers = {
      onSuccess: setAnswer,
      onError: (e: Error) => {
        if (notFound(e)) setGone(true);
      },
    };
    if (a.status.login === "folder_missing") check.mutate(a.id, handlers);
    else retry.mutate(a.id, handlers);
  };

  useEffect(() => {
    if (!waiting || !id) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;
    const tick = () =>
      void readStatus(id)
        .then(setAnswer, (e: unknown) => {
          if (notFound(e)) setGone(true);
        })
        .finally(() => {
          if (!stopped) timer = setTimeout(tick, POLL_MS);
        });
    timer = setTimeout(tick, POLL_MS);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [waiting, id, readStatus]);

  let body: ReactNode;
  if (removed || (loginFor && !account))
    body = <p className="text-[15px] text-ink-3">This account was removed.</p>;
  else if (account?.status.login === "ok") body = <Done account={account} onDone={close} />;
  else
    body = (
      <ol className="flex flex-col gap-5">
        {account ? (
          <>
            <Step n={1} done>
              <span className="truncate font-[550]">{account.name}</span>
              <span
                className="truncate font-mono text-[12px] text-ink-3"
                title={account.configDir ?? undefined}
              >
                {account.configDir}
              </span>
            </Step>
            <LoginSteps
              account={account}
              windows={serverOnWindows([account, ...accounts], dataDir)}
              checking={check.isPending || retry.isPending}
              onCheck={() => checkAgain(account)}
            />
          </>
        ) : (
          <>
            <Step n={1}>
              <NameAndFolder create={create} onCancel={close} />
            </Step>
            <Step n={2} muted>
              Log in
            </Step>
            <Step n={3} muted>
              Wait for the login
            </Step>
          </>
        )}
      </ol>
    );

  return (
    <ResponsivePanel
      open={open}
      onOpenChange={onOpenChange}
      title={loginFor ? `Log in to ${account?.name ?? "the account"}` : "Add an account"}
      sub="Its own Claude login, in its own folder"
    >
      {body}
    </ResponsivePanel>
  );
}

function NameAndFolder({
  create,
  onCancel,
}: {
  create: UseMutationResult<ClaudeAccount, Error, CreateAccountBody>;
  onCancel: () => void;
}) {
  const uid = useId();
  const [name, setName] = useState("");
  // null = follow the name until the owner edits the folder
  const [folder, setFolder] = useState<string | null>(null);
  const configDir = folder ?? folderFor(name);
  const oddFolder = configDir.trim() !== "" && !plainFolder(configDir.trim());
  const ready = name.trim() !== "" && configDir.trim() !== "" && !oddFolder && !create.isPending;

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (ready) create.mutate({ name: name.trim(), configDir: configDir.trim() });
      }}
    >
      <span className="font-[550]">Name and folder</span>
      <Field label="Name" htmlFor={`${uid}-name`}>
        <Input
          id={`${uid}-name`}
          autoComplete="off"
          maxLength={ACCOUNT_NAME_MAX}
          placeholder="Work"
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
      </Field>
      <Field
        label="Folder"
        htmlFor={`${uid}-folder`}
        hint="Dull links your settings, skills and sessions into it."
      >
        <Input
          id={`${uid}-folder`}
          autoComplete="off"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          className="font-mono text-[14px]"
          value={configDir}
          onChange={(e) => setFolder(e.target.value)}
        />
      </Field>
      {oddFolder ? (
        <p role="alert" className="text-sm text-red-ink">
          {FOLDER_CHARS_TEXT}
        </p>
      ) : (
        create.isError && (
          <p role="alert" className="text-sm text-red-ink">
            {errorMessage(create.error)}
          </p>
        )
      )}
      <p className="text-[13px] text-ink-3">
        A new account starts outside Auto: only tasks you pin to it run on it, until you turn on Use in Auto
        in its ⋯ menu.
      </p>
      <div className="flex items-center gap-3">
        <Button variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
        <span className="flex-1" />
        <Button type="submit" variant="primary" disabled={!ready}>
          {create.isPending ? "Creating…" : "Create"}
        </Button>
      </div>
    </form>
  );
}

function LoginSteps({
  account,
  windows,
  checking,
  onCheck,
}: {
  account: ClaudeAccount;
  windows: boolean;
  checking: boolean;
  onCheck: () => void;
}) {
  const [shell, setShell] = useState<LoginShell | null>(null);
  const shown = shell ?? (windows ? "powershell" : "posix");
  const commands = loginCommands(account.configDir ?? "", shown);
  const login = LOGIN[account.status.login];
  const problem = account.status.login === "folder_missing" || account.status.login === "error";

  return (
    <>
      <Step n={2}>
        {commands ? (
          <>
            <span className="flex min-h-8 flex-wrap items-center justify-between gap-x-3 gap-y-2">
              <span className="font-[550]">Log in</span>
              <Segmented
                label="The computer Dull runs on"
                value={shown}
                options={SHELLS}
                onChange={setShell}
              />
            </span>
            <span className="mt-1.5 text-[14px] text-ink-2">
              Run this in a terminal on the computer Dull runs on, then type /login, then /exit when it says
              you are logged in.
            </span>
            <div className="mt-3 flex flex-col gap-2">
              {commands.map((c, i) => (
                <CommandLine key={c} text={c} label={i === 0 ? "Copy the start command" : `Copy ${c}`} />
              ))}
            </div>
          </>
        ) : (
          <>
            <span className="font-[550]">Log in</span>
            <span className="mt-1.5 text-[14px] text-ink-2">{ODD_FOLDER_TEXT}</span>
          </>
        )}
      </Step>
      <Step n={3}>
        {problem ? (
          <span className="flex flex-col items-start gap-2">
            <span data-tone={login.tone} className="flex items-center gap-2 font-[550] text-tone-ink">
              <StatusDot tone={login.tone} />
              {login.label}
            </span>
            {account.status.error && <span className="text-[13px] text-ink-3">{account.status.error}</span>}
            <Button size="sm" disabled={checking} onClick={onCheck}>
              <RefreshCw aria-hidden />
              Check again
            </Button>
          </span>
        ) : (
          <span className="flex items-center gap-2">
            <StatusDot tone="accent" live />
            Waiting for login…
          </span>
        )}
      </Step>
    </>
  );
}

function Done({ account, onDone }: { account: ClaudeAccount; onDone: () => void }) {
  const { email, plan } = account.status;
  return (
    <div className="flex flex-col items-center gap-3 py-4 text-center">
      <IconChip icon={Check} tone="green" size="lg" />
      <p className="text-xl font-[650] tracking-[-0.015em] [overflow-wrap:anywhere]">
        {email ? `Logged in as ${email}` : `${account.name} is logged in`}
      </p>
      {plan && <p className="text-sm text-ink-3">{capitalize(plan)} plan</p>}
      <Button variant="primary" className="mt-2" onClick={onDone}>
        Done
      </Button>
    </div>
  );
}
