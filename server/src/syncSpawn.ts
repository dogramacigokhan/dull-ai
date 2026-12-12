// spawnSync with a workaround for Bun 1.3 on Windows: a sync spawn with `timeout` fails at once (ETIMEDOUT within a
// few ms) when the previous sync spawn was longer ago than that timeout (a stale clock); one right after it runs normally.
import { spawnSync, type SpawnSyncOptionsWithStringEncoding, type SpawnSyncReturns } from "node:child_process";

/** spawnSync (string output), run once more when it timed out sooner than its timeout. */
export function syncSpawn(cmd: string, args: string[], opts: SpawnSyncOptionsWithStringEncoding): SpawnSyncReturns<string> {
  const t0 = Date.now();
  const r = spawnSync(cmd, args, opts);
  const early = (r.error as NodeJS.ErrnoException | undefined)?.code === "ETIMEDOUT" && Date.now() - t0 < (opts.timeout ?? 0) / 2;
  return early ? spawnSync(cmd, args, opts) : r;
}
