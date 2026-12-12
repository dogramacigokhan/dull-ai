// The instant "Best match" (owner, 2026-11-13): which routine fits a new task, computed here with no model call, no
// tokens and nothing stored; "Ask AI" (POST /api/tasks/:id/suggest) is the owner's opt-in for an Opus pick.
// Scoring is IDF-weighted word overlap (BM25-lite) between the task's text and each fitting routine's words: its name
// and when-to-use (high), step titles (low), a few cue words per category, and the owner's own words from past tasks
// that ran it (so it learns their vocabulary, AI picks they started included). Unit-tested in match.test.ts.
import type { Project, ProjectKind, Routine, RoutineCategory, Task } from "@shared/types";
import { routinesFor } from "./model";

export interface QuickMatch {
  routine: Routine;
  /** One short line: `Matches "crash", "login"`, `Project default`, `Most used`. */
  reason: string;
  /** The project it matched for: the task's own, else a guess from its text; null = none. */
  projectId: string | null;
}

// ---------- words ----------
/** Light suffix stemming, so "crashes / crashing / crashed" ≈ "crash" and "feature / features" ≈ "featur". */
function stem(word: string): string {
  let w = word;
  if (w.length <= 3) return w;
  if (/[^aeiou]i(es|ed)$/.test(w)) return w.slice(0, -3) + "y"; // queries, tried
  if (w.length > 5 && w.endsWith("ing")) w = w.slice(0, -3);
  else if (w.length > 4 && w.endsWith("ed") && !w.endsWith("eed")) w = w.slice(0, -2);
  else if (w.length > 4 && /(ch|sh|x|ss|z)es$/.test(w)) w = w.slice(0, -2);
  else if (w.endsWith("s") && !/(ss|us|is)$/.test(w)) w = w.slice(0, -1);
  if (w.length > 4 && w.endsWith("e")) w = w.slice(0, -1);
  return w;
}

const STOPWORDS = new Set(
  `an the and or but if of to in on at by for from with into as is are was were be been being it its this that
  these those there here we our you your my me he she they them their do does did done not no so up out than then too
  very can could should would will just also only some any all each more most other such what when where which who why
  how new change please need want thing something`
    .split(/\s+/)
    .map(stem),
);

/** The text's words (stemmed, stopwords out), each with the first way it was written (for the reason line). */
function words(text: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const raw of text.toLowerCase().split(/[^\p{L}\p{N}]+/u)) {
    if (raw.length < 2) continue;
    const s = stem(raw);
    if (!STOPWORDS.has(s) && !out.has(s)) out.set(s, raw);
  }
  return out;
}

// ---------- routine documents ----------
const WEIGHT = { name: 3, whenToUse: 2, step: 0.5, cue: 0.5, past: 1 } as const;

const CUES: Record<RoutineCategory, string> = {
  quick: "fix bug crash broken error wrong regression typo tweak polish small quick minor issue fail adjust",
  feature: "feature implement add system migrate rewrite refactor integrate milestone",
  design:
    "mock mockup design prototype variant option try look visual layout style sketch wireframe direction",
  research: "research investigate explore spike compare measure analyze benchmark evaluate probe report",
  release: "release ship publish store upload testflight submit deploy beta",
  content:
    "marketing copy translate translation localize outreach email post blog social announce newsletter",
};

/** How often each word appears in a routine (weighted by where). */
type Doc = Map<string, number>;

function addWords(doc: Doc, text: string, weight: number) {
  for (const w of words(text).keys()) doc.set(w, (doc.get(w) ?? 0) + weight);
}

/** The owner's started tasks that ran this routine, newest first (at most 20). */
function pastTasks(routine: Routine, tasks: readonly Task[]): Task[] {
  return tasks
    .filter((t) => t.status !== "draft" && t.routine?.routineId === routine.id)
    .toSorted((a, b) => (b.startedAt ?? b.createdAt).localeCompare(a.startedAt ?? a.createdAt))
    .slice(0, 20);
}

function docOf(routine: Routine, tasks: readonly Task[]): Doc {
  const doc: Doc = new Map();
  addWords(doc, routine.name, WEIGHT.name);
  addWords(doc, routine.whenToUse, WEIGHT.whenToUse);
  for (const s of routine.steps) addWords(doc, s.title, WEIGHT.step);
  addWords(doc, CUES[routine.category], WEIGHT.cue);
  for (const t of pastTasks(routine, tasks)) addWords(doc, `${t.title} ${t.description}`, WEIGHT.past);
  return doc;
}

// ---------- scoring ----------
const K = 1.2; // BM25 saturation: the 5th mention of a word adds little
const saturate = (tf: number) => (tf * (K + 1)) / (tf + K);
/** A match that may replace the project's default: above this, and OVERRIDE × the default's own score. */
const MIN_SCORE = 1.5;
const OVERRIDE = 1.5;

interface Scored {
  routine: Routine;
  score: number;
  /** Matched words of the task, strongest first (as the owner wrote them). */
  hits: string[];
}

