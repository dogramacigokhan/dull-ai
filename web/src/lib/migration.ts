// Moving a started task to another computer (docs/MACHINES.md §11): where it can go and how each computer reads, whether
// it can move at all, the Migrate sheet's hints and the one-line state its Tasks row and task chat show. Pure (no React).
import { folderMachines, taskMachine } from "@shared/folders";
import type { Machine, MigrationWhen, Project, Task, TaskMigration } from "@shared/types";
import type { Tone } from "@/components/status";
import { ago, dayClock } from "./format";
import { localName, machineBlock, machineById } from "./machines";

type WhileOffline = TaskMigration["whileOffline"];

const MIGRATABLE: ReadonlySet<Task["status"]> = new Set(["running", "waiting", "queued", "paused"]);

/** Whether the coordinator is in a session the handover has to wait for (When applies); other tasks move at once. */
export const isWorking = (task: Pick<Task, "status">) =>
  task.status === "running" || task.status === "waiting";

/** How a target computer reads in the To list. Revoked / update needed can't take the task (the server refuses them). */
export type TargetState =
  | { kind: "idle" }
  | { kind: "busy"; working: number }
  | { kind: "offline"; lastSeenAt: string | null }
  | { kind: "revoked" }
  | { kind: "update" };

export interface MigrationTarget {
  machine: Machine;
  state: TargetState;
  disabled: boolean;
}

type Movable = Pick<Task, "projectId" | "machineId">;

/** The project's computers other than the one the task is on (This PC first); ids the list doesn't know are left out. */
function otherComputers(
  task: Movable,
  project: Pick<Project, "path" | "machinePaths">,
  machines: readonly Machine[],
) {
  const from = taskMachine(task);
  return folderMachines(project).flatMap((id) => {
    const m = id === from ? undefined : machines.find((x) => x.id === id);
    return m ? [m] : [];
  });
}

const refuses = (m: Machine) => m.status === "revoked" || m.update === "needed";

function targetState(
  m: Machine,
  tasks: readonly Pick<Task, "projectId" | "machineId" | "status">[],
): TargetState {
  if (m.status === "revoked") return { kind: "revoked" };
  if (m.update === "needed") return { kind: "update" };
  if (m.status === "offline") return { kind: "offline", lastSeenAt: m.lastSeenAt };
  // working = running there (shared/folders machineWorking)
  const working = tasks.filter((t) => t.status === "running" && taskMachine(t) === m.id).length;
  return working > 0 ? { kind: "busy", working } : { kind: "idle" };
}

/** The To rows: every computer the project has a folder on except the task's own. */
export function migrationTargets(
  task: Movable,
  project: Pick<Project, "path" | "machinePaths">,
  machines: readonly Machine[],
  tasks: readonly Pick<Task, "projectId" | "machineId" | "status">[],
): MigrationTarget[] {
  return otherComputers(task, project, machines).map((machine) => ({
    machine,
    state: targetState(machine, tasks),
    disabled: refuses(machine),
  }));
}

/** The pre-selected target: the first idle one, else the first online, else the first that takes tasks at all. */
export function defaultTarget(targets: readonly MigrationTarget[]): MigrationTarget | undefined {
  return (
    targets.find((t) => t.state.kind === "idle") ??
    targets.find((t) => t.state.kind === "busy") ??
    targets.find((t) => !t.disabled)
  );
}

/** A target's status line in the To list, with its dot's tone. */
export function targetStatus(state: TargetState, now: Date): { label: string; tone: Tone } {
  switch (state.kind) {
    case "idle":
      return { label: "Idle", tone: "green" };
    case "busy":
      return { label: `${state.working} ${state.working === 1 ? "task" : "tasks"} working`, tone: "accent" };
    case "offline":
      return {
        label: state.lastSeenAt ? `Offline · seen ${ago(state.lastSeenAt, now)}` : "Offline",
        tone: "neutral",
      };
    case "revoked":
      return { label: "Revoked", tone: "red" };
    case "update":
      return { label: "Update needed", tone: "amber" };
  }
}

