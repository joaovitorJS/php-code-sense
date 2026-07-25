import { readFileSync, readdirSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { pathToFileURL } from "node:url";
import ignore from "ignore";
import { parseDocument } from "../parser/parseDocument";
import type { SymbolIndex } from "./symbolIndex";

function loadRootIgnore(rootPath: string): ReturnType<typeof ignore> {
  const ig = ignore();
  try {
    ig.add(readFileSync(join(rootPath, ".gitignore"), "utf8"));
  } catch {
    // No root .gitignore — nothing beyond `.git` itself gets skipped.
  }
  return ig;
}

function toIgnorePath(rootPath: string, absolutePath: string, isDirectory: boolean): string {
  const relativePath = relative(rootPath, absolutePath).split(sep).join("/");
  return isDirectory ? `${relativePath}/` : relativePath;
}

// `.blade.php` also ends in `.php` — excluded here since it's a mix of PHP and
// template directives, not plain PHP the parser can handle (Blade is laravel-plugin territory).
function isPlainPhpFile(fileName: string): boolean {
  return fileName.endsWith(".php") && !fileName.endsWith(".blade.php");
}

/**
 * Walks the workspace tree collecting `.php` files, respecting the root
 * `.gitignore` (Fase 2.1 scope: nested `.gitignore` files are not merged in).
 */
export function findPhpFiles(rootPath: string): string[] {
  const ig = loadRootIgnore(rootPath);
  const results: string[] = [];

  function walkDir(dirPath: string): void {
    for (const entry of readdirSync(dirPath, { withFileTypes: true })) {
      if (entry.name === ".git") continue;

      const absolutePath = join(dirPath, entry.name);
      if (ig.ignores(toIgnorePath(rootPath, absolutePath, entry.isDirectory()))) continue;

      if (entry.isDirectory()) {
        walkDir(absolutePath);
      } else if (entry.isFile() && isPlainPhpFile(entry.name)) {
        results.push(absolutePath);
      }
    }
  }

  walkDir(rootPath);
  return results;
}

/**
 * Fase 2.1: index every `.php` file in the workspace at startup, not just the
 * ones the editor happens to have open. Uses `pathToFileURL` rather than
 * string concatenation so the URI matches what `TextDocuments` produces when
 * the same file is later opened in the editor — same map key, no duplicates.
 */
export function indexWorkspace(rootPath: string, symbolIndex: SymbolIndex): void {
  for (const filePath of findPhpFiles(rootPath)) {
    const uri = pathToFileURL(filePath).href;
    const text = readFileSync(filePath, "utf8");
    symbolIndex.indexDocument(parseDocument(uri, text));
  }
}
