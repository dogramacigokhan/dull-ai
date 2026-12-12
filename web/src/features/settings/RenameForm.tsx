import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

/** The inline rename of a settings row: Save calls `onSave` with the trimmed name; an unchanged or empty name just closes. */
export function RenameForm({
  name: current,
  label,
  maxLength,
  saving,
  onSave,
  onDone,
}: {
  name: string;
  label: string;
  maxLength: number;
  saving: boolean;
  onSave: (name: string) => void;
  onDone: () => void;
}) {
  const [name, setName] = useState(current);
  return (
    <form
      className="flex min-w-0 items-center gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        const next = name.trim();
        if (!next || next === current) return onDone();
        onSave(next);
      }}
    >
      <Input
        aria-label={label}
        autoFocus
        maxLength={maxLength}
        value={name}
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => e.key === "Escape" && onDone()}
        className="min-h-9 py-1.5 text-[15px]"
      />
      <Button size="sm" type="submit" variant="primary" disabled={!name.trim() || saving}>
        Save
      </Button>
      <Button size="sm" variant="ghost" onClick={onDone}>
        Cancel
      </Button>
    </form>
  );
}
