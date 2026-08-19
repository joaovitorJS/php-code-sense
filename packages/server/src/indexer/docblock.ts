export interface DocParamTag {
  name: string;
  type: string;
}

export interface DocPropertyTag {
  name: string;
  type: string;
  variant: "property" | "property-read" | "property-write";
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
 */
export function parseDocBlock(raw: string): DocBlock {
  const doc: DocBlock = { params: [], properties: [], methods: [] };

  for (const line of stripDelimiters(raw)) {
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
    }
  }

  return doc;
}
