import type { CompletionItem, FrameworkPlugin, Location, PluginContext, PluginHoverContent, Position, SymbolLocation, VirtualMember } from "@php-code-sense/shared";
import { resolveFacadeTargetClass } from "./facades";
import { isEloquentCollectionElementAccessor, provideEloquentVirtualMembers } from "./eloquent";
import { provideManualHintVirtualMembers } from "./manualHints";
import { provideEnvCompletionItems, provideRouteParameterCompletionItems, resolveLaravelMagicString } from "./magicHelpers";
import { provideBladeCompletionItems, provideBladeDefinition } from "./blade";
import { provideValidationRuleCompletionItems, provideValidationRuleHover } from "./validationRules";
import { isLaravelHelperFunction } from "./helperFunctions";

function resolveFacadeSymbol(reference: string, _from: SymbolLocation, context: PluginContext): Location | undefined {
  const targetFqn = resolveFacadeTargetClass(reference);
  return targetFqn ? context.findClassLocation(targetFqn) : undefined;
}

/**
 * Bug fix: a Facade or a Laravel global helper function (`redirect()`,
 * `view()`, `collect()`, ...) is a real, recognized reference even when its
 * target (in `vendor/`) isn't indexed — `resolveFacadeSymbol` alone can't
 * tell "not a Facade" apart from "is one, but unresolved" (both return
 * `undefined`), which made every Facade *and* every Laravel helper call
 * misfire as "not found" (Fase 7.2). This only needs the name lookup, not
 * `context` at all.
 */
function recognizesReference(reference: string): boolean {
  return resolveFacadeTargetClass(reference) !== undefined || isLaravelHelperFunction(reference);
}

/**
 * Bug fix: generic Facade proxying — any class (core Laravel, or a
 * third-party package like `inertiajs/inertia-laravel`) that declares a
 * `getFacadeAccessor(): string { return X::class; }` method forwards its
 * static calls to `X`'s real members, per Laravel's own Facade convention.
 * This reads the *actual* indexed source, so it works for literally any
 * Facade, not just the ~30 core ones `resolveFacadeTargetClass`'s hardcoded
 * map knows about — but it can't handle a Facade whose accessor is a plain
 * *string* container key rather than a `X::class` constant (e.g. `Auth`'s
 * `getFacadeAccessor()` returns `'auth'`, resolved at runtime via Laravel's
 * IoC container, which this project doesn't model at all). Falling back to
 * the hardcoded map for exactly that case — matching by the Facade's own
 * short class name — covers the single most common real-world one (`Auth`,
 * `DB`, `Cache`, ...) without needing container-binding resolution.
 */
function redirectStaticReceiverFqn(fqn: string, context: PluginContext): string | undefined {
  const dynamic = context.getMethodReturnClassConstant(fqn, "getFacadeAccessor");
  if (dynamic) return dynamic;

  const shortName = fqn.split("\\").pop() ?? fqn;
  return resolveFacadeTargetClass(shortName);
}

/** Fase 10.4/10.5 combine in `env('...')` and validation-rule autocomplete alongside Blade's own variable completion — each contributor scopes itself, so concatenating is safe even outside any one's own context. */
function provideCompletionItems(uri: string, position: Position, context: PluginContext): CompletionItem[] {
  return [
    ...provideBladeCompletionItems(uri, position, context),
    ...provideEnvCompletionItems(uri, position, context),
    ...provideValidationRuleCompletionItems(uri, position, context),
    ...provideRouteParameterCompletionItems(uri, position, context),
  ];
}

/** Fase 10.5: the only current hover contributor — a validation rule's description inside a `rules()` method. */
function provideHover(uri: string, position: Position, context: PluginContext): PluginHoverContent | undefined {
  return provideValidationRuleHover(uri, position, context);
}

/**
 * Fase 15: `ide.json` manual hints apply to any class, not just Eloquent
 * models — unlike `provideEloquentVirtualMembers`'s own sub-contributors
 * (all gated on `isEloquentModel`), this one stands alongside it rather than
 * inside it.
 */
function provideVirtualMembers(fqn: string, context: PluginContext): VirtualMember[] {
  return [...provideEloquentVirtualMembers(fqn, context), ...provideManualHintVirtualMembers(fqn, context)];
}

/**
 * Fase 4: the actual Laravel plugin — Facade resolution (4.1) and Eloquent
 * `$fillable` attributes (4.3). 4.2 (IDE-helper `@method`/`@property`
 * docblocks) needed no Laravel-specific code at all: those are just standard
 * PHP docblock tags, already handled by the framework-agnostic core (3.5/3.7/3.11).
 *
 * Fase 5: `route`/`view`/`config`/`__` magic-string resolution, via the core's
 * generic string-literal-call-argument capture (`resolveMagicString`).
 *
 * Fase 6: Blade — go to definition on `@extends`/`@include`/`@component`, and
 * variable autocomplete inside `{{ }}`/`{!! !!}`, both via `provideDefinition`/
 * `provideCompletionItems` (not `resolveSymbol`/`resolveMagicString` — a
 * `.blade.php` file never produces a core reference or call-argument hit for
 * those to key off of; see `definition.ts`'s Fase 6 note).
 */
export const laravelPlugin: FrameworkPlugin = {
  name: "laravel",
  resolveSymbol: resolveFacadeSymbol,
  provideVirtualMembers,
  resolveMagicString: resolveLaravelMagicString,
  provideDefinition: provideBladeDefinition,
  provideCompletionItems,
  provideHover,
  isCollectionElementAccessor: isEloquentCollectionElementAccessor,
  recognizesReference,
  redirectStaticReceiverFqn,
};
