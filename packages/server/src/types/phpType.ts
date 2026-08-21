export type ScalarTypeName =
  | "int"
  | "float"
  | "string"
  | "bool"
  | "object"
  | "callable"
  | "iterable"
  | "false"
  | "true"
  | "null";

export type PhpType =
  | { kind: "scalar"; name: ScalarTypeName }
  | { kind: "class"; name: string }
  | { kind: "array"; itemType?: PhpType; keyType?: PhpType }
  /** Fase 14 — `Base<Arg1, Arg2>` for anything that isn't `array<K,V>` (that stays its own `array` kind, unchanged) — e.g. `Collection<Post>`. Doesn't model what `base` *is*, same philosophy as not stubbing Eloquent's Collection in Fase 11. */
  | { kind: "generic"; base: string; typeArguments: PhpType[] }
  | { kind: "union"; types: PhpType[] }
  | { kind: "intersection"; types: PhpType[] }
  | { kind: "nullable"; inner: PhpType }
  | { kind: "mixed" }
  | { kind: "void" }
  | { kind: "never" }
  | { kind: "self" }
  | { kind: "static" }
  | { kind: "parent" };

const SCALAR_ALIASES: Record<string, ScalarTypeName> = {
  int: "int",
  integer: "int",
  float: "float",
  double: "float",
  string: "string",
  bool: "bool",
  boolean: "bool",
  object: "object",
  callable: "callable",
  iterable: "iterable",
  false: "false",
  true: "true",
  null: "null",
};

/** Splits `raw` on `separator`, but never inside a `<...>` generic-array shape. */
function splitTopLevel(raw: string, separator: string): string[] {
  const segments: string[] = [];
  let depth = 0;
  let current = "";
  for (const char of raw) {
    if (char === "<") depth++;
    if (char === ">") depth--;
    if (char === separator && depth === 0) {
      segments.push(current);
      current = "";
    } else {
      current += char;
    }
  }
  segments.push(current);
  return segments;
}

function parseBase(raw: string): PhpType {
  // `string[]`, `string[][]` — array shorthand, tightest-binding, so peeled off first.
  if (raw.endsWith("[]")) {
    return { kind: "array", itemType: parseBase(raw.slice(0, -2)) };
  }

  const arrayGeneric = /^array<(.+)>$/i.exec(raw);
  if (arrayGeneric) {
    const params = splitTopLevel(arrayGeneric[1], ",").map((s) => s.trim());
    if (params.length >= 2) return { kind: "array", keyType: parseType(params[0]), itemType: parseType(params[1]) };
    return { kind: "array", itemType: parseType(params[0]) };
  }

  // Fase 14: `key-of<T>`/`value-of<T>` (PHPStan/Psalm convention) resolve
  // right here at parse time, not into a `PhpType` kind of their own —
  // they're sugar over whatever `T` structurally is, only resolvable when
  // `T` is itself written as an array shape (`array<K,V>`/`Foo[]`) right
  // there; an alias/class-constant that merely *is* an array elsewhere
  // isn't followed (`mixed` fallback), same kind of cut Fase 10's one-level
  // `config()` nesting already accepts.
  const keyOf = /^key-of<(.+)>$/i.exec(raw);
  if (keyOf) {
    const inner = parseType(keyOf[1]);
    return inner.kind === "array" && inner.keyType ? inner.keyType : { kind: "mixed" };
  }
  const valueOf = /^value-of<(.+)>$/i.exec(raw);
  if (valueOf) {
    const inner = parseType(valueOf[1]);
    return inner.kind === "array" && inner.itemType ? inner.itemType : { kind: "mixed" };
  }

  // Fase 14: any other `Base<Arg1, Arg2>` — e.g. `Collection<Post>`. Tried
  // after `array<...>`/`key-of`/`value-of` specifically, so those keep their
  // own special-cased shapes instead of falling into a generic `base` string.
  const generic = /^([\w\\]+)<(.+)>$/.exec(raw);
  if (generic) {
    const typeArguments = splitTopLevel(generic[2], ",").map((part) => parseType(part.trim()));
    return { kind: "generic", base: generic[1].replace(/^\\/, ""), typeArguments };
  }

  const lower = raw.toLowerCase();
  switch (lower) {
    case "array":
      return { kind: "array" };
    case "mixed":
      return { kind: "mixed" };
    case "void":
      return { kind: "void" };
    case "never":
      return { kind: "never" };
    case "self":
      return { kind: "self" };
    case "static":
      return { kind: "static" };
    case "parent":
      return { kind: "parent" };
    default: {
      const scalar = SCALAR_ALIASES[lower];
      if (scalar) return { kind: "scalar", name: scalar };
      return { kind: "class", name: raw.replace(/^\\/, "") };
    }
  }
}

/**
 * Fase 3.6: turns a raw type string — as captured verbatim by Fase 3.5's
 * docblock reader, or a native PHP type-hint — into a structured `PhpType`.
 * `?Foo` and `Foo|null` both parse, but stay distinct (`nullable` vs `union`)
 * since that's what the source text actually says; no normalization pass
 * collapses them into one canonical shape.
 */
export function parseType(raw: string): PhpType {
  const trimmed = raw.trim();

  if (trimmed.startsWith("?")) {
    return { kind: "nullable", inner: parseType(trimmed.slice(1)) };
  }

  const unionParts = splitTopLevel(trimmed, "|");
  if (unionParts.length > 1) {
    return { kind: "union", types: unionParts.map((part) => parseType(part.trim())) };
  }

  const intersectionParts = splitTopLevel(trimmed, "&");
  if (intersectionParts.length > 1) {
    return { kind: "intersection", types: intersectionParts.map((part) => parseType(part.trim())) };
  }

  return parseBase(trimmed);
}

/** The inverse of `parseType` — mostly for hover/display, and to round-trip-verify parsing. */
export function formatType(type: PhpType): string {
  switch (type.kind) {
    case "scalar":
      return type.name;
    case "class":
      return type.name;
    case "mixed":
    case "void":
    case "never":
    case "self":
    case "static":
    case "parent":
      return type.kind;
    case "nullable":
      return `?${formatType(type.inner)}`;
    case "union":
      return type.types.map(formatType).join("|");
    case "intersection":
      return type.types.map(formatType).join("&");
    case "array":
      if (type.keyType && type.itemType) return `array<${formatType(type.keyType)}, ${formatType(type.itemType)}>`;
      if (type.itemType) return `${formatType(type.itemType)}[]`;
      return "array";
    case "generic":
      return `${type.base}<${type.typeArguments.map(formatType).join(", ")}>`;
  }
}
