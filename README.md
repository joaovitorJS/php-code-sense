# PHP + Laravel Intelligence — Extensão VSCode

Extensão para VSCode com suporte avançado a PHP e Laravel (estilo Devsense/Intelephense), com plus de produtividade específico para projetos Laravel.

## Objetivo

Construir uma extensão de nível profissional que ofereça:

- Navegação de código PHP (go to definition, find references, hover, autocomplete)
- Entendimento profundo de projetos Laravel (Facades, Eloquent, rotas, views, config)
- Performance adequada para projetos grandes

Sem prazo definido — projeto contínuo, construído em fases, com equipe.

---

## 1. Arquitetura

```
┌─────────────────────────────────────────────┐
│           VSCode Extension (Client)          │
│   - TypeScript                               │
│   - Fino, quase sem lógica                   │
│   - Só repassa requisições via LSP           │
└───────────────────┬───────────────────────────┘
                     │ JSON-RPC (protocolo LSP)
┌───────────────────▼───────────────────────────┐
│            Language Server (core)             │
│   - TypeScript/Node                            │
│                                                 │
│  ┌──────────────┐  ┌──────────────┐            │
│  │ Parser (AST) │  │  Indexador   │            │
│  └──────────────┘  └──────────────┘            │
│  ┌──────────────┐  ┌──────────────┐            │
│  │ Symbol Table │  │  Resolvedor  │            │
│  │ (tipos)      │  │  de tipos    │            │
│  └──────────────┘  └──────────────┘            │
│  ┌──────────────────────────────┐              │
│  │  Plugin Laravel (camada extra) │             │
│  └──────────────────────────────┘              │
└─────────────────────────────────────────────┘
```

**Princípio de design:** o core PHP não deve saber nada de Laravel. Laravel entra como plugin/camada que consome os mesmos hooks que qualquer framework poderia usar (como o Intelephense faz com "stubs" e o Devsense com "frameworks plugins"). Isso permite que pessoas diferentes do time trabalhem em paralelo sem conflito.

---

## 2. Stack

