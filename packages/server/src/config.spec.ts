import { describe, expect, it } from "vitest";
import { parseInitializationOptions } from "./config";

describe("parseInitializationOptions", () => {
  it("defaults everything off when initializationOptions is undefined", () => {
    expect(parseInitializationOptions(undefined)).toEqual({
      cacheEnabled: false,
      cacheDir: undefined,
      telemetryEnabled: false,
    });
  });

  it("defaults everything off for an empty object", () => {
    expect(parseInitializationOptions({})).toEqual({
      cacheEnabled: false,
      cacheDir: undefined,
      telemetryEnabled: false,
    });
  });

  it("picks up cacheEnabled, cacheDir and telemetryEnabled when well-formed", () => {
    expect(parseInitializationOptions({ cacheEnabled: true, cacheDir: "/tmp/x", telemetryEnabled: true })).toEqual({
      cacheEnabled: true,
      cacheDir: "/tmp/x",
      telemetryEnabled: true,
    });
  });

  it("falls back to safe defaults when fields have the wrong type", () => {
    expect(parseInitializationOptions({ cacheEnabled: "yes", cacheDir: 123, telemetryEnabled: 1 })).toEqual({
      cacheEnabled: false,
      cacheDir: undefined,
      telemetryEnabled: false,
    });
  });

  it("doesn't throw for a non-object payload (string, number, null, array)", () => {
    for (const raw of ["oops", 42, null, ["a"]]) {
      expect(parseInitializationOptions(raw)).toEqual({
        cacheEnabled: false,
        cacheDir: undefined,
        telemetryEnabled: false,
      });
    }
  });
});
