import { useId, useState } from "react";
import { toast } from "sonner";
import { Field } from "@/components/Field";
import { ResponsivePanel } from "@/components/ResponsivePanel";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { errorMessage } from "@/lib/api";
import { useChangePassword } from "./api";

/**
 * Settings → Access → Change password. Same fixed username as the login form plus current-password /
 * new-password fields, so the browser offers to update the saved password. Nothing is kept after closing.
 */
export function PasswordPanel({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <ResponsivePanel
      open={open}
      onOpenChange={onOpenChange}
      title="Change password"
      sub="Every other device is signed out; this one stays signed in"
    >
      <PasswordForm onDone={() => onOpenChange(false)} />
    </ResponsivePanel>
  );
}

function PasswordForm({ onDone }: { onDone: () => void }) {
  const id = useId();
  const [current, setCurrent] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const change = useChangePassword();
  const mismatch = confirm !== "" && confirm !== password;
  const ready = current !== "" && password !== "" && confirm === password && !change.isPending;

  return (
    <form
      method="post"
      action="/api/auth/password"
      className="flex flex-col gap-5"
      onSubmit={(e) => {
        e.preventDefault();
        if (!ready) return;
        change.mutate(
          { current, password },
          {
            onSuccess: () => {
              toast.success("Password changed · other devices are signed out");
              onDone();
            },
          },
        );
      }}
    >
      <label className="sr-only">
        Username
        <input type="text" name="username" autoComplete="username" value="dull" readOnly tabIndex={-1} />
      </label>
      <Field label="Current password" htmlFor={`${id}-current`}>
        <Input
          id={`${id}-current`}
          type="password"
          name="current-password"
          autoComplete="current-password"
          required
          value={current}
          onChange={(e) => setCurrent(e.target.value)}
        />
      </Field>
      <Field label="New password" htmlFor={`${id}-new`} hint="At least 8 characters">
        <Input
          id={`${id}-new`}
          type="password"
          name="new-password"
          autoComplete="new-password"
          required
          minLength={8}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
      </Field>
      <Field label="Confirm new password" htmlFor={`${id}-confirm`}>
        <Input
          id={`${id}-confirm`}
          type="password"
          name="confirm-password"
          autoComplete="new-password"
          required
          minLength={8}
          aria-invalid={mismatch || undefined}
          value={confirm}
          onChange={(e) => setConfirm(e.target.value)}
        />
      </Field>
      {(mismatch || change.isError) && (
        <p role="alert" className="text-sm text-red-ink">
          {mismatch ? "The new passwords don't match." : errorMessage(change.error)}
        </p>
      )}
      <div className="flex items-center gap-3">
        <Button variant="ghost" onClick={onDone}>
          Cancel
        </Button>
        <span className="flex-1" />
        <Button type="submit" variant="primary" disabled={!ready}>
          {change.isPending ? "Changing…" : "Change password"}
        </Button>
      </div>
    </form>
  );
}
