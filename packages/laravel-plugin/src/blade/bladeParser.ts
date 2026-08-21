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

/**
 * Fase 10.6: the directive name partial being typed at `linePrefix`'s end
 * (e.g. `"    @fore"` → `"fore"`, `"    @"` → `""`) — `undefined` when the
 * cursor isn't right after an `@`.
 */
export function bladeDirectivePartial(linePrefix: string): string | undefined {
  const match = /@(\w*)$/.exec(linePrefix);
  return match ? match[1] : undefined;
}

// Both `@section('name', ...)` (declares/overrides a section) and
// `@yield('name', ...)` (declares a slot a child fills in) name the same
// kind of "slot" — not distinguished here, only the first string-literal
// argument's own value is kept.
const SECTION_NAME_PATTERN = /@(?:section|yield)\s*\(\s*(['"])([^'"]+)\1/g;

/** Every `@section('name', ...)`/`@yield('name', ...)` name in `text`, in source order (duplicates included — callers dedupe if needed). */
export function parseBladeSectionNames(text: string): string[] {
  const names: string[] = [];
  for (const line of text.split("\n")) {
    SECTION_NAME_PATTERN.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = SECTION_NAME_PATTERN.exec(line))) {
      names.push(match[2]!);
    }
  }
  return names;
}

/**
 * Fase 16: the section-name partial being typed at `linePrefix`'s end
 * inside an unclosed `@section('...`/`@yield('...` call (e.g.
 * `"@section('cont"` → `"cont"`) — `undefined` outside either.
 */
export function bladeSectionNamePartial(linePrefix: string): string | undefined {
  const match = /@(?:section|yield)\s*\(\s*['"]([^'"]*)$/.exec(linePrefix);
  return match ? match[1] : undefined;
}

export interface BladeComponentTagReference {
  /** The dotted/dashed tag name as written, e.g. `"alert"` or `"forms.input"` for `<x-forms.input>`. */
  tagName: string;
  line: number;
  startCharacter: number;
  endCharacter: number;
}

const COMPONENT_TAG_PATTERN = /<x-([a-zA-Z0-9.-]+)/g;

/** Every `<x-name>`/`<x-forms.input>` class-component tag's own name span. */
export function parseBladeComponentTags(text: string): BladeComponentTagReference[] {
  const results: BladeComponentTagReference[] = [];

  text.split("\n").forEach((line, lineIndex) => {
    COMPONENT_TAG_PATTERN.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = COMPONENT_TAG_PATTERN.exec(line))) {
      const tagName = match[1]!;
      const startCharacter = match.index + 3; // past "<x-"
      results.push({ tagName, line: lineIndex, startCharacter, endCharacter: startCharacter + tagName.length });
    }
  });

  return results;
}

function studly(word: string): string {
  return word.length > 0 ? word.charAt(0).toUpperCase() + word.slice(1) : word;
}

/**
 * Fase 10.6: `<x-alert>` → `Alert`; `<x-forms.input>` → `Forms\Input`
 * (Laravel's own component-tag-to-class convention: dots become nested
 * namespace segments, dashes within one segment become StudlyCase). Combine
 * with an `App\View\Components\` prefix to get the full FQN a class
 * component would be declared at.
 */
export function componentClassNameFromTag(tagName: string): string {
  return tagName
    .split(".")
    .map((segment) => segment.split("-").filter(Boolean).map(studly).join(""))
    .join("\\");
}
