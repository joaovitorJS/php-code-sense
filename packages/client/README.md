# PHP Code Sense

Suporte avançado a PHP e Laravel para VSCode — navegação de código no nível de
Intelephense/DevSense, mais um entendimento profundo de projetos Laravel
(Eloquent, rotas, views, config, Blade) que essas extensões não têm, por
serem PHP genéricas.

> Este arquivo serve hoje como roteiro de teste manual num projeto Laravel
> real. A seção final ("Limitações conhecidas") é intencionalmente honesta
> para quem está testando — antes de publicar como página da loja, considere
> resumi-la ou remover.

## Antes de testar

1. `F5` no repositório do projeto (ou instale o `.vsix` empacotado).
2. Abra um projeto Laravel real como workspace — qualquer versão recente
   funciona; quanto mais Eloquent/rotas/Blade "de verdade" o projeto tiver,
   melhor pra exercitar as features abaixo.
3. Formatação (`Format Document`) é a única feature **desligada por padrão**
   — ative em `phpCodeSense.formatting.enabled` e reinicie o language server
   (`PHP Code Sense: Restart Language Server`, na Command Palette) se quiser
   testá-la.

---

## Navegação de código

- **Go to Definition** (`F12` / `Ctrl+Click`) — classes, interfaces, traits,
  enums, funções, métodos, propriedades, constantes, variáveis, tudo
  cross-file.
- **Go to Declaration** (`Ctrl+F12` em alguns temas de teclado, ou pela
  Command Palette) — pra variáveis, pula pra primeira atribuição no escopo.
- **Go to Type Definition** — num `$post->autor`, pula pro tipo de `$autor`
  (a classe), não pra declaração da propriedade em si.
- **Find References** (`Shift+F12`) — inclui usos via `implements`/`extends`
  de interface e `use Trait;`, não só instanciação/chamada direta.
- **Go to Implementation** — a partir de uma interface ou classe abstrata,
  lista quem implementa/estende.
- **Type Hierarchy** (painel dedicado do VSCode) — super/subtypes de uma
  classe.
- **Workspace Symbol Search** (`Ctrl+T`/`Cmd+T`) — busca classe/método/função
  por nome no projeto inteiro.
- **Document Symbols / Outline** (`Ctrl+Shift+O`, painel de Outline,
  breadcrumbs) — árvore de símbolos do arquivo atual.
- **Document Highlight** — clique num símbolo e toda ocorrência dele no
  arquivo atual é destacada automaticamente.

**Como testar:** abra qualquer Model, `F12`/`Shift+F12` no nome da classe.
Abra um Controller que usa `Route::`, `Auth::` ou injeta um Repository — igual.
`Ctrl+T` e digite o nome de qualquer classe do projeto.

---

## Autocomplete inteligente

- Classes após `new`, `extends`, `implements`, `use` (trait); imports;
  funções e constantes globais.
- `Classe::` — métodos estáticos, constantes, propriedades estáticas.
- `$variavel->` — métodos e propriedades, considerando herança, traits,
  interfaces e visibilidade (`private`/`protected` só aparecem onde fazem
  sentido).
- **Signature Help** — dica de parâmetros ao abrir os parênteses de uma
  chamada.
- **Inlay Hints** — tipo inferido de variável e nome de parâmetro, exibido
  inline no editor.

**Como testar:** em qualquer Controller, `$model = Model::find($id);` e
depois `$model->` — deve sugerir atributos/relações/métodos reais. Comece a
digitar uma chamada de método declarado e veja a dica de assinatura.

---

## Diagnostics e Refactoring

- **Erros de sintaxe** em tempo real, sublinhados conforme você digita.
- **Classe/função/método inexistente** — aviso amarelo. Deliberadamente
  conservador: nunca acusa falso positivo em métodos mágicos (`__call`,
  `__get`), em atributos vindos de `$fillable`, nem em chamadas cujo receptor
  não dá pra inferir (prefere não avisar a avisar errado).
- **Rename Symbol** (`F2`) — classes, interfaces, traits, enums, funções,
  métodos e variáveis, com todas as referências do projeto atualizadas.
  Renomear uma classe também renomeia o arquivo (`.php`) correspondente.
- **Code Actions** (lâmpada / `Ctrl+.`):
  - Criar método que não existe (a partir do diagnóstico correspondente).
  - Auto-import (`use Foo\Bar;`) ao referenciar uma classe não importada.
  - Generate PHPDoc.
  - Implementar métodos abstratos faltantes.

**Como testar:** digite `new NaoExiste();` em qualquer método — aviso. `F2`
no nome de uma classe usada em vários arquivos, renomeie, veja tudo
atualizado. Referencie uma classe sem `use` e use a code action de
auto-import. Numa classe que implementa uma interface sem implementar todos
os métodos, use "Implement abstract methods".

---

## Editor moderno

- **Code Lens** — contagem de referências acima de classes/métodos,
  indicador de override, indicador de uso de trait.
