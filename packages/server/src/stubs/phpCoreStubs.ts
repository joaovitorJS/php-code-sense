import { indexWorkspace } from "../indexer/workspaceIndexer";
import type { SymbolIndex } from "../indexer/symbolIndex";

/**
 * Fase 3.10: loads JetBrains/phpstorm-stubs (vendored as a git submodule at
 * `vendor/phpstorm-stubs`) into the exact same parsing/indexing pipeline every
 * workspace file already goes through — these are just ordinary PHP source
 * files declaring native classes/functions/constants with empty bodies, so no
 * second parsing mechanism is needed (CLAUDE.md §3): `indexWorkspace` (2.1)
 * already walks a root directory and feeds every `.php` file into a
 * `SymbolIndex`, which is exactly what loading stubs requires too.
 */
export function loadPhpCoreStubs(stubsRootPath: string, symbolIndex: SymbolIndex): void {
  indexWorkspace(stubsRootPath, symbolIndex);
}
