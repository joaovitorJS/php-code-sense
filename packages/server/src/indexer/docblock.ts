import type { Range } from "vscode-languageserver/node";

export interface DocParamTag {
  name: string;
  type: string;
}

/** Fase 12: an `@see` reference — `target` is the class (optionally `Class::method`, in which case only `Class` is kept) it points to. `range` is only set when `parseDocBlock` was given the comment's own start line — the span of just the target text within its source line, for a Document Link. */
export interface DocSeeTag {
  target: string;
  range?: Range;
}

export interface DocPropertyTag {
  name: string;
  type: string;
  variant: "property" | "property-read" | "property-write";
}

/** Fase 14 — `@template T` (optionally `@template T of Bound`, PHPStan/Psalm convention — real code already uses this, see `fixtures/real-world/bookstack`). `bound` is only parsed, never checked/enforced. */
export interface DocTemplateTag {
  name: string;
  bound?: string;
}

export interface DocMethodTag {
  name: string;
  returnType: string;
  isStatic: boolean;
  /** Raw, unparsed parameter list text (e.g. `"int $x, string $y = null"`). */
  params: string;
}

export interface DocBlock {
  params: DocParamTag[];
  returnType?: string;
  varType?: string;
  /** IDE-helper style magic members (`barryvdh/laravel-ide-helper` convention) — Fase 4 territory, captured here since it's still just docblock reading. */
  properties: DocPropertyTag[];
  methods: DocMethodTag[];
  /** Fase 12 — every `@see` tag, in source order. */
  see: DocSeeTag[];
  /** Fase 14 — every `@template` tag a class/interface/trait declares, in source order. */
  templates: DocTemplateTag[];
  /** Fase 15 — bare (unresolved) names from every `@mixin` tag, in source order — a generic PHPStorm/phpDocumentor convention ("this class also has everything `X` has"), not a Laravel one; `hierarchy.ts`'s `getAllMembers` treats these as one more ancestor to walk, same as `extends`/`implements`/used traits. */
  mixins: string[];
  /**
   * Bug fix: the free-text description before the first `@tag` line, if any
   * (e.g. `"Create an Inertia response."`) — shown in hover so a docblock's
   * own prose is visible, not just structured `@param`/`@return` data, same
   * as Intelephense/PHPStorm already do. Blank lines within it are preserved
   * (paragraph breaks); leading/trailing blank lines are trimmed. `undefined`
   * when the docblock has no prose at all (tags only, or empty).
   */
  summary?: string;
}

// One type "word": optional `?` nullable prefix, a name (namespaced via `\`), an
// optional generic-ish `<...>` shape (PHPStan/Psalm array generics — may itself
// contain a comma-space, e.g. `array<int, string>`), and any number of `[]` array
// suffixes. Repeated with `|`/`&` to cover unions and intersections.
const TYPE_TOKEN = String.raw`\??[\w\\]+(?:<[^>]*>)?(?:\[\])*`;
const TYPE_EXPR = String.raw`${TYPE_TOKEN}(?:\s*[|&]\s*${TYPE_TOKEN})*`;

const PARAM_RE = new RegExp(`^@param\\s+(${TYPE_EXPR})\\s+(\\$\\w+)`);
const RETURN_RE = new RegExp(`^@return\\s+(${TYPE_EXPR})`);
const VAR_RE = new RegExp(`^@var\\s+(${TYPE_EXPR})`);
const PROPERTY_RE = new RegExp(`^@(property-read|property-write|property)\\s+(${TYPE_EXPR})\\s+(\\$\\w+)`);
const METHOD_RE = new RegExp(`^@method\\s+(static\\s+)?(${TYPE_EXPR})\\s+(\\w+)\\s*\\(([^)]*)\\)`);
// `@see Foo`, `@see Foo::bar`, `@see Foo::bar()` — only the class part is kept; a
// method suffix (if any) is matched but discarded, same as `firstArgumentClassName`
// discards a relation's method name elsewhere in the project.
const SEE_RE = /^@see\s+([\w\\]+)(?:::\w+(?:\(\))?)?/;
const TEMPLATE_RE = new RegExp(`^@template\\s+(\\w+)(?:\\s+of\\s+(${TYPE_EXPR}))?`);
const MIXIN_RE = /^@mixin\s+([\w\\]+)/;

function stripDelimiters(raw: string): string[] {
  return raw
    .replace(/^\/\*\*/, "")
    .replace(/\*\/$/, "")
    .split("\n")
    .map((line) => line.replace(/^\s*\*\s?/, "").trim());
}

/**
 * Fase 3.5: reads `@param`/`@return`/`@var`/`@property(-read|-write)`/`@method`
 * from a raw docblock comment. Types are kept as their raw text (`"int|null"`,
 * `"array<int, string>"`, `"?Foo"`) — turning that text into a structured
 * representation is Fase 3.6's job (the internal type model); this stage only
 * has to read it back without truncating at the first `|`/`&`/`<`.
 *
 * Fase 12: `startLine` (the comment's own 0-based LSP start line, when the
 * caller has it — `walk.ts`'s `docBlockOf` passes the comment node's own
 * `.loc`) lets `@see` tags carry a `range` for Document Links. Every other
 * tag stays position-less (they've never needed one), so `raw.split("\n")`
 * (the *un*-stripped lines, index-aligned with `stripDelimiters`' output —
 * both just split on `\n`) is only consulted for the `@see` branch, to find
 * the target text's real column in the original source line.
 */
export function parseDocBlock(raw: string, startLine?: number): DocBlock {
  const doc: DocBlock = { params: [], properties: [], methods: [], see: [], templates: [], mixins: [] };
  const strippedLines = stripDelimiters(raw);
  const rawLines = raw.split("\n");

  const summaryLines: string[] = [];
  let inSummary = true;

  for (let index = 0; index < strippedLines.length; index++) {
    const line = strippedLines[index];

    if (inSummary) {
      if (line.startsWith("@")) {
        inSummary = false;
      } else {
        summaryLines.push(line);
        continue;
      }
    }

    const param = PARAM_RE.exec(line);
    if (param) {
      doc.params.push({ type: param[1], name: param[2] });
      continue;
    }

    const returnTag = RETURN_RE.exec(line);
    if (returnTag) {
      doc.returnType = returnTag[1];
      continue;
    }

    const varTag = VAR_RE.exec(line);
    if (varTag) {
      doc.varType = varTag[1];
      continue;
    }

    const property = PROPERTY_RE.exec(line);
    if (property) {
      doc.properties.push({ variant: property[1] as DocPropertyTag["variant"], type: property[2], name: property[3] });
      continue;
    }

    const method = METHOD_RE.exec(line);
    if (method) {
      doc.methods.push({ isStatic: Boolean(method[1]), returnType: method[2], name: method[3], params: method[4].trim() });
      continue;
    }

    const see = SEE_RE.exec(line);
    if (see) {
      const target = see[1];
      const character = rawLines[index]?.indexOf(target) ?? -1;
      const range: Range | undefined =
        startLine !== undefined && character !== -1
          ? { start: { line: startLine + index, character }, end: { line: startLine + index, character: character + target.length } }
          : undefined;
      doc.see.push({ target, range });
      continue;
    }

    const template = TEMPLATE_RE.exec(line);
    if (template) {
      doc.templates.push({ name: template[1], bound: template[2] });
      continue;
    }

    const mixin = MIXIN_RE.exec(line);
    if (mixin) {
      doc.mixins.push(mixin[1]);
    }
  }

  const summary = summaryLines.join("\n").trim();
  if (summary) doc.summary = summary;

  return doc;
}
