import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseInitializationOptions, type ResolvedConfig } from "../config";
import { createFormattingHandler, resolveFormatterBinary, runFormatterProcess, type FormatterRunner } from "./formatting";

const FIXTURE_ROOT = fileURLToPath(new URL("../../../../fixtures/minimal-laravel-app", import.meta.url));

function enabledConfig(overrides: Partial<ResolvedConfig> = {}): ResolvedConfig {
  return { ...parseInitializationOptions({}), formattingEnabled: true, ...overrides };
}

describe("resolveFormatterBinary", () => {
  let workspace: string;

  beforeEach(() => {
    workspace = mkdtempSync(join(tmpdir(), "phpcodesense-formatting-"));
  });

  afterEach(() => {
    rmSync(workspace, { recursive: true, force: true });
  });

  it("returns undefined when neither Pint nor PHP-CS-Fixer exist", () => {
    expect(resolveFormatterBinary(workspace, undefined)).toBeUndefined();
  });

  it("prefers Pint over PHP-CS-Fixer when both exist", () => {
    const binDir = join(workspace, "vendor", "bin");
    mkdirSync(binDir, { recursive: true });
    writeFileSync(join(binDir, "pint"), "");
    writeFileSync(join(binDir, "php-cs-fixer"), "");

    const resolved = resolveFormatterBinary(workspace, undefined);
    expect(resolved?.binaryPath).toBe(join(binDir, "pint"));
    expect(resolved?.buildArgs("/tmp/x.php")).toEqual(["/tmp/x.php"]);
  });

  it("falls back to PHP-CS-Fixer (with the fix subcommand) when only it exists", () => {
    const binDir = join(workspace, "vendor", "bin");
    mkdirSync(binDir, { recursive: true });
    writeFileSync(join(binDir, "php-cs-fixer"), "");

    const resolved = resolveFormatterBinary(workspace, undefined);
    expect(resolved?.binaryPath).toBe(join(binDir, "php-cs-fixer"));
    expect(resolved?.buildArgs("/tmp/x.php")).toEqual(["fix", "/tmp/x.php"]);
  });

  it("an explicit formatterPath override wins over auto-detection", () => {
    const binDir = join(workspace, "vendor", "bin");
    mkdirSync(binDir, { recursive: true });
    writeFileSync(join(binDir, "pint"), "");
    const customPath = join(workspace, "custom-cs-fixer");
    writeFileSync(customPath, "");

    const resolved = resolveFormatterBinary(workspace, customPath);
    expect(resolved?.binaryPath).toBe(customPath);
    expect(resolved?.buildArgs("/tmp/x.php")).toEqual(["/tmp/x.php"]);
  });

  it("returns undefined when the formatterPath override doesn't exist on disk", () => {
    expect(resolveFormatterBinary(workspace, join(workspace, "does-not-exist"))).toBeUndefined();
  });
});

