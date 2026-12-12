# Extensions (web side)

A folder here is an extension's web part: `web/src/extensions/<id>/index.ts` (or `.tsx`) calls `registerWebExtension`
(`web/src/ext`), and the build picks it up. This checkout ships none, so the folder holds only this file. How to write
one: `docs/EXTENSIONS.md`.
