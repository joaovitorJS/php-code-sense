import type { FrameworkPlugin } from "@php-code-sense/shared";
import { registerPlugin } from "@php-code-sense/server/public";

// Proves the import boundary compiles through server's public surface only —
// this file must never be able to resolve `@php-code-sense/server/src/internal/*`.
const laravelPlugin: FrameworkPlugin = {
  name: "laravel",
};

registerPlugin(laravelPlugin);
