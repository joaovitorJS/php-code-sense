import { describe, expect, it, vi } from "vitest";
import { createTelemetry } from "./telemetry";

function fakeConnection() {
  return { console: { info: vi.fn() } };
}

describe("createTelemetry", () => {
  it("when disabled, never calls console.info", () => {
    const connection = fakeConnection();
    const telemetry = createTelemetry(connection, false);

    telemetry.workspaceIndexed(5000, 100, 20);
    telemetry.reindexed("file:///a.php", 500);

    expect(connection.console.info).not.toHaveBeenCalled();
  });

  it("when enabled, always logs workspaceIndexed", () => {
    const connection = fakeConnection();
    const telemetry = createTelemetry(connection, true);

    telemetry.workspaceIndexed(1234, 42, 10);

    expect(connection.console.info).toHaveBeenCalledTimes(1);
    expect(connection.console.info).toHaveBeenCalledWith(expect.stringContaining("42 files"));
  });

  it("when enabled, only logs reindexed above the slow threshold", () => {
    const connection = fakeConnection();
    const telemetry = createTelemetry(connection, true);

    telemetry.reindexed("file:///fast.php", 5);
    expect(connection.console.info).not.toHaveBeenCalled();

    telemetry.reindexed("file:///slow.php", 250);
    expect(connection.console.info).toHaveBeenCalledTimes(1);
    expect(connection.console.info).toHaveBeenCalledWith(expect.stringContaining("file:///slow.php"));
  });
});
