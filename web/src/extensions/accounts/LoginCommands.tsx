import type { ClaudeAccount } from "@shared/extensions/accounts/types";
import { CommandLine } from "@/components/CommandLine";
import { loginCommands, ODD_FOLDER_TEXT } from "./accounts";

/**
 * The terminal commands that log an account in, each with a copy button; main has no folder of its own: plain `claude`.
 * A folder Dull won't put in a command gets ODD_FOLDER_TEXT instead.
 */
export function LoginCommands({
  account,
  windows,
}: {
  account: Pick<ClaudeAccount, "configDir">;
  windows: boolean;
}) {
  const commands = account.configDir
    ? loginCommands(account.configDir, windows ? "powershell" : "posix")
    : (["claude", "/login", "/exit"] as const);
  if (!commands) return <p className="text-[13px] text-ink-3">{ODD_FOLDER_TEXT}</p>;
  const [start, ...inside] = commands;
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <CommandLine text={start} label="Copy the start command" />
      {inside.map((c) => (
        <CommandLine key={c} text={c} label={`Copy ${c}`} />
      ))}
    </div>
  );
}
