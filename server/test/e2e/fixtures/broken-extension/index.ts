// The e2e broken extension (the `extensions` group): its init throws, so the server boots without it and tells the
// owner in the Dull agent's thread. docs/EXTENSIONS.md, "Loading".
import type { ServerExtension } from "../../../../src/extensions.ts";

export default {
  id: "broken-extension",
  init() { throw new Error("broken on purpose"); },
  state: () => "never in AppState.ext",
} satisfies ServerExtension;
