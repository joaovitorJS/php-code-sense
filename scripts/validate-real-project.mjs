#!/usr/bin/env node
// CI + validação contra um projeto real: roda o bundle empacotado do server
// (o mesmo que a extensão de verdade carrega) via LSP cru sobre stdio contra
// fixtures/real-world/bookstack (submodule pinado — ver .gitmodules) e
// verifica um punhado fixo de definition/hover/workspace-symbol/completion.
// Falha o processo (exit code != 0) se qualquer checagem não se comportar
// como esperado, ou se o indexador não terminar / lançar exceção.

import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const REPO_ROOT = new URL("..", import.meta.url).pathname;
const SERVER_BUNDLE = join(REPO_ROOT, "packages/client/dist/server/index.js");
const PROJECT_ROOT = join(REPO_ROOT, "fixtures/real-world/bookstack");
const INDEX_TIMEOUT_MS = 60_000;

if (!existsSync(SERVER_BUNDLE)) {
  console.error(`Bundle do server não encontrado em ${SERVER_BUNDLE}.`);
  console.error(`Rode "pnpm run package:client" antes de validar.`);
  process.exit(1);
}
if (!existsSync(join(PROJECT_ROOT, "composer.json"))) {
  console.error(`Fixture do projeto real não encontrada em ${PROJECT_ROOT}.`);
  console.error(`Rode "git submodule update --init --recursive" antes de validar.`);
  process.exit(1);
}

// --- cliente LSP cru sobre stdio -------------------------------------------

const child = spawn(process.execPath, [SERVER_BUNDLE, "--stdio"], {
  stdio: ["pipe", "pipe", "inherit"],
});

let nextId = 1;
const pending = new Map();
let buffer = Buffer.alloc(0);
let resolveIndexingDone;
const indexingDone = new Promise((resolve) => {
  resolveIndexingDone = resolve;
});
const diagnosticsByUri = new Map();

child.on("error", (error) => {
  console.error(`Falha ao iniciar o server: ${error.message}`);
  process.exit(1);
});

child.stdout.on("data", (chunk) => {
  buffer = Buffer.concat([buffer, chunk]);
  while (true) {
    const headerEnd = buffer.indexOf("\r\n\r\n");
    if (headerEnd === -1) return;
    const header = buffer.subarray(0, headerEnd).toString("utf8");
    const match = /Content-Length: (\d+)/i.exec(header);
    if (!match) throw new Error(`Cabeçalho LSP inválido: ${JSON.stringify(header)}`);
    const length = Number(match[1]);
    const bodyStart = headerEnd + 4;
    if (buffer.length < bodyStart + length) return;
    const body = buffer.subarray(bodyStart, bodyStart + length).toString("utf8");
    buffer = buffer.subarray(bodyStart + length);
    handleMessage(JSON.parse(body));
  }
});

function send(message) {
  const json = JSON.stringify(message);
  child.stdin.write(`Content-Length: ${Buffer.byteLength(json, "utf8")}\r\n\r\n${json}`);
}

function request(method, params) {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    send({ jsonrpc: "2.0", id, method, params });
  });
}

function notify(method, params) {
  send({ jsonrpc: "2.0", method, params });
}

function handleMessage(message) {
  // Requisição vinda do server (ex: window/workDoneProgress/create) — só
  // precisamos confirmar genericamente pra não travar o fluxo dele.
  if (message.method && message.id !== undefined) {
    send({ jsonrpc: "2.0", id: message.id, result: null });
    return;
  }
  if (message.method === "$/progress") {
    if (message.params?.value?.kind === "end") resolveIndexingDone();
    return;
  }
  if (message.method === "textDocument/publishDiagnostics") {
    diagnosticsByUri.set(message.params.uri, message.params.diagnostics ?? []);
    return;
  }
  if (message.method) return; // outras notificações (logMessage, etc.) — ignoradas
  const entry = pending.get(message.id);
  if (!entry) return;
  pending.delete(message.id);
  if (message.error) entry.reject(new Error(message.error.message));
  else entry.resolve(message.result);
}

function didOpen(relativePath, languageId) {
  const absolutePath = join(PROJECT_ROOT, relativePath);
  const text = readFileSync(absolutePath, "utf8");
  const uri = pathToFileURL(absolutePath).href;
  notify("textDocument/didOpen", { textDocument: { uri, languageId, version: 1, text } });
  return uri;
}