function score(
  task: Pick<Task, "title" | "description">,
  fitting: Routine[],
  tasks: readonly Task[],
): Scored[] {
  const docs = fitting.map((r) => docOf(r, tasks));
  // Title words count fully, words only in the description half.
  const query = new Map<string, { word: string; weight: number }>();
  for (const [s, word] of words(task.description)) query.set(s, { word, weight: 0.5 });
  for (const [s, word] of words(task.title)) query.set(s, { word, weight: 1 });
  // Rare words weigh more: a word in every routine says little about which one fits.
  const idf = new Map<string, number>();
  for (const s of query.keys()) {
    const df = docs.filter((d) => d.has(s)).length;
    idf.set(s, Math.log(1 + (docs.length - df + 0.5) / (df + 0.5)));
  }
  return fitting.map((routine, i) => {
    const hits: { word: string; part: number }[] = [];
    for (const [s, { word, weight }] of query) {
      const tf = docs[i]!.get(s);
      if (tf) hits.push({ word, part: weight * idf.get(s)! * saturate(tf) });
    }
    hits.sort((a, b) => b.part - a.part);
    return { routine, score: hits.reduce((sum, h) => sum + h.part, 0), hits: hits.map((h) => h.word) };
  });
}

const matchesLine = (s: Scored) =>
  `Matches ${s.hits
    .slice(0, 2)
    .map((w) => `"${w}"`)
    .join(", ")}`;

/**
 * The best routine for the task among those that fit its project (the task's own, else a guessed one): the routine the
 * flow that made the task named (`hint`, the pick page's `?routine=`) while it fits, else the strongest match, except
 * that the project's default wins ties and weak matches (a match must reach MIN_SCORE and OVERRIDE × the default's score
 * to replace it). Nothing matched → the project's default, else the most-run fitting routine, else null.
 */
export function quickMatch(
  task: Pick<Task, "title" | "description" | "projectId">,
  projects: readonly Project[],
  routines: readonly Routine[],
  tasks: readonly Task[],
  hint: string | null = null,
): QuickMatch | null {
  const project = task.projectId
    ? projects.find((p) => p.id === task.projectId)
    : (guessProject(`${task.title}\n${task.description}`, projects) ?? undefined);
  const projectId = task.projectId ?? project?.id ?? null;
  const fitting = routinesFor(routines, project);
  if (fitting.length === 0) return null;
  const hinted = hint ? fitting.find((r) => r.id === hint) : undefined;
  if (hinted) return { routine: hinted, reason: "Picked for this task", projectId };

  const defaultId = project?.defaultRoutineId;
  const ranked = score(task, fitting, tasks).toSorted(
    (a, b) =>
      b.score - a.score ||
      Number(b.routine.id === defaultId) - Number(a.routine.id === defaultId) ||
      b.routine.stats.runs - a.routine.stats.runs,
  );
  const best = ranked[0]!;
  const fallback = ranked.find((s) => s.routine.id === defaultId);
  if (fallback && (best === fallback || best.score < Math.max(MIN_SCORE, OVERRIDE * fallback.score))) {
    const strong = best === fallback && fallback.score >= MIN_SCORE;
    return {
      routine: fallback.routine,
      reason: strong ? matchesLine(fallback) : "Project default",
      projectId,
    };
  }
  if (best.score > 0) return { routine: best.routine, reason: matchesLine(best), projectId };
  const used = fitting.filter((r) => r.stats.runs > 0).toSorted((a, b) => b.stats.runs - a.stats.runs)[0];
  return used ? { routine: used, reason: "Most used", projectId } : null;
}

// ---------- project guess ----------
/** Lowercase letters and digits, everything else one space. */
const plain = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

/** Words in project names that say nothing about which project it is. */
const GENERIC = new Set(
  "react native web game app apps unity expo vite three capacitor android ios project tool tools lab".split(
    " ",
  ),
);

/** The first cue found decides the kind (react native before web). */
const KIND_CUES: readonly [ProjectKind, RegExp][] = [
  ["unity", /\bunity\b/],
  ["react-native", /\b(expo|react native|ios|android|iphone)\b/],
  ["js-game", /\b(three ?js|capacitor)\b/],
  ["web", /\b(web|vite|react)\b/],
];

/**
 * The project a task's text points at: one whose name is mentioned (case and punctuation don't matter; a distinctive
 * name word of 4+ letters such as "ledger" counts), else a kind cue that maps to exactly one project, else null.
 */
export function guessProject(text: string, projects: readonly Project[]): Project | null {
  const t = ` ${plain(text)} `;
  const textWords = t.trim().split(" ");
  // "MyApp", "my app" and "My-App" all read as "myapp": runs of up to 3 words, joined
  const joinedRuns = new Set<string>();
  textWords.forEach((_, i) => {
    for (let k = 1; k <= 3 && i + k <= textWords.length; k++)
      joinedRuns.add(textWords.slice(i, i + k).join(""));
  });
  const nameWords = projects.map((p) => plain(p.name).split(" "));
  const counts = new Map<string, number>();
  for (const w of nameWords.flat()) counts.set(w, (counts.get(w) ?? 0) + 1);

  const mentioned = projects.filter((p, i) => {
    const name = plain(p.name);
    if (t.includes(` ${name} `) || joinedRuns.has(name.replaceAll(" ", ""))) return true;
    return nameWords[i]!.some(
      (w) => w.length >= 4 && !GENERIC.has(w) && counts.get(w) === 1 && textWords.includes(w),
    );
  });
  if (mentioned.length > 0) return mentioned.length === 1 ? mentioned[0]! : null;

  const cued = KIND_CUES.find(([, cue]) => cue.test(t));
  const ofKind = cued ? projects.filter((p) => p.kind === cued[0]) : [];
  return ofKind.length === 1 ? ofKind[0]! : null;
}