- **Linguagem principal:** TypeScript (client + server, padrão da API de extensões do VSCode)
- **Parser PHP:** [`php-parser`](https://github.com/glayzzle/php-parser) (npm) — gera AST completa de PHP em JS/TS
  - Alternativa a avaliar depois se performance for gargalo: **tree-sitter** (parsing incremental, usado por editores modernos)
- **Protocolo:** LSP (Language Server Protocol) — mesmo padrão usado por Intelephense, Devsense, Phpactor
- **Stubs de funções nativas do PHP:** [`JetBrains/phpstorm-stubs`](https://github.com/JetBrains/phpstorm-stubs) como base de conhecimento
- **Gerenciador de monorepo:** pnpm workspaces ou Nx

---

## 3. Estrutura de componentes

| Componente                 | Responsabilidade                                               | Complexidade                  |
| -------------------------- | -------------------------------------------------------------- | ----------------------------- |
| Parser                     | Texto PHP → AST                                                | Média                         |
| Indexador                  | Percorre workspace, monta índice de símbolos                   | Média-Alta                    |
| Symbol Table / Type Engine | Resolve tipos, herança, docblocks, union types                 | **Alta** (coração do produto) |
| Providers LSP              | Definition, Hover, Completion, References, Rename, Diagnostics | Média cada, mas muitos        |
| Stubs PHP core             | Funções nativas do PHP                                         | Baixa (usar stubs prontos)    |
| Plugin Laravel             | Facades, helpers, Eloquent, Blade, rotas, config               | Alta, mas modular             |
| Blade parser               | Entender `.blade.php` (PHP + template)                         | Média-Alta                    |
| Cache/persistência         | Evitar reindexar tudo sempre                                   | Média                         |
| Infra de testes            | Garantir estabilidade a cada PR                                | Contínua                      |

---

## 4. Estrutura do monorepo (sugestão)

```
packages/
  client/           → extensão VSCode (fina, sem lógica pesada)
  server/            → language server core (parser, indexador, type engine)
  laravel-plugin/    → camada específica Laravel (consome hooks do server)
  shared/            → tipos e utilitários compartilhados
fixtures/            → projetos Laravel de exemplo para testes de aceitação
```

---

## 5. Roadmap por fases

### Fase 0 — Fundação

- [ ] Setup do monorepo (pnpm workspaces / Nx)
- [ ] CI básico (lint, build, testes) desde o início
- [ ] Decisão definitiva: `php-parser` vs tree-sitter para o MVP
- [ ] Repositório de fixtures (projetos Laravel reais pequeno/médio/grande)

### Fase 1 — Core PHP mínimo viável

- [ ] Parser + AST funcionando
- [ ] Indexador single-file
- [ ] Go to Definition dentro do mesmo arquivo
- [ ] Hover básico (assinatura)

**Marco:** navegar dentro de um único arquivo PHP.

### Fase 2 — Cross-file / projeto inteiro

- [ ] Indexador varre o workspace inteiro (respeitando `.gitignore`)
- [ ] Ler `composer.json` e resolver autoload PSR-4
- [ ] Resolver `namespace` e `use` statements
- [ ] Go to Definition cross-file
- [ ] Find References

**Marco:** navegar entre arquivos de um projeto Laravel real, incluindo vendor.

### Fase 3 — Type Engine

- [ ] Inferência de tipos (retorno de função → propagação de tipo)
- [ ] Parsing de docblocks (`@param`, `@return`, `@var`)
- [ ] Resolver herança (extends/implements/traits)
- [ ] Integração com stubs do PHP core

**Marco:** autocomplete de métodos considerando herança e traits.

### Fase 4 — Laravel Plugin (essencial)

- [ ] Resolver Facades (`Route::`, `DB::`, `Auth::`) para a classe real (via `getFacadeAccessor()`)
- [ ] Suporte a IDE Helper style (`@method`/`@property`, padrão `barryvdh/laravel-ide-helper`)
- [ ] Eloquent: reconhecer Models, sugerir campos (via `$fillable`/migrations)

**Marco:** autocomplete funcionando em Facades e Models Eloquent.

### Fase 5 — Laravel Plugin (produtividade)

- [ ] `route('nome')` → indexar rotas de `routes/*.php`, ir direto pra definição
- [ ] `view('nome')` → resolver para arquivo Blade
- [ ] `config('chave.sub')` → resolver para arquivos em `config/`
- [ ] `__('chave')` → arquivos de tradução

**Marco:** funcionalidades "mágicas" do dia a dia Laravel funcionando.

### Fase 6 — Blade

- [ ] Parser específico para `.blade.php`
- [ ] Go to definition em `@include`, `@extends`, `@component`
- [ ] Autocomplete de variáveis passadas para a view

### Fase 7 — Diagnostics e Refactoring

- [ ] Erros de sintaxe em tempo real
- [ ] Detectar chamadas a métodos/classes inexistentes
- [ ] Rename Symbol seguro em todo o projeto
- [ ] Code actions (ex: "criar método que não existe")

### Fase 8 — Performance e robustez

- [ ] Parsing incremental
- [ ] Cache em disco entre sessões
- [ ] Indexação em background sem travar a digitação
- [ ] Telemetria opcional para identificar gargalos em projetos grandes

---

## 6. Divisão de trabalho sugerida

- **Frente A — Core:** parser, indexador, type engine (caminho mais longo, priorizar)
- **Frente B — LSP Providers:** definition, hover, completion (pode trabalhar com mocks enquanto A avança)
- **Frente C — Plugin Laravel:** pode começar cedo mapeando convenções do framework (rotas, facades, helpers), documentando o que precisa ser resolvido
- **Rotativo — Infra:** CI, testes, fixtures de projetos reais

---

## 7. Critério de validação

Manter uma suíte de **projetos Laravel reais** (open source, pacotes populares) como testes de aceitação. A cada fase, rodar a extensão contra esses projetos e medir manualmente quantos `ctrl+click`/autocompletes funcionam corretamente. Métrica mais honesta de progresso do que "features implementadas".

---

## 8. Referências

- [`microsoft/vscode-extension-samples`](https://github.com/microsoft/vscode-extension-samples) — exemplo oficial de LSP
- [`phpactor/phpactor`](https://github.com/phpactor/phpactor) — referência open source de indexação PHP
- [`bmewburn/vscode-intelephense`](https://github.com/bmewburn/vscode-intelephense) — client aberto, útil para estrutura de integração
- [Language Server Protocol Spec](https://microsoft.github.io/language-server-protocol/)
- [`glayzzle/php-parser`](https://github.com/glayzzle/php-parser)
- [`JetBrains/phpstorm-stubs`](https://github.com/JetBrains/phpstorm-stubs)
