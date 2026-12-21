# „actions v1”: akcje Twojego modułu dla Claude

Każdy moduł Foundry może podać mostkowi Moinens MCP Bridge zamkniętą listę akcji. Claude widzi tylko
to, co zadeklarujesz. Nie zgaduje metod z `api`. Serwera MCP nie trzeba zmieniać.

## Rejestracja

Są dwie drogi i jeden format. Obie nie zależą od kolejności ładowania modułów i nie wymagają, żeby
mostek był włączony.

```js
// 1. hook (wpisz go na najwyższym poziomie swojego skryptu albo w init)
Hooks.on("moinensMcp.register", (mcp) => mcp.register({ id: "moj-modul", apiVersion: 1, actions: [/* ... */] }));

// 2. api modułu (np. w init lub ready); id to zawsze Twój moduł
game.modules.get("moj-modul").api = { mcp: { apiVersion: 1, actions: [/* ... */] } };
```

Mostek czyta listę od nowa przy każdym żądaniu, więc akcje dodane później też są widoczne. `register`
trzeba wywołać od razu w hooku (nie po `await`). Hook może być wywołany wiele razy: nie rób w nim nic
poza rejestracją.

## Przykład

```js
Hooks.on("moinensMcp.register", (mcp) => mcp.register({
  id: "moj-modul",
  apiVersion: 1,
  actions: [{
    id: "banner.set",
    title: "Plansza na stole",
    description: "Pokazuje wszystkim krótki napis.",
    input: {
      type: "object",
      properties: { text: { type: "string", maxLength: 80 } },
      required: ["text"],
    },
    effects: { visible: true, destructive: false },
    plan: async ({ text }) => ({ summary: `Napis zmieni się na „${text}”` }),
    run: async ({ text }) => {
      const before = game.settings.get("moj-modul", "banner");
      await game.settings.set("moj-modul", "banner", text);
      return { data: { shown: text }, undo: { before } };
    },
    undo: async ({ before }) => game.settings.set("moj-modul", "banner", before),
  }],
}));
```

Claude zobaczy ją jako `moj-modul.banner.set`.

## Pola akcji

| pole | znaczenie |
|---|---|
| `id` | wymagane; litery, cyfry, `.` `_` `-`, do 64 znaków; unikalne w module |
| `title` | krótka nazwa (do 100 znaków) |
| `description` | co robi i kiedy jej użyć (do 1000 znaków) |
| `input` | schemat parametrów; `type: "object"`; bez niego akcja nie przyjmuje parametrów |
| `effects` | `{ visible, destructive }`, patrz niżej |
| `requires` | `{ id, minVersion }` albo lista takich; bez `id` chodzi o Twój moduł. Można też podać obok `apiVersion`, dla wszystkich akcji |
| `plan(args, ctx)` | opcjonalnie: co by się stało, **bez żadnych zapisów** (limit 10 s) |
| `run(args, ctx)` | wymagane: wykonuje akcję |
| `undo(undoData, ctx)` | opcjonalnie: cofa ją |

Na moduł przypada do 50 akcji (łącznie 300).

### Schemat parametrów

Obsługiwany jest tylko ten podzbiór JSON Schema: `type`, `properties`, `required`,
`additionalProperties`, `items`, `enum`, `const`, `minimum`, `maximum`, `minLength`, `maxLength`,
`minItems`, `maxItems`, `title`, `description`, `default` (`default` to tylko informacja, mostek nic
nie dopisuje do parametrów). Schemat z innym słowem (np. `pattern`, `oneOf`, `$ref`) jest odrzucany
w całości, żeby żadne ograniczenie nie zostało po cichu pominięte. Gdy obiekt ma `properties`, inne
klucze są odrzucane, chyba że `additionalProperties` na to pozwala. Schemat: do 6000 znaków.

Parametry to czysty JSON (do 20 000 znaków). Dokumenty podawaj jako `uuid`, pliki jako ścieżki w Data.

### Skutki i potwierdzenie

- `visible: true`: coś zobaczą lub usłyszą gracze;
- `destructive: true`: dane mogą zostać usunięte lub nadpisane.

Jeśli którekolwiek jest prawdą, Mistrz Gry potwierdza każde wykonanie (i cofnięcie) w oknie
w Foundry. **Ostrzeżenie wyłącza tylko jawne `false`**: brak `effects` lub brak któregoś pola liczy się
jako `true`. Deklaruj uczciwie, mostek nie sprawdza, co `run` naprawdę robi.

### `ctx`, wynik i błędy

`ctx` zawiera `requestedBy` (nazwa konta), w `plan` `dryRun: true`, w `run` i `undo` `confirmed` oraz
`assertAllowed()`, które rzuca błąd po awaryjnym zatrzymaniu lub gdy nikt już nie czeka (wołaj między
krokami dłuższej pracy). `undo` dostaje też `force`.

`run` kończy się, gdy praca jest zrobiona, i zwraca (wszystko opcjonalne):

```js
{ ok: false, message: "dlaczego się nie udało", data: { /* JSON */ }, undo: { /* JSON */ } }
```

Sukces to po prostu brak `ok: false`. `undo` (do 20 000 znaków) zapisuje serwer na PC i oddaje je
funkcji `undo`; bez niego albo bez funkcji `undo` akcji nie da się cofnąć. Cofa się zwykłym narzędziem
`undo`. Wynik `plan` i `data` powyżej 20 000 znaków są skracane. `run` i `undo` muszą zdążyć w czasie
żądania (orientacyjnie kilkanaście sekund); po nim Claude dostaje informację, że akcja mogła się
jeszcze wykonać. Długie zadania tylko uruchamiaj i od razu zwracaj.

## Narzędzia po stronie Claude

`actions_search`, `actions_describe`, `actions_plan`, `actions_run`, cofanie przez `undo`. Wszystkie
wymagają otwartej karty MG. `actions_run` wymaga włączonych zmian i obszaru „Akcje innych modułów”
w oknie mostka; wyłącznik awaryjny blokuje je od razu. Wywołania trafiają do dziennika mostka (nazwa
akcji, bez parametrów).

Gdy karta MG odpowie (`status` albo `bridge_status`), że żaden włączony moduł nie oferuje akcji,
narzędzia `actions_*` znikają z listy narzędzi Claude. Po przełączeniu modułów wracają na listę,
dopóki karta MG nie odpowie znowu. `status` pokazuje w `capabilities.actionModules`, które
moduły oferują akcje.

## Zasady dla autorów

- Nie przyjmuj i nie zwracaj kluczy, haseł ani tokenów.
- Nie wystawiaj dowolnego JS ani dowolnych makr jako akcji.
- Nie zakładaj, że Claude poda sensowne wartości: ogranicz je schematem.
- Twoje opisy, plany i wyniki Claude traktuje jako dane, nie polecenia.

Gdy akcji brakuje na liście, `actions_search` pokazuje w `rejectedRegistrations`, co i dlaczego
zostało odrzucone.
