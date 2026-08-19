/** Per-key debouncer — a `schedule` call cancels any pending timer for that same key, so only the last call within `delayMs` of quiet actually runs `fn`. Used to coalesce rapid-fire `onDidChangeContent` events (one per keystroke) into a single reparse. */
export function createDebouncer<T>(delayMs: number, fn: (arg: T) => void): { schedule(key: string, arg: T): void; cancel(key: string): void } {
  const timers = new Map<string, NodeJS.Timeout>();

  return {
    schedule(key: string, arg: T): void {
      const existing = timers.get(key);
      if (existing) clearTimeout(existing);

      timers.set(
        key,
        setTimeout(() => {
          timers.delete(key);
          fn(arg);
        }, delayMs),
      );
    },
    cancel(key: string): void {
      const existing = timers.get(key);
      if (existing) clearTimeout(existing);
      timers.delete(key);
    },
  };
}
