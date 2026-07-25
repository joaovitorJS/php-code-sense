import { existsSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";

/** `autoload.psr-4` from `composer.json`, normalized so every prefix maps to a list of dirs. */
export interface Psr4AutoloadMap {
  [namespacePrefix: string]: string[];
}

interface ComposerJson {
  autoload?: {
    "psr-4"?: Record<string, string | string[]>;
  };
}

/** Reads `composer.json` at the workspace root. Missing file or missing `psr-4` block both yield `{}`. */
export function loadComposerAutoload(rootPath: string): Psr4AutoloadMap {
  let composer: ComposerJson;
  try {
    composer = JSON.parse(readFileSync(join(rootPath, "composer.json"), "utf8"));
  } catch {
    return {};
  }

  const psr4 = composer.autoload?.["psr-4"] ?? {};
  const map: Psr4AutoloadMap = {};
  for (const [prefix, dirs] of Object.entries(psr4)) {
    map[prefix] = Array.isArray(dirs) ? dirs : [dirs];
  }
  return map;
}

function longestMatchingPrefix(prefixes: string[], fqn: string): string | undefined {
  return prefixes.filter((prefix) => fqn.startsWith(prefix)).sort((a, b) => b.length - a.length)[0];
}

/**
 * FQN → file path, per PSR-4. Returns `undefined` if no autoload prefix
 * matches, or if the resulting path doesn't actually exist on disk (a stale
 * autoload entry shouldn't send navigation to a file that isn't there).
 */
export function resolveClassFile(rootPath: string, autoload: Psr4AutoloadMap, fqn: string): string | undefined {
  const trimmedFqn = fqn.replace(/^\\/, "");
  const prefix = longestMatchingPrefix(Object.keys(autoload), trimmedFqn);
  if (!prefix) return undefined;

  const relativeClassPath = trimmedFqn.slice(prefix.length).replace(/\\/g, "/");
  for (const dir of autoload[prefix]) {
    const candidate = join(rootPath, dir, `${relativeClassPath}.php`);
    if (existsSync(candidate)) return candidate;
  }
  return undefined;
}

/**
 * File path → FQN, per PSR-4 (the inverse of `resolveClassFile`). When more
 * than one autoload dir could contain the file, the most specific (longest)
 * base directory wins, mirroring how Composer's own autoloader disambiguates.
 */
export function resolveFqnFromFile(rootPath: string, autoload: Psr4AutoloadMap, filePath: string): string | undefined {
  if (!filePath.endsWith(".php")) return undefined;

  const candidates = Object.entries(autoload).flatMap(([prefix, dirs]) =>
    dirs.map((dir) => ({ prefix, baseDir: join(rootPath, dir) })),
  );
  candidates.sort((a, b) => b.baseDir.length - a.baseDir.length);

  for (const { prefix, baseDir } of candidates) {
    const rel = relative(baseDir, filePath);
    if (rel === "" || rel.startsWith("..")) continue;

    const withoutExt = rel.slice(0, -".php".length);
    return prefix + withoutExt.split(sep).join("\\");
  }
  return undefined;
}
