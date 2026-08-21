import { describe, expect, it } from "vitest";
import {
  bladeDirectivePartial,
  bladeSectionNamePartial,
  bladeVariablePartial,
  componentClassNameFromTag,
  parseBladeComponentTags,
  parseBladeDirectives,
  parseBladeSectionNames,
} from "./bladeParser";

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

describe("Fase 10.6: bladeDirectivePartial", () => {
  it("returns the partial directive name right after an @", () => {
    expect(bladeDirectivePartial("    @fore")).toBe("fore");
    expect(bladeDirectivePartial("@")).toBe("");
  });

  it("returns undefined when the cursor isn't right after an @", () => {
    expect(bladeDirectivePartial("plain text")).toBeUndefined();
    expect(bladeDirectivePartial("@include('partials.footer')")).toBeUndefined();
  });
});

describe("Fase 10.6: parseBladeComponentTags", () => {
  it("captures a plain <x-name> component tag's own name span", () => {
    const tags = parseBladeComponentTags("<x-alert type=\"error\">Oops</x-alert>");
    expect(tags).toHaveLength(1);
    expect(tags[0]).toMatchObject({ tagName: "alert", line: 0, startCharacter: 3, endCharacter: 8 });
  });

  it("captures a dotted/nested component tag name", () => {
    const tags = parseBladeComponentTags("<x-forms.input name=\"email\" />");
    expect(tags[0]?.tagName).toBe("forms.input");
  });

  it("captures multiple component tags across several lines", () => {
    const text = "<x-alert />\n<x-forms.input />\n";
    const tags = parseBladeComponentTags(text);
    expect(tags.map((t) => [t.tagName, t.line])).toEqual([
      ["alert", 0],
      ["forms.input", 1],
    ]);
  });

  it("ignores ordinary HTML tags and closing tags", () => {
    expect(parseBladeComponentTags("<div></div><h1>x-not-a-tag</h1>")).toEqual([]);
  });
});

describe("Fase 10.6: componentClassNameFromTag", () => {
  it("converts a plain tag name to StudlyCase", () => {
    expect(componentClassNameFromTag("alert")).toBe("Alert");
  });

  it("converts dashes within a segment to StudlyCase, concatenated", () => {
    expect(componentClassNameFromTag("alert-box")).toBe("AlertBox");
  });

  it("converts dots into nested namespace segments", () => {
    expect(componentClassNameFromTag("forms.input")).toBe("Forms\\Input");
  });

  it("combines dotted segments and per-segment dashes", () => {
    expect(componentClassNameFromTag("form-group.text-input")).toBe("FormGroup\\TextInput");
  });
});

describe("Fase 16: parseBladeSectionNames", () => {
  it("reads a @yield('name') declaration", () => {
    expect(parseBladeSectionNames("@yield('content')")).toEqual(["content"]);
  });

  it("reads a @section('name') declaration/override, including with a default-value second argument", () => {
    expect(parseBladeSectionNames("@section('sidebar', 'Default sidebar')")).toEqual(["sidebar"]);
  });

  it("reads both @section and @yield across several lines", () => {
    const text = "@yield('title')\n<body>\n@section('content')\n@endsection\n</body>\n";
    expect(parseBladeSectionNames(text)).toEqual(["title", "content"]);
  });

  it("returns nothing for text with neither directive", () => {
    expect(parseBladeSectionNames("@extends('layouts.app')\n<h1>Hi</h1>\n")).toEqual([]);
  });
});

describe("Fase 16: bladeSectionNamePartial", () => {
  it("captures the partial typed inside an unclosed @section('...", () => {
    expect(bladeSectionNamePartial("@section('cont")).toBe("cont");
  });

  it("captures the partial typed inside an unclosed @yield('...", () => {
    expect(bladeSectionNamePartial("    @yield('")).toBe("");
  });

  it("returns undefined once the string is already closed", () => {
    expect(bladeSectionNamePartial("@section('content')")).toBeUndefined();
  });

  it("returns undefined outside a @section/@yield call", () => {
    expect(bladeSectionNamePartial("@extends('layouts.app")).toBeUndefined();
  });
});
