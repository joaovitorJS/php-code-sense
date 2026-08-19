import { existsSync } from "node:fs";
import { dirname, join } from "node:path";

/**
 * Walks upward from `startDir` looking for a `vendor/phpstorm-stubs` directory,
 * instead of assuming a fixed number of `..` segments up to the repo root.
 * The running server module ends up at different depths depending on how it
 * was launched — `packages/server/src` in dev, `packages/server/dist` for a
 * standalone build, and `packages/client/dist/server` for the composed
 * bundle the packaged VSCode extension actually ships (per
 * `copy-server-bundle.mjs`) — so a hardcoded relative path silently resolves
 * to the wrong place for at least one of those, making every native PHP
 * symbol (e.g. `array_map`) look undeclared. Returns `undefined` if the
 * filesystem root is reached without finding one.
 */
export function resolveStubsRoot(startDir: string): string | undefined {
  let dir = startDir;
  for (;;) {
    const candidate = join(dir, "vendor", "phpstorm-stubs");
    if (existsSync(candidate)) return candidate;

    const parent = dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}
