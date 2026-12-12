// Each test file gets a data folder and a secrets folder of its own inside the run's (vitest.config.ts): store.ts reads
// DULL_DATA at import, and test files run in parallel workers, whose writes to one shared folder race on Windows (rename
// EPERM / ENOENT; e.g. runner-tokens.json from two files pairing at once).
import fs from "node:fs";
import path from "node:path";

process.env.DULL_DATA = fs.mkdtempSync(path.join(process.env.DULL_DATA!, "file-"));
fs.mkdirSync(process.env.DULL_SECRETS_DIR!, { recursive: true });
process.env.DULL_SECRETS_DIR = fs.mkdtempSync(path.join(process.env.DULL_SECRETS_DIR!, "file-"));
