import { describe, expect, it } from "vitest";
import { registerPlugin } from "./index";

describe("registerPlugin", () => {
  it("accepts a plugin without throwing (Fase 0: no dispatch wiring yet)", () => {
    expect(() => registerPlugin({ name: "test" })).not.toThrow();
  });
});
