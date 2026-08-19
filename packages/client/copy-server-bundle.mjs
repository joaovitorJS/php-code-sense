import { cpSync, existsSync, mkdirSync } from "node:fs";

// Fase 4: the packaged/launched extension always ships the Laravel-aware
// composition (server + laravel-plugin's bootstrap, per CLAUDE.md §1 — server
// itself never imports a plugin, so this composed bundle is a *separate*
// artifact from `packages/server/dist/index.js`, which stays a pure-PHP build
// anyone can still run/bundle/test standalone).
mkdirSync("packages/client/dist/server", { recursive: true });
cpSync("packages/laravel-plugin/dist/bootstrap.js", "packages/client/dist/server/index.js");

const map = "packages/laravel-plugin/dist/bootstrap.js.map";
if (existsSync(map)) {
  cpSync(map, "packages/client/dist/server/index.js.map");
}
