import { build } from "esbuild";

await build({
  entryPoints: ["packages/server/src/standalone.ts"],
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node20",
  outfile: "packages/server/dist/index.js",
  sourcemap: true,
});
