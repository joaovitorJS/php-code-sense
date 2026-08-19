import { build } from "esbuild";

await build({
  entryPoints: ["packages/laravel-plugin/src/bootstrap.ts"],
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node20",
  outfile: "packages/laravel-plugin/dist/bootstrap.js",
  sourcemap: true,
});
