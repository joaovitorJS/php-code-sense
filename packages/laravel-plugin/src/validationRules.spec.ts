import type { PluginContext } from "@php-code-sense/shared";
import { describe, expect, it } from "vitest";
import { provideValidationRuleCompletionItems, provideValidationRuleHover } from "./validationRules";

function stubContext(overrides: Partial<PluginContext>): PluginContext {
  return {
    findClassLocation: () => undefined,
    isSameOrDescendantOf: () => false,
    getSuperclassFqn: () => undefined,
    getPropertyStringArrayValues: () => undefined,
    findCallArgumentReferences: () => [],
    resolveWorkspaceFile: () => undefined,
    getCallDataKeys: () => [],
    getDocumentText: () => undefined,
    relativePathOf: () => undefined,
    findEnclosingMethodName: () => undefined,
    getMethodReturnCall: () => undefined,
    getMethodReturnClassConstant: () => undefined,
    getOwnMethodNames: () => [],
    findClosureCalls: () => [],
    listWorkspaceFiles: () => [],
    findChainedCallArgument: () => undefined,
    findCallArgumentValues: () => [],
    ...overrides,
  };
}

const URI = "file:///a.php";
// Line under test: "        'title' => 'required|string|max:255',"
const LINE = "        'title' => 'required|string|max:255',";

describe("provideValidationRuleHover", () => {
  it("describes the rule token under the cursor", () => {
    const context = stubContext({ findEnclosingMethodName: () => "rules", getDocumentText: () => LINE });

    // character 21 lands inside "required"
    const hover = provideValidationRuleHover(URI, { line: 0, character: 21 }, context);
    expect(hover?.contents).toContain("required");
  });

  it("describes a later rule token in the same pipe-separated string (max, ignoring its :255 parameter)", () => {
    const context = stubContext({ findEnclosingMethodName: () => "rules", getDocumentText: () => LINE });

    const maxCharacter = LINE.indexOf("max") + 1;
    const hover = provideValidationRuleHover(URI, { line: 0, character: maxCharacter }, context);
    expect(hover?.contents).toContain("max");
  });

  it("returns undefined outside a rules() method", () => {
    const context = stubContext({ findEnclosingMethodName: () => "other", getDocumentText: () => LINE });
    expect(provideValidationRuleHover(URI, { line: 0, character: 21 }, context)).toBeUndefined();
  });

  it("returns undefined when the cursor isn't inside a string literal at all", () => {
    const context = stubContext({ findEnclosingMethodName: () => "rules", getDocumentText: () => "    return [];" });
    expect(provideValidationRuleHover(URI, { line: 0, character: 2 }, context)).toBeUndefined();
  });

  it("returns undefined for an unrecognized rule name", () => {
    const context = stubContext({ findEnclosingMethodName: () => "rules", getDocumentText: () => "'totallyMadeUpRule'" });
    expect(provideValidationRuleHover(URI, { line: 0, character: 5 }, context)).toBeUndefined();
  });
});

describe("provideValidationRuleCompletionItems", () => {
  it("suggests rule names matching the partial typed after the last |", () => {
    const context = stubContext({ findEnclosingMethodName: () => "rules", getDocumentText: () => "'required|str" });

    const items = provideValidationRuleCompletionItems(URI, { line: 0, character: 13 }, context);
    expect(items.map((i) => i.label)).toEqual(["string"]);
  });

  it("suggests every rule for an empty partial (right after an opening quote or a |)", () => {
    const context = stubContext({ findEnclosingMethodName: () => "rules", getDocumentText: () => "'" });

    const items = provideValidationRuleCompletionItems(URI, { line: 0, character: 1 }, context);
    expect(items.length).toBeGreaterThan(10);
    expect(items.some((i) => i.label === "required")).toBe(true);
  });

  it("suggests nothing once a `:` has been typed in the current segment (a rule parameter, e.g. max:2)", () => {
    const context = stubContext({ findEnclosingMethodName: () => "rules", getDocumentText: () => "'max:2" });
    expect(provideValidationRuleCompletionItems(URI, { line: 0, character: 6 }, context)).toEqual([]);
  });

  it("suggests nothing outside a rules() method", () => {
    const context = stubContext({ findEnclosingMethodName: () => "other", getDocumentText: () => "'req" });
    expect(provideValidationRuleCompletionItems(URI, { line: 0, character: 4 }, context)).toEqual([]);
  });
});
