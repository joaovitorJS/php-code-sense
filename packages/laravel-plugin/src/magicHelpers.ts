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

const RESOLVERS: Record<string, (value: string, context: PluginContext) => Location | undefined> = {
  route: resolveRoute,
  view: resolveView,
  config: resolveConfig,
  env: resolveEnv,
  __: resolveTranslation,
};

/** Fase 5 (+ Fase 10.4's `env`): resolves Laravel's "magic string" helpers to wherever they point. */
export function resolveLaravelMagicString(reference: MagicStringReference, _from: SymbolLocation, context: PluginContext): Location | undefined {
  return RESOLVERS[reference.functionName]?.(reference.value, context);
}

// LSP's CompletionItemKind.Constant (21) — a raw literal, same reasoning as
// blade/index.ts's own VARIABLE_COMPLETION_KIND (avoids a direct dependency
// on vscode-languageserver-types just for one enum member).
const ENV_KEY_COMPLETION_KIND = 21;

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
    items.push({ label: key, kind: ENV_KEY_COMPLETION_KIND, insertText: key });
  }
  return items;
}
