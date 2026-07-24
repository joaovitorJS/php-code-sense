import { describe, expect, it } from "vitest";
import type { FrameworkPlugin, SymbolLocation } from "./index";

describe("shared types", () => {
  it("SymbolLocation shape is usable at runtime", () => {
    const location: SymbolLocation = { uri: "file:///a.php", line: 1, character: 0 };
    expect(location.uri).toBe("file:///a.php");
  });

  it("FrameworkPlugin only requires a name", () => {
    const plugin: FrameworkPlugin = { name: "test" };
    expect(plugin.name).toBe("test");
  });
});
