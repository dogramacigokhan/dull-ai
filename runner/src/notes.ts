// A task's notes folder as NotesFiles (d-0070, docs/MACHINES.md §11.6): read for `notes_get`, written for `notes_put`.
// The server's notesCarry.ts uses the same two for its own copy (the hub, store.notesDir). Regular files and folders only:
// a symlinked root is refused, and a symlink inside (a folder, a file, a path component) is never followed, read or written
// through (lstat; /tmp/dull-notes is world-writable on a Mac). No dot entries or credentials folders (isNotesPath), no
// credential-looking names (pure.ts isCredentialFile: the floor plus the guard's protectedFiles, never opened), text only,
// within the size caps (pure.ts selectNotes). Synchronous: a `notes_put` is on disk before the runner handles the next
// frame (`open`). Also privateDir / userTmpDir: the folders only this OS user may use (notes, and the temp script files of
// runner/src/script.ts, server/src/scripts.ts and server/src/probe.ts).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isNotesPath, NOTES_FILE_MAX, type NotesFiles } from "../../shared/runner.ts";
import { isCredentialFile, notesEntries, selectNotes } from "./pure.ts";

/** Folder entries looked at, at most: a stray dependency folder in the notes doesn't stall the connection. */
const MAX_ENTRIES = 5000;
/** Opens never follow a symlink at the last component (POSIX; Windows has no such flag: the lstat checks guard there). */
const NOFOLLOW = fs.constants.O_NOFOLLOW ?? 0;

/** lstat, or null when nothing is there. */
function lstatOrNull(p: string): fs.Stats | null {
  try {
    return fs.lstatSync(p);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
}

// ---------- folders only this OS user may use ----------
const win = process.platform === "win32";

/**
 * `dir`, made when missing (0700, parents too), as a folder only this OS user may use. POSIX: it must be a real folder
 * (not a symlink) owned by this user, and loses any group/other access; otherwise it throws (another local user made it
 * first, on a computer several people use). Windows: only made (the profile's or the drive's ACL applies, as before).
 */
export function privateDir(dir: string): string {
  if (!lstatOrNull(dir)) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (win) return dir;
  const st = fs.lstatSync(dir);
  if (st.isSymbolicLink() || !st.isDirectory()) throw new Error(`${dir} isn't a real folder (a symlink or a file): remove it`);
  if (st.uid !== process.getuid!()) throw new Error(`${dir} belongs to another user of this computer: remove it`);
  if (st.mode & 0o077) fs.chmodSync(dir, 0o700);
  return dir;
}

/** os.tmpdir()/<name>, per user on POSIX (<name>-<uid>: another local user can't take it first). Windows: <name>. */
export const userTmpDir = (name: string) => path.join(os.tmpdir(), win ? name : `${name}-${process.getuid!()}`);

/**
 * Before a task's notes or session land on this machine: its notes root (remoteNotesDir's /tmp/dull-notes, a fixed path
 * the agent's prompt names) and the task's folder in it are private to this user (privateDir), so another local user
 * can't read, plant or swap notes. Throws when either belongs to someone else. Windows: nothing (writeNotes makes them).
 */
export function prepareNotesDir(dir: string) {
  if (win) return;
  privateDir(path.dirname(dir));
  privateDir(dir);
}

/** Throws when the notes root is a symlink (or not a folder): nothing is read or written through it. */
function checkRoot(dir: string, st: fs.Stats) {
  if (st.isSymbolicLink()) throw new Error(`${dir} is a symlink: notes aren't read or written through one`);
  if (!st.isDirectory()) throw new Error(`${dir} isn't a folder`);
}

/**
 * The folder's notes files ({} when it doesn't exist) and the paths left out (credential-looking, binary, too large, past the
 * total). Throws when the folder is a symlink or exists but can't be listed; an unreadable file is left out.
 * protectedFiles = the guard's (this machine's, or the server's for the hub).
 */
export function readNotes(dir: string, protectedFiles: readonly string[] = []): { files: NotesFiles; skipped: string[] } {
  const rootStat = lstatOrNull(dir);
  if (!rootStat) return { files: {}, skipped: [] };
  checkRoot(dir, rootStat);
  const found: { rel: string; text: string }[] = [];
  const skipped: string[] = [];
  let seen = 0;
  const walk = (abs: string, rel: string) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(abs, { withFileTypes: true });
    } catch (e) {
      if (rel) { skipped.push(`${rel}/`); return; }
      throw e;
    }
    for (const e of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (++seen > MAX_ENTRIES) return;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (!isNotesPath(r)) continue; // dot entries, credentials folders: not carried, not named
      const p = path.join(abs, e.name);
      if (e.isDirectory()) walk(p, r); // a Dirent of a symlink is neither a folder nor a file: skipped
      else if (e.isFile()) {
        if (isCredentialFile(r, protectedFiles)) { skipped.push(r); continue; } // never opened
        try {
          const st = fs.lstatSync(p);
          if (!st.isFile()) { skipped.push(r); continue; } // swapped for a symlink since the listing
          // ≥ 3 UTF-8 bytes a UTF-16 unit at most: a file this large can't be NOTES_FILE_MAX chars (not read at all).
          if (st.size > NOTES_FILE_MAX * 3) { skipped.push(r); continue; }
          const fd = fs.openSync(p, fs.constants.O_RDONLY | NOFOLLOW);
          let buf: Buffer;
          try { buf = fs.readFileSync(fd); } finally { fs.closeSync(fd); }
          if (buf.includes(0)) skipped.push(r);
          else found.push({ rel: r, text: buf.toString("utf8") });
        } catch {
          skipped.push(r);
        }
      }
    }
  };
  walk(dir, "");
  const sel = selectNotes(found, protectedFiles);
  return { files: sel.files, skipped: [...skipped, ...sel.skipped].sort() };
}

