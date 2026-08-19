/**
 * Fase 6: a purpose-built Blade scanner — not a full grammar, not `php-parser`
 * (a `.blade.php` file isn't PHP; everything outside a real `<?php ?>` block is
 * just inline text to a PHP parser, so it can't see `@directive`s or `{{ }}`
 * expressions at all). A line-based regex scan is enough for the directives
 * and expressions this plugin actually needs to resolve, staying pure and
 * testable in isolation like every other pipeline stage (CLAUDE.md §3).
 */

export type BladeDirectiveName = "extends" | "include" | "component";

export interface BladeDirectiveReference {
  directive: BladeDirectiveName;
  /** The string literal's own value, e.g. `"layouts.app"` for `@extends('layouts.app')`. */
  value: string;
  line: number;
  /** Character range of just the value, not the surrounding quotes/parens — for cursor hit-testing. */
  startCharacter: number;
  endCharacter: number;
}

const DIRECTIVE_PATTERN = /@(extends|include|component)\s*\(\s*(['"])([^'"]+)\2/g;

/** Every `@extends(...)`, `@include(...)`, `@component(...)` with a string-literal argument. */
export function parseBladeDirectives(text: string): BladeDirectiveReference[] {
  const results: BladeDirectiveReference[] = [];

  text.split("\n").forEach((line, lineIndex) => {
    DIRECTIVE_PATTERN.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = DIRECTIVE_PATTERN.exec(line))) {
      const value = match[3] ?? "";
      const startCharacter = match.index + match[0].length - value.length;
      results.push({
        directive: match[1] as BladeDirectiveName,
        value,
        line: lineIndex,
        startCharacter,
        endCharacter: startCharacter + value.length,
      });
    }
  });

  return results;
}

/**
 * The `$name` variable partial being typed at `linePrefix`'s end, if the
 * cursor sits inside an unclosed `{{ ... }}`/`{!! ... !!}` expression on this
 * line — e.g. `"    <h1>{{ $ti"` → `"ti"`, `""` for just-typed `$`. `undefined`
 * outside any mustache expression (a directive, a plain text, or an already-
 * closed expression before the cursor).
 */
export function bladeVariablePartial(linePrefix: string): string | undefined {
  const openIndex = Math.max(linePrefix.lastIndexOf("{{"), linePrefix.lastIndexOf("{!!"));
  if (openIndex === -1) return undefined;

  const sinceOpen = linePrefix.slice(openIndex);
  if (sinceOpen.includes("}}") || sinceOpen.includes("!!}")) return undefined;

  const match = /\$(\w*)$/.exec(sinceOpen);
  return match ? match[1] : undefined;
}
