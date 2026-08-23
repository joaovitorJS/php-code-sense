import { describe, expect, it } from "vitest";
import { parseInitializationOptions } from "./config";

const ALL_OFF = {
  cacheEnabled: false,
  cacheDir: undefined,
  telemetryEnabled: false,
  formattingEnabled: false,
  formatterPath: undefined,
  vendorIndexEnabled: false,
};

describe("parseInitializationOptions", () => {
  it("defaults everything off when initializationOptions is undefined", () => {
    expect(parseInitializationOptions(undefined)).toEqual(ALL_OFF);
  });

  it("defaults everything off for an empty object", () => {
    expect(parseInitializationOptions({})).toEqual(ALL_OFF);
  });

  it("picks up cacheEnabled, cacheDir and telemetryEnabled when well-formed", () => {
    expect(parseInitializationOptions({ cacheEnabled: true, cacheDir: "/tmp/x", telemetryEnabled: true })).toEqual({
      ...ALL_OFF,
      cacheEnabled: true,
      cacheDir: "/tmp/x",
      telemetryEnabled: true,
    });
  });

  it("falls back to safe defaults when fields have the wrong type", () => {
    expect(parseInitializationOptions({ cacheEnabled: "yes", cacheDir: 123, telemetryEnabled: 1 })).toEqual(ALL_OFF);
  });

  it("doesn't throw for a non-object payload (string, number, null, array)", () => {
    for (const raw of ["oops", 42, null, ["a"]]) {
      expect(parseInitializationOptions(raw)).toEqual(ALL_OFF);
    }
  });

  it("Fase 17.2: picks up formattingEnabled and formatterPath when well-formed", () => {
    expect(parseInitializationOptions({ formattingEnabled: true, formatterPath: "/custom/bin/pint" })).toEqual({
      ...ALL_OFF,
      formattingEnabled: true,
      formatterPath: "/custom/bin/pint",
    });
  });

  it("Fase 17.2: falls back to safe defaults when formatting fields have the wrong type", () => {
    expect(parseInitializationOptions({ formattingEnabled: "yes", formatterPath: 123 })).toEqual(ALL_OFF);
  });

  it("Bug fix: picks up vendorIndexEnabled when well-formed", () => {
    expect(parseInitializationOptions({ vendorIndexEnabled: true })).toEqual({ ...ALL_OFF, vendorIndexEnabled: true });
  });

  it("Bug fix: falls back to false for vendorIndexEnabled when the wrong type", () => {
    expect(parseInitializationOptions({ vendorIndexEnabled: "yes" })).toEqual(ALL_OFF);
  });
});
