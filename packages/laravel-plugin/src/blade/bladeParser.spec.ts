import { describe, expect, it } from "vitest";
import { bladeVariablePartial, parseBladeDirectives } from "./bladeParser";

describe("parseBladeDirectives", () => {
  it("captures @extends, @include, and @component with their string-literal argument", () => {
    const text = [
      "@extends('layouts.app')",
      "",
      "@section('content')",
      "    @component('partials.alert')",
      "        {{ $body }}",
      "    @endcomponent",
      "    @include('partials.footer')",
      "@endsection",
    ].join("\n");

    const directives = parseBladeDirectives(text);
    expect(directives.map((d) => ({ directive: d.directive, value: d.value }))).toEqual([
      { directive: "extends", value: "layouts.app" },
      { directive: "component", value: "partials.alert" },
      { directive: "include", value: "partials.footer" },
    ]);
  });

  it("reports the line and the value's own character range, excluding the quotes", () => {
    const directives = parseBladeDirectives("@include('partials.footer')");
    const include = directives[0];

    expect(include?.line).toBe(0);
    // `@include('` is 11 characters — the value starts right after the opening quote
    expect(include?.startCharacter).toBe(11);
    expect(include?.endCharacter).toBe(11 + "partials.footer".length);
  });

  it("ignores directives it doesn't recognize and directives without a string-literal argument", () => {
    const text = "@yield('content')\n@if($condition)\n@include($dynamicName)\n";
    expect(parseBladeDirectives(text)).toEqual([]);
  });

  it("supports double-quoted arguments too", () => {
    const directives = parseBladeDirectives('@extends("layouts.app")');
    expect(directives[0]?.value).toBe("layouts.app");
  });
});

describe("bladeVariablePartial", () => {
  it("returns the partial variable name inside an open {{ }} expression", () => {
    expect(bladeVariablePartial("    <h1>{{ $ti")).toBe("ti");
    expect(bladeVariablePartial("{{ $")).toBe("");
  });

  it("returns the partial variable name inside an open {!! !!} expression", () => {
    expect(bladeVariablePartial("    {!! $bo")).toBe("bo");
  });

  it("returns undefined when the expression on this line is already closed", () => {
    expect(bladeVariablePartial("{{ $title }} and $")).toBeUndefined();
  });

  it("returns undefined outside any mustache expression", () => {
    expect(bladeVariablePartial("@include('partials.footer")).toBeUndefined();
    expect(bladeVariablePartial("plain text $")).toBeUndefined();
  });
});
