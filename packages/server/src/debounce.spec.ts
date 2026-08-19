import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createDebouncer } from "./debounce";

describe("createDebouncer", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("calls fn once, with the last argument, after repeated schedule() calls on the same key", () => {
    const fn = vi.fn();
    const debouncer = createDebouncer(200, fn);

    debouncer.schedule("a.php", "v1");
    vi.advanceTimersByTime(100);
    debouncer.schedule("a.php", "v2");
    vi.advanceTimersByTime(100);
    debouncer.schedule("a.php", "v3");
    vi.advanceTimersByTime(200);

    expect(fn).toHaveBeenCalledTimes(1);
    expect(fn).toHaveBeenCalledWith("v3");
  });

  it("fires independently for different keys", () => {
    const fn = vi.fn();
    const debouncer = createDebouncer(200, fn);

    debouncer.schedule("a.php", "a");
    debouncer.schedule("b.php", "b");
    vi.advanceTimersByTime(200);

    expect(fn).toHaveBeenCalledTimes(2);
    expect(fn).toHaveBeenCalledWith("a");
    expect(fn).toHaveBeenCalledWith("b");
  });

  it("cancel() prevents a pending call from firing", () => {
    const fn = vi.fn();
    const debouncer = createDebouncer(200, fn);

    debouncer.schedule("a.php", "a");
    debouncer.cancel("a.php");
    vi.advanceTimersByTime(200);

    expect(fn).not.toHaveBeenCalled();
  });

  it("cancel() on a key with no pending timer is a no-op", () => {
    const fn = vi.fn();
    const debouncer = createDebouncer(200, fn);
    expect(() => debouncer.cancel("nothing-scheduled.php")).not.toThrow();
  });
});
