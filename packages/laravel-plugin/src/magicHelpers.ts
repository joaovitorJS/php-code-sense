import type { Location, MagicStringReference, PluginContext, SymbolLocation } from "@php-code-sense/shared";

const DEFAULT_LOCALE = "en";

function toLocation(location: SymbolLocation): Location {
  return {
    uri: location.uri,
    range: { start: { line: location.line, character: location.character }, end: { line: location.line, character: location.character } },
  };
}

/** `route('posts.show')` → wherever that name is registered, via `->name('posts.show')` on a route definition. */
function resolveRoute(value: string, context: PluginContext): Location | undefined {
  const hit = context.findCallArgumentReferences("name", value)[0];
  return hit ? toLocation(hit) : undefined;
}

/** `view('admin.dashboard')` → `resources/views/admin/dashboard.blade.php` (dot segments become directories). */
function resolveView(value: string, context: PluginContext): Location | undefined {
  const relativePath = `resources/views/${value.replace(/\./g, "/")}.blade.php`;
  const found = context.resolveWorkspaceFile(relativePath);
  return found ? toLocation(found) : undefined;
}

/** `config('app.name')` → `config/app.php` (resolves to the file; the nested key isn't navigated to). */
function resolveConfig(value: string, context: PluginContext): Location | undefined {
  const [file] = value.split(".");
  if (!file) return undefined;
  const found = context.resolveWorkspaceFile(`config/${file}.php`);
  return found ? toLocation(found) : undefined;
}

/**
 * `__('messages.welcome')` → the translation file for the default locale
 * (`lang/en/messages.php`, falling back to the pre-Laravel-9 `resources/lang/`
 * location). Resolves to the file, same scope decision as `resolveConfig`.
 * Locale is assumed `"en"` — reading it from `config/app.php` would need
 * evaluating that file's returned array, not just locating it.
 */
function resolveTranslation(value: string, context: PluginContext): Location | undefined {
  const [file] = value.split(".");
  if (!file) return undefined;

  const candidates = [`lang/${DEFAULT_LOCALE}/${file}.php`, `resources/lang/${DEFAULT_LOCALE}/${file}.php`];
  for (const candidate of candidates) {
    const found = context.resolveWorkspaceFile(candidate);
    if (found) return toLocation(found);
  }
  return undefined;
}

const RESOLVERS: Record<string, (value: string, context: PluginContext) => Location | undefined> = {
  route: resolveRoute,
  view: resolveView,
  config: resolveConfig,
  __: resolveTranslation,
};

/** Fase 5: resolves Laravel's "magic string" helpers (`route`/`view`/`config`/`__`) to wherever they point. */
export function resolveLaravelMagicString(reference: MagicStringReference, _from: SymbolLocation, context: PluginContext): Location | undefined {
  return RESOLVERS[reference.functionName]?.(reference.value, context);
}
