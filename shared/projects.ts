// Project names (owner, 2026-11-21): the "<project name>: " prefix a task's title gets when it starts, and a project
// looked up by id or name (two projects may share a name, e.g. "App" in Unity and in React Native). A project's linked
// claude.ai Project (Project.claudeProject, d-0172): its uuid from a pasted link, and the link back.
// Server: import from "../../shared/projects.ts"; web: "@shared/projects".

/** The prefix a started task's title carries: "<project name>: ". */
export const titlePrefix = (projectName: string) => `${projectName}: `;

/** The title with its project's prefix; unchanged when it already starts with it. */
export const withProjectPrefix = (title: string, projectName: string) =>
  title.startsWith(titlePrefix(projectName)) ? title : titlePrefix(projectName) + title;

/** The rest of the title after its project's prefix, or null when it doesn't start with it. */
export const afterProjectPrefix = (title: string, projectName: string) =>
  title.startsWith(titlePrefix(projectName)) ? title.slice(titlePrefix(projectName).length) : null;

/**
 * A project by its exact id, else by name (case-insensitive); null when none matches. Throws when the name matches
 * several projects: only the id tells them apart.
 */
export function findProject<P extends { id: string; name: string }>(projects: readonly P[], key: string): P | null {
  const k = key.trim();
  const byId = projects.find((p) => p.id === k);
  if (byId) return byId;
  const [first, ...more] = projects.filter((p) => p.name.trim().toLowerCase() === k.toLowerCase());
  if (first && more.length) throw new Error(`Several projects are named ${first.name}: use the id (${[first, ...more].map((p) => p.id).join(", ")}).`);
  return first ?? null;
}

const UUID = String.raw`([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})`;
const BARE_UUID = new RegExp(String.raw`^${UUID}$`, "i");
const PROJECT_LINK = new RegExp(String.raw`^(?:https?://)?(?:www\.)?claude\.ai/project/${UUID}(?:[/?#]\S*)?$`, "i");

/**
 * A claude.ai Project's uuid (lower case) from its link (https://claude.ai/project/<uuid>, a trailing path, query or
 * hash allowed) or the bare uuid; null for anything else, "" included.
 */
export function claudeProjectId(input: string): string | null {
  const s = input.trim();
  return (BARE_UUID.exec(s) ?? PROJECT_LINK.exec(s))?.[1]?.toLowerCase() ?? null;
}

/** The claude.ai page of a linked Project (Project.claudeProject). */
export const claudeProjectUrl = (uuid: string) => `https://claude.ai/project/${uuid}`;
