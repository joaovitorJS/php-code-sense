import type { FrameworkPlugin, Location, PluginContext, SymbolLocation } from "@php-code-sense/shared";
import { resolveFacadeTargetClass } from "./facades";
import { provideEloquentVirtualMembers } from "./eloquent";
import { resolveLaravelMagicString } from "./magicHelpers";
import { provideBladeCompletionItems, provideBladeDefinition } from "./blade";

function resolveFacadeSymbol(reference: string, _from: SymbolLocation, context: PluginContext): Location | undefined {
  const targetFqn = resolveFacadeTargetClass(reference);
  return targetFqn ? context.findClassLocation(targetFqn) : undefined;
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
  provideVirtualMembers: provideEloquentVirtualMembers,
  resolveMagicString: resolveLaravelMagicString,
  provideDefinition: provideBladeDefinition,
  provideCompletionItems: provideBladeCompletionItems,
};