describe("createFormattingHandler", () => {
  let workspace: string;
  let fileUri: string;

  beforeEach(() => {
    workspace = mkdtempSync(join(tmpdir(), "phpcodesense-formatting-handler-"));
    const filePath = join(workspace, "Example.php");
    writeFileSync(filePath, "<?php\nclass Example {}\n");
    fileUri = pathToFileURL(filePath).href;
  });

  afterEach(() => {
    rmSync(workspace, { recursive: true, force: true });
  });

  const noopRunner: FormatterRunner = async () => ({ exitCode: 0 });

  it("returns undefined when formatting is disabled", async () => {
    const handler = createFormattingHandler(() => "<?php\n", workspace, enabledConfig({ formattingEnabled: false }), noopRunner);
    expect(await handler({ textDocument: { uri: fileUri }, options: { tabSize: 4, insertSpaces: true } })).toBeUndefined();
  });

  it("returns undefined when there's no workspace root", async () => {
    const handler = createFormattingHandler(() => "<?php\n", undefined, enabledConfig(), noopRunner);
    expect(await handler({ textDocument: { uri: fileUri }, options: { tabSize: 4, insertSpaces: true } })).toBeUndefined();
  });

  it("returns undefined when the document's text isn't available", async () => {
    const handler = createFormattingHandler(() => undefined, workspace, enabledConfig(), noopRunner);
    expect(await handler({ textDocument: { uri: fileUri }, options: { tabSize: 4, insertSpaces: true } })).toBeUndefined();
  });

  it("returns undefined when no formatter binary is found", async () => {
    const handler = createFormattingHandler(() => "<?php\n", workspace, enabledConfig(), noopRunner);
    expect(await handler({ textDocument: { uri: fileUri }, options: { tabSize: 4, insertSpaces: true } })).toBeUndefined();
  });

  function installFakeBinary(): void {
    const binDir = join(workspace, "vendor", "bin");
    mkdirSync(binDir, { recursive: true });
    writeFileSync(join(binDir, "pint"), "");
  }

  it("returns an empty array when the formatter made no changes", async () => {
    installFakeBinary();
    const originalText = "<?php\nclass Example {}\n";
    const runner: FormatterRunner = async () => ({ exitCode: 0 }); // leaves the temp file untouched
    const handler = createFormattingHandler(() => originalText, workspace, enabledConfig(), runner);

    const result = await handler({ textDocument: { uri: fileUri }, options: { tabSize: 4, insertSpaces: true } });
    expect(result).toEqual([]);
  });

  it("returns a single whole-document TextEdit when the formatter changed the content, and cleans up the temp file", async () => {
    installFakeBinary();
    const originalText = "<?php\nclass Example {}\n";
    let capturedTempPath: string | undefined;

    const runner: FormatterRunner = async (_binaryPath, args) => {
      const tempPath = args[args.length - 1]!;
      capturedTempPath = tempPath;
      writeFileSync(tempPath, "<?php\n\nclass Example\n{\n}\n");
      return { exitCode: 0 };
    };

    const handler = createFormattingHandler(() => originalText, workspace, enabledConfig(), runner);
    const result = await handler({ textDocument: { uri: fileUri }, options: { tabSize: 4, insertSpaces: true } });

    // range describes the ORIGINAL document's own span (2 lines + trailing newline), not the formatted text's
    expect(result).toEqual([
      {
        range: { start: { line: 0, character: 0 }, end: { line: 2, character: 0 } },
        newText: "<?php\n\nclass Example\n{\n}\n",
      },
    ]);

    // the temp file was written as a sibling of the real file, and removed afterward
    expect(capturedTempPath).toBeDefined();
    expect(join(capturedTempPath!, "..")).toBe(workspace);
    expect(existsSync(capturedTempPath!)).toBe(false);
  });

  it("returns undefined and still cleans up the temp file when the formatter exits non-zero", async () => {
    installFakeBinary();
    let capturedTempPath: string | undefined;
    const runner: FormatterRunner = async (_binaryPath, args) => {
      capturedTempPath = args[args.length - 1];
      return { exitCode: 1 };
    };

    const handler = createFormattingHandler(() => "<?php\nclass Example {}\n", workspace, enabledConfig(), runner);
    const result = await handler({ textDocument: { uri: fileUri }, options: { tabSize: 4, insertSpaces: true } });

    expect(result).toBeUndefined();
    expect(existsSync(capturedTempPath!)).toBe(false);
  });

  it("against the real fixture: the fake vendor/bin/pint stand-in is detected and actually invoked end-to-end via the real process runner", async () => {
    const filePath = join(FIXTURE_ROOT, "__format_smoke.php");
    const originalText = "<?php\nclass Smoke {\n  public function run() {}\n}\n";
    writeFileSync(filePath, originalText);
    const uri = pathToFileURL(filePath).href;

    try {
      const handler = createFormattingHandler(() => originalText, FIXTURE_ROOT, enabledConfig(), runFormatterProcess);
      const result = await handler({ textDocument: { uri }, options: { tabSize: 4, insertSpaces: true } });

      // the fixture's fake "pint" doubles 2-space indentation to 4-space;
      // range describes the ORIGINAL document's own span (4 lines + trailing newline)
      expect(result).toEqual([
        {
          range: { start: { line: 0, character: 0 }, end: { line: 4, character: 0 } },
          newText: "<?php\nclass Smoke {\n    public function run() {}\n}\n",
        },
      ]);
    } finally {
      rmSync(filePath, { force: true });
    }
  });
});
