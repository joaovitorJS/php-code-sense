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

- [x] Setup do monorepo (pnpm workspaces / Nx)
- [x] CI básico (lint, build, testes) desde o início
- [x] Decisão definitiva: `php-parser` vs tree-sitter para o MVP
- [x] Repositório de fixtures (projetos Laravel reais pequeno/médio/grande)

### Fase 1 — Core PHP mínimo viável

- [x] Parser + AST funcionando
- [x] Indexador single-file
- [x] Go to Definition dentro do mesmo arquivo
- [x] Hover básico (assinatura)

**Marco:** navegar dentro de um único arquivo PHP.

### Fase 2 — Cross-file / projeto inteiro

#### 2.1 — Indexação do workspace inteiro
- [x] Ao iniciar, percorrer todo o workspace (respeitando `.gitignore`) e alimentar
      o `SymbolIndex` existente para cada `.php` encontrado — não só os arquivos
      abertos no editor
- Teste: rodar contra `fixtures/minimal-laravel-app` e checar que o `SymbolIndex`
  passa a ter entrada para todos os `.php` do fixture, não só os abertos

#### 2.2 — Parser de autoload PSR-4 (`composer.json`)
- [x] Módulo isolado que lê o `composer.json` e resolve FQN ↔ caminho de arquivo
      nos dois sentidos, sem tocar no resto do pipeline ainda
- Teste: unitário puro contra o `composer.json` do fixture, sem precisar do
  indexador nem do LSP

#### 2.3 — Namespace e `use` statements por arquivo
- [x] Estender `walk.ts` para capturar a declaração `namespace` e os `use`
      (com alias) de cada arquivo, guardando isso na `FileIndex`
- Teste: fixture com `use` statements — a `FileIndex` resultante deve expor
  namespace + tabela de aliases corretos

#### 2.4 — Índice global de FQN (a "seam" cross-file)
- [x] Nova camada que mapeia FQN completo → URI do arquivo que o declara,
      combinando os dados de 2.1 + 2.2 + 2.3
- Teste: indexar dois arquivos com classes em namespaces diferentes e consultar
  o índice global pela FQN de cada uma

#### 2.5 — Go to Definition cross-file
- [x] Estender `definition.ts`: quando a busca no mesmo arquivo falhar, resolver
      a referência para FQN (via namespace/use + PSR-4) e consultar o índice global
- Teste: no fixture, um arquivo que referencia `App\Models\Post` a partir de
  outro arquivo — Go to Definition deve abrir o arquivo certo

#### 2.6 — Find References cross-file
- [x] Novo provider `references.ts`: dada uma declaração, varrer o índice global
      por todas as referências que resolvem para aquela FQN
- Teste: uma classe usada em 2+ arquivos do fixture — Find References deve listar
  todos os pontos de uso

**Marco:** navegar entre arquivos de um projeto Laravel real (fixture), incluindo
Go to Definition e Find References cross-file.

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
