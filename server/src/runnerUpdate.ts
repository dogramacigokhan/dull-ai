// The update_runner tool (d-0084, docs/MACHINES.md §6) for the Dull agent (dullAgent.ts appServer) and every coordinator
// (addCoordinatorTools): a paired machine's runner updates itself from this server's bundle (bundle.ts, the boot
// snapshot) through machines.ts requestUpdate. The runner decides: it compares its running version with the server's and
// answers updating / waiting / current / off / failed. One line per machine.
import { tool } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import type { Machine } from "../../shared/types.ts";
import { addCoordinatorTools } from "./agent.ts";
import { requestUpdate, type UpdateStatus } from "./machines.ts";
import { db } from "./store.ts";
import { LOCAL_NAME } from "./util.ts";

const reply = (text: string) => ({ content: [{ type: "text" as const, text }] });

/** "Mac: updating, 0.7.0 → 0.8.0 · closing …"; one version when it stays (current, off). */
export function statusLine(name: string, s: UpdateStatus): string {
  const versions = s.to && s.to !== s.from ? `${s.from || "?"} → ${s.to}` : `on ${s.from || "?"}`;
  return `${name}: ${s.state}, ${versions}${s.detail ? ` · ${s.detail}` : ""}`;
}

/**
 * The machines a call means: one paired machine by id or name (case-insensitive), or with none named every online one.
 * A string = the answer instead (no such machine, this computer, none online).
 */
export function updateTargets(machines: Machine[], named: string | undefined): Machine[] | string {
  const want = named?.trim().toLowerCase();
  if (!want) {
    const online = machines.filter((m) => m.status === "online");
    if (online.length) return online;
    return machines.length
      ? `No paired machine is online (${machines.map((m) => `${m.name}: ${m.status}`).join(", ")}): each runner checks for an update when it connects.`
      : "No machine is paired.";
  }
  if (want === "local" || want === LOCAL_NAME.toLowerCase()) return `${LOCAL_NAME} has no runner: it is the server.`;
  const m = machines.find((x) => x.id.toLowerCase() === want || x.name.toLowerCase() === want);
  return m ? [m] : `No paired machine "${named!.trim()}". Paired: ${machines.map((x) => `${x.name} (${x.id})`).join(", ") || "none"}.`;
}

export const updateRunnerTool = () =>
  tool("update_runner",
    "Update the runner on a paired machine (e.g. the Mac) from this server's runner bundle (the runner code this server " +
    "booted with). By default it updates once nothing runs there (right away when idle). now: true updates right away and " +
    "closes the machine's running sessions (their tasks wait and resume): only when the owner asks for it. Runners 0.8.0+ " +
    "also update by themselves (on reconnect and hourly); an older one needs `dull-runner update` in Terminal there once. " +
    "One line per machine: updating, waiting (what still runs), current, off (it can't update itself there: why) or failed, " +
    "with its version → the server's.",
    {
      machine: z.string().optional().describe("A paired machine's name or id; omitted = every online paired machine"),
      now: z.boolean().optional().describe("true = right away, closing its running sessions (only when the owner asks)"),
    },
    async (a) => {
      const targets = updateTargets(db.machines, a.machine);
      if (typeof targets === "string") return reply(targets);
      const lines = await Promise.all(targets.map((m) => requestUpdate(m.id, !!a.now).then(
        (s) => statusLine(m.name, s),
        (e: Error) => `${e.message}.`,
      )));
      return reply(lines.join("\n"));
    });

// Safe at import: agent.ts never imports this module.
addCoordinatorTools(() => [updateRunnerTool()]);
