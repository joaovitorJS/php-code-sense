import { describe, expect, it } from "vitest";
import { FACADE_TARGET_CLASSES, resolveFacadeTargetClass } from "./facades";

describe("resolveFacadeTargetClass", () => {
  it("resolves well-known Laravel facades to their real class", () => {
    expect(resolveFacadeTargetClass("Route")).toBe("Illuminate\\Routing\\Router");
    expect(resolveFacadeTargetClass("DB")).toBe("Illuminate\\Database\\DatabaseManager");
    expect(resolveFacadeTargetClass("Auth")).toBe("Illuminate\\Auth\\AuthManager");
  });

  it("returns undefined for a name that isn't a known facade", () => {
    expect(resolveFacadeTargetClass("NotAFacade")).toBeUndefined();
  });

  it("every entry maps to an Illuminate-namespaced FQN", () => {
    for (const fqn of Object.values(FACADE_TARGET_CLASSES)) {
      expect(fqn.startsWith("Illuminate\\")).toBe(true);
    }
  });
});
