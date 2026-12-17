# Extensions (web side)

A folder here is an extension's web part: `web/src/extensions/<id>/index.ts` (or `.tsx`) calls `registerWebExtension`
(`web/src/ext`), and the build picks it up. This checkout ships one, `accounts/`: the Claude accounts (its code map and
design notes: `server/src/extensions/accounts/docs/`). How to write one: `docs/EXTENSIONS.md`.
