# PHP + Laravel Intelligence — Extensão VSCode

Extensão para VSCode com suporte avançado a PHP e Laravel (estilo Devsense/Intelephense), com plus de produtividade específico para projetos Laravel.

## Objetivo

Construir uma extensão de nível profissional que ofereça:

- Navegação de código PHP (go to definition, find references, hover, autocomplete)
- Entendimento profundo de projetos Laravel (Facades, Eloquent, rotas, views, config)
- Performance adequada para projetos grandes

Sem prazo definido — projeto contínuo, construído em fases, com equipe.

---

## Setup (ao clonar)

```bash
git clone --recurse-submodules <url-do-repo>
# se já clonou sem --recurse-submodules:
git submodule update --init

nvm use   # Node 20.20.2 (.nvmrc) — engines exige node ">=20 <21"
pnpm install
```

- **`git submodule update --init` é obrigatório.** O repo usa dois submodules:
  - `vendor/phpstorm-stubs` (aponta pro
    [`JetBrains/phpstorm-stubs`](https://github.com/JetBrains/phpstorm-stubs))
    para os stubs do PHP core (Fase 3.10). Sem isso, `vendor/phpstorm-stubs`
    fica vazio e o servidor simplesmente não indexa símbolos nativos
    (`DateTime`, `PDO`, `array_map`, etc.) — falha silenciosa, não quebra a
    extensão, mas autocomplete/inferência pra código nativo do PHP não
    funciona.
  - `fixtures/real-world/bookstack` (aponta pro
    [`BookStack`](https://codeberg.org/bookstack/bookstack), pinado num
    commit/tag fixo) — projeto Laravel real usado pela validação em CI
    (seção 7). Só é necessário se for rodar
    `pnpm run validate:real-project` localmente.
- Node precisa ser a versão do `.nvmrc` (20.20.2) — é a única com `pnpm` já
  instalado neste ambiente de dev; confira o `.nvmrc`/`engines` do
  `package.json` se estiver em outra máquina.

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

### Fase 3 — Resolução de Símbolos, Tipos e Autocomplete

#### 3.1 — Estrutura do Symbol Index
- [x] Criar uma estrutura global para armazenar símbolos do workspace
- [x] Indexar:
      - Classes
      - Interfaces
      - Traits
      - Enums
      - Funções
      - Constantes
      - Métodos
      - Propriedades
- [x] Armazenar FQN, arquivo, range, namespace e modificadores
- Teste: consultar o índice por FQN e recuperar corretamente o símbolo correspondente

#### 3.2 — Resolução de nomes
- [x] Resolver símbolos considerando namespace atual
- [x] Resolver `use`
- [x] Resolver aliases (`use Foo as Bar`)
- [x] Resolver nomes totalmente qualificados
- [x] Resolver `self`, `static` e `parent`
- Teste: resolver corretamente uma referência para sua classe real em diferentes contextos

#### 3.3 — Autocomplete global
- [x] Completar classes após `new`
- [x] Completar namespaces (via prefixo de FQN no `use` de import)
- [x] Completar imports
- [x] Completar classes em `extends`
- [x] Completar interfaces em `implements`
- [x] Completar traits em `use`
- [x] Completar funções globais
- [x] Completar constantes globais
- Teste: sugerir corretamente símbolos do workspace sem depender de inferência de tipos

#### 3.4 — Autocomplete estático
- [x] Resolver classes conhecidas em acessos estáticos
- [x] Sugerir métodos estáticos
- [x] Sugerir constantes de classe
- [x] Sugerir propriedades estáticas
- Teste: `User::` deve listar corretamente todos os membros estáticos

#### 3.5 — Parsing de DocBlocks
- [x] Ler `@param`
- [x] Ler `@return`
- [x] Ler `@var`
- [x] Ler `@property`
- [x] Ler `@method`
- [x] Suportar nullable, union, intersection e arrays tipados (como texto — a
      representação estruturada desses tipos é a 3.6)
- Teste: recuperar corretamente os tipos declarados em DocBlocks

#### 3.6 — Modelo interno de tipos
- [x] Implementar representação interna para:
      - Escalares
      - Classes
      - Arrays
      - Union Types
      - Intersection Types
      - Nullable
      - Mixed
      - Void
      - Never
      - Self
      - Static
      - Parent
- Teste: serializar qualquer tipo PHP para a representação interna

#### 3.7 — Inferência básica
- [x] Inferir tipos provenientes de `new`
- [x] Inferir tipos de parâmetros
- [x] Inferir tipos de propriedades tipadas
- [x] Inferir retornos declarados
- [x] Inferir retornos obtidos por DocBlocks
- [x] Inferir tipos de chamadas de função
- [x] Inferir tipos de chamadas de método (estáticas, incl. `@method` mágico
      estilo IDE-helper; chamadas via variável ficam pra 3.8, que rastreia o tipo da variável)
- Teste: inferir corretamente o tipo de variáveis simples

#### 3.8 — Propagação de tipos
- [x] Propagar tipos entre atribuições
- [x] Propagar tipos por retorno de função
- [x] Propagar tipos em cadeias de chamadas
- [x] Propagar tipos em propriedades
- Teste: uma variável derivada deve manter corretamente o tipo original

#### 3.9 — Hierarquia de tipos
- [x] Resolver `extends`
- [x] Resolver `implements`
- [x] Resolver traits
- [x] Resolver herança entre interfaces
- [x] Resolver sobrescritas
- [x] Resolver aliases e precedência de traits (`insteadof`/`as`)
- Teste: recuperar todos os membros herdados de uma classe

#### 3.10 — Stubs do PHP
- [x] Carregar os stubs do PHP Core (`JetBrains/phpstorm-stubs` como git
      submodule em `vendor/phpstorm-stubs`)
- [x] Indexar classes internas
- [x] Indexar funções internas
- [x] Indexar constantes internas
- [x] Indexar assinaturas de métodos e funções
- [x] Indexar tipos de retorno
- Teste: resolver corretamente símbolos nativos como `DateTime`, `PDO` e `array_map`
- Hint: utilizar os stubs oficiais do `JetBrains/phpstorm-stubs` como fonte de verdade para os símbolos nativos do PHP.

#### 3.11 — Autocomplete orientado por tipos
- [x] Resolver o tipo da expressão
- [x] Resolver a classe correspondente
- [x] Sugerir métodos
- [x] Sugerir propriedades
- [x] Sugerir constantes (via `Foo::`, na 3.4 — `->` nunca sugere constantes,
      que no PHP só se acessam por `::`)
- [x] Considerar herança
- [x] Considerar traits
- [x] Considerar interfaces
- [x] Respeitar visibilidade
- Teste: `$user->` deve sugerir corretamente membros próprios, herdados e provenientes de traits

**Marco:** autocomplete inteligente baseado em inferência de tipos, considerando herança, interfaces, traits e stubs do PHP.

### Fase 4 — Laravel Plugin (essencial)

- [x] Resolver Facades (`Route::`, `DB::`, `Auth::`) para a classe real (via
      tabela estável de mapeamento — equivalente ao que `getFacadeAccessor()`
      retornaria, sem precisar avaliar o método estaticamente; resolve o
      *nome*, mas só chega a um `Location` de verdade se a classe alvo
      (tipicamente em `vendor/`) estiver indexada)
- [x] Suporte a IDE Helper style (`@method`/`@property`, padrão
      `barryvdh/laravel-ide-helper`) — **sem código Laravel-specific**: já
      funcionava desde a 3.5/3.7/3.11, porque são só docblocks PHP padrão
- [x] Eloquent: reconhecer Models (via hierarquia, mesmo sem `Model` indexado)
      e sugerir campos a partir de `$fillable`

**Marco:** autocomplete funcionando em Facades e Models Eloquent.

**Nota de arquitetura:** o hook `registerPlugin` existia desde a Fase 0 mas
nunca tinha wiring real (`definition.ts`/`completion.ts` não o consultavam, e
não havia acesso de consulta ao índice pro plugin). A Fase 4 completou essa
lacuna: `packages/shared` ganhou `PluginContext` (consulta somente-leitura ao
Symbol Table) e `VirtualMember`; `packages/server` passou a manter um registry
de plugins de verdade e `definition.ts`/`completion.ts` consultam os hooks
(`resolveSymbol`/`provideDefinition` antes da resolução core;
`provideCompletionItems`/`provideVirtualMembers` mesclados no autocomplete).
Como client/server rodam em processos separados e `server` nunca pode
importar `laravel-plugin`, o `laravel-plugin` ganhou seu próprio
`bootstrap.ts` (composition root, único lugar que importa dos dois lados) e
bundle (`esbuild.config.mjs`) — é esse bundle que o `client` empacota como o
servidor real; o bundle "puro" de `packages/server` continua existindo,
separado, sem nenhuma referência a Laravel.

### Fase 5 — Laravel Plugin (produtividade)

- [x] `route('nome')` → indexar rotas de `routes/*.php`, ir direto pra definição
      (resolve para o `->name('nome')` que registra a rota)
- [x] `view('nome')` → resolver para arquivo Blade (`resources/views/`, pontos
      viram subpastas)
- [x] `config('chave.sub')` → resolver para arquivos em `config/` (resolve pro
      arquivo; não navega até a chave aninhada)
- [x] `__('chave')` → arquivos de tradução (`lang/en/` ou, se não existir,
      `resources/lang/en/`; locale fixo em `en` — não lê `config/app.php`)

**Marco:** funcionalidades "mágicas" do dia a dia Laravel funcionando.

**Nota de arquitetura:** as quatro funcionalidades são a mesma forma de
recurso — um argumento string literal de uma chamada de função/método que
aponta pra outro lugar do projeto. Isso expôs uma lacuna real no core: nada
capturava argumentos string de chamadas como referência navegável. A solução,
mantendo `packages/server` agnóstico de framework: `walk.ts` passou a capturar
**genericamente** todo argumento string literal de **qualquer** chamada (seja
`foo('x')`, `Foo::bar('x')` ou `$foo->bar('x')`), como uma nova
`ReferenceKind: "string-argument"` guardando o nome curto da chamada (`route`,
`view`, `name`, etc.) — útil por si só, não é conhecimento de Laravel. Cursor
em cima da string vira um `PositionHit` com esse nome de função anexado;
`definition.ts` despacha isso para o hook novo `resolveMagicString` de cada
plugin registrado **antes** de qualquer fallback core (uma string literal não
é nome de classe/função, não faz sentido tentar resolver como tal). O
`PluginContext` ganhou duas queries novas para isso: `findCallArgumentReferences`
(acha todo `->name('x')` no workspace inteiro — usado por `route()`) e
`resolveWorkspaceFile` (testa se um caminho relativo à raiz do workspace
existe em disco — usado por `view()`/`config()`/`__()`, que são só convenção
de nomes de arquivo, sem precisar indexar `.blade.php` nem avaliar o array de
`config/*.php`). Toda a interpretação Laravel-specific (`route`/`view`/
`config`/`__` → onde cada um resolve) vive só em
`packages/laravel-plugin/src/magicHelpers.ts`.

### Fase 6 — Blade

- [x] Parser específico para `.blade.php` (scanner próprio por regex/linha —
      não `php-parser`: fora de `<?php ?>`, tudo em Blade é só texto/HTML
      inline pro parser PHP, então ele nunca veria `@diretiva`s ou `{{ }}`)
- [x] Go to definition em `@include`, `@extends`, `@component`
- [x] Autocomplete de variáveis passadas para a view (lê o `view('nome', [...])`
      ou `view('nome', compact(...))` que renderiza aquele arquivo)

**Nota de arquitetura:** Blade expôs duas lacunas reais no wiring de plugins
da Fase 4. Primeiro: `definition.ts` só consultava plugins **depois** de já
existir um `hit` do core (`SymbolIndex.findSymbolAtPosition`) — mas um
`.blade.php` nunca produz um `hit` (o parser PHP só vê HTML inline nele), então
`provideDefinition` nunca era chamado. Corrigido consultando plugins também
quando não há `hit`, não só como override de um `hit` existente. Segundo: um
plugin não tinha como ler o texto bruto de um documento nem seu caminho
relativo ao workspace — necessário pra rodar o scanner de Blade e pra
descobrir o nome de view (`resources/views/x/y.blade.php` → `"x.y"`) do
arquivo sendo editado. `PluginContext` ganhou `getDocumentText` (buffer aberto
no editor, com fallback pro disco) e `relativePathOf`. Pra variável-autocomplete,
o core também ganhou `getCallDataKeys`: reaproveita a MESMA captura genérica
de argumentos string da Fase 5 — quando o primeiro argumento é uma string
literal e o segundo é um array literal com chaves string (ou um
`compact('a', 'b')`), guarda essas chaves junto da referência, sem precisar de
um mecanismo de indexação paralelo. Toda a lógica de reconhecer diretivas
Blade e o scanner em si (`packages/laravel-plugin/src/blade/`) segue isolada
do `server`, que continua sem nenhuma menção a Blade/Laravel.

Também foi corrigido, ao investigar o empacotamento desta fase, um bug latente
no grafo de build do nx: `bundle` (esbuild) de `server`, `laravel-plugin` e
`client` não dependia do próprio `build` (tsc) do mesmo pacote — como os dois
escrevem no mesmo arquivo de saída (tsc pra gerar `.d.ts`, esbuild pro bundle
real), rodar `build` depois de `bundle` sobrescrevia o bundle com o output
não-empacotado do tsc. `bundle` agora declara `dependsOn: ["build"]` do
próprio projeto nos três `project.json`, garantindo que o bundle seja sempre o
arquivo final.

### Fase 7 — Diagnostics e Refactoring

- [x] Erros de sintaxe em tempo real (os próprios erros recuperados pelo
      `php-parser` — `suppressErrors` já os coleta em vez de abortar — mapeados
      direto pra `textDocument/publishDiagnostics`, publicados a cada
      abertura/edição de arquivo)
- [x] Detectar chamadas a métodos/classes inexistentes (classe em `new`/
      `extends`/`instanceof`/etc., função em chamada direta, e método em
      `$x->metodo()` quando o tipo de `$x` é conhecido)
- [x] Rename Symbol seguro em todo o projeto (escopo: apenas classes/
      interfaces/traits/enums)
- [x] Code actions (ex: "criar método que não existe")

**Marco:** diagnostics básicos, rename multi-arquivo, e a primeira code action
funcionando.

**Nota de arquitetura / escopo:** "detectar chamadas inexistentes" tem um viés
deliberado pra falso-negativo em vez de falso-positivo — deixar de avisar
custa bem menos que um aviso errado. Concretamente, ficam de fora (sem
diagnóstico, não travam nada): `new $classeDinamica()`/`$fn()` (nome não é uma
string literal), e o receptor de uma chamada encadeada (`$post->autor()->x()`).
`$this->metodo()` **é** verificado — apesar de `$this` nunca ser de fato
*atribuído* (a inferência de tipo genérica da Fase 3.8 só rastreia
atribuições), ele é resolvido à parte direto pra classe que envolve o método,
do mesmo jeito que `self` já resolve. Uma classe com `__call`/`__get`/`__set`
em qualquer ponto da hierarquia, ou um membro virtual contribuído por plugin
(ex: colunas `$fillable` do Eloquent), suprime o diagnóstico de método
daquela classe inteira — de outro modo, todo Model Eloquent apareceria cheio
de "método não encontrado" nos atributos mágicos. `implements Foo`/`extends`
de interface/`use Trait;` também não são cobertos: `walk.ts` nunca capturou
esses nomes como referências navegáveis (só o `extends` de classe é) —
pré-existente, não nasceu nesta fase.

Isso expôs mais uma lacuna real de wiring: `visitCall` (Fase 5/6) só capturava
o nome da classe em `Post::metodo()` (via o "name" aninhado no `staticlookup`)
e nunca capturou `$x->metodo()` como referência nenhuma — não havia dado
algum pra checar. Novo `ReferenceKind: "method-call"`, guardando o nome do
método e (quando o receptor é uma variável simples, `$post` ou `$this`, nunca
um encadeamento) o nome dessa variável — reaproveitado por
`inferVariableTypeAtPosition` (a mesma inferência de tipo da Fase 3.8/3.11)
pra variáveis normais, com `$this` resolvido à parte.

Rename reaproveita majoritariamente o mesmo casamento por FQN do Find
References (Fase 2.6) — só troca `Location` por `TextEdit` — mas ficou restrito
a classes/interfaces/traits/enums: renomear função/método precisaria resolver
todo call-site por tipo de receptor, e renomear variável precisaria de escopo
real por função (não só "mesmo arquivo") pra não invadir uma variável
homônima de outra função — nenhum dos dois existe hoje. `findIndexedDeclarationUri`
só casa símbolos classlike, então qualquer outra coisa já reporta corretamente
"não é possível renomear" em vez de tentar um rename parcial arriscado.

Code action reaproveita o campo `data` do diagnóstico (não faz parsing da
mensagem em português) — o diagnóstico de método ausente já carrega a FQN da
classe e o nome do método, e a code action só insere um stub de método logo
antes do `}` de fechamento da classe.

### Fase 8 — Performance e robustez

- [x] Parsing incremental
- [x] Cache em disco entre sessões
- [x] Indexação em background sem travar a digitação
- [x] Telemetria opcional para identificar gargalos em projetos grandes

**Marco:** o servidor não bloqueia mais o event loop inteiro reindexando a
cada tecla nem escaneando o workspace inteiro de forma síncrona no boot; uma
sessão pode opcionalmente cachear o índice em disco e logar métricas de
performance.

**Nota de arquitetura / escopo:** "parsing incremental" não significa reparse
parcial de AST — `php-parser` (a lib usada) não expõe nenhuma API pra isso, e
trocar de parser está fora de cogitação sem discussão explícita (regra 3).
O que resolve a dor real ("não travar a digitação a cada tecla", "não
reprocessar o workspace inteiro") é: (1) `documents.onDidChangeContent` agora
passa por um debounce de 200ms por-arquivo (`debounce.ts`) antes de
reparsear — só `onDidOpen`, que é raro, continua imediato; (2) a varredura
inicial do workspace (`indexWorkspaceInBackground`, em
`indexer/workspaceIndexer.ts`) roda em lotes assíncronos, devolvendo o event
loop periodicamente, com progresso reportado via `$/progress` (primitiva
nativa do LSP — VSCode já renderiza isso na status bar, nenhuma mudança do
client foi necessária) — providers podem responder "não encontrado" pra
símbolos ainda não indexados durante essa janela, um trade-off aceito
explicitamente, não eliminado; (3) um cache em disco opt-in e versionado
(`cache/diskCache.ts`, formato JSON, invalidado automaticamente se
`CACHE_FORMAT_VERSION` mudar) evita reparsear arquivos inalterados entre
sessões — checagem em duas camadas (tamanho+mtime primeiro, hash do
conteúdo como fallback, cobrindo o caso comum de `git checkout`/`composer
install` tocando mtime sem mudar conteúdo).

Ativado via duas novas settings do VSCode (`phpCodeSense.cache.enabled`,
`phpCodeSense.telemetry.enabled`, ambas `false` por padrão), passadas ao
server só uma vez no boot via `initializationOptions` do LSP — não há
reconfiguração dinâmica; o comando `PHP Code Sense: Restart Language Server`,
que já existia, é o mecanismo de "aplicar mudança de config".

Também corrigido nesta fase, por afetar diretamente performance/robustez:
`packages/server/src/index.ts` chamava `startServer()` duas vezes no bundle
empacotado de verdade (`packages/client/dist/server/index.js`) — uma vez via
`laravel-plugin/src/bootstrap.ts`, outra via um guard `if (require.main ===
module)` que o bundling do esbuild deixou de fazer sentido (o bundle inteiro
vira o "módulo principal" quando executado, então o guard, pensado pra só
disparar quando `index.ts` era rodado sozinho, disparava de novo dentro do
bundle composto). Cada chamada abria sua própria `connection` na mesma
stdin/stdout, então todo request/notification do editor real era respondido
em dobro. Corrigido movendo o auto-start pra um arquivo próprio
(`standalone.ts`, o novo entry point do build standalone), deixando
`index.ts` como um módulo puro sem efeito colateral ao ser importado.

### Fase 9 — Core PHP avançado

- [x] Workspace symbol search (`Ctrl+T`/`Cmd+T`) — buscar classe/método/função
      por nome em todo o projeto, não só navegar a partir de um uso
- [x] Signature help — dica de parâmetros ao digitar uma chamada
- [x] Document symbols / outline — árvore de símbolos do arquivo (breadcrumbs,
      painel de outline do editor)
- [x] Rename estendido para métodos e funções (hoje só classes/interfaces/
      traits/enums, Fase 7.3) — precisa resolver call-site por tipo do receptor
- [x] Rename estendido para variáveis — precisa de escopo real por função
      (hoje "mesmo arquivo" seria arriscado demais pra confiar)
- [x] Find references cobrindo `implements`/`extends` de interface e
      `use Trait;` (hoje só o `extends` de classe é referência navegável)

**Marco:** a extensão passa a ter a mesma cobertura de navegação/refactoring
que um LSP PHP maduro (Intelephense), não só o que Laravel precisa.

**Nota de arquitetura / escopo:** `IndexedSymbol` já guardava `parameters`/
`signature`/`range`/`nameRange` desde fases anteriores — workspace symbol
(`providers/workspaceSymbol.ts`) e document symbols (`providers/documentSymbol.ts`)
são essencialmente busca/formatação sobre dado que `SymbolIndex` já tinha, sem
indexação nova (cap de 500 resultados no workspace symbol — o protocolo não
pagina). Signature help (`providers/signatureHelp.ts`) precisou de uma peça de
dado nova em `walk.ts`: `CallSiteEntry` — range da chamada inteira + de cada
argumento, capturado pra `call`/`method-call`/`static-call`/`new` — "chamada
mais interna sob o cursor" é só "a entry com o menor range que contém a
posição", já que chamadas aninhadas produzem ranges aninhados naturalmente.

Rename de método/função (`providers/rename.ts`) reaproveita o type engine já
existente — `getAllMembers` (`types/hierarchy.ts`) já devolvia `declaringFqn`
por membro, o que permite comparar *identidade* da declaração (não só nome
igual) antes de tocar um call-site: dois métodos `save()` de classes
não-relacionadas nunca se confundem, e uma sobrescrita em subclasse não é
arrastada junto (só o método exato sob o cursor, e os call-sites que resolvem
pra ele). `receiverClassFqn` foi movida de `diagnostics.ts` pra
`types/propagation.ts` (exportada) pra ser reaproveitada aqui sem duplicação.
Find-references completo (`implements`/`extends`/`use Trait`) foi puramente
aditivo em `walk.ts`: os itens dessas listas já tinham range próprio no AST
do php-parser, só não eram usados — viram `ReferenceEntry` no mesmo padrão do
`extends` de classe, sem tocar `implementsNames`/`extendsNames`/`traitNames`
(que continuam `string[]` puro pro `hierarchy.ts`).

Rename de variáveis usa escopo por função/método (`findEnclosingFunctionSymbol`,
`symbolIndex.ts`) — mesma filosofia conservadora do resto do rename (Fase
7.2/7.3): um rename que não acontece é bem mais barato que um rename errado.
**Gap conhecido, documentado e não resolvido nesta fase:** PHP closures/arrow
functions não ganham fronteira de escopo própria no walker — um parâmetro de
closure com o mesmo nome de uma variável externa (`array_map(fn($item) => ...)`
dentro de um método que também tem `$item`) seria incorretamente incluído no
rename, já que nada distingue a fronteira léxica da closure hoje. Rastreamento
de escopo léxico de verdade (closures como sub-escopo, `use()` explícito)
fica pra depois.

Também corrigido nesta fase, por afetar diretamente a robustez do rename:
descoberto e revertido, no meio do trabalho, um arquivo de fixture
(`CommentController.php`) com uma edição não commitada de uma sessão manual
de teste anterior (renomeando `Post` → `Article` de verdade em disco) que
quebrava um teste de find-references já existente — `fixtures/` nunca deve
carregar esse tipo de resíduo (regra do CLAUDE.md), então foi revertido pro
estado commitado.

### Fase 10 — Laravel avançado

- [x] Relações Eloquent (`hasMany`/`belongsTo`/`hasOne`/`belongsToMany`/
      `morphMany` etc.) alimentando o type engine — autocomplete/hover em
      `$model->relacao`
- [x] Encadeamento de query builder (`Model::where(...)->first()`,
      `->get()`, etc.) resolvendo pro tipo do Model/Collection correspondente
- [x] `config('chave.sub')` navegando até a chave aninhada dentro do arquivo,
      não só até o `config/*.php` inteiro (limitação conhecida desde a Fase 5)
- [x] `env('CHAVE')` — autocomplete e go-to-definition pro `.env`
- [x] Regras de validação (`FormRequest::rules()`) — autocomplete/hover das
      regras nativas do Laravel (`required`, `email`, `exists:tabela,coluna`,
      etc.)
- [x] Blade: autocomplete de diretivas (`@` + lista) e link de componentes de
      classe (`<x-alert>` → `App\View\Components\Alert`)

**Marco:** autocomplete e navegação cobrindo o padrão mais comum de código
Eloquent do dia a dia (`$post->comments`, `$comment->post->title`,
`Post::where(...)->first()->title`), não só a declaração do Model.

**Nota de arquitetura — a lacuna real que essa fase fechou:** `VirtualMember`
(`packages/shared`) já existia desde a Fase 4, mas `type` era só uma string
de *exibição* — o motor de inferência de tipos (`types/propagation.ts`/
`inference.ts`) nunca lia `VirtualMember` nenhum, então mesmo um plugin
"expondo o tipo certo" não fazia `$post->comments` encadear de verdade.
Fechado com uma extensão aditiva do mesmo padrão de hooks: `findMethodReturnType`/
`findPropertyType` (`inference.ts`) agora, quando não acham um método/
propriedade real nem docblock `@method`/`@property`, perguntam a cada plugin
registrado por um `VirtualMember` com aquele nome e fazem `parseType` do seu
`type` (substituindo `self`/`static` pelo FQN concreto, mesma resolução que
um retorno declarado/docblock já tinha) — o core continua sem saber o que é
Eloquent, só sabe "perguntar a um plugin por mais um tipo quando não acho
nada". Isso exigiu repassar `plugins`/`pluginContext` por toda a cadeia de
chamada (`diagnostics.ts`/`rename.ts`/`signatureHelp.ts`/`completion.ts`),
sempre como parâmetro opcional (nenhum call-site existente precisou mudar
além de passar os dois novos argumentos).

Reconhecer uma relação Eloquent (`return $this->hasMany(Comment::class);`)
também exigiu uma captura nova, e framework-agnóstica, no indexador:
`AssignmentSource`'s caso `methodCall` ganhou `firstArgumentClassName`
(só quando o primeiro argumento é um `X::class`), e `IndexedSymbol` ganhou
`returnExpression` (a mesma descrição sintática de `AssignmentEntry.source`,
reaproveitada pra um método cujo corpo é só `return <expr>;`) — exposto ao
plugin via dois métodos novos do `PluginContext`: `getMethodReturnCall` e
`getOwnMethodNames`. Nenhum dos dois sabe o que é "hasMany" — só descrevem a
forma sintática do método; `eloquent.ts` decide o que ela significa.

Escopo aceito nesta fase: uma relação singular (`belongsTo`/`hasOne`/...)
resolve pro FQN real do model relacionado, encadeando normalmente; uma
relação plural (`hasMany`/...) aparecia como `"Collection"` só pra exibição
— encadear **pra dentro** da coleção (`->first()->title`) não era modelado.
**Resolvido na Fase 11**, ver abaixo. Query-builder comum
(`where`/`find`/`first`/`get`/...) era tratado como se sempre devolvesse o
próprio Model, pulando o tipo intermediário `Builder` — `get`/`all`/`paginate`
também corrigidos na Fase 11 pra devolver uma coleção, não o Model direto;
o `Builder` em si continua não modelado como tipo distinto (aproximação
aceita, sem prazo pra mudar).

Hover também ganhou seu primeiro hook de plugin (`provideHover`, 6º hook de
`FrameworkPlugin` — mesmo padrão dos outros 5), usado pelas regras de
validação; `config()`/`env()` navegam até a linha certa via uma busca de
texto simples (mesmo espírito do scanner de Blade — não um parser novo),
suportando só um nível de chave aninhada. Fora de escopo (pedido explícito
do usuário): Livewire (componentes, `wire:*`, `<livewire:x>`) — gap
conhecido, sem fase planejada por enquanto.

### Fase 11 — Collection chaining

- [x] `$post->comments->first()->title` — encadear pra dentro de uma relação
      plural (não só o autocomplete de exibição da Fase 10)
- [x] `$post->comments[0]->title` — acesso por índice a um array/coleção
      tipado, genérico (não específico de Eloquent)
- [x] `Post::where(...)->get()->first()->title` — `get`/`all`/`paginate`
      agora devolvem uma coleção do Model, não o Model direto

**Achado que mudou o desenho:** o `PhpType` de array já existente
(`{ kind: "array"; itemType?; keyType? }`) e o próprio `parseType` (que já
parseia `"Foo[]"`) já davam conta de representar "coleção de X" sem
precisar inventar um tipo genérico novo nem stubar
`Illuminate\Database\Eloquent\Collection` — só faltava o motor saber
encadear **pra dentro** de um array. Duas peças novas, ambas
framework-agnósticas no core:

- **Acesso por índice** (`$arr[0]`): `AssignmentSource` ganhou o caso
  `arrayAccess` (`walk.ts`, node `offsetlookup` do `php-parser`) — qualquer
  `Foo[]` indexado devolve `Foo`, sem precisar de nenhum plugin (vale pra
  `@return Foo[]` de PHP puro também, não só Eloquent).
- **Métodos que "colapsam" um array num elemento** (`->first()`, já que
  arrays de PHP não têm métodos de verdade — só a convenção de Collection
  do Laravel tem): 7º hook de `FrameworkPlugin`,
  `isCollectionElementAccessor?(methodName): boolean` — o core só sabe
  perguntar "esse nome, chamado sobre um array, devolve um elemento?"; só o
  plugin Laravel sabe que os nomes são `first`/`last`/`firstOrFail`/`sole`/
  `pop`/`shift`/`find`.

**Bug pré-existente descoberto e corrigido no processo:** `getMethodReturnCall`
(`pluginContext.ts`) devolvia `firstArgumentClassName` como o nome **cru**
escrito no código-fonte (ex: `"Comment"`, não `"App\Models\Comment"`) — para
uma relação declarada num namespace real (todo projeto Laravel de verdade),
isso nunca resolvia contra o índice/autoload (que exigem o FQN completo), então
mesmo o encadeamento de relação singular da Fase 10 (`$post->author->name`)
já estava quebrado contra projetos reais, só nunca coberto por um teste que
indexasse um fixture de verdade com namespace. Corrigido resolvendo o nome
contra o namespace/imports do arquivo onde a relação é declarada, antes de
devolvê-lo — mesmo mecanismo que `new Post()` já usa (`resolveReferenceFqn`).

Gaps que continuam fora de escopo: `foreach ($post->comments as $c)` (exigiria
tipagem de variável por escopo de bloco, que o indexador não tem — hoje é
"last-write-wins" no arquivo inteiro); autocomplete sugerindo
`first()`/`last()`/etc. logo depois de `$post->comments->` (o hook novo é só
um predicado nome→booleano, não uma lista enumerável — encadear pra `.title`
funciona independente disso); `Builder` continua não modelado como tipo
próprio.

### Fase 12 — Editor UX moderna (LSP)

Comparativo com Intelephense/DevSense (https://intelephense.com/,
https://docs.devsense.com/vscode/): features de LSP modernas que reaproveitam
o motor de tipos/indexador já existentes, sem exigir conhecimento novo de
linguagem — só providers novos consumindo o que já foi construído.

- [x] `textDocument/inlayHint` — tipo inferido e nome de parâmetro inline no
      editor, direto de `inferVariableTypeAtPosition`/`findMethodReturnType`
- [x] `textDocument/selectionRange` (Smart Select) — expandir/encolher
      seleção pela árvore sintática
- [x] Code Lens — contagem de referências, indicador de override, uso de
      trait
- [x] Document Links — `require`/`include`/`@see` clicáveis
- [x] `textDocument/implementation` dedicado — hoje só temos via
      find-references de implements/extends (Fase 9)

**Marco:** a extensão passa a "parecer" tão moderna quanto Intelephense/
DevSense na superfície do editor, sem nenhuma mudança no motor de tipos.

**Achados que mudaram o desenho:** não existe (nem existia antes) nenhum
índice invertido "quem referencia/implementa X" — todo provider novo segue o
mesmo padrão de `references.ts`/`rename.ts`, escaneando
`symbolIndex.allFileIndexes()` sob demanda, só cuidando de fazer UMA passada
por request (o Code Lens de contagem de referências monta um `Map<fqn, N>`
numa única varredura, em vez de rescanear por símbolo). "Find implementations"
não precisou de nenhuma travessia nova: `isSameOrDescendantOf` (Fase 3.11) já
caminha de baixo pra cima (um descendente perguntando se alcança um
ancestral); iterar todo símbolo classlike indexado e reutilizar essa mesma
função basta pra achar quem implementa/estende um alvo, e checar overrides de
método é o mesmo, um nível mais fundo. `selectionRange` é o primeiro provider
do projeto que precisa da AST bruta (nó pai/filho de verdade) — como o
`Program` do `php-parser` nunca fica retido depois de indexar, ele re-parseia
sob demanda e anda pela árvore genericamente (mesmo espírito da travessia de
fallback que `walk.ts` já usa: itera as próprias chaves do nó, recursa em
qualquer valor que pareça nó). `@see` exigiu ensinar `docblock.ts` a carregar
posição (`parseDocBlock` agora aceita a linha inicial do comentário), e
`require`/`include`/`require_once`/`include_once` viraram um novo
`ReferenceKind` (`"include-path"`) no indexador — só quando o alvo é um
literal string simples, mesmo tipo de corte que o projeto já aceita em outros
lugares (ex: `config()` aninhado, Fase 10) em vez de avaliar expressões
dinâmicas (`__DIR__ . '...'`).

Gaps aceitos: contagem de referências do Code Lens só em símbolos top-level,
não por método (custaria resolver o receptor de toda `method-call` do
workspace pra cada método de um arquivo); hint de nome de parâmetro só
funciona pra métodos/funções *realmente declarados* (mesma limitação que
`signatureHelp.ts` já tinha — um método só existente via `@method` mágico de
docblock, ex: `Post::find()`, não ganha hint de parâmetro, só de tipo);
clique nos Code Lens é só informativo (sem `executeCommand` novo).

### Fase 13 — Refatoração e code actions avançadas

- [x] Auto-import — code action que gera `use Foo\Bar;` ao referenciar uma
      classe não importada
- [x] Rename de classe move/renomeia o arquivo pra bater com PSR-4 (hoje o
      rename da Fase 9 só atualiza referências, nunca move arquivo)
- [x] Generate PHPDoc — code action que gera o boilerplate de docblock
- [x] Implement abstract methods — code action que gera os stubs dos
      métodos abstratos faltantes

**Marco:** menos digitação manual pro dia a dia — importar, documentar e
implementar interfaces vira um comando, não trabalho manual.

**Achados que mudaram o desenho:** toda code action já existente era
disparada por diagnóstico (`code`+`data` tipado, nunca por posição pura) —
Auto-import e Implement-abstract-methods seguiram o mesmo padrão (o
diagnóstico de "classe não encontrada" só ganhou `code`+`data` novos; o de
método abstrato faltante é novo, reaproveitando `getAllMembers`, Fase 3.9,
sem nenhuma lógica de grafo adicional — quando uma classe concreta não
implementa/sobrescreve um método herdado, a versão que sobra no resultado já
é a do ancestral). **Generate PHPDoc não tem diagnóstico possível** (falta
de docblock não é erro) — é a primeira code action do projeto baseada só em
posição/seleção. O achado que mais mudou o desenho original foi o de
"rename move de arquivo": não precisa de PSR-4 de verdade — um rename (F2)
só troca o nome curto, nunca o namespace, então o novo caminho é sempre
"mesmo diretório, `NovoNome.php`", sem nenhuma consulta ao autoload.
`WorkspaceEdit.documentChanges`+`RenameFile` (mover arquivo de verdade, não
só editar texto) é opt-in do cliente — `onInitialize` passou a guardar
`workspace.workspaceEdit.documentChanges`/`resourceOperations` recebidos do
cliente; sem essa capability, o rename continua só-texto como antes.

### Fase 14 — Type engine avançado

- [x] Type narrowing — `instanceof`/`is_string()`/etc. estreitando o tipo de
      uma variável dentro de um bloco `if` (hoje o motor é "last-write-wins"
      no arquivo inteiro, sem análise de fluxo/branch)
- [x] Generics/templates — `@template`, `key-of<T>`, `value-of<T>` (hoje
      `array<K,V>` é o único "genérico" suportado)

**Marco:** o motor de tipos deixa de tratar cada arquivo como um bloco único
sem ramificação, e passa a entender parâmetros de tipo genéricos declarados
via docblock.

**Achados que mudaram o desenho — os dois itens acabaram sendo extensões
aditivas, não a reescrita que a nota de risco original temia:**

- Type narrowing virou só mais um "candidato de tipo" pra
  `inferVariableTypeAtPosition` (Fase 3.8) escolher — um guard nascido de
  `if ($x instanceof Foo)`/`is_string($x)` tem posição de início de
  validade igual à abertura do bloco, e só concorre quando a posição pedida
  cai dentro do range do bloco; pegar sempre o candidato mais recente (regra
  que já existia) já faz uma atribuição real dentro do bloco vencer o guard
  automaticamente, sem lógica de "isso sobrescreve aquilo" nova. `&&` soma
  guards dos dois lados; `||`, `else`, negação e "vazamento" de narrowing
  após um `return`/`throw` (guard clause) ficam de fora, gap aceito.
- Generics viraram um único `kind: "generic"` novo em `PhpType`
  (`{ base, typeArguments }`, ex: `Collection<Post>`) — só um switch
  exaustivo do projeto inteiro (`formatType`) precisou saber do novo `kind`.
  `key-of<T>`/`value-of<T>` nem chegam a existir como tipo: são resolvidos
  no parse, extraindo `keyType`/`itemType` de um array literal escrito ali
  mesmo (`value-of<array<int, string>>` → `string`); um alias/constante que
  "é" array em outro lugar não é seguido, cai em `mixed`. Substituição de
  `@template` só acontece quando o site de chamada já anotou o tipo
  concreto via docblock real (`@return Collection<Post>`) — não há
  inferência de "que tipo essa instância carrega" a partir de como foi
  construída, e `@template-extends`/`@template-implements` (propagar
  substituição through herança) ficaram de fora.
- **Bug pré-existente descoberto e corrigido no processo:** um nome de
  classe bare dentro de QUALQUER `@param`/`@return`/`@var` nunca era
  resolvido contra o namespace/imports do arquivo — `@return Comment` (sem
  `use`, mesmo namespace) virava `{kind:"class", name:"Comment"}` cru, que
  nunca batia com o FQN real (`App\Models\Comment`) em lugar nenhum. Passou
  despercebido até generics precisarem resolver o argumento de tipo dentro
  de `Collection<Post>` pra continuar a cadeia. Corrigido resolvendo todo
  nome de classe encontrado num tipo parseado de docblock (recursivo —
  dentro de `array<K,V>`, `union`, `generic`, etc.) contra o namespace/
  imports do arquivo — com um cuidado extra: um nome que bate com um
  `@template` da própria classe (ex: `T`) fica de propósito sem resolver,
  senão a substituição de template (`substituteTemplate`) nunca acharia o
  nome pra trocar pelo argumento concreto.

### Fase 15 — Laravel: dados de Model mais ricos

- [x] Colunas de Model via migration (`Schema::create`/`Schema::table`) —
      autocomplete de coluna mesmo sem `$fillable` típico ou docblock manual
- [x] `@mixin` em Facades — seguir o docblock da classe real pra achar
      métodos do Facade
- [x] `route('nome', [...])` sugerindo os parâmetros nomeados da rota (hoje
      só resolvemos o nome da rota pro arquivo)
- [x] Arquivo de hints manual estilo `ide.json` — usuário declara tipos/
      métodos mágicos sem precisar de docblock no código

**Marco:** autocomplete de coluna funciona no caso comum de projeto Laravel
real (migration como fonte da verdade), não só quando o dev documentou tudo
manualmente.

**Achados que mudaram o desenho:**

- **`@mixin` não é uma convenção do Laravel — é uma tag PHPDoc genérica**
  (PHPStorm/phpDocumentor), então pela própria regra de ouro do CLAUDE.md
  ("isso é válido pra PHP puro? Se sim, vai pro core") foi implementado em
  `docblock.ts`/`hierarchy.ts` (core), não no `laravel-plugin` — mesmo
  caminho que `@see`/`@template` já tinham seguido. `getAllMembers` passou a
  percorrer `@mixin` como mais um ancestral (mesma prioridade "nearest
  wins" de `extends`/traits), sem lógica de conflito nova. Isso também
  reaproveita de graça o mecanismo de `@method` (ide-helper) que já
  existia: quando a classe real de um Facade e o alvo do seu `@mixin`
  estão ambas indexadas, funciona sem o `laravel-plugin` saber o que é
  Facade — o gap aceito é que isso normalmente exige indexar `vendor/`
  (incomum), então na prática beneficia mais classes da própria aplicação
  que documentam `@mixin` manualmente.
- **Colunas de Model via migration foi a única sub-feature que exigiu
  captura nova no core**, e ficou 100% agnóstica de framework: `walk.ts`
  ganhou `ClosureCallEntry` — "uma chamada cujo último argumento é uma
  closure e primeiro argumento é uma string literal" (`Schema::create`/
  `Schema::table`), capturando, pra cada statement solto no corpo da
  closure, só a chamada mais interna de uma cadeia de método sobre o
  parâmetro da própria closure (`string` em `$table->string('title')->nullable()`).
  O core nunca aprende que isso é uma migration — só o `laravel-plugin`
  (`eloquent.ts`) sabe mapear `string`/`integer`/`boolean`/... pro
  `PhpType` escalar certo, expandir `timestamps()`/`softDeletes()`, e
  derivar o nome da tabela via convenção (pluralização + snake_case do
  nome curto da classe — sem plural irregular, sem ler `protected $table`,
  gaps aceitos). Migrations de todas as tabelas mencionadas são agregadas
  (`create` + `table` subsequentes), então uma coluna removida depois via
  `dropColumn` ainda aparece — não há reconstrução cronológica do schema.
- **`route('nome', [...])` reaproveitou quase tudo que já existia** — só
  precisou de um campo novo (`chainedFirstArgumentValue`) no
  `ReferenceEntry` existente, capturando o primeiro argumento de uma
  chamada anterior na cadeia (`Route::get('/posts/{id}', ...)` antes do
  `->name(...)`). Ao planejar, cheguei a cogitar estender o retorno de
  `findCallArgumentReferences` com esse campo, mas `SymbolLocation` é um
  tipo genérico reusado em vários hooks — poluí-lo por uma feature
  específica seria errado, então virou um método novo e separado
  (`findChainedCallArgument`). Extrair os `{param}` da URI é regex simples
  no `laravel-plugin`, o core não sabe que aquilo é uma rota.
- **Arquivo de hints manual (`ide.json`) foi o mais simples dos 4** —
  reaproveitou `resolveWorkspaceFile`+`getDocumentText` (já existentes) sem
  nenhuma mudança no core. Diferente dos outros contribuidores de
  `VirtualMember` do `eloquent.ts` (todos condicionados a
  `isEloquentModel`), esse vale pra qualquer classe — virou um contribuidor
  independente, somado ao lado de `provideEloquentVirtualMembers` no
  `provideVirtualMembers` combinado.
- `CACHE_FORMAT_VERSION` subiu de novo (`FileIndex` ganhou `closureCalls`).

### Fase 16 — Blade avançado

- [x] Diretivas customizadas — escanear `Blade::directive()`/`Blade::if()`
      do próprio projeto, não só a lista fixa de diretivas nativas da Fase 10
- [x] Completion de nome de seção (`@section`/`@yield`) através da cadeia de
      `@extends`
- [x] `asset()`/`storage_path()`/`mix()` resolvendo pro arquivo real (mesmo
      padrão de `env()`/`view()`/`config()` já existente)

**Marco:** Blade deixa de reconhecer só convenções nativas do framework e
passa a entender extensões que o próprio projeto declarou.

**Achados:** nenhum dos 3 itens exigiu reescrever nada existente, e só o
primeiro precisou de uma primitiva nova no core.

- **Diretivas customizadas foi o único item que tocou o core, e minimamente.**
  `Blade::directive('datetime', function ($expr) {...})` já era capturado
  desde sempre pelo `walk.ts` genérico (qualquer chamada tem seus argumentos
  string indexados) — faltava só uma forma de *listar* todos os valores já
  capturados pra um `functionName`, já que os métodos existentes
  (`findCallArgumentReferences`, `findClosureCalls`) exigem informar o valor
  de antemão. Novo `PluginContext.findCallArgumentValues(functionName)`,
  simétrico aos já existentes — funciona pra qualquer `X::metodo('literal', ...)`,
  não só Blade (gap aceito: um método não-Blade chamado literalmente
  `directive` também apareceria; `Blade::if` não tem esse risco, já que `if`
  não é um identificador chamável fora desse formato específico em PHP).
- **Completion de seção via `@extends` não tocou o core.** Reaproveitou a
  mesma receita de `resolveConfig` (`resolveWorkspaceFile` →
  `getDocumentText`), só precisou de parsing novo no `bladeParser.ts`
  (`@section`/`@yield` nunca tinham sido reconhecidos ali) e andar a cadeia
  com um `visited: Set<uri>` — mesmo padrão de guarda de ciclo que
  `hierarchy.ts`'s `getAllMembers` já usa, sem limite de profundidade
  artificial (o Set já garante terminação sozinho).
- **`asset()`/`storage_path()`/`mix()` também não tocaram o core** — a
  captura de string mágica já era 100% genérica desde a Fase 5 (sem lista
  fixa de nomes de função no indexador nem no despacho pro plugin). Só 3
  resolvers novos em `magicHelpers.ts`, reaproveitando
  `resolveWorkspaceFile`. `mix()` foi aproximado como idêntico a `asset()`
  (ignora `mix-manifest.json` e o hash de versionamento) — gap aceito e
  documentado, mesmo espírito de `resolveConfig` só resolver 1 nível de
  aninhamento.

### Fase 17 — Paridade com Intelephense (gaps identificados)

Comparação contra a lista oficial de features do Intelephense
(https://intelephense.com/docs#features, free + premium) mostrou 7 features
sem equivalente hoje neste projeto. O que sobra além disso é território
Laravel-specific, onde este projeto já vai além do Intelephense (que é PHP
genérico, sem nenhum conhecimento de framework).

- [x] **17.1** Document Highlight — destacar todas as referências ao símbolo
      sob o cursor dentro do arquivo atual (`textDocument/documentHighlight`)
- [x] **17.2** Formatting — formatar o documento inteiro (`textDocument/formatting`;
      `rangeFormatting` ficou de fora, ver achados abaixo)
- [x] **17.3** Code Folding — regiões dobráveis (classes, funções, blocos,
      docblocks) via `textDocument/foldingRange`
- [x] **17.4** Go to Type Definition — navegar pro *tipo* de uma variável,
      não pra declaração do próprio símbolo (`textDocument/typeDefinition`)
- [x] **17.5** Go to Declaration — navegar pra declaração inicial de um
      símbolo (`textDocument/declaration`)
- [x] **17.6** Type Hierarchy — expor como feature LSP própria
      (`textDocument/prepareTypeHierarchy` + supertypes/subtypes),
      reaproveitando o `getAllMembers`/ancestor-walk que `hierarchy.ts` já
      calcula internamente pra outros providers
- [ ] **17.7** ~~Inline Values / Embedded Languages~~ — **descartado**,
      avaliado e fora de escopo (ver achados abaixo); não vai ser
      implementado

**Marco:** fecha a lista de features "PHP puro" que o Intelephense oferece
(free + premium) — 6 de 7 têm equivalente aqui agora; a 7ª foi avaliada e
descartada deliberadamente, não é uma pendência.

**Achados (17.1):** `rename.ts` já resolvia exatamente a pergunta que um
highlight precisa — "o que é isso sob o cursor, e quais outras ocorrências
são a mesma coisa" (`resolveRenameHit`, cobrindo classlike/function/method
com resolução completa de tipo do receptor + herança, e variable por nome +
escopo da função envolvente). Em vez de duplicar esse dispatch, `rename.ts`
passou a exportar `resolveRenameHit`/`RenameTarget`/`RenameHit` (só
visibilidade, nenhuma mudança de lógica), e o novo `documentHighlight.ts`
reaproveita isso, só restringindo a busca de ocorrências ao `FileIndex` do
próprio arquivo em vez de `index.allFileIndexes()`. `DocumentHighlightKind.Write`
é calculado comparando o range da ocorrência contra
`AssignmentEntry.variableRange` — dado que já existia, sem inferência nova.

**Achados (17.2):** decisão explícita (perguntada ao usuário, não assumida)
entre reimplementar um formatter PHP do zero, escrever um formatter mínimo
embutido, ou delegar pro Pint/PHP-CS-Fixer já instalado no projeto — optou-se
por **delegar**, mesmo espírito de reusar `php-parser`/stubs em vez de
reinventar. Primeira feature do projeto a executar um processo externo
(nenhum precedente de `child_process` existia antes). Nenhum dos dois
binários suporta stdin/stdout — só formatam em disco — então o desenho
escreve o buffer atual (via `getDocumentText`, que já prioriza um buffer
aberto sobre o disco) num arquivo temporário **irmão** do arquivo real
(mesmo diretório, pra `pint.json`/`.php-cs-fixer.php` serem descobertos do
mesmo jeito que aconteceria rodando no arquivo de verdade), roda o binário,
lê o resultado, apaga o temporário, e devolve um único `TextEdit`
substituindo o documento inteiro — mais simples e robusto que computar um
diff real, sem nova dependência de diffing. PHP-CS-Fixer precisa do
subcomando `fix` (Pint não) — o detector guarda essa diferença por
ferramenta. `textDocument/rangeFormatting` ficou de fora e não é anunciado
como capability: uma ferramenta externa reformata o arquivo inteiro, não uma
seleção, e fingir suporte recortando o resultado exigiria um diff de verdade
pra ficar correto nas bordas — gap aceito, mesmo espírito conservador de
`rename.ts` recusar o que não consegue resolver com segurança. Detecção
limitada a Pint + PHP-CS-Fixer (não `phpcbf`, outra família de ferramenta,
bem menos comum em projetos Laravel). Testado com um `vendor/bin/pint` FAKE
na fixture (um script Node determinístico, não o Pint de verdade) — prova o
pipeline completo (detecção → spawn → arquivo temporário → leitura → diff)
sem exigir PHP/Composer instalados pra rodar a suíte de testes.

**Achados (17.3):** o design ficou bem mais simples do que o esperado
graças a como o `php-parser` já estrutura a AST — verificado via `node -e`
(mesma técnica de fases anteriores): TODO corpo delimitado por chaves (de
método, closure, `if`/`elseif`/`else`, `for`, `foreach`, `while`, `do`,
`switch`, `case`, `try`/`catch`/`finally`) já é um nó genérico `kind: "block"`
com seu próprio `.loc` — dobrar em todo nó `block` cobre "funções" E
"blocos" ao mesmo tempo, sem enumerar cada estrutura de controle uma por
uma. Só faltou `class`/`interface`/`trait`/`enum` (corpo de classe não vem
embrulhado num `block` separado) e `array` (literal multi-linha, de graça).
Pra docblocks, `program.comments` do `php-parser` expõe uma lista PLANA de
todo comentário do arquivo — não depende de estar anexado a uma declaração
via `leadingComments` — então um bloco `/* */` solto (não documentando
nada) dobra igual a um docblock de verdade. Nenhuma deduplicação foi
necessária (confirmado empiricamente que os kinds escolhidos nunca
produzem o mesmo span ao mesmo tempo). **Gaps aceitos, documentados:** o
corpo de um `case` dentro de `switch` é um `block` cujo span começa uma
linha DEPOIS da linha `case X:` (o `block` só cobre as declarações
executáveis) — dobrar por esse `block` é levemente subótimo, mas evita
rastrear o nó-pai só pra esse caso raro; PHP não tem bloco de import
agrupável como JS/TS, então nenhuma região `"imports"` é tentada; um
cabeçalho de `for`/`foreach`/`while` que ocupe várias linhas antes do `{`
não entra no fold (raríssimo em código real).

**Achados (17.4):** a máquina de inferência de tipos já existia quase
inteira — `inferVariableTypeAtPosition` (`types/propagation.ts`) já é
exatamente o que `rename.ts`/`documentHighlight.ts` usam pra resolver o
receptor de `$x->metodo()`; só faltava um provider novo consultando isso a
partir de uma posição. Escopo deliberadamente restrito a variáveis
(incluindo `$this`), batendo com a própria descrição da feature — **não**
cobre `$post->propriedade` (acesso solto, sem `()`): confirmado que
`walk.ts` nunca captura uma referência posicional pra esse caso hoje (só
`$post->metodo()`, via `visitMethodCall`, gera uma `ReferenceEntry`) —
suportar isso pediria uma captura nova no indexador (novo
`ReferenceEntry.kind`, bump de `CACHE_FORMAT_VERSION`), escopo maior que
"reaproveitar o que já existe". Em compensação, uma extensão deliberada de
custo baixo: `receiverClassFqn` (usado por outros providers) só
desembrulha `PhpType.kind === "class"` — o novo `classFqnOfType` também
segue `generic` (`Collection<Post>`), `nullable` (`Post|null`, comuníssimo
em retornos de `find()`) e `array` (`Comment[]`, o formato de toda relação
plural do Eloquent desde a Fase 11), como função própria testada
isoladamente, sem alterar o comportamento de `receiverClassFqn` pros
providers que já dependem dele.

**Achados (17.5):** PHP não tem o split declaração/definição que justifica
essa distinção em C/C++ (protótipo em header vs implementação) — uma
classe/função/constante só tem UM lugar onde é declarada, exatamente o que
`textDocument/definition` já resolve (ferramentas PHP reais como o
PhpStorm tratam as duas ações como uma só, pra maioria dos casos). Por
isso `declaration.ts` delega direto pra `createDefinitionHandler`
(`definition.ts`) nesses casos — zero lógica nova. A única distinção real
que faltava cobrir: variáveis locais. `definition.ts` não fazia nada útil
com uma referência de variável solta, mas "declaração inicial" tem sentido
concreto aqui — a primeira atribuição dentro do escopo (reaproveitando o
mesmo padrão de escopo por `findEnclosingFunctionSymbol` que o alvo
`variable` de `rename.ts` já usa, só que pegando a posição mais cedo em
vez de coletar todas). Gap aceito: um parâmetro nunca reatribuído não tem
nenhuma atribuição indexada pra saltar — `TypedParameter` (Fase 3.7) não
guarda o range do próprio token na assinatura, e adicionar isso pediria
uma captura nova no indexador (mesma classe de decisão já tomada na Fase
17.4 pra acesso a propriedade).

**Achados (17.6):** reaproveitou bastante coisa, mas nada serviu pronto.
`implementation.ts` (Fase 12) já varria o workspace inteiro procurando
"toda classlike descendente de X" — só que via `isSameOrDescendantOf`, que
anda a árvore inteira (qualquer profundidade); `supertypes`/`subtypes` da
LSP querem só o nível DIRETO, então o padrão de varredura foi reaproveitado
mas com um predicado novo. `hierarchy.ts`'s `visit()` (usada por
`getAllMembers`/`isSameOrDescendantOf`) já mostrava o jeito certo de
resolver uma FQN de ancestral pro seu símbolo declarante —
`crossFileIndex.findDeclarationUri` (faz PSR-4 sob demanda se o scan eager
não pegou) + achar o símbolo pelo nome curto — mais robusto que só
`findSymbolByFqn`, que só acha o que já foi indexado. Traits ficam de fora
de supertypes/subtypes, mesma razão que `isSameOrDescendantOf` já
documenta (composição, não herança "é-um"). `TypeHierarchyItem.data`
(campo livre do protocolo) carrega a FQN resolvida no `prepare`, evitando
re-resolver posição→FQN em toda chamada de `supertypes`/`subtypes` —
exatamente pra isso que esse campo existe. Achado de wiring: não é
`connection.onXxx` como toda outra feature — é
`connection.languages.typeHierarchy.onPrepare/onSupertypes/onSubtypes`,
mesmo namespace aninhado que `connection.languages.inlayHint.on(...)` já
usava.

**Achados (17.7 — descartado):** os dois itens dependem de mecanismos
completamente fora do domínio de um language server estático, não é falta
de esforço, é incompatibilidade de escopo/arquitetura:
- **Inline Values** existe pra mostrar valor de variável inline **durante
  uma sessão de debug ativa** — quem chama `textDocument/inlineValue` é o
  próprio VSCode rodando um *Debug Adapter Protocol* (DAP), um protocolo
  totalmente diferente do LSP. Este projeto não tem (nem pretende ter) um
  debug adapter — quem faz isso pra PHP é o Xdebug, via extensões como
  `vscode-php-debug`. Implementar o provider LSP sem um debugger de
  verdade por trás seria código morto: nada chamaria essa API, e não
  haveria como testar de ponta a ponta.
- **Embedded Languages** significa, na prática, reaproveitar os language
  services de HTML/CSS/JS que o próprio VSCode já embute (mesmo mecanismo
  do modo HTML nativo dele) pra dar inteligência básica ao HTML/CSS/JS
  misturado dentro de arquivos PHP/Blade. Fazer isso direito exigiria (1)
  dependências novas e pesadas (`vscode-html-languageservice` e
  equivalentes) — contraria a regra do CLAUDE.md de não introduzir
  dependência pesada sem justificar, já que `php-parser`/o scanner próprio
  de Blade resolvem o caso que este projeto realmente precisa; e (2) uma
  arquitetura de "virtual documents" mapeando trechos HTML/CSS/JS pra um
  sub-serviço separado — mudança estrutural grande, não mais um provider.
  O projeto é especificamente sobre PHP/Laravel, não sobre virar um
  language server web genérico.

Com isso, a Fase 17 está encerrada: 6 dos 7 gaps de paridade com o
Intelephense têm equivalente aqui agora, e o 7º foi avaliado e descartado
deliberadamente — não é uma pendência em aberto.

---

## 6. Divisão de trabalho sugerida

- **Frente A — Core:** parser, indexador, type engine (caminho mais longo, priorizar)
- **Frente B — LSP Providers:** definition, hover, completion (pode trabalhar com mocks enquanto A avança)
- **Frente C — Plugin Laravel:** pode começar cedo mapeando convenções do framework (rotas, facades, helpers), documentando o que precisa ser resolvido
- **Rotativo — Infra:** CI, testes, fixtures de projetos reais

---

## 7. Critério de validação

CI (`.github/workflows/ci.yml`) roda em todo PR/push pra `main`, em dois jobs:

- **`build-test-lint`** — `pnpm run build && pnpm run test && pnpm run lint`
  no monorepo inteiro.
- **`validate-real-project`** — empacota o bundle real (`pnpm run
  package:client`) e roda `pnpm run validate:real-project`
  (`scripts/validate-real-project.mjs`): sobe o server via LSP cru sobre
  stdio (mesmo bundle que a extensão carrega) contra
  `fixtures/real-world/bookstack` — um projeto Laravel real (BookStack,
  MIT, vendorizado como git submodule e pinado num commit/tag fixo, não
  a branch default, pra não quebrar CI por causa de refactors upstream) —
  e verifica um punhado fixo de `textDocument/definition`,
  `textDocument/hover`, `workspace/symbol` e `textDocument/completion`,
  falhando o job se alguma checagem não se comportar como esperado ou se o
  indexador não terminar/lançar exceção. Também loga (informativo, sem gate)
  contagem de símbolos indexados e diagnósticos publicados, pra detectar
  explosões de falso-positivo entre execuções.

Isso automatiza a régua mínima de "a extensão funciona contra código Laravel
de verdade, não só contra a fixture sintética" — mas não substitui
completamente o processo manual: ainda vale, de tempos em tempos, rodar a
extensão manualmente contra projetos maiores/mais variados e medir quantos
`ctrl+click`/autocompletes funcionam corretamente, sobretudo pra casos que o
script fixo não cobre. Pra rodar a validação localmente:

```bash
git submodule update --init --recursive fixtures/real-world/bookstack
pnpm run package:client
pnpm run validate:real-project
```

---

## 8. Referências

- [`microsoft/vscode-extension-samples`](https://github.com/microsoft/vscode-extension-samples) — exemplo oficial de LSP
- [`phpactor/phpactor`](https://github.com/phpactor/phpactor) — referência open source de indexação PHP
- [`bmewburn/vscode-intelephense`](https://github.com/bmewburn/vscode-intelephense) — client aberto, útil para estrutura de integração
- [Language Server Protocol Spec](https://microsoft.github.io/language-server-protocol/)
- [`glayzzle/php-parser`](https://github.com/glayzzle/php-parser)
- [`JetBrains/phpstorm-stubs`](https://github.com/JetBrains/phpstorm-stubs)
- [Intelephense](https://intelephense.com/) — comparativo de features (Fases 12-14)
- [DevSense PHP Tools docs](https://docs.devsense.com/vscode/) — comparativo de features Laravel/Blade (Fases 15-16)
