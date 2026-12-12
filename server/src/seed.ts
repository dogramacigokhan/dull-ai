import path from "node:path";
import type { Project, Routine, RoutineCategory, RoutineStep, ProjectKind, StepFlags } from "../../shared/types.ts";
import { normalizeTags } from "../../shared/tags.ts";
import { newId, now } from "./util.ts";
import { isCategory, toCategory } from "./categories.ts";

const at = new Date().toISOString();

/** This app's repo folder, with forward slashes like POST /api/projects stores paths. */
export const SELF_ROOT = path.resolve(import.meta.dirname, "../..").replace(/\\/g, "/");
const samePath = (a: string, b: string) => a.replace(/\\/g, "/").toLowerCase() === b.replace(/\\/g, "/").toLowerCase();
/** The built-in Dull project (its folder is this repo): it can't be removed. */
export const isSelfProject = (p: Project) => samePath(p.path, SELF_ROOT);
/** A project as the server sends it: the Dull project marked `self` (never stored). */
export const projectOut = (p: Project): Project => (isSelfProject(p) ? { ...p, self: true } : p);
/** A working folder that holds this repo (the repo itself or a parent, e.g. a no-project task in D:/Projects). */
export function holdsSelf(folder: string, root = SELF_ROOT): boolean {
  const dir = folder.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
  const self = root.toLowerCase();
  return !!dir && (self === dir || self.startsWith(`${dir}/`));
}

/**
 * Dull itself as a project, so the owner develops the app from the app (owner, 2026-11-13). Added when no project
 * has the repo's folder yet; runs on every boot. Pure: a new array when it adds one, else the same array.
 */
export function withSelfProject(projects: Project[], root: string): Project[] {
  if (projects.some((p) => samePath(p.path, root))) return projects;
  let id = "dull";
  if (projects.some((p) => p.id === id)) id = `${id}-${newId("").slice(1, 5)}`; // like POST /api/projects
  return [...projects, {
    id, name: "Dull", path: root.replace(/\\/g, "/"), kind: "web",
    description: "This app: Node + Express server and React web app. Tasks here change the app that runs them.",
    exclusive: false, createdAt: now(),
  }];
}

/** A fresh install's projects: only Dull itself; the owner adds the rest (owner, 2026-11-20: general-purpose installs). */
export const seedProjects = (): Project[] => withSelfProject([], SELF_ROOT);

// ---------- routines (starter routines per group) ----------
type StepDef = [title: string, detail: string, flags?: StepFlags];
const ASK: StepFlags = { askBeforeContinuing: true };
const steps = (...s: StepDef[]): RoutineStep[] =>
  s.map(([title, detail, flags], i) => ({ id: `s${i + 1}`, title, detail, ...(flags ? { flags } : {}) }));
const routine = (
  id: string, category: RoutineCategory, whenToUse: string, projectKinds: ProjectKind[], st: RoutineStep[], guidelines = "",
): Routine => ({
  id, name: id, category, whenToUse, steps: st, guidelines, projectKinds, tags: [], version: 1, versionNote: "Starter routine", history: [],
  stats: { runs: 0, done: 0, failed: 0 }, archived: false, createdAt: at, updatedAt: at,
});

