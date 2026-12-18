# moinens-mcp

Serwer MCP dla Foundry VTT v14. Dzięki niemu AI (np. Claude Code) czyta świat, także gdy nikt w nim
nie siedzi, oraz tworzy i poprawia aktorów i dzienniki.

Składa się z dwóch części:

- `server/`: serwer na Twoim komputerze. Loguje się do świata jak przeglądarka gracza.
- moduł Foundry „Moinens MCP Bridge” (katalog główny): wykonuje zmiany aktorów i usuwanie w karcie MG,
  żeby działały reguły systemu.

Protokół, którym serwer rozmawia z Foundry, jest wewnętrzny. Nowa wersja Foundry może go zepsuć.

## 1. Instalacja

Potrzebny Node 20 lub nowszy. Folder modułu to `Data/modules/moinens-mcp`.

```powershell
cd "$env:LOCALAPPDATA\FoundryVTT\Data\modules\moinens-mcp\server"
npm install --omit=dev
```

## 2. Konto „MCP”

W świecie, jako Mistrz Gry: User Management, dodaj użytkownika `MCP`, rola **Asystent MG**, z mocnym,
osobnym hasłem. Nie używaj konta pełnego MG. Nie loguj się na to konto w przeglądarce.

## 3. Plik konfiguracji

```powershell
New-Item -ItemType Directory -Force "$env:USERPROFILE\.moinens-mcp"
Copy-Item "$env:LOCALAPPDATA\FoundryVTT\Data\modules\moinens-mcp\server\config.example.json" "$env:USERPROFILE\.moinens-mcp\config.json"
notepad "$env:USERPROFILE\.moinens-mcp\config.json"
```

Jeśli plik `config.json` już istnieje, nie kopiuj na niego przykładu. Nigdy nie trzymaj go w `Data/`:
ten folder jest dostępny bez logowania.

Dla każdego połączenia w `connections`:

| pole | znaczenie |
|---|---|
| `url`, `user`, `password` | adres serwera Foundry, nazwa lub id konta, hasło |
| `readOnly` | `true`: to połączenie niczego nie zmienia |
| `confirmSeconds` | ile sekund MG ma na potwierdzenie usunięcia (3 do 45) |
| `allowInsecureHttp` | zwykłe http poza tym komputerem (hasło idzie jawnie) |
| `allowUnsupportedVersion` | Foundry inne niż v14 |

`default` wskazuje używane połączenie. Zmienne `MOINENS_MCP_CONFIG` i `MOINENS_MCP_CONNECTION`
pozwalają wybrać inny plik lub inne połączenie.

## 4. Włączenie zmian

Bez tych kroków serwer tylko czyta:

1. włącz moduł „Moinens MCP Bridge” w świecie;
2. w jego ustawieniach włącz „Pozwól Claude zmieniać świat”;
3. w polu „Konta, które mogą używać mostka” zostaw nazwę konta serwera (`MCP`);
4. połączenie w konfiguracji nie może mieć `"readOnly": true`.

## 5. Rejestracja w Claude Code (PowerShell)

```powershell
claude mcp add --scope user moinens-mcp -- node "$env:LOCALAPPDATA\FoundryVTT\Data\modules\moinens-mcp\server\src\index.mjs"
```

## Co potrafi

Czytanie: `status`, `actor_search`, `actor_get`, `journal_search`, `journal_get`, `search`, `get`,
`list_packs`, `list_folder`, `describe`, `schema` (wymaga karty MG), `history`.

Zmiany: `journal_create`, `journal_update`, `journal_move`, `journal_ownership`, `journal_delete`,
`actor_create`, `actor_update`, `actor_items`, `actor_import`, `actor_move`, `actor_ownership`,
`actor_delete`, `undo`. Wszystkie przyjmują `dryRun: true` (podgląd bez zapisu).

| | bez karty MG | z otwartą kartą MG |
|---|---|---|
| dzienniki: tworzenie, edycja, przenoszenie | tak | tak |
| aktorzy: tworzenie, edycja, przenoszenie | nie | tak |
| usuwanie (też stron i przedmiotów) | nie | po kliknięciu „Usuń” przez MG |

## Cofanie

Przed każdą zmianą dokumenty trafiają do `~/.moinens-mcp/history/` (200 ostatnich zmian na świat).
`undo` przywraca tylko to, co dana zmiana ruszyła. Jeśli ktoś potem zmienił to samo, odmawia;
`force` to nadpisuje. Tego, co system lub inne moduły same utworzą w reakcji na zmianę, `undo` nie cofa.

## Bezpieczeństwo

- **Zrób kopię świata przed pierwszym użyciem na prawdziwej grze.**
- Każde konto Foundry dostaje od serwera cały świat, więc AI widzi także to, co ukryte przed graczami.
- Teksty w świecie częściowo piszą gracze i trafiają one do AI. Sprawdzaj, o co prosi okno usuwania,
  i nie zatwierdzaj w ciemno wywołań zmieniających świat.
- Klucze, tokeny i hasła są filtrowane z odpowiedzi, ale filtr rozpoznaje je po wzorcach.
  Nie trzymaj sekretów w dziennikach.
- Folder historii zawiera niefiltrowaną treść dokumentów. Nie udostępniaj go.

## Ograniczenia

- Zmieniać można tylko aktorów i dzienniki (oraz ich foldery).
- Widać wartości zapisane, bez tych, które system wylicza w przeglądarce.
- Kompendia przeszukiwane są po nazwach i nigdy nie są zapisywane.
- Strony w Markdown można tylko zastąpić w całości.
- Strony z czymś, co wygląda na sekret, nie przyjmują zamiany fragmentu, tylko dopisywanie.

## Testy

`npm test` w `server/` (wymaga `npm install` z zależnościami deweloperskimi). `server/test/live.mjs`
działa tylko na lokalnym, jednorazowym świecie; opis na początku pliku.
