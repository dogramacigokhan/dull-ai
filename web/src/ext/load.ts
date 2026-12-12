// Imports every extension's web part at build time: web/src/extensions/<id>/index.ts (or .tsx), which calls
// registerWebExtension. main.tsx imports this file first, so the registry is full before anything renders. A checkout
// without extensions matches nothing and the build is the same as without this file.
import.meta.glob(["../extensions/*/index.ts", "../extensions/*/index.tsx"], { eager: true });
