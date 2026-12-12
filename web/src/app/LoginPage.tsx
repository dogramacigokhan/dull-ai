import { useMutation, useQuery } from "@tanstack/react-query";
import { MonitorSmartphone, TriangleAlert } from "lucide-react";
import { useId, useState, type ReactNode } from "react";
import { useSearchParams } from "react-router";
import { Card } from "@/components/Card";
import { EmptyState } from "@/components/EmptyState";
import { Field } from "@/components/Field";
import { GuideLink, HelpButton } from "@/components/guide/HelpButton";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { api, errorMessage } from "@/lib/api";
import { safeNext } from "@/lib/nav";
import { qk } from "@/lib/queryKeys";
import { BrandMark } from "./Sidebar";

/**
 * /login: sign in with the password (the browser fills it in), or create it on the first run (only on this PC;
 * other devices are told to do that first). ?next= is where to go afterwards.
 */
export function LoginPage() {
  const status = useQuery({
    queryKey: qk.auth(),
    queryFn: ({ signal }) => api.authStatus(signal),
    retry: false,
  });
  const [params] = useSearchParams();
  const next = safeNext(params.get("next"));

  let body: ReactNode;
  if (status.isPending) body = <Skeleton className="h-48 rounded-md" />;
  else if (status.isError)
    body = (
      <EmptyState
        icon={TriangleAlert}
        tone="red"
        title="Can't reach the server"
        action={<Button onClick={() => void status.refetch()}>Retry</Button>}
      >
        {errorMessage(status.error)}
      </EmptyState>
    );
  else if (status.data.configured) body = <PasswordForm create={false} next={next} />;
  else if (status.data.canSetup) body = <PasswordForm create next={next} />;
  else
    body = (
      <EmptyState
        icon={MonitorSmartphone}
        title="No password yet"
        action={<Button onClick={() => void status.refetch()}>Check again</Button>}
      >
        Create it on the computer Dull runs on first: open <span className="font-mono">{localAddress()}</span>{" "}
        there. Then sign in here. <GuideLink guide="password">No screen there?</GuideLink>
      </EmptyState>
    );

  return (
    <main className="grid min-h-dvh place-items-center px-4 py-10">
      <Card className="flex w-full max-w-sm flex-col gap-5 p-6 lg:p-6">
        <div className="flex items-center gap-2.5 text-base font-[650] tracking-[-0.015em]">
          <BrandMark />
          Dull
        </div>
        {body}
      </Card>
    </main>
  );
}

/** This server as the computer it runs on opens it: localhost on this page's port (PORT may not be 4280). */
function localAddress(): string {
  const { protocol, port } = window.location;
  return `${protocol}//localhost${port ? `:${port}` : ""}`;
}

/**
 * A real form for password managers: a fixed username ("dull", visually hidden) + the password field(s) with
 * the right autocomplete. On success a full page load (not a router navigation), so the browser sees a finished
 * sign-in and offers to save the password.
 */
function PasswordForm({ create, next }: { create: boolean; next: string }) {
  const id = useId();
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const submit = useMutation({
    mutationFn: (pw: string) => (create ? api.setupPassword(pw) : api.login(pw)),
    gcTime: 0,
    meta: { silent: true },
    onSuccess: () => window.location.assign(next),
  });
  const busy = submit.isPending || submit.isSuccess;
  const mismatch = create && confirm !== "" && confirm !== password;
  const ready = password !== "" && !busy && (!create || confirm === password);

  return (
    <form
      method="post"
      action={create ? "/api/auth/setup" : "/api/login"}
      className="flex flex-col gap-5"
      onSubmit={(e) => {
        e.preventDefault();
        if (ready) submit.mutate(password);
      }}
    >
      <div className="flex flex-col gap-1">
        <h1 className="flex items-center gap-2 text-xl font-[680] tracking-[-0.02em]">
          {create ? "Create a password" : "Sign in"}
          {create && <HelpButton guide="password" />}
        </h1>
        <p className="text-sm text-ink-3">
          {create ? (
            "First run on this computer. Let the browser suggest a strong one and save it; you'll use it on your phone too."
          ) : (
            <>
              Your browser can fill in the saved password. <GuideLink guide="password">Forgot it?</GuideLink>
            </>
          )}
        </p>
      </div>
      <label className="sr-only">
        Username
        <input type="text" name="username" autoComplete="username" value="dull" readOnly tabIndex={-1} />
      </label>
      <Field
        label={create ? "New password" : "Password"}
        htmlFor={`${id}-pw`}
        hint={create ? "At least 8 characters" : undefined}
      >
        <Input
          id={`${id}-pw`}
          type="password"
          name="password"
          autoComplete={create ? "new-password" : "current-password"}
          required
          minLength={create ? 8 : undefined}
          autoFocus
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
      </Field>
      {create && (
        <Field label="Confirm password" htmlFor={`${id}-confirm`}>
          <Input
            id={`${id}-confirm`}
            type="password"
            name="confirm"
            autoComplete="new-password"
            required
            minLength={8}
            aria-invalid={mismatch || undefined}
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
          />
        </Field>
      )}
      {(mismatch || submit.isError) && (
        <p role="alert" className="text-sm text-red-ink">
          {mismatch ? "The passwords don't match." : errorMessage(submit.error)}
        </p>
      )}
      <Button type="submit" variant="primary" size="lg" block disabled={!ready}>
        {busy ? (create ? "Creating…" : "Signing in…") : create ? "Create password" : "Sign in"}
      </Button>
    </form>
  );
}
