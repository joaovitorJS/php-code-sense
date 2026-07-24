# Arquitetura do Projeto — Guia para Agentes de IA

Este documento descreve a arquitetura técnica da extensão VSCode de suporte a PHP/Laravel. É destinado a orientar agentes de IA (ex: Claude Code) que forem gerar ou modificar código neste repositório. Leia isto antes de propor mudanças estruturais.

---

## 1. Visão geral do sistema

O projeto é dividido em **client** (extensão VSCode) e **server** (language server), comunicando-se via **LSP (Language Server Protocol)** sobre JSON-RPC. O suporte a Laravel é um **plugin desacoplado** do core PHP — nunca deve haver lógica específica de Laravel dentro do core.

```
packages/
  client/            → extensão VSCode (fina, sem lógica de análise)
  server/            → language server (parser, indexador, type engine, LSP providers)
  laravel-plugin/    → camada Laravel (consome hooks/API pública do server)
  shared/            → tipos, interfaces e utilitários compartilhados entre pacotes
fixtures/            → projetos Laravel reais usados como testes de aceitação
```

**Regra de ouro:** dependências fluem em uma direção só.
`client → server ← laravel-plugin`, ambos usando `shared`. `server` nunca importa de `laravel-plugin`.

---

## 2. Responsabilidade de cada pacote

### `packages/client`

- Ativa a extensão, registra comandos, inicia o processo do language server.
- Não deve conter lógica de parsing, indexação ou resolução de tipos.
- Qualquer requisição de linguagem (definition, hover, completion, etc.) é delegada ao server via LSP.
- Mudanças aqui devem ser mínimas e raras após a configuração inicial.

### `packages/server`

- Contém o pipeline: **Parser → Indexador → Symbol Table / Type Engine → Providers LSP**.
- É agnóstico de framework. Não deve conter nenhuma menção a "Laravel", "Eloquent", "Blade", "Facade" etc.
- Expõe uma **API de extensão interna** (hooks) para que plugins de framework possam:
  - registrar resolvers de símbolos adicionais (ex: resolver uma string mágica para um arquivo)
  - contribuir com providers extras de completion/definition
  - injetar conhecimento de tipos adicional (ex: stubs)
- Qualquer funcionalidade nova aqui deve responder: "isso é válido para PHP puro, sem Laravel?" Se a resposta for não, pertence ao `laravel-plugin`.

### `packages/laravel-plugin`

- Consome exclusivamente a API pública exposta por `server` (nunca acessa internals/estruturas privadas do server diretamente).
- Contém toda lógica específica de Laravel:
  - resolução de Facades
  - Eloquent (models, `$fillable`, relações)
  - rotas (`route()`, arquivos `routes/*.php`)
  - views (`view()`, arquivos Blade)
  - config (`config()`, arquivos `config/*.php`)
  - traduções (`__()`, arquivos de lang)
  - parser/providers específicos de `.blade.php`
- Deve ser possível, em teoria, desativar este pacote e a extensão continuar funcionando como um LSP de PHP puro.

### `packages/shared`

- Apenas tipos, interfaces e funções utilitárias puras, sem estado e sem dependência de VSCode ou de Node específico do server.
- Se um tipo é usado tanto pelo `server` quanto pelo `laravel-plugin`, ele mora aqui.

### `fixtures/`

- Projetos Laravel reais (pequeno, médio, grande) usados como suíte de validação manual/automatizada.
- Nunca deve ser modificado como parte do código de produção — é só material de teste.

---

## 3. Pipeline interno do `server`

```
Arquivo .php
     │
     ▼
 [Parser]  → usa `php-parser` (AST)
     │
     ▼
 [Indexador] → percorre workspace, monta índice de símbolos
     │            respeita composer.json (autoload PSR-4)
     ▼
 [Symbol Table / Type Engine]
     │  - resolve namespaces/use
     │  - resolve herança (extends/implements/traits)
     │  - lê docblocks (@param, @return, @var)
     │  - integra stubs de funções nativas do PHP
     ▼
 [Providers LSP]
     │  - textDocument/definition
     │  - textDocument/hover
     │  - textDocument/completion
     │  - textDocument/references
     │  - textDocument/rename
     │  - textDocument/publishDiagnostics
     ▼
 Resposta ao client via LSP
```

