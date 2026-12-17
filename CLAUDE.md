# Dull — working contract (for Claude Code and contributors)

Start with `README.md`, then as relevant: `docs/CODEMAP.md` (where each server module and agent.ts function lives:
grep the name and read only that function, never agent.ts whole; a change that moves, renames or splits a mapped
function updates the map in the same commit), `docs/DESIGN.md` (design rules, routes, component map),
`docs/INTEGRATIONS.md` (the adapter protocol for other AI tools), `docs/RUNNER.md` (paired computers),
`docs/MACHINES.md` (the runner's design), `docs/NESTED.md` and `docs/PARALLEL.md` (routine internals),
`docs/guide/` (the setup guides the app shows behind its "?" buttons), `docs/EXTENSIONS.md` (features in their own
folders) and `server/src/extensions/accounts/docs/` (the Claude accounts extension: `CODEMAP.md` for its code,
`DESIGN.md` for its screens). Web work: load the `react-dev` skill
(`.claude/skills/react-dev/`). Comments and docs citing `PRODUCT §NN`, HANDOFF, PLAN or an "owner, <date>" decision
point to the author's private planning notes, which aren't published: the code and these docs are the reference.

## Working style
Work as a senior React + Node developer who balances tests against speed:
- Readable, maintainable, extensible — and not overkill. Plain modules and well-known libraries over custom
  frameworks; no abstraction until the second real use.
- Small visual changes: type-check + lint is the whole gate (no unit or browser tests).
- Functional changes: lightweight Vitest unit tests for logic that is easy and clearly worth testing (the credentials
  guard, routine versioning, queue rules, ETA maths, SSE → cache patching, reducers, protocol parsing). Never a test for
  its own sake. Run the e2e suite (`bun run test:e2e`: real server, runner and Claude Code against a fake model, no
  tokens, about 20 s) when server, runner or agent flows change.
- Suggested model policy (Settings › Models sets what Dull's agents use): one strong model coordinates and keeps the
  judgment, a strong model codes, a fast model reads and explores, the smallest does mechanical edits.
- Branches: never work on `main`. One branch per task (`git switch -c <slug> origin/main`), small commits, path-limited
  commits when several agents share the tree (`git commit -m "…" -- <paths>`). Share work through a pull request.
- Integrations stay outside the core: the server never names a specific tool or company. Adapters live in
  `<data>/integrations/<id>/` (yours) or `integrations/<id>/` (shipped); `docs/INTEGRATIONS.md` is the contract.

## Credentials: hard rule
Neither you nor any agent reads credentials: the secrets folder (`DULL_SECRETS_DIR`, default `~/creds/dull`), any
`creds/` folder, key/keystore files, `.env*` (except `.env.example`), secret environment variables. CLIs read their
own credentials. The PreToolUse hook `scripts/creds-guard.mjs` enforces this; when it blocks you, change approach —
never work around it. The server process may read its own secrets at runtime; API responses never echo them.

## Working on Dull from Dull (self-hosting)
Only when you run this repo as a project inside Dull (skip it otherwise). Dull is a built-in project: a task on it runs
INSIDE the server it is changing.
- Never stop, kill or restart the running server, its supervisor or their processes yourself. To make server changes
  (`server/`, `shared/`) live, call the `request_restart` tool once they are complete and committed, then end your
  turn: it type-checks first and the Dull agent restarts the server when no task is working. Web-only changes need
  just `bun run build`.
- Never edit the live server's `data/*.json` (held in memory, overwritten). Test on a throwaway server on another port
  with a temp `DULL_DATA` + `DULL_SECRETS_DIR`, like the e2e suite does.
- `bun run build` replaces the `web/dist` the live app serves: build only when type-check passes.

## Stack
Workspaces-free layout (`server/`, `web/`, `shared/`, `runner/`), Bun 1.3+ as runtime and package manager (`bun.lock`
per package). Scripts: `bun run build` at the root; unit tests per package, `bun run test` in `server/` or `web/`;
`bun run test:e2e` at the root; type-check with `bun run typecheck` in `server/`, `web/` or `runner/`, lint with
`bun run lint` in `web/`. Never `bun build` / `bun test` (Bun's bundler and test runner). Before a PR, a secrets scan
with [gitleaks](https://github.com/gitleaks/gitleaks): `gitleaks dir .` (it reads `.gitleaks.toml`).
- server: Express 5, TypeScript (run by bun directly), zod 4, `@anthropic-ai/claude-agent-sdk`. JSON files in `data/`
  (gitignored), SSE for live updates, password + cookie auth.
- web: Vite + React 19 + TypeScript strict + Tailwind v4 (CSS-first, theme in `src/index.css`) + shadcn/ui (Radix) +
  lucide-react + TanStack Query + React Router 7 + Recharts + @xyflow/react + dnd-kit + vaul + sonner +
  react-markdown. Vitest for unit tests. ESLint flat + Prettier.
- shared: `shared/types.ts` is the contract (types, SSE event names, REST list). Change it first.
- runner: the process that pairs another computer with a server (`shared/runner.ts` is its protocol).

## Visual contract
The React app is the design reference: tokens in `web/src/index.css`, components in `web/src`, design rules in
`docs/DESIGN.md`. The data contract is `shared/types.ts`.
