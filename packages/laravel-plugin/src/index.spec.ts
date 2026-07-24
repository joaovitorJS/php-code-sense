import { describe, expect, it } from "vitest";

describe("laravel-plugin boundary", () => {
  it("imports through server's public surface without touching internals", async () => {
    await expect(import("./index")).resolves.toBeDefined();
  });
});
