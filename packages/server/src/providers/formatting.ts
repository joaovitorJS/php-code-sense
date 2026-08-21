import { execFile } from "node:child_process";
import { existsSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import type { DocumentFormattingParams, Range, TextEdit } from "vscode-languageserver/node";
import type { ResolvedConfig } from "../config";

interface FormatterCandidate {
  relativePath: string;
  buildArgs: (filePath: string) => string[];
}

// Order matters: Pint is the Laravel-ecosystem default (installed with every
// new Laravel app) and takes a file path directly; PHP-CS-Fixer (Pint's own
// underlying engine, sometimes used raw in older/non-Laravel projects) needs
// an explicit `fix` subcommand. Deliberately not `phpcbf`/PHP_CodeSniffer —
// a different tool family, far less common in Laravel projects (gap accepted).
const FORMATTER_CANDIDATES: FormatterCandidate[] = [
  { relativePath: "vendor/bin/pint", buildArgs: (filePath) => [filePath] },
  { relativePath: "vendor/bin/php-cs-fixer", buildArgs: (filePath) => ["fix", filePath] },
];

function buildArgsFor(binaryPath: string, filePath: string): string[] {
  return binaryPath.includes("php-cs-fixer") ? ["fix", filePath] : [filePath];
}

/** Fase 17.2: which code-style-fixer binary to run, and how to invoke it — an explicit `formatterPath` override wins (its arg shape inferred the same way); otherwise the first of `FORMATTER_CANDIDATES` that exists under the workspace root. `undefined` if neither the override nor any candidate exists on disk. */
export function resolveFormatterBinary(rootPath: string, formatterPathOverride: string | undefined): { binaryPath: string; buildArgs: (filePath: string) => string[] } | undefined {
  if (formatterPathOverride && existsSync(formatterPathOverride)) {
    return { binaryPath: formatterPathOverride, buildArgs: (filePath) => buildArgsFor(formatterPathOverride, filePath) };
  }
  for (const candidate of FORMATTER_CANDIDATES) {
    const binaryPath = join(rootPath, candidate.relativePath);
    if (existsSync(binaryPath)) return { binaryPath, buildArgs: candidate.buildArgs };
  }
  return undefined;
}

/** Injectable so tests never need a real Pint/PHP-CS-Fixer (or even PHP) installed — only the default export actually spawns a process. */
export type FormatterRunner = (binaryPath: string, args: string[], cwd: string) => Promise<{ exitCode: number | null }>;

const RUN_TIMEOUT_MS = 10_000;

export const runFormatterProcess: FormatterRunner = (binaryPath, args, cwd) =>
  new Promise((resolve) => {
    execFile(binaryPath, args, { cwd, timeout: RUN_TIMEOUT_MS }, (error) => {
      resolve({ exitCode: error ? (typeof error.code === "number" ? error.code : 1) : 0 });
    });
  });

function fullDocumentRange(text: string): Range {
  const lines = text.split("\n");
  const lastLine = lines[lines.length - 1] ?? "";
  return { start: { line: 0, character: 0 }, end: { line: lines.length - 1, character: lastLine.length } };
}

/**
 * Fase 17.2: `textDocument/formatting` — delegates to whatever code-style
 * fixer the user's own project already has (Pint, falling back to
 * PHP-CS-Fixer), rather than reimplementing one. The buffer's current
 * (possibly unsaved) text is written to a temp file *sibling* to the real
 * one — same directory, so `pint.json`/`.php-cs-fixer.php` discovery
 * behaves exactly as it would running the tool on the real file — the tool
 * fixes that temp file in place (neither tool supports stdin/stdout), the
 * fixed content is read back, and the temp file is always removed
 * afterward. A single whole-document `TextEdit` is returned rather than a
 * real line-by-line diff — simpler and just as correct, at the cost of the
 * editor not preserving cursor position as precisely as a minimal diff would.
 *
 * Only whole-document formatting is implemented — `textDocument/rangeFormatting`
 * isn't, and deliberately isn't advertised as a capability: an external
 * tool reformats the whole file, not a selection, and faking range support
 * by formatting everything and guessing which slice corresponds to the
 * requested range would need a real diff algorithm to be correct at the
 * boundaries — an accepted, undocumented-guess-free gap (same conservative
 * stance `rename.ts` takes rather than risk a wrong edit).
 */
export function createFormattingHandler(
  getDocumentText: (uri: string) => string | undefined,
  rootPath: string | undefined,
  config: ResolvedConfig,
  runFormatter: FormatterRunner = runFormatterProcess,
) {
  return async (params: DocumentFormattingParams): Promise<TextEdit[] | undefined> => {
    if (!config.formattingEnabled || !rootPath) return undefined;

    const uri = params.textDocument.uri;
    const originalText = getDocumentText(uri);
    if (originalText === undefined) return undefined;

    const formatter = resolveFormatterBinary(rootPath, config.formatterPath);
    if (!formatter) return undefined;

    let filePath: string;
    try {
      filePath = fileURLToPath(uri);
    } catch {
      return undefined;
    }

    const tempPath = join(dirname(filePath), `.phpcodesense-fmt-${randomUUID()}.php`);
    writeFileSync(tempPath, originalText, "utf8");

    try {
      const { exitCode } = await runFormatter(formatter.binaryPath, formatter.buildArgs(tempPath), rootPath);
      if (exitCode !== 0) return undefined;

      const formattedText = readFileSync(tempPath, "utf8");
      if (formattedText === originalText) return [];
      return [{ range: fullDocumentRange(originalText), newText: formattedText }];
    } catch {
      return undefined;
    } finally {
      try {
        unlinkSync(tempPath);
      } catch {
        // best-effort cleanup — nothing more sensible to do if it's already gone
      }
    }
  };
}
