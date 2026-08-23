/**
 * Bug fix: Laravel's own global helper functions (`redirect()`, `view()`,
 * `collect()`, ...) — declared in the framework's `helpers.php`, in
 * `vendor/`, never part of the workspace scan (Fase 2.1, by design). The
 * core's "function not found" diagnostic (7.2) only ever knew about the
 * project's own declared functions and PHP core stubs, so every single one
 * of these misfired constantly on real Laravel code — this is the
 * function-name equivalent of `FACADE_TARGET_CLASSES` (`facades.ts`): a
 * stable, well-known list (https://laravel.com/docs/helpers), recognized by
 * name only — no attempt to resolve *to* anything, same honesty as Facade
 * recognition already has.
 */
export const LARAVEL_HELPER_FUNCTIONS = new Set([
  "abort",
  "abort_if",
  "abort_unless",
  "app",
  "auth",
  "back",
  "bcrypt",
  "blank",
  "broadcast",
  "cache",
  "class_basename",
  "class_uses_recursive",
  "collect",
  "config",
  "context",
  "cookie",
  "csrf_field",
  "csrf_token",
  "decrypt",
  "dd",
  "dispatch",
  "dispatch_sync",
  "dump",
  "encrypt",
  "env",
  "event",
  "fake",
  "filled",
  "info",
  "literal",
  "logger",
  "method_field",
  "now",
  "old",
  "once",
  "optional",
  "policy",
  "redirect",
  "report",
  "report_if",
  "report_unless",
  "request",
  "rescue",
  "resolve",
  "response",
  "retry",
  "session",
  "str",
  "tap",
  "throw_if",
  "throw_unless",
  "today",
  "trait_uses_recursive",
  "transform",
  "validator",
  "value",
  "view",
  "with",
  "windows_os",
]);

export function isLaravelHelperFunction(name: string): boolean {
  return LARAVEL_HELPER_FUNCTIONS.has(name);
}
