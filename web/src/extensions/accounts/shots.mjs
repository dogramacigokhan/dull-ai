// The Claude accounts' part of web/scripts/shots.mjs (it imports this file when the folder is there): their scenes,
// and SHOTS_FAKE's `ext.accounts.accounts: { <id>: fields }` laid over AppState.ext.accounts (an account's status and usage
// merge one level deep; main's usage is the server's own login's, state.usage, too). Scene groups run only when asked:
// `account` (SHOTS_RUN a task on this PC with 2+ accounts: the account picker, the lock's confirm).

/** More scenes, in shots.mjs's shape: [name, open(page), { full, only, dark, need, group }]. */
export const scenes = ({ go, tap, enc, run }) => [
  // task account (2+ accounts): the picker from the Run header's chip, the lock's confirm; never picks or confirms
  [
    "account-picker",
    async (p) => (await go(`/tasks/${enc(run)}`)(p), tap(p, "button", /^Claude account: /)),
    { need: run, group: "account" },
  ],
  [
    "account-lock",
    async (p) => (await go(`/tasks/${enc(run)}`)(p), tap(p, "button", /^(Pinned to |Auto may move)/)),
    { need: run, group: "account" },
  ],
  // Settings › Claude accounts (scrolled to the group) and the add-account panel; it never presses Create
  ["accounts", go("/settings#g-accounts"), { dark: true }],
  [
    "account-add",
    async (p) => (await go("/settings#g-accounts")(p), tap(p, "button", /^Add an account/)),
    { only: "phone" },
  ],
];

/** SHOTS_FAKE's accounts over the state (shots.mjs has laid its usage and tasks over already). */
export function fake(state, overlay) {
  const own = state.ext?.accounts;
  if (!own) return state;
  const accounts = overlay.ext?.accounts?.accounts ?? {};
  const usage = { ...state.usage, ...accounts.main?.usage };
  return {
    ...state,
    usage,
    ext: {
      ...state.ext,
      accounts: {
        ...own,
        accounts: own.accounts.map((a) => {
          const f = accounts[a.id] ?? {};
          return {
            ...a,
            ...f,
            status: { ...a.status, ...f.status },
            usage: a.id === "main" ? usage : { ...a.usage, ...f.usage },
          };
        }),
      },
    },
  };
}
