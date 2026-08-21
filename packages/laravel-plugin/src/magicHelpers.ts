import type { CompletionItem, Location, MagicStringReference, PluginContext, Position, SymbolLocation } from "@php-code-sense/shared";
import { toLocation, viewRelativePath } from "./locations";

const DEFAULT_LOCALE = "en";

/** `route('posts.show')` → wherever that name is registered, via `->name('posts.show')` on a route definition. */
function resolveRoute(value: string, context: PluginContext): Location | undefined {
  const hit = context.findCallArgumentReferences("name", value)[0];
  return hit ? toLocation(hit) : undefined;
}

/** `view('admin.dashboard')` → `resources/views/admin/dashboard.blade.php`. */
function resolveView(value: string, context: PluginContext): Location | undefined {
  const found = context.resolveWorkspaceFile(viewRelativePath(value));
  return found ? toLocation(found) : undefined;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** The 0-based line index of the first line matching `pattern`, or `undefined` if none does. */
function findLine(text: string, pattern: RegExp): number | undefined {
  const index = text.split("\n").findIndex((line) => pattern.test(line));
  return index === -1 ? undefined : index;
}

function toFileLocation(uri: string, line: number): Location {
  return { uri, range: { start: { line, character: 0 }, end: { line, character: 0 } } };
}

/**
 * `config('app.name')` → `config/app.php`, navigated to the `'name' => ...`
 * line itself when there's exactly one nested segment (a plain regex line
 * search over the file's text, same spirit as the Blade scanner — not a
 * second PHP parser). A deeper path (`config('services.stripe.key')`) falls
 * back to just the file, same as before — not attempted here.
 */
function resolveConfig(value: string, context: PluginContext): Location | undefined {
  const [file, ...rest] = value.split(".");
  if (!file) return undefined;

  const found = context.resolveWorkspaceFile(`config/${file}.php`);
  if (!found) return undefined;

  if (rest.length === 1) {
    const text = context.getDocumentText(found.uri);
    const line = text ? findLine(text, new RegExp(`['"]${escapeRegExp(rest[0]!)}['"]\\s*=>`)) : undefined;
    if (line !== undefined) return toFileLocation(found.uri, line);
  }

  return toLocation(found);
}

/**
 * Fase 10.4: `env('APP_NAME')` → `.env` (falling back to `.env.example`,
 * since `.env` itself is normally gitignored and may not exist in a freshly
 * cloned project), navigated to the `APP_NAME=` line when found.
 */
function resolveEnv(value: string, context: PluginContext): Location | undefined {
  const found = context.resolveWorkspaceFile(".env") ?? context.resolveWorkspaceFile(".env.example");
  if (!found) return undefined;

  const text = context.getDocumentText(found.uri);
  const line = text ? findLine(text, new RegExp(`^${escapeRegExp(value)}=`)) : undefined;
  return line !== undefined ? toFileLocation(found.uri, line) : toLocation(found);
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

/** `asset('css/app.css')` → `public/css/app.css`. */
function resolveAsset(value: string, context: PluginContext): Location | undefined {
  const found = context.resolveWorkspaceFile(`public/${value}`);
  return found ? toLocation(found) : undefined;
}

/** `storage_path('app/file.txt')` → `storage/app/file.txt`. */
function resolveStoragePath(value: string, context: PluginContext): Location | undefined {
  const found = context.resolveWorkspaceFile(`storage/${value}`);
  return found ? toLocation(found) : undefined;
}

// Fase 16: `mix('css/app.css')` normally resolves through `public/mix-manifest.json`
// (which maps the request to a hashed, versioned filename) — ignored here,
// approximating it as the same direct `public/` path `asset()` already
// resolves (gap accepted, same "resolve the common case, not every layer of
// indirection" spirit as `resolveConfig` only following one nested segment).
const resolveMix = resolveAsset;

const RESOLVERS: Record<string, (value: string, context: PluginContext) => Location | undefined> = {
  route: resolveRoute,
  view: resolveView,
  config: resolveConfig,
  env: resolveEnv,
  __: resolveTranslation,
  asset: resolveAsset,
  storage_path: resolveStoragePath,
  mix: resolveMix,
};

/** Fase 5 (+ Fase 10.4's `env`): resolves Laravel's "magic string" helpers to wherever they point. */
export function resolveLaravelMagicString(reference: MagicStringReference, _from: SymbolLocation, context: PluginContext): Location | undefined {
  return RESOLVERS[reference.functionName]?.(reference.value, context);
}

// LSP's CompletionItemKind.Constant (21) — a raw literal, same reasoning as
// blade/index.ts's own VARIABLE_COMPLETION_KIND (avoids a direct dependency
// on vscode-languageserver-types just for one enum member). Shared by every
// raw-literal completion this file offers (env keys, route parameters).
const RAW_LITERAL_COMPLETION_KIND = 21;

// Matches an unterminated `env('PARTIAL` / `env("PARTIAL` right up to the
// cursor — mid-typing, so the string isn't closed yet. Env var names are
// conventionally SCREAMING_SNAKE_CASE; the partial itself may be empty.
const ENV_CALL_PREFIX_PATTERN = /\benv\(\s*['"]([A-Za-z0-9_]*)$/;

/**
 * Fase 10.4: autocomplete for `env('...')` — lists keys already declared in
 * `.env`/`.env.example`, detected the same way Blade's own variable
 * completion detects its own context: a regex over the current line's text
 * up to the cursor, not a real parse of the (possibly incomplete) call.
 */
export function provideEnvCompletionItems(uri: string, position: Position, context: PluginContext): CompletionItem[] {
  const line = context.getDocumentText(uri)?.split("\n")[position.line];
  if (line === undefined) return [];

  const match = ENV_CALL_PREFIX_PATTERN.exec(line.slice(0, position.character));
  if (!match) return [];
  const partial = match[1]!;

  const found = context.resolveWorkspaceFile(".env") ?? context.resolveWorkspaceFile(".env.example");
  const text = found ? context.getDocumentText(found.uri) : undefined;
  if (!text) return [];

  const seen = new Set<string>();
  const items: CompletionItem[] = [];
  for (const line of text.split("\n")) {
    const key = /^([A-Za-z0-9_]+)=/.exec(line)?.[1];
    if (!key || seen.has(key) || !key.startsWith(partial)) continue;
    seen.add(key);
    items.push({ label: key, kind: RAW_LITERAL_COMPLETION_KIND, insertText: key });
  }
  return items;
}

// Matches `route('posts.show', [` right up to the cursor — optionally with
// zero or more already-typed `'key' => value,` pairs before it, and a
// partial key (possibly empty) being typed right now. Same single-line, not-
// a-real-parse cut as `ENV_CALL_PREFIX_PATTERN` above — a multi-line array
// literal isn't recognized (an accepted gap, not attempted).
const ROUTE_PARAMETER_CALL_PREFIX_PATTERN =
  /\broute\(\s*['"]([\w.]+)['"]\s*,\s*\[\s*(?:['"][A-Za-z0-9_]*['"]\s*=>\s*[^,]*,\s*)*['"]?([A-Za-z0-9_]*)$/;

// `{id}`/`{id?}` (Laravel's optional-parameter marker, ignored here — either
// way it's the same parameter name to offer).
const ROUTE_URI_PARAMETER_PATTERN = /\{(\w+)\??\}/g;

/**
 * Fase 15: autocomplete for a named route's own `{param}` placeholders when
 * filling in `route('posts.show', [...])`'s second argument — e.g. offers
 * `id` for a route registered as `Route::get('/posts/{id}', ...)->name('posts.show')`.
 * Reuses the core's generic `findChainedCallArgument` (the URI string chained
 * onto the `->name(...)` call) — the core has no idea these are route
 * parameters, only that a `->name(x)` call was itself chained onto another
 * call whose first argument was a string.
 */
export function provideRouteParameterCompletionItems(uri: string, position: Position, context: PluginContext): CompletionItem[] {
  const line = context.getDocumentText(uri)?.split("\n")[position.line];
  if (line === undefined) return [];

  const match = ROUTE_PARAMETER_CALL_PREFIX_PATTERN.exec(line.slice(0, position.character));
  if (!match) return [];
  const [, routeName, partial] = match;

  const routeUri = context.findChainedCallArgument("name", routeName!);
  if (!routeUri) return [];

  const seen = new Set<string>();
  const items: CompletionItem[] = [];
  for (const paramMatch of routeUri.matchAll(ROUTE_URI_PARAMETER_PATTERN)) {
    const name = paramMatch[1]!;
    if (seen.has(name) || !name.startsWith(partial!)) continue;
    seen.add(name);
    items.push({ label: name, kind: RAW_LITERAL_COMPLETION_KIND, insertText: name });
  }
  return items;
}
