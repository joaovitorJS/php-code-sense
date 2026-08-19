import { describe, expect, it } from "vitest";
import type { FrameworkPlugin, MagicStringReference, PluginContext, SymbolLocation, VirtualMember } from "./index";

const STUB_CONTEXT: PluginContext = {
  findClassLocation: () => undefined,
  isSameOrDescendantOf: () => false,
  getSuperclassFqn: () => undefined,
  getPropertyStringArrayValues: () => undefined,
  findCallArgumentReferences: () => [],
  resolveWorkspaceFile: () => undefined,
  getCallDataKeys: () => [],
  getDocumentText: () => undefined,
  relativePathOf: () => undefined,
};

describe("shared types", () => {
  it("SymbolLocation shape is usable at runtime", () => {
    const location: SymbolLocation = { uri: "file:///a.php", line: 1, character: 0 };
    expect(location.uri).toBe("file:///a.php");
  });

  it("FrameworkPlugin only requires a name", () => {
    const plugin: FrameworkPlugin = { name: "test" };
    expect(plugin.name).toBe("test");
  });

  it("FrameworkPlugin hooks receive a PluginContext for querying the core index", () => {
    const plugin: FrameworkPlugin = {
      name: "test",
      resolveSymbol: (reference, _from, context) => context.findClassLocation(reference),
    };
    expect(plugin.resolveSymbol?.("Foo", { uri: "file:///a.php", line: 0, character: 0 }, STUB_CONTEXT)).toBeUndefined();
  });

  it("VirtualMember models an Eloquent-style attribute", () => {
    const member: VirtualMember = { name: "title", kind: "property", type: "string" };
    expect(member.kind).toBe("property");
  });

  it("resolveMagicString receives the parsed reference plus a PluginContext", () => {
    const plugin: FrameworkPlugin = {
      name: "test",
      resolveMagicString: (reference, _from, context) => context.resolveWorkspaceFile(`resources/views/${reference.value}.blade.php`),
    };
    const reference: MagicStringReference = { functionName: "view", argumentIndex: 0, value: "welcome" };
    expect(plugin.resolveMagicString?.(reference, { uri: "file:///a.php", line: 0, character: 0 }, STUB_CONTEXT)).toBeUndefined();
  });
});