- **Document Links** — `require`/`include`/`@see` clicáveis.
- **Selection Range** (Smart Select, `Shift+Alt+→`/`←`) — expande/encolhe a
  seleção seguindo a árvore sintática.
- **Code Folding** — dobra classes, métodos, blocos de controle, docblocks e
  arrays multi-linha.
- **Formatting** (`Format Document`, precisa ativar o setting) — delega para
  o Pint ou PHP-CS-Fixer já instalados no projeto (`vendor/bin/`), sem
  reimplementar nenhuma regra própria.

---

## Laravel — Eloquent

- Reconhece Models pela herança (mesmo sem `Illuminate\Database\Eloquent\Model`
  indexado).
- Autocomplete de atributos a partir de `$fillable`.
- Autocomplete de colunas a partir de migrations (`Schema::create`/`table`),
  mesmo sem `$fillable` nem docblock manual.
- Relações (`hasMany`, `belongsTo`, `hasOne`, `belongsToMany`, `morphMany`, …)
  encadeiam tipo de verdade: `$post->comments->first()->title`,
  `$post->autor->nome`.
- Acesso por índice a coleções: `$post->comments[0]->title`.
- Query builder encadeia pro Model certo: `Post::where(...)->first()->title`,
  `->get()->first()->title`.
- `@mixin` em Facades — segue o docblock da classe real por trás do Facade.

**Como testar:** abra um Model com uma relação (`return $this->hasMany(Comment::class);`)
e, em outro arquivo, digite `$post->comments->first()->` — deve sugerir os
membros de `Comment`, não de `Post`.

---

## Laravel — "mágicas" do dia a dia

- `route('nome')` → Go to Definition pro registro da rota, e autocomplete
  dos parâmetros nomeados (`route('posts.show', [...])`).
- `view('nome')` → Go to Definition pro `.blade.php`.
- `config('chave.sub')` → Go to Definition até a chave aninhada dentro do
  arquivo de config.
- `env('CHAVE')` → Go to Definition e autocomplete pro `.env`.
- `asset()`/`storage_path()`/`mix()` → Go to Definition pro arquivo real em
  `public/`/`storage/`.
- `__('chave')` → Go to Definition pro arquivo de tradução.
- Facades (`Route::`, `DB::`, `Auth::`, …) resolvidas pra classe real por
  trás.
- `FormRequest::rules()` — autocomplete/hover das regras de validação
  nativas do Laravel.

**Como testar:** `Ctrl+Click` em qualquer `route(...)`, `view(...)`,
`config(...)`, `env(...)` do seu próprio código.

---

## Blade

- Go to Definition em `@extends`, `@include`, `@component`, e em
  `<x-componente>`/`<x-pasta.componente>` (componente de classe ou view
  anônima).
- Autocomplete de variáveis dentro de `{{ }}`/`{!! !!}`, lendo o
  `view('nome', [...])`/`compact(...)` que renderiza aquela view.
- Autocomplete de diretivas (`@` + lista), incluindo diretivas customizadas
  registradas via `Blade::directive()`/`Blade::if()` no próprio projeto.
- Autocomplete de nome de seção (`@section`/`@yield`) navegando a cadeia de
  `@extends`.

**Como testar:** abra qualquer `.blade.php`, `Ctrl+Click` em `@extends(...)`
ou `@include(...)`. Digite `{{ $` dentro do template e veja as variáveis
sugeridas baterem com o `view(...)` que renderiza aquele arquivo.

---

## Hints manuais (`ide.json`)

Arquivo opcional na raiz do projeto para declarar tipos/métodos mágicos sem
precisar de docblock no código-fonte — útil quando não é possível editar a
classe (ex: código de terceiros).

---

## Performance

- Indexação inicial do workspace em background, sem travar a digitação.
- Debounce de reparse por arquivo.
- Cache do índice em disco entre sessões (opt-in, `phpCodeSense.cache.enabled`).
- Telemetria opcional de tempo de indexação (`phpCodeSense.telemetry.enabled`).

---

## Limitações conhecidas

- Resolução de Facade (`Route::`, `DB::`) só chega a um destino navegável se
  a classe real do `Illuminate\...` estiver indexada — raro sem `vendor/`
  fazendo parte do workspace indexado.
- Diagnóstico de "método inexistente" não verifica o receptor de uma chamada
  encadeada (`$post->autor()->metodo()`) nem chamadas totalmente dinâmicas
  (`$obj->$metodo()`).
- `config()`/`env()` navegam até a chave certa só quando há um nível de
  aninhamento; mais que isso, cai pro arquivo inteiro.
- `mix()` é tratado como `asset()` — ignora versionamento via
  `mix-manifest.json`.
- Migrations são agregadas cronologicamente; uma coluna removida depois via
  `dropColumn` ainda aparece no autocomplete.
- Fechamentos (`fn() => ...`/closures) não têm fronteira de escopo própria
  no rename de variável — em código real isso raramente causa colisão, mas é
  uma simplificação deliberada, não um bug desconhecido.
- Livewire (componentes, `wire:*`, `<livewire:x>`) não tem suporte dedicado.
