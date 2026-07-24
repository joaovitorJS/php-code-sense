import * as path from "node:path";
import * as vscode from "vscode";
import {
  LanguageClient,
  TransportKind,
  type LanguageClientOptions,
  type ServerOptions,
} from "vscode-languageclient/node";

let client: LanguageClient | undefined;

export function activate(context: vscode.ExtensionContext): void {
  const serverModule = context.asAbsolutePath(path.join("dist", "server", "index.js"));

  const serverOptions: ServerOptions = {
    run: { module: serverModule, transport: TransportKind.stdio },
    debug: { module: serverModule, transport: TransportKind.stdio },
  };

  const clientOptions: LanguageClientOptions = {
    documentSelector: [{ scheme: "file", language: "php" }],
  };

  client = new LanguageClient("phpCodeSense", "PHP Code Sense", serverOptions, clientOptions);

  context.subscriptions.push(
    vscode.commands.registerCommand("php-code-sense.restartServer", async () => {
      await client?.restart();
    }),
  );

  void client.start();
}

export async function deactivate(): Promise<void> {
  await client?.stop();
}
