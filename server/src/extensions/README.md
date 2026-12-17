# Extensions (server side)

A folder here is an extension: `server/src/extensions/<id>/index.ts` default-exports a `ServerExtension`
(`server/src/extensions.ts`), and the server loads it at boot. This checkout ships one, `accounts/`: the Claude accounts
(its code map and design notes: `accounts/docs/`). How to write one: `docs/EXTENSIONS.md`.
