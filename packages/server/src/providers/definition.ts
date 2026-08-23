import type { FrameworkPlugin, PluginContext } from "@php-code-sense/shared";
import type { DefinitionParams, Location } from "vscode-languageserver/node";
import { classNameOf, findIndexedDeclarationUri, resolveReferenceFqn, type CrossFileIndex } from "../indexer/crossFileIndex";
import { isPositionInRange, type SymbolIndex } from "../indexer/symbolIndex";
import { getAllMembers } from "../types/hierarchy";
import { resolveStaticCallReceiverFqn } from "../types/propagation";
import { resolveRenameHit } from "./rename";

function resolveCrossFile(
  index: SymbolIndex,
  crossFileIndex: CrossFileIndex | undefined,
  uri: string,
  name: string,
  containerClassName: string | undefined,
): Location | undefined {
  if (!crossFileIndex) return undefined;

  const fileIndex = index.getFileIndex(uri);
  if (!fileIndex) return undefined;

  const fqn = resolveReferenceFqn(fileIndex, name, containerClassName);
  const targetUri = crossFileIndex.findDeclarationUri(fqn);
  if (!targetUri) return undefined;

  const className = classNameOf(fqn);
  if (!className) return undefined;

  const declaration = index.findDeclaration(targetUri, className, "class");
  if (!declaration) return undefined;

  return { uri: targetUri, range: declaration.nameRange };
}

/**
 * Fase 2.5: same-file lookup first (Fase 1 behavior). If that fails, resolve
 * the reference to a FQN via the file's namespace/use table and consult the
 * cross-file index. Still only queries already-built indexes, never touches
 * php-parser/AST directly, per CLAUDE.md's provider constraint.
 *
 * Fase 4: registered plugins get first refusal, *before* any of that — a
 * Laravel Facade reference (`Route::`) would otherwise resolve "successfully"
 * to the facade class itself (if it's indexed at all) rather than the real
 * class it forwards to, so the core resolution needs to be overridable, not
 * just a fallback for when it comes up empty.
 *
 * Fase 6: a plugin's `provideDefinition` also runs when there's *no* hit at
 * all — a `.blade.php` file never produces a same-file/cross-file reference
 * (the core parser sees it as inline HTML), so gating every plugin call
 * behind an existing `hit` would silently disable definition support for any
 * file type the core doesn't parse.
 */
export function createDefinitionHandler(
  index: SymbolIndex,
  crossFileIndex?: CrossFileIndex,
  plugins: readonly FrameworkPlugin[] = [],
  pluginContext?: PluginContext,
) {
  return (params: DefinitionParams): Location | undefined => {
    const uri = params.textDocument.uri;
    const hit = index.findSymbolAtPosition(uri, params.position);

    if (pluginContext) {
      const from = { uri, line: params.position.line, character: params.position.character };

      if (hit?.callFunctionName) {
        // A string-literal call argument (`route('posts.show')`) isn't a class/function
        // name — only a plugin's dedicated hook can make sense of it, and there's no
        // sensible core fallback to try if no plugin recognizes the calling function.
        const reference = { functionName: hit.callFunctionName, argumentIndex: hit.callArgumentIndex ?? 0, value: hit.name };
        for (const plugin of plugins) {
          const fromPlugin = plugin.resolveMagicString?.(reference, from, pluginContext);
          if (fromPlugin) return fromPlugin;
        }
        return undefined;
      }

      // Fase 6: `provideDefinition` doesn't depend on `hit` at all — it needs to run
      // even when the core has nothing indexed for this position (e.g. a `.blade.php`
      // file, which the core parser never produces symbols/references for), not just
      // as a fallback once a same-file/cross-file reference already exists.
      for (const plugin of plugins) {
        const fromPlugin = (hit ? plugin.resolveSymbol?.(hit.name, from, pluginContext) : undefined) ?? plugin.provideDefinition?.(uri, params.position, pluginContext);
        if (fromPlugin) return fromPlugin;
      }
    }

    if (!hit) return undefined;

    // A method-call (`$x->method()`/`$this->prop->method()`) needs
    // receiver-type-aware resolution — `hit.name` alone is just the bare
    // method name, and the naive same-file/cross-file lookups below match by
    // *name*, not by *which class actually declares it*. Without this,
    // `$this->service->destroy()` could jump to an unrelated `destroy()` on
    // the current class itself, just because it happens to share the name.
    // `resolveRenameHit` already does this resolution correctly (Fase 9.4) —
    // reused as-is rather than duplicated. Once a position is confirmed to be
    // a method-call reference this way, it's resolved via that path
    // exclusively: if the receiver's type can't be determined, the correct
    // outcome is "no definition", not silently falling through to a guess.
    const renameHit = resolveRenameHit(index, crossFileIndex, uri, params.position, plugins, pluginContext);
    if (renameHit?.target.kind === "method") {
      const declarationUri = findIndexedDeclarationUri(index, renameHit.target.declaringFqn);
      const declaration = declarationUri ? index.findDeclaration(declarationUri, renameHit.target.methodName, "method") : undefined;
      return declarationUri && declaration ? { uri: declarationUri, range: declaration.nameRange } : undefined;
    }

    // Bug fix: a static call (`Foo::bar()`) needs the same receiver-aware
    // resolution as a method-call, but isn't recognized by `resolveRenameHit`
    // (renaming one would also need `rename.ts`'s own replacement loop updated
    // in lockstep — out of scope here, this only ever affects read-only
    // navigation) — so it's resolved directly from `fileIndex.references`
    // instead, mirroring the same "receiver couldn't resolve → no definition,
    // never fall through to a guess" stance.
    const fileIndex = crossFileIndex ? index.getFileIndex(uri) : undefined;
    const staticCallReference = fileIndex?.references.find(
      (ref) => ref.kind === "static-call" && isPositionInRange(params.position, ref.range),
    );
    if (staticCallReference) {
      const receiverFqn = resolveStaticCallReceiverFqn(fileIndex!, staticCallReference, plugins, pluginContext);
      const member = receiverFqn
        ? getAllMembers(index, crossFileIndex!, receiverFqn).find(
            (candidate) => candidate.symbol.kind === "method" && candidate.symbol.name === staticCallReference.name,
          )
        : undefined;
      if (!member) return undefined;

      const declarationUri = findIndexedDeclarationUri(index, member.declaringFqn);
      const declaration = declarationUri ? index.findDeclaration(declarationUri, staticCallReference.name, "method") : undefined;
      return declarationUri && declaration ? { uri: declarationUri, range: declaration.nameRange } : undefined;
    }

    const sameFileDeclaration = index.findDeclaration(uri, hit.name);
    if (sameFileDeclaration) return { uri, range: sameFileDeclaration.nameRange };

    return resolveCrossFile(index, crossFileIndex, uri, hit.name, hit.containerClassName);
  };
}
