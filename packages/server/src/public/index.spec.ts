import { describe, expect, it } from "vitest";
import { registerPlugin, startServer } from "./index";
import { getRegisteredPlugins } from "../pluginRegistry";

describe("registerPlugin", () => {
  it("accepts a plugin without throwing", () => {
    expect(() => registerPlugin({ name: "test-noop" })).not.toThrow();
  });

  it("Fase 4: actually registers the plugin — definition.ts/completion.ts consult this same registry", () => {
    const before = getRegisteredPlugins().length;
    registerPlugin({ name: "test-registered" });
    expect(getRegisteredPlugins().length).toBe(before + 1);
    expect(getRegisteredPlugins().some((p) => p.name === "test-registered")).toBe(true);
  });

  it("also re-exports startServer, so a plugin's bootstrap composition root only needs this one import", () => {
    expect(typeof startServer).toBe("function");
  });
});
