// The GIT_CONFIG_GLOBAL value that means "no global config" for tests' temp repos. On Windows git 2.49 refuses
// os.devNull (`\.\nul`: "unable to access … Invalid argument") but takes NUL.
import os from "node:os";

export const NO_GIT_CONFIG = process.platform === "win32" ? "NUL" : os.devNull;
