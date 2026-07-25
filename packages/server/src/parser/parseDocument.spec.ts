import { describe, expect, it } from "vitest";
import { parseDocument } from "./parseDocument";

describe("parseDocument", () => {
  it("parses valid PHP with no errors", () => {
    const { ast, errors } = parseDocument("file:///valid.php", "<?php class Foo {}");
    expect(errors).toEqual([]);
    expect(ast.kind).toBe("program");
  });

  it("recovers from syntactically invalid PHP instead of throwing", () => {
    const { errors } = parseDocument("file:///broken.php", "<?php class Foo {");
    expect(() => parseDocument("file:///broken.php", "<?php class Foo {")).not.toThrow();
    expect(errors.length).toBeGreaterThan(0);
  });
});