/**
 * Writes the files of a notes frame (untrusted: checked by selectNotes) into `dir`, making folders; other files there stay,
 * same names are overwritten. Throws when `dir` is a symlink (or not a folder). A path that would leave `dir`, runs through
 * a symlinked folder, lands on a symlink or can't be written is left out.
 */
export function writeNotes(dir: string, files: unknown, protectedFiles: readonly string[] = []): { written: number; skipped: string[] } {
  const sel = selectNotes(notesEntries(files), protectedFiles);
  const root = path.resolve(dir);
  const skipped = [...sel.skipped];
  let written = 0;
  if (!Object.keys(sel.files).length) return { written, skipped };
  if (!lstatOrNull(root)) fs.mkdirSync(root, { recursive: true });
  checkRoot(root, fs.lstatSync(root));
  /** The file's folders below the root are real folders (made when missing, one by one, never through a symlink). */
  const realFolders = (parts: string[]) => {
    let at = root;
    for (const part of parts) {
      at = path.join(at, part);
      const st = lstatOrNull(at);
      if (!st) fs.mkdirSync(at);
      else if (!st.isDirectory()) return false; // a symlink (or a file) in the way
    }
    return true;
  };
  for (const [rel, text] of Object.entries(sel.files)) {
    const parts = rel.split("/");
    const file = path.resolve(root, ...parts);
    if (!file.startsWith(root + path.sep)) { skipped.push(rel); continue; }
    try {
      if (!realFolders(parts.slice(0, -1))) { skipped.push(rel); continue; }
      const st = lstatOrNull(file);
      if (st && !st.isFile()) { skipped.push(rel); continue; } // a symlink there is never written through
      const fd = fs.openSync(file, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_TRUNC | NOFOLLOW, 0o644);
      try { fs.writeFileSync(fd, text); } finally { fs.closeSync(fd); }
      written++;
    } catch {
      skipped.push(rel);
    }
  }
  return { written, skipped };
}