/**
 * A task's migration item (Run header menu, task panel icon): cancel = "Cancel migration" (every phase but moving: the
 * session is closing then); move = "Migrate to Mac…" (opens the sheet); blocked = the same item disabled, with why in a
 * few words, plus `fix` (opens the project's edit panel) when a folder is all it lacks.
 */
export type MigrateItem =
  | { kind: "cancel" }
  | { kind: "move"; label: string }
  | { kind: "blocked"; label: string; reason: string; fix?: { projectId: string; label: string } };

const toLabel = (computers: readonly Machine[]) =>
  computers.length === 1 && computers[0] ? `Migrate to ${computers[0].name}…` : "Migrate to…";

/**
 * The migration item of a started task that may move (running / waiting / queued / paused, no migration yet), blocked
 * when it can't; null = no item: not such a task, a migration in its moving phase, or no other computer at all (paired
 * and not revoked). Mirrors the server's checks (server/src/migration.ts migrationFor).
 */
export function migrateItem(
  task: Movable & Pick<Task, "status" | "startedAt" | "migration">,
  project: Pick<Project, "id" | "path" | "machinePaths" | "self"> | undefined,
  machines: readonly Machine[],
): MigrateItem | null {
  if (task.migration) return task.migration.phase === "moving" ? null : { kind: "cancel" };
  if (!task.startedAt || !MIGRATABLE.has(task.status)) return null;
  if (task.projectId && !project) return null; // a project the list doesn't know (yet)
  const from = taskMachine(task);
  const others = machines.filter((m) => m.id !== from && m.status !== "revoked");
  if (!others.length) return null;
  const blocked = (reason: string, to = others): MigrateItem => ({
    kind: "blocked",
    label: toLabel(to),
    reason,
  });
  if (!project) return blocked(`No project: ${localName(machines)} only`);
  if (project.self) return blocked(`Dull runs on ${localName(machines)} only`);
  const targets = otherComputers(task, project, machines);
  const open = targets.filter((m) => !refuses(m));
  if (open.length) return { kind: "move", label: toLabel(open) };
  // its folders elsewhere are all on computers that can't take tasks
  const [only] = targets;
  if (only && targets.length === 1)
    return blocked(
      only.status === "revoked" ? `${only.name} is revoked` : `${only.name} needs a runner update`,
      targets,
    );
  if (targets.length) return blocked("Runner update or re-pairing needed", targets);
  // no folder on any other computer: the fix opens the project's edit panel
  const one = others.length === 1 ? others[0] : undefined;
  return {
    kind: "blocked",
    label: toLabel(others),
    reason: one ? `No folder on ${one.name}` : "No folder on other computers",
    fix: { projectId: project.id, label: one ? `Set folder on ${one.name}…` : "Set folders…" },
  };
}

// ---------- the sheet ----------

/** When's options; "Next step" only for a task with steps. */
export function whenOptions(hasSteps: boolean): { value: MigrationWhen; label: string }[] {
  return [
    { value: "now", label: "Now" },
    { value: "agents", label: "After sub-agents" },
    { value: "opportunity", label: "Next opportunity" },
    ...(hasSteps ? [{ value: "step" as const, label: "Next step" }] : []),
    { value: "milestone", label: "Next milestone" },
  ];
}

/** The one hint under When for the picked option; `stepTitle` = the step being worked on (+ `more` parallel ones). */
export function whenHint(when: MigrationWhen, stepTitle?: string, more = 0): string {
  switch (when) {
    case "now":
      return "Running sub-agents save their notes, then stop; the agent hands over now (the app steps in after 2 min).";
    case "agents":
      return "Running sub-agents finish first (no new ones start); then the agent hands over.";
    case "opportunity":
      return "The agent picks a clean moment.";
    case "step":
      // parallel steps (docs/PARALLEL.md): the first one's title + how many more run with it
      return stepTitle
        ? `After “${stepTitle}”${more > 0 ? ` and ${more} more` : ""}.`
        : "When the current step ends.";
    case "milestone":
      return "At the agent's next progress report.";
  }
}