// --- checagens --------------------------------------------------------------

const failures = [];

function check(name, condition, detail) {
  if (condition) {
    console.log(`  ok   - ${name}`);
  } else {
    console.log(`  FAIL - ${name}${detail !== undefined ? ` (${detail})` : ""}`);
    failures.push(name);
  }
}

async function main() {
  const rootUri = pathToFileURL(`${PROJECT_ROOT}/`).href;
  const startedAt = Date.now();

  await request("initialize", {
    processId: process.pid,
    rootUri,
    workspaceFolders: [{ uri: rootUri, name: "bookstack" }],
    capabilities: { window: { workDoneProgress: true } },
  });
  notify("initialized", {});

  console.log(`Indexando ${PROJECT_ROOT}...`);
  const timedOut = Symbol("timeout");
  const race = await Promise.race([
    indexingDone.then(() => "done"),
    new Promise((resolve) => setTimeout(() => resolve(timedOut), INDEX_TIMEOUT_MS)),
  ]);
  if (race === timedOut) {
    throw new Error(`Indexador não terminou em ${INDEX_TIMEOUT_MS}ms`);
  }
  console.log(`Indexação concluída em ${Date.now() - startedAt}ms.`);

  // Book.php: namespace BookStack\Entities\Models, com um `use` real de outro
  // namespace (BookStack\Uploads\Image) e uma relação Eloquent encadeada
  // (`return $this->hasMany(Page::class)`), ambos em posições fixas porque o
  // submodule está pinado num commit/tag específico (ver .gitmodules).
  const bookUri = didOpen("app/Entities/Models/Book.php", "php");

  const definitionResult = await request("textDocument/definition", {
    textDocument: { uri: bookUri },
    position: { line: 7, character: 25 }, // "use BookStack\Uploads\Image;"
  });
  const definitionLocations = Array.isArray(definitionResult)
    ? definitionResult
    : definitionResult
      ? [definitionResult]
      : [];
  check(
    "definition: 'use BookStack\\Uploads\\Image;' resolve pro arquivo real do model",
    definitionLocations.some((location) => location.uri?.endsWith("app/Uploads/Image.php")),
    JSON.stringify(definitionResult),
  );

  const hoverResult = await request("textDocument/hover", {
    textDocument: { uri: bookUri },
    position: { line: 52, character: 32 }, // "return $this->hasMany(Page::class);"
  });
  check(
    "hover: 'Page::class' dentro de Book::pages() retorna conteúdo",
    Boolean(hoverResult?.contents),
    JSON.stringify(hoverResult),
  );

  const symbolResult = await request("workspace/symbol", { query: "Book" });
  check(
    "workspace/symbol: busca por 'Book' inclui a classe BookStack\\Entities\\Models\\Book",
    Array.isArray(symbolResult) &&
      symbolResult.some((symbol) => symbol.name === "Book" && symbol.location?.uri?.endsWith("app/Entities/Models/Book.php")),
    JSON.stringify(symbolResult?.slice(0, 5)),
  );

  const bladeUri = didOpen("resources/views/pages/copy.blade.php", "blade");
  let completionError;
  try {
    await request("textDocument/completion", {
      textDocument: { uri: bladeUri },
      position: { line: 0, character: 0 },
    });
  } catch (error) {
    completionError = error;
  }
  check("completion: não lança erro num arquivo Blade real", !completionError, completionError?.message);

  const allSymbols = await request("workspace/symbol", { query: "" });
  console.log(`Símbolos retornados para query vazia (informativo): ${Array.isArray(allSymbols) ? allSymbols.length : "n/d"}`);
  const totalDiagnostics = [...diagnosticsByUri.values()].reduce((sum, list) => sum + list.length, 0);
  console.log(`Diagnósticos publicados nos arquivos abertos (informativo): ${totalDiagnostics}`);

  await request("shutdown", null);
  notify("exit", null);
}

main()
  .then(() => {
    child.kill();
    if (failures.length > 0) {
      console.error(`\n${failures.length} checagem(ns) falharam contra o projeto real.`);
      process.exit(1);
    }
    console.log("\nTodas as checagens contra o projeto real passaram.");
    process.exit(0);
  })
  .catch((error) => {
    console.error(`\nErro validando contra o projeto real: ${error.message}`);
    child.kill();
    process.exit(1);
  });
