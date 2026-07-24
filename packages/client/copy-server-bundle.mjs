import { cpSync, existsSync, mkdirSync } from "node:fs";

mkdirSync("packages/client/dist/server", { recursive: true });
cpSync("packages/server/dist/index.js", "packages/client/dist/server/index.js");

const map = "packages/server/dist/index.js.map";
if (existsSync(map)) {
  cpSync(map, "packages/client/dist/server/index.js.map");
}
