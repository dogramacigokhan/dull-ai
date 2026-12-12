// The credentials folder a task's prompt names (docs/MACHINES.md §5): this computer's (the guard's absolute folders here,
// e.g. ~/creds or D:/creds) or, for a task on a paired machine whose runner reported one, that machine's (Machine.credsDir,
// e.g. /Users/me/creds): in the "Credentials (strict rule)" section and in the CLI capabilities' usage notes, so "pass its
// path as an argument" points at paths on the machine the agent runs on. Pure.

/** ~/creds, the default credentials folder (a home folder like ~/.ssh is guarded too, but isn't where keys are kept). */
const homeCreds = (p: string) => /^~[\\/]creds[\\/]?$/i.test(p);

/**
 * This computer's credentials folders: the guard's protected paths that are folders here (no glob): ~/creds, and absolute
 * paths of this platform (a drive path on Windows, /… elsewhere; the guard also holds paired machines' paths).
 */
export const pcCredsFolders = (protectedPaths: string[], platform: string = process.platform) =>
  protectedPaths.filter((p) => !/[*?]/.test(p) && (homeCreds(p) || (platform === "win32" ? /^[A-Za-z]:[\\/]/.test(p) : p.startsWith("/"))));

/**
 * The folders the prompt's Credentials section names. This computer (credsDir undefined) or a machine that reported none:
 * the guard's paths except ~/… other than ~/creds. A machine with one: its folder in place of this computer's, then the rest.
 */
export function credsFolders(protectedPaths: string[], credsDir?: string | null, platform: string = process.platform): string[] {
  const shown = protectedPaths.filter((p) => !p.startsWith("~") || homeCreds(p));
  if (!credsDir) return shown;
  const pc = new Set(pcCredsFolders(protectedPaths, platform));
  return [...new Set([credsDir, ...shown.filter((p) => !pc.has(p))])];
}

/** `text` with each of this computer's credentials folders (either slash, any case; not a longer name) as `credsDir`. */
export function withCredsDir(text: string, protectedPaths: string[], credsDir?: string | null, platform: string = process.platform): string {
  if (!credsDir || !text) return text;
  let out = text;
  for (const folder of pcCredsFolders(protectedPaths, platform)) {
    const pattern = folder.replace(/[\\/]+$/, "").split(/[\\/]+/).map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("[\\\\/]");
    const dir = credsDir.replace(/[\\/]+$/, "");
    out = out.replace(new RegExp(`${pattern}(?![\\w-]|\\.\\w)`, "gi"), () => dir); // not D:/creds-old or D:/creds.bak
  }
  return out;
}