Cada estágio deve ser testável isoladamente. Um agente de IA implementando uma nova feature deve identificar em qual estágio ela se encaixa antes de escrever código.

---

## 4. Convenções técnicas

- **Linguagem:** TypeScript em todos os pacotes (client, server, plugin, shared).
- **Parser PHP:** `php-parser` (npm). Não introduzir um segundo parser sem discussão explícita — isso duplicaria a fonte da verdade sobre a AST.
- **Protocolo:** seguir estritamente a especificação LSP (https://microsoft.github.io/language-server-protocol/). Não inventar mensagens customizadas fora do protocolo a menos que seja estritamente necessário (e nesse caso, documentar em `shared`).
- **Stubs do PHP core:** basear-se em `JetBrains/phpstorm-stubs` em vez de reescrever manualmente o conhecimento de funções nativas.
- **Sem estado global mutável compartilhado:** o índice de símbolos deve ser encapsulado em uma classe/estrutura clara (ex: `SymbolIndex`), não espalhado em variáveis soltas.
- **Cache/persistência:** qualquer mecanismo de cache em disco deve ser opt-in e versionado (invalidar cache automaticamente se o formato mudar).

---

## 5. Regras para o agente de IA ao gerar código

1. **Nunca misture lógica de Laravel dentro de `packages/server`.** Se a tarefa pedir algo tipo "reconhecer `Route::get`", isso vai em `packages/laravel-plugin`, consumindo hooks do server.
2. **Antes de adicionar uma feature, identifique o estágio do pipeline correspondente** (parser, indexador, type engine, provider) e modifique apenas o que for necessário naquele estágio.
3. **Não crie um segundo mecanismo de parsing ou indexação em paralelo.** Se o mecanismo existente não suporta algo, estenda-o — não crie um "atalho" paralelo.
4. **Toda feature nova de linguagem deve ter um teste correspondente** rodando contra pelo menos um fixture em `fixtures/`.
5. **APIs entre pacotes devem ser explícitas e tipadas em `packages/shared`.** Não importar arquivos internos de um pacote a partir de outro (ex: `laravel-plugin` não deve importar de `server/src/internal/...`).
6. **Ao dúvida sobre onde algo pertence, prefira o pacote mais específico.** Ex: algo que só faz sentido em contexto Laravel vai para `laravel-plugin`, mesmo que pareça "genérico" à primeira vista — isso evita contaminar o core.
7. **Performance é uma restrição de primeira classe.** Evitar reparsear o workspace inteiro a cada keystroke; preferir invalidação incremental por arquivo.
8. **Não introduzir dependências novas de peso** (ex: outro parser, outro framework de indexação) sem justificar explicitamente por que as ferramentas já adotadas (`php-parser`, LSP, stubs) não resolvem o caso.

---

## 6. O que evitar

- Lógica de Laravel vazando para dentro do `server`.
- Providers LSP fazendo parsing ou indexação diretamente (devem apenas consultar a Symbol Table já construída).
- Estado mutável global sem encapsulamento.
- Duplicação de conhecimento de tipos (ex: reimplementar stubs do PHP manualmente em vez de reusar uma fonte já mantida).
- Acoplamento direto entre `client` e lógica de análise — o client deve ser "burro" por design.

---

## 7. Referências úteis para o agente consultar

- Estrutura de exemplo de LSP: `microsoft/vscode-extension-samples` (pasta `lsp-sample`)
- Referência de indexação PHP open source: `phpactor/phpactor`
- Client de referência (estrutura de integração): `bmewburn/vscode-intelephense`
- Especificação do protocolo: https://microsoft.github.io/language-server-protocol/