export function seedRoutines(): Routine[] {
  return [
    // ----- Design -----
    routine("ui-mock", "design", "New or changed screens: a static HTML/CSS mock first, then review rounds with the owner before any app code.", [], steps(
      ["Read the brief and current screens", "Read the task, the project's design docs and tokens, and the screens it touches. Note what must not change."],
      ["Mock phone + desktop", "Build a static HTML/CSS mock, phone first, then desktop, with the project's tokens and realistic data. No app code."],
      ["Screenshot both themes", "Capture phone and desktop in light and dark; check spacing, contrast and touch targets."],
      ["Your review", "Show the screenshots with a 3-bullet summary and ask for feedback.", ASK],
      ["Apply feedback, re-shoot", "Apply the feedback, re-capture, and report what changed. Ask for another round if anything is open."],
    ), "- Mock only: don't change app code.\n- Use the project's tokens and components; no one-off colours or sizes."),
    routine("ui-variants", "design", "Two or three visual directions for a screen or component side by side, so the owner can pick one.", [], steps(
      ["Gather references", "Read the current screen, the design tokens and any references in the task; list the constraints."],
      ["Draft three directions", "Build 2-3 clearly different variants side by side (static mock or a variants page), each with a one-line rationale."],
      ["You pick one", "Show screenshots of every variant and ask the owner to pick one (or mix).", ASK],
      ["Polish the pick", "Refine the chosen direction, capture phone + desktop, and report."],
    )),
    // ----- Research -----
    routine("spike", "research", "A throwaway probe or investigation: answer a question, measure something, or try an approach on a branch. Nothing is merged.", [], steps(
      ["Measure", "Get the facts first: read the code, reproduce, or measure (timings, sizes, counts) and note the sources.", { subAgent: "researcher" }],
      ["Try on a branch", "If an approach needs proving, try it on a throwaway branch. Skip this for a pure question."],
      ["Report with numbers", "Answer with numbers, file:line references and a recommendation. Leave the main branch untouched."],
    ), "- Nothing is merged: work on a throwaway branch or not at all.\n- Facts and measurements over opinions."),

    // ----- Quick -----
    routine("small-feature", "quick", "One contained feature or screen change in one project that fits in one session.", [], steps(
      ["Understand the code path", "Read the relevant code and the project's CLAUDE.md / AGENTS.md and skills before changing anything."],
      ["Plan the change", "List the changes in 3-6 bullets. Ask only when a real product decision is needed."],
      ["Implement", "Make the change following the project's conventions and design language."],
      ["Test", "Run the project's checks (type-check, lint, tests); add a light test where the logic is worth it."],
      ["Review and report", "Re-read the diff, then report what changed, how it was verified and any open questions."],
    )),
    routine("bug-fix", "quick", "Something is broken: a crash, wrong behaviour, a regression or a failing test.", [], steps(
      ["Reproduce", "Pin the failure down (failing test, log line or exact steps). Don't guess the cause yet."],
      ["Find the root cause", "Trace it to the actual cause and state it in one sentence."],
      ["Fix", "Make the smallest change that fixes the cause, following the project's conventions."],
      ["Regression test", "Add a test that fails without the fix where practical; run the project's checks and the reproduction."],
      ["Report", "Cause, fix and how it was verified; list anything to check by hand."],
    )),
    routine("ui-polish", "quick", "Spacing, theming and visual tweaks to existing screens, with before and after screenshots.", ["web", "react-native", "js-game"], steps(
      ["Screenshot before", "Capture the current state on phone, then desktop where relevant."],
      ["Plan the tweaks", "List the tweaks in a few bullets, using the project's design tokens and components."],
      ["Apply", "Make the changes; no one-off colours or sizes."],
      ["Screenshot after and report", "Capture after; check small screens, dark mode and touch targets. Report before/after and anything still off."],
    )),

    // ----- Feature -----
    routine("feature", "feature", "A bigger feature across several files or screens: a plan, milestones, and the owner's review after each.", [], steps(
      ["Map the code", "Map the code, docs and conventions the feature touches; list open questions.", { subAgent: "researcher" }],
      ["Plan + milestones", "Write a short plan split into 2-4 milestones, each verifiable on its own, and ask the owner to confirm it.", ASK],
      ["Build milestone 1", "Build the first milestone and verify it (the project's checks pass)."],
      ["Milestone review", "Report the milestone (at most 3 bullets, screenshots for UI) and wait for the owner's feedback.", ASK],
      ["Build the rest", "Build the remaining milestones, verifying each and reporting at every milestone."],
      ["Test and report", "Run all checks and exercise the feature end to end; report what changed, how it was verified and follow-ups."],
    )),
    routine("unity-change", "feature", "A gameplay, UI or tooling change in a Unity project, made through the open Editor (UnityMCP) and verified in Play mode.", ["unity"], steps(
      ["Inspect the scene", "Read AGENTS.md / CLAUDE.md and the matching skills, then inspect the scenes, prefabs and scripts involved through UnityMCP."],
      ["Edit via unity-mcp", "Change C# and assets following the project's conventions; refresh and fix every console error or warning you introduced."],
      ["Verify in Play mode", "Check the change in Play mode (use the project's screenshot skill if there is one), then leave Play mode."],
      ["EditMode tests", "Run the EditMode tests; add one where the logic is worth it."],
      ["Build check", "Make sure the project still compiles for its target platforms."],
      ["Report", "What changed, console status, what was checked in Play mode, test results."],
    ), "- Only one agent drives the Unity Editor at a time; never leave the Editor in Play mode when you finish."),
    routine("add-integration", "feature", "Connect another AI tool (an agent fleet, a cloud coding agent, another CLI agent, an internal tool) so Dull's agents can hand it work: an adapter per docs/INTEGRATIONS.md.", [], steps(
      ["Learn the tool", "Read docs/INTEGRATIONS.md. Then find out how the owner uses the tool today (CLI, API or web), how it is signed in, and how to start a job, follow it, message it, stop it and read its result. Use its own docs and `--help`; never read its credentials.", { subAgent: "researcher" }],
      ["Plan the adapter", "Map each protocol op (detect, connect, events, job, send; say, drop, reopen, files when the tool can) to the tool's commands, and draft the manifest: id, name, description, jobId, send fields, ops, requiresTool if it needs a CLI from Tools. Show the plan and ask the owner what the tool should be used for.", ASK],
      ["Write the adapter", "Create data/integrations/<id>/ (the data folder: Settings › About; never data/*.json itself): integration.json, the adapter script (plain helpers you can test, no secrets in it: the tool's own login does the auth) and guide.md telling coordinators when to send work there and what a good brief holds."],
      ["Check it", "Run `bun scripts/check-integration.mts data/integrations/<id>` until it passes. Ask the owner before a real round trip with `--send` (it starts a real job on the tool), then run it with a tiny harmless job.", ASK],
      ["Turn it on", "Tap Rescan in Settings › Integrations (or wait a minute), check it shows as available and ready, and add the Tools entry it needs (add_tool) if any."],
      ["Report", "What the integration does, how a task uses it (the <id>_send tools, the step flag \"Send to an integration\"), its limits, and anything to check by hand."],
    ), "- The adapter lives outside the repo (data/integrations/), so updates never touch it.\n- Never read or store the tool's credentials; rely on its own sign-in.\n- Ask before anything that starts real work on the other tool."),
    // ----- Release -----
    routine("store-release", "release", "Ship a new version to the App Store and/or Google Play: bump, build, check and upload with the asc and gplay CLIs.", ["react-native", "js-game", "unity"], steps(
      ["Bump version + changelog", "Bump the version and build number per the project's rules and write a short changelog.", { subAgent: "mechanic" }],
      ["Build AAB / IPA", "Build the release artifacts with the project's documented build commands."],
      ["Check the build", "Verify version, build number, signing and size; smoke-test it if the project has a way."],
      ["Upload", "Upload with gplay (Android) and asc (iOS). Pass credential paths only as CLI arguments."],
      ["Release to the track", "Confirm the track and rollout with the owner, then release.", ASK],
      ["Report", "Versions, tracks, links and anything still in review."],
    ), "- Never read credential files; the asc and gplay CLIs read them themselves.\n- Ask before anything that reaches users (release, rollout %, review submission)."),
  ];
}

const seedCategory = (id: string) => seedRoutines().find((r) => r.id === id)?.category;

/** Category for a routine saved before categories existed: the seed's, else a sensible guess. */
export function defaultCategory(id: string): RoutineCategory {
  return seedCategory(id) ?? (id === "investigate" ? "research" : "quick");
}

/**
 * Routines from data/ plus any seed missing by id. Never overwrites the owner's routines; fills a missing category,
 * moves a legacy one to the new groups (2026-11-18: a seeded id gets the seed's group, so spike -> research and
 * store-release -> release; else mock -> design, small-fix -> quick, big-feature -> feature) and normalizes tags (old
 * data has none: []). Seeds are untagged (general-purpose).
 */
export function withSeeds(existing: Routine[]): Routine[] {
  for (const r of existing) {
    if (!isCategory(r.category)) r.category = seedCategory(r.id) ?? toCategory(r.category, defaultCategory(r.id));
    r.tags = normalizeTags(r.tags);
  }
  const missing = seedRoutines().filter((s) => !existing.some((r) => r.id === s.id));
  return [...existing, ...missing];
}
