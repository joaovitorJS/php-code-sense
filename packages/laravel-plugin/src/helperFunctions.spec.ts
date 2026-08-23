import { describe, expect, it } from "vitest";
import { isLaravelHelperFunction, LARAVEL_HELPER_FUNCTIONS } from "./helperFunctions";

describe("isLaravelHelperFunction", () => {
  it("recognizes well-known Laravel global helper functions", () => {
    expect(isLaravelHelperFunction("redirect")).toBe(true);
    expect(isLaravelHelperFunction("view")).toBe(true);
    expect(isLaravelHelperFunction("collect")).toBe(true);
    expect(isLaravelHelperFunction("dd")).toBe(true);
  });

  it("returns false for a name that isn't a known Laravel helper", () => {
    expect(isLaravelHelperFunction("totallyMadeUp")).toBe(false);
  });

  it("every entry is a plausible PHP function identifier (no accidental typos/whitespace)", () => {
    for (const name of LARAVEL_HELPER_FUNCTIONS) {
      expect(name).toMatch(/^[a-z_][a-z0-9_]*$/);
    }
  });
});
