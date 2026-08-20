import type { CompletionItem, PluginContext, PluginHoverContent, Position } from "@php-code-sense/shared";

/** Laravel's built-in validation rules (a representative subset of the most common ones, not the full reference) — name → a one-line description, same "static table" pattern as `facades.ts`. */
const VALIDATION_RULES: Record<string, string> = {
  required: "The field must be present and not empty.",
  nullable: "The field may be `null`.",
  sometimes: "Only validate the field if it's present in the input.",
  filled: "The field must not be empty when it's present.",
  present: "The field must be present in the input, but can be empty.",
  string: "The field must be a string.",
  integer: "The field must be an integer.",
  numeric: "The field must be numeric.",
  boolean: "The field must be a boolean (`true`/`false`, `1`/`0`, `\"1\"`/`\"0\"`).",
  array: "The field must be a PHP array.",
  email: "The field must be a valid email address.",
  url: "The field must be a valid URL.",
  date: "The field must be a valid date, per `strtotime`.",
  date_format: "The field must match the given date format.",
  min: "The field must have a minimum value/length (`min:3`).",
  max: "The field must not exceed a maximum value/length (`max:255`).",
  size: "The field must have an exact size/length (`size:10`).",
  between: "The field must be between a min and max value/length (`between:1,10`).",
  in: "The field must be one of the given values (`in:foo,bar`).",
  not_in: "The field must not be any of the given values (`not_in:foo,bar`).",
  unique: "The field must not already exist in a database table/column (`unique:users,email`).",
  exists: "The field must exist in a database table/column (`exists:users,id`).",
  confirmed: "There must be a matching `<field>_confirmation` field with the same value.",
  same: "The field must match another field's value (`same:password`).",
  different: "The field must differ from another field's value (`different:old_password`).",
  regex: "The field must match the given regular expression.",
  alpha: "The field must be entirely alphabetic characters.",
  alpha_num: "The field must be entirely alphanumeric characters.",
  alpha_dash: "The field may contain letters, numbers, dashes, and underscores.",
  digits: "The field must be numeric and have an exact length (`digits:4`).",
  digits_between: "The field must be numeric with a length between the given values.",
  image: "The uploaded file must be an image (jpg, png, bmp, gif, svg, or webp).",
  file: "The field must be a successfully uploaded file.",
  mimes: "The uploaded file must have one of the given MIME types by extension (`mimes:pdf,docx`).",
  dimensions: "The uploaded image must match the given constraints (width, height, ratio, ...).",
  distinct: "No two array values for this field may be equal.",
  prohibited: "The field must be empty or not present.",
  gt: "The field must be greater than another given field/value.",
  gte: "The field must be greater than or equal to another given field/value.",
  lt: "The field must be less than another given field/value.",
  lte: "The field must be less than or equal to another given field/value.",
};

// LSP's CompletionItemKind.Keyword (14) — same raw-literal reasoning as
// `magicHelpers.ts`'s `ENV_KEY_COMPLETION_KIND`.
const RULE_COMPLETION_KIND = 14;

/** Whether `position` sits inside a `rules()` method — Laravel's `FormRequest::rules()` convention, but detected generically via `PluginContext.findEnclosingMethodName`. */
function isInsideRulesMethod(uri: string, position: Position, context: PluginContext): boolean {
  return context.findEnclosingMethodName(uri, position) === "rules";
}

/** The quoted string literal (single or double) on `line` that contains `character`, if any — a plain regex scan, not a real parse (mirrors the rest of this plugin's line-based detection, e.g. `bladeVariablePartial`). Requires the string to already be *closed* — real, already-written code (hover's use case). */
function stringLiteralAt(line: string, character: number): { content: string; startCharacter: number } | undefined {
  const pattern = /'([^']*)'|"([^"]*)"/g;
  for (let match = pattern.exec(line); match; match = pattern.exec(line)) {
    const startCharacter = match.index + 1;
    const content = match[1] ?? match[2] ?? "";
    if (character >= startCharacter && character <= startCharacter + content.length) {
      return { content, startCharacter };
    }
  }
  return undefined;
}

/**
 * The content typed so far inside a string literal that's still *open* right
 * up to `character` — completion's use case, since the closing quote hasn't
 * been typed yet. Finds the nearest quote character before the cursor and
 * takes everything after it (as long as that same quote hasn't reappeared,
 * i.e. it's genuinely still open).
 */
function openStringPrefixAt(line: string, character: number): string | undefined {
  const match = /(['"])((?:(?!\1)[\s\S])*)$/.exec(line.slice(0, character));
  return match?.[2];
}

/** Which `|`-separated rule token (if any) `offset` (relative to the string's own content) falls inside, and that token's rule name (before any `:param`). */
function ruleTokenAt(content: string, offset: number): string | undefined {
  let cursor = 0;
  for (const segment of content.split("|")) {
    const segmentEnd = cursor + segment.length;
    if (offset >= cursor && offset <= segmentEnd) return segment.split(":")[0]!.trim();
    cursor = segmentEnd + 1; // account for the "|" separator itself
  }
  return undefined;
}

/** Fase 10.5: hover showing a validation rule's description, when the cursor is on one inside a `rules()` method's returned array. */
export function provideValidationRuleHover(uri: string, position: Position, context: PluginContext): PluginHoverContent | undefined {
  if (!isInsideRulesMethod(uri, position, context)) return undefined;

  const line = context.getDocumentText(uri)?.split("\n")[position.line];
  const literal = line !== undefined ? stringLiteralAt(line, position.character) : undefined;
  if (!literal) return undefined;

  const ruleName = ruleTokenAt(literal.content, position.character - literal.startCharacter);
  const description = ruleName ? VALIDATION_RULES[ruleName] : undefined;
  return description ? { contents: `**${ruleName}** — ${description}` } : undefined;
}

/** Fase 10.5: autocomplete of rule names while typing inside a `rules()` method's string literals — the string is necessarily still *open* (unclosed) while being typed, unlike hover's already-written-code case. Doesn't suggest anything once a `:` shows up in the current segment (typing a rule's own parameters, e.g. `max:2` — not attempted here). */
export function provideValidationRuleCompletionItems(uri: string, position: Position, context: PluginContext): CompletionItem[] {
  if (!isInsideRulesMethod(uri, position, context)) return [];

  const line = context.getDocumentText(uri)?.split("\n")[position.line];
  const openContent = line !== undefined ? openStringPrefixAt(line, position.character) : undefined;
  if (openContent === undefined) return [];

  const partial = openContent.split("|").pop() ?? "";
  if (partial.includes(":")) return [];

  return Object.entries(VALIDATION_RULES)
    .filter(([rule]) => rule.startsWith(partial))
    .map(([rule, description]) => ({ label: rule, kind: RULE_COMPLETION_KIND, insertText: rule, detail: description }));
}