/**
 * The "Until <X> is online" options (`name` = X): a working task pauses or keeps running; a queued / paused one moves now
 * and waits on X, or stays here.
 */
export function untilOptions(working: boolean, name: string): { value: WhileOffline; label: string }[] {
  return working
    ? [
        { value: "pause", label: "Pause the task" },
        { value: "keep", label: "Keep running" },
      ]
    : [
        { value: "pause", label: `Wait on ${name}` },
        { value: "keep", label: "Stay here" },
      ];
}

const AT: Record<MigrationWhen, string> = {
  now: "now",
  agents: "after the running sub-agents",
  opportunity: "at a clean moment",
  step: "at the next step",
  milestone: "at the next milestone",
};

/** The one hint under "Until <X> is online" for the picked option (`name` = X). */
export function untilHint(
  choice: WhileOffline,
  { name, when, working }: { name: string; when: MigrationWhen; working: boolean },
): string {
  if (!working)
    return choice === "pause"
      ? `Moves now, then waits for ${name}.`
      : `Stays here; moves once ${name} is online.`;
  if (choice === "pause") return `Hands over ${AT[when]}, then waits for ${name}.`;
  return `Works on here; migrates ${when === "now" ? "" : `${AT[when]} `}once ${name} is online.`;
}

// ---------- state ----------

export interface MigrationLine {
  text: string;
  /** The Tasks row's compact text; `text` is the Run strip's. */
  short: string;
  tone: Tone;
  cancelable: boolean;
}

const SCHEDULED_AT: Record<MigrationWhen, string> = {
  now: "now",
  agents: "after the running sub-agents",
  opportunity: "at the agent's next clean moment",
  step: "at the next step",
  milestone: "at the next milestone",
};

const SHORT_WHEN: Record<MigrationWhen, string> = {
  now: "now",
  agents: "after sub-agents",
  opportunity: "when ready",
  step: "next step",
  milestone: "next milestone",
};

/** The task's migration in one line (Tasks row note, task chat strip); null without one. */
export function migrationLine(
  task: Pick<Task, "migration">,
  machines: readonly Machine[],
  now: Date,
): MigrationLine | null {
  const m = task.migration;
  if (!m) return null;
  const to = machineById(m.to, machines);
  const name = to.name;
  const away = machineBlock(to) !== null;
  switch (m.phase) {
    case "scheduled": {
      const waits = m.whileOffline === "keep" && away;
      return {
        text: `Migrate to ${name} · ${waits ? `waits for ${name} to come online` : SCHEDULED_AT[m.when]}`,
        short: waits ? `Migrate to ${name} · once online` : `Migrate to ${name} · ${SHORT_WHEN[m.when]}`,
        tone: "neutral",
        cancelable: true,
      };
    }
    case "handover": {
      const text = m.interrupted
        ? `Migrating to ${name} · interrupted for the handover`
        : m.stepInAt
          ? `Migrating to ${name} · handing over · app steps in ${dayClock(m.stepInAt, now)}`
          : m.when === "opportunity" || m.when === "agents"
            ? `Migrate to ${name} · ${SCHEDULED_AT[m.when]}`
            : `Migrating to ${name} · handing over`;
      const short =
        (m.when === "opportunity" || m.when === "agents") && !m.stepInAt && !m.interrupted
          ? `Migrate to ${name} · ${SHORT_WHEN[m.when]}`
          : `Migrating to ${name} · handover`;
      return { text, short, tone: "accent", cancelable: true };
    }
    case "moving":
      return {
        text: `Migrating to ${name}…`,
        short: `Migrating to ${name}…`,
        tone: "accent",
        cancelable: false,
      };
    case "waiting":
      return {
        text: `Migrating to ${name} · handed over · ${away ? `waiting for ${name}` : `queued on ${name}`}`,
        short: `Handed over · ${away ? `waits for ${name}` : `queued on ${name}`}`,
        tone: "neutral",
        cancelable: true,
      };
  }
}
