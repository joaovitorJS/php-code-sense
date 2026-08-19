import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { resolveStubsRoot } from "./resolveStubsRoot";

describe("resolveStubsRoot", () => {
  let root: string;

  afterEach(() => {
    if (root) rmSync(root, { recursive: true, force: true });
  });

  it("finds vendor/phpstorm-stubs from the repo root itself", () => {
    root = mkdtempSync(join(tmpdir(), "stubs-root-"));
    mkdirSync(join(root, "vendor", "phpstorm-stubs"), { recursive: true });

    expect(resolveStubsRoot(root)).toBe(join(root, "vendor", "phpstorm-stubs"));
  });

  it("finds it from packages/server/src (dev, unbundled)", () => {
    root = mkdtempSync(join(tmpdir(), "stubs-root-"));
    mkdirSync(join(root, "vendor", "phpstorm-stubs"), { recursive: true });
    const start = join(root, "packages", "server", "src");
    mkdirSync(start, { recursive: true });

    expect(resolveStubsRoot(start)).toBe(join(root, "vendor", "phpstorm-stubs"));
  });

  it("finds it from packages/client/dist/server — the composed bundle the packaged VSCode extension actually ships", () => {
    root = mkdtempSync(join(tmpdir(), "stubs-root-"));
    mkdirSync(join(root, "vendor", "phpstorm-stubs"), { recursive: true });
    const start = join(root, "packages", "client", "dist", "server");
    mkdirSync(start, { recursive: true });

    expect(resolveStubsRoot(start)).toBe(join(root, "vendor", "phpstorm-stubs"));
  });

  it("returns undefined when no ancestor has a vendor/phpstorm-stubs directory", () => {
    root = mkdtempSync(join(tmpdir(), "stubs-root-"));
    const start = join(root, "packages", "client", "dist", "server");
    mkdirSync(start, { recursive: true });

    expect(resolveStubsRoot(start)).toBeUndefined();
  });
});
