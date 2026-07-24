import { build } from "esbuild";

await build({
  entryPoints: ["packages/client/src/extension.ts"],
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node20",
  outfile: "packages/client/dist/extension.js",
  sourcemap: true,
  external: ["vscode"],
});
