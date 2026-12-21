# moinens-mcp

Serwer MCP dla Foundry VTT v14. Dzięki niemu AI (np. Claude Code) czyta świat, także gdy nikt w nim
nie siedzi, oraz tworzy i poprawia aktorów i dzienniki.

Składa się z dwóch części:

- `server/`: serwer na Twoim komputerze. Loguje się do świata jak przeglądarka gracza.
- moduł Foundry „Moinens MCP Bridge” (katalog główny): wykonuje zmiany aktorów i usuwanie w karcie MG,
  żeby działały reguły systemu.

Protokół, którym serwer rozmawia z Foundry, jest wewnętrzny. Nowa wersja Foundry może go zepsuć.

## Co nowego (0.12.3)

- Naprawa: trzy narzędzia (`journal_update`, `actor_items`, `doc_update`) miały w schemacie pusty opis, przez co prawdziwy klient SDK odrzucał całą listę narzędzi; nowy test sprawdza wszystkie schematy klientem.
- `pack_update` z linkiem do makra pokazuje jedno okno zatwierdzania.
- Naprawa: ukryte kompendium nie jest już opisywane jako widoczne dla graczy.
- `world_push`: raport wypisuje linki do makr także w dokumentach z aktywnym HTML; po pushu znikają puste, zdublowane foldery kompendiów na hoście.
- Testy roli konta mostu (Player, Trusted, Assistant, Gamemaster); sprawdzone na żywo.

## Co nowego (0.12.2)

- Linki do makr i aktywny HTML: jedna kontrola dla wszystkich zapisów (efekty, notatki i rysunki scen, regiony, tokeny, paczki, importy z kompendiów i przygód); `world_push` raportuje, co zawiera.
- Zapisany już link nie pyta ponownie, jedno okno zamiast dwóch dla większości narzędzi, ścieżki kompendium z osadzonymi elementami.
- Sprawdzone z systemem Invincible 2.2.0.

## Co nowego (0.12.1)

- Dzienniki: `field_help {topic: "journal"}`, id stron i slugi nagłówków w wynikach, ostrzeżenia o zepsutych linkach i kotwicach, media w odczycie tekstowym.
- Przyciski makr w dziennikach (`@UUID[macro:nazwa]{etykieta}`): tylko przy włączonym obszarze makr, zawsze z potwierdzeniem MG i osobną sekcją w oknie.
- Naprawa: zapisy dzienników bez karty MG omijały filtr aktywnego HTML; teraz obowiązuje zawsze.
- Cofanie nazywa własną późniejszą zmianę zamiast „somebody”.

## Co nowego (0.12.0)

- `status` zaczyna od mapy możliwości (obszary: odczyt, edycja, wyłączone), a lista narzędzi dopasowuje się do okna mostka.
- Odczyt i edycja opcji osobno dla każdego modułu (tabela w oknie mostka).
- Walidator: zapis dokumentu zmienionego od odczytu jest odmawiany z listą zmian (`force: true` to pomija).
- `field_help`: pełne listy pól na żądanie, krótsze opisy narzędzi.
- Dziennik cofania: domyślnie 2000 zmian i 1 GB na świat.

## Co nowego (0.11.0)

Około 60 nowych narzędzi, każde z własnym obszarem w panelu mostka:

- Active Effects i dane własne tokenów: `effect_*`, `token_actor_get`, `token_actor_update`, `token_items`.
- Zachowania i kształty regionów: `region_behaviors`, `region_behavior_*`, `region_shapes`.
- Karty w grze, prośba o rzut, przenoszenie graczy na scenę bez aktywacji, targetowanie: `cards_*`,
  `roll_request`, `scene_pull`, `scene_preload`, `target_tokens`.
- Czat: `chat_edit`, `chat_delete`, `chat_clear`, `chat_export`, HTML, linki i rzuty w treści.
- Walka: `combat_goto`, `combat_switch`, `combat_group`, `combat_add_actor`, `combat_edit_combatant`.
- Czas i kalendarz: `time_get`, `time_set`. Import przygód i makr z kompendiów: `adventure_import`, `macro_import`.
- Dzienniki: kategorie, opcje stron, edycja fragmentów i Markdown. Poziomy scen, mgła, zmiana aktora tokenu.
- Rzuty z karty postaci Invincible: `sheet_*`. Konsola i obserwacja modułów: `console_read`, `devwatch_*`.
- Nowe odmowy: patrz „Okno zatwierdzania i odmowy”. Instalacja modułów i kopie zapasowe celowo nie
  istnieją (`docs/setup-packages.md`).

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
`field_help` (bez karty MG, odpowiada sam serwer): pełne listy kluczy, wartości i zakresów narzędzi
zmieniających (token, prototype_token, tile, light, sound, wall, note, drawing, region, scene, effect,
behavior); opisy narzędzi podają tylko najczęstsze klucze i odsyłają tutaj, tak samo błąd o nieznanym
kluczu lub złej wartości.

Zmiany: `journal_create`, `journal_update`, `journal_move`, `journal_ownership`, `journal_delete`,
`actor_create`, `actor_update`, `actor_items`, `actor_import`, `actor_move`, `actor_ownership`,
`actor_delete`, `undo`. Wszystkie przyjmują `dryRun: true` (podgląd bez zapisu).

Dzienniki (`journal_create`, `journal_update`) obsługują też: kategorie stron (`categories`,
`addCategories`, `editCategories`, `removeCategories`, `categoryOrder`, `category` strony), podpis obrazu
(`caption`), nagłówek strony (`showTitle`, `headingLevel`), opcje wideo (`video`), strony typów
definiowanych przez system (`type` + `system`) oraz fragmenty tekstu: `insert` (przed lub po fragmencie),
`prepend`, `append`, `find`/`replace` (z `all: true` wszystkie wystąpienia). `journal_get` pokazuje
kategorie, format tekstu (`html` lub `markdown`) i opcje stron.

Bogate dzienniki: `field_help {topic: "journal"}` opisuje linki `@UUID[...]{etykieta}` do dokumentów,
stron i nagłówków (`#slug`, z regułą slugów Foundry, np. „Żółć: część 2” → `zolc:-czesc-2`), spis treści
(Foundry buduje go sam z nagłówków), dźwięk (`<audio controls src>` w stronie tekstowej), wideo, ramki
i to, co jest odrzucane. Link do strony tego samego dziennika, także tworzonej w tym samym wywołaniu:
`@UUID[page:Nazwa strony#slug]`. Wynik `journal_create`/`journal_update` podaje strony z uuid i slugami
nagłówków oraz ostrzeżenia (`warnings`) o zepsutych linkach i kotwicach; ostrzeżenia nie blokują zapisu.
`journal_get` bez `html` pokazuje media jako `[audio: ścieżka]`, `[video: …]`, `[image: …]`, `[iframe: …]`.
Przycisk makra w dzienniku: `@UUID[Macro.<id>]{▶ Etykieta}` albo po prostu `@UUID[macro:Nazwa makra]{▶ Etykieta}`
(serwer wpisze prawdziwe uuid). Kliknięcie **uruchamia makro z uprawnieniami klikającego** (gracz potrzebuje co
najmniej „ograniczonego” dostępu do makra, inaczej Foundry odmawia). Dlatego taki link (także `@Macro[...]`,
makro z kompendium i surowe `<a data-uuid="Macro...">`, w stronach i w tekstach innych dokumentów) przechodzi
tylko, gdy obszar „Makra” jest włączony i makro istnieje; zapis zawsze zatwierdza MG, a okno pokazuje osobną
sekcję „Linki, które URUCHAMIAJĄ makro po kliknięciu” (etykieta → makro, typ, kto może uruchomić). Kodu tam
nie ma: to istniejące makro (`macro_get`). Linki, które już były w dokumencie (to samo makro i ta sama
etykieta), i `undo` nie pytają ponownie; zmiana etykiety albo makra to nowy link.
Czat nadal nie wysyła żadnych linków do makr.

Ta sama reguła (i odmowa aktywnego HTML: skryptów, procedur zdarzeń) obejmuje **każde** narzędzie zapisujące
tekst: opisy efektów, notatki i rysunki na scenie, regiony i ich zachowania, wpisy kompendiów (`pack_update`),
walki, karty itd. Sprawdza ją jedno miejsce na serwerze (`Writer.run`/`Writer.act`) i jedno w mostku. Przy
edycji istniejącego obiektu (notatka, efekt, zachowanie, wpis kompendium...) serwer i mostek, każdy osobno,
czytają jego zapisaną treść; gdy nie da się jej odczytać albo narzędzie tworzy coś nowego (lista `NO_TARGETS`),
każdy link do makra liczy się jako nowy. Sekcja linków trafia do okna, o które i tak pyta narzędzie (jedno
okno); narzędzie, które nie pyta, dostaje przed zapisem osobne okno z samymi linkami. Treść kopiowana **z
kompendium do świata** (`adventure_import`, `pack_import`, `actor_import`, `actor_items` z `from`, także
przedmiot wewnątrz aktora z kompendium: `Compendium.p.q.Actor.<id>.Item.<id>`) też jest nowa: linki do makr
trafiają do sekcji okna (link do makra z tej samej przygody działa, bo przygoda zachowuje id), a aktywny HTML
blokuje import z nazwą dokumentu; uuid, którego nie da się odczytać, jest odrzucany.
Kopie dokumentów świata (`doc_duplicate`, `pack_add`) i `undo` przywracają treść, która już była. Lista
narzędzi i wyjątków z powodami: `server/src/macro-link-routes.mjs` (test kontraktowy pilnuje, żeby nowe
narzędzie nie ominęło reguły). `world_push` wysyła świat taki, jaki jest: niczego w nim nie blokuje, ale
podgląd wypisuje znalezione linki do makr i aktywny HTML.
Cofnięcie utworzenia to usunięcie: wymaga karty MG i kliknięcia MG. Jeśli dokument zmieniła potem inna
zmiana z tego serwera, `undo` odmawia i podaje jej `undoId` (najpierw cofnij ją albo użyj `force: true`).

| | bez karty MG | z otwartą kartą MG |
|---|---|---|
| dzienniki: tworzenie, edycja, przenoszenie | tak | tak |
| aktorzy: tworzenie, edycja, przenoszenie | nie | tak |
| usuwanie (też stron i przedmiotów) | nie | po kliknięciu „Usuń” przez MG |

Aktorów i dzienniki, które gracze widzą (lub zaczęliby widzieć po zmianie uprawnień), MG zatwierdza
w Foundry, więc wymagają otwartej karty MG. Tak samo każdy nowy obcy adres obrazu, dźwięku lub ramki
(`http://`, `https://`, `//`): przeglądarka łączy się z nim przy samym wyświetleniu.

## Wygody dla agenta

- Jedno wywołanie i jedno okno MG (okno wymienia każdy krok): `doc_create` sceny z `background`, `grid`,
  `width`/`height` (domyślnie z obrazu) i `activate`; `combat_create` z `initiative` i `start`;
  `scene_set` z `scenes`; `settings_set` z `changes` (ustawienia „client” zmieniają się tylko w przeglądarce
  MG, który wykonuje żądanie); `table_show_journal` z `grant: "observer"`; `actor_create`/`actor_import`
  z `default`, `users`, `token`; `actor_update` z `tokenImg` (i `updatePlaced`); `token_status` i
  `actor_status` dla tokenów i aktorów naraz; `pack_add` z `createFolder`; `journal_ownership` z `page`.
- Zamiast id lub nazwy można podać uuid (`Actor.abc`); typowe inne nazwy parametrów są przyjmowane.
- Odczyty pokazują uprawnienia po nazwach graczy, obrazy, efekty i `usedIn` (sceny, tokeny, walki);
  `search` znajduje też dźwięki, wyniki tabel i karty.
- `dryRun` pokazuje nowe dane, zawartość usuwanych dokumentów i to, czy MG będzie pytany.
- `scene_change` przestawia tokeny skokiem; `animate: true` pokazuje przejście (bez patrzenia na ściany
  i koszt ruchu).
- Aktualizując serwer, zaktualizuj też moduł w Foundry: starszy moduł pomija nowe pola bez błędu.

## Pliki i kopia świata

`files_list`, `files_download`, `files_upload`, `files_mkdir`, `world_pull`, `world_push`.

Pliki lokalne serwer czyta i zapisuje tylko w jednym folderze (`filesDir`, domyślnie
`~/.moinens-mcp/files`). Wysyłka plików i tworzenie folderów na hoście wymagają włączonych zmian
(punkt 4). Do `modules/`, `systems/` i baz światów serwer nie zapisuje. Foundry nie pozwala
usuwać ani przenosić plików.

`files_list` z `source: "public"` przegląda (tylko do odczytu) ikony samego Foundry, `search` szuka po
nazwie, a `local: true` pokazuje `filesDir`. `files_upload` zwraca ścieżki wysłanych plików.

Dodatkowe pola połączenia:

| pole | znaczenie |
|---|---|
| `filesDir` | folder na pobrane i wysyłane pliki |
| `localData` | folder danych Foundry na tym PC (ten, który zawiera `Data/`); potrzebny do kopii światów |
| `foundryApp` | `resources/app` Foundry, jeśli jest gdzie indziej niż w `C:\Program Files` |
| `allowOverwrite` | `true`: `files_upload` może nadpisywać pliki na hoście |
| `allowWorldPush` | `true`: włącza `world_push` |
| `adminPassword` | hasło administratora hosta, tylko dla `world_push` |
| `newWorldPassword` | hasło MG nowego świata na hoście (co najmniej 8 znaków) |

**`world_pull`** (host → PC) kopiuje uruchomiony świat: dokumenty z tymi samymi id, pliki świata
i brakujące zasoby, na które wskazują dokumenty. Istniejący świat lokalny zastępuje tylko
z `replace: true`, a poprzedni przenosi do `_mcp-backups/`. **Haseł nie da się skopiować: po
pierwszym uruchomieniu kopii wszyscy użytkownicy mają puste hasła.** Modułów i systemu nie kopiuje.

**`world_push`** (PC → host) tworzy na hoście **nowy** świat z zamkniętego świata lokalnego.
Istniejącego nie da się nadpisać, a na hoście nie może działać żaden świat. Domyślnie to tylko
podgląd (`dryRun`). Użytkownicy i hasła nie są wysyłane, daty i autorzy zmian są nowi. Przez chwilę
po utworzeniu nowy MG ma puste hasło; serwer ustawia je od razu, a jeśli mu się nie uda, każe
zatrzymać świat. Treść idzie bez zmian: zapis po dokumencie nie jest tu sprawdzany ani potwierdzany, ale
podgląd i wynik wypisują znalezione linki uruchamiające makro (`macroLinks`) i aktywny HTML (`activeMarkup`).

Magazyn kluczy API modułu moinens-ai-gen nigdy nie jest przenoszony. `world_push` nie wysyła też
ustawień, które z nazwy lub wartości wyglądają na klucz API albo hasło: ich nazwy są w wyniku
(`settingsNotSent`), wpisz je na hoście ręcznie. To rozpoznanie nie jest pewne, a klucze wpisane
w dokumenty (flagi, dzienniki, makra) albo pliki świata idą razem z nim. `world_pull` kopiuje
ustawienia w całości.

## Moduły i ustawienia

`modules_list` pokazuje wszystkie zainstalowane moduły (włączone i wyłączone) i działa bez karty MG.
`settings_list`, `settings_set` i `modules_set` wymagają otwartej karty MG, bo tylko przeglądarka
zna definicje ustawień. Każdą zmianę MG zatwierdza w Foundry, a `undo` ją cofa. Po przełączeniu
modułów trzeba przeładować karty (F5).

Klucze i hasła są w odczycie zasłonięte i nie da się ich zmieniać. Nie można też zmienić ustawień
samego mostka ani uprawnień graczy. Ustawienia „dla tej przeglądarki” to te z karty MG, która
odpowiada serwerowi.

Odczyt i edycję opcji można ograniczyć **dla każdego modułu osobno** (tabela „Opcje poszczególnych
modułów” w panelu mostka, patrz niżej). Moduł bez odczytu znika z `settings_list` (także z liczników
i skrótów klawiszowych), a `settings_set` i `modules_set` odmawiają zmiany modułu bez edycji; podgląd
(`dryRun`) wymaga odczytu. Okno zatwierdzania MG zostaje, tak samo jak zakaz zmiany ustawień mostka
i uprawnień graczy.

## Sceny, czat i walka

- **Sceny:** `scene_list`, `scene_get` (bez karty MG), `scene_set`, `scene_activate`. To, co gracze zobaczą
  od razu (aktywna lub oglądana scena, aktywacja), oraz zmiany geometrii i tła pod ustawionymi obiektami
  MG zatwierdza w Foundry. Zawartość scen: zob. „Zawartość scen”.
- **Czat:** `chat_read` (bez karty MG), `chat_send`, `chat_roll`. Wszystko, co dostałby gracz, MG
  zatwierdza w Foundry; wiadomości tylko do MG idą od razu. Cudze szepty i ukryte rzuty nie są widoczne.
  `chat_send` przyjmuje `text` (zwykły tekst) albo `html`: proste HTML (akapity, listy, nagłówki, tabele,
  `<a>` do ścieżki tego serwera, `<img>` z plikiem tego serwera), linki `@UUID[Actor.id]{nazwa}` (nie do
  makr: kliknięcie uruchomiłoby makro) i rzuty w treści `[[/r 1d20]]`. Skrypty, style, procedury zdarzeń,
  adresy internetowe i inne enrichery są odrzucane (nic nie jest „naprawiane po cichu”), a okno MG pokazuje
  gdzie prowadzą linki, co będzie rzucone i cały HTML.
- **Edycja czatu:** `chat_edit` (tekst, HTML lub opis dowolnej wiadomości; okno pokazuje stare i nowe;
  `undo` przywraca), `chat_delete` (do 50 wiadomości po id; `undo` je odtwarza), `chat_clear` (cały czat albo
  tylko starszy niż `before`; okno mówi, ile wiadomości zniknie, i ostrzega, że **nie da się tego cofnąć**),
  `chat_export` (zapis dziennika czatu, tak jak widzi go konto MCP, do pliku .txt w folderze plików;
  istniejącego pliku nie nadpisuje bez `overwrite` i `allowOverwrite` w konfiguracji). Wszystko w obszarze „Czat”.
- **Czas i kalendarz:** `time_get` (data świata według kalendarza systemu/modułu i sam kalendarz),
  `time_set` (`advance`: lata, miesiące, tygodnie, dni, godziny, minuty, sekundy, także ujemne; `to`: data
  i godzina, miesiąc liczbą lub nazwą; `seconds`: surowy czas). Nieistniejące daty i czas przed początkiem
  kalendarza są odrzucane; MG widzi starą i nową datę i zatwierdza; `undo` przywraca czas. Obszar „Stół”.
- **Walka:** `combat_list`, `combat_get`, `combat_create`, `combat_add`, `combat_remove`,
  `combat_initiative`, `combat_turn`, `combat_combatant`, `combat_end`. Zakończenia walki nie da się
  cofnąć. W walce taktycznej z Invincible Plus Ultra tury idą przez jej silnik.
  Dalej: `combat_goto` (skok do wybranej tury, rundy lub uczestnika, w przód i w tył; czas świata
  idzie za skokiem, chyba że `keepTime`), `combat_switch` (która walka jest aktywna dla graczy
  i którą MG ogląda w śledzeniu walki), `combat_group` (grupy uczestników: `create`, `edit` z nazwą
  i wspólną inicjatywą, `assign`, `unassign`, `delete`; `combat_get` podaje grupy), `combat_add_actor`
  (uczestnicy bez żetonu, także ponumerowane kopie) i `combat_edit_combatant` (nazwa i obraz w śledzeniu
  walki, bez zmiany aktora ani żetonu). Wszystko cofa `undo`; zmiany widoczne dla graczy MG zatwierdza.
- **Rzuty z karty postaci** (tylko system `invincible`): `sheet_rolls` (co postać lub token może rzucić,
  z pulą i obrażeniami liczonymi przez system, oraz reszta karty: zdrowie i determinacja, wszystkie moce
  z ulepszeniami i ograniczeniami, ekwipunek, talenty, efekty, stany, rany krytyczne), `sheet_roll` (karta czatu systemu, kości premiowe, tryb
  public/gm/blind), `sheet_followup` (przepchnięcie, akceptacja, sztuczki), `sheet_damage` (przycisk
  systemu „zadaj obrażenia”: pancerz, stany, rany; zawsze potwierdzane przez MG, bez cofania).
  Rzuty należą do obszaru „czat” (koszt stresu i zużycie przedmiotu także do „aktorów”), obrażenia do
  „aktorów” i „czatu”. Makra podpięte pod automatyzacje nie są uruchamiane. Blok i unik to zwykłe rzuty:
  system niczego nie porównuje.

`scene_set` zmienia też nazwę, miniaturę (`thumb`) i poziomy sceny: nazwę, kolejność, wysokości
(`level.elevation.bottom/top`), widoczne z niego poziomy (`level.visibility.levels`) oraz tło, pierwszy
plan i obraz mgły. 

Poziomy i mgła (wymagają karty MG):

- `scene_level_add`, `scene_level_reorder`, `scene_level_delete`: dodawanie, kolejność i usuwanie
  poziomów (edycja: `scene_set`). Usunięcie poziomu usuwa też to, co stoi tylko na nim; odpowiedź
  wymienia wszystko, MG zatwierdza, a `undo` przywraca całość. Odmowa: jedyny lub początkowy poziom,
  odkryta mgła na poziomie, tokeny w walce, regiony z zachowaniami lub przypięte do tokenu, ponad
  2000 obiektów.
- `scene_fog_reset`: kasuje mgłę wojny sceny u wszystkich graczy, po zatwierdzeniu MG. **Nie da się
  tego cofnąć.**
- `token_actor`: zmienia aktora stojącego tokenu (MG zatwierdza, `undo` działa). Token zachowuje nazwę
  i obraz; własne dane niepowiązanego tokenu są zerowane (wtedy potrzebna też edycja w obszarze
  „Aktorzy”). Token w walce trzeba z niej najpierw usunąć.

## Prowadzenie gry

Narzędzia `table_*` wymagają otwartej karty MG i włączonego obszaru „Stół”.

- `table_status`: pauza, grające dźwięki, aktywna scena i kto na niej jest.
- `table_draw`, `table_reset`: losowanie z tabeli świata (domyślnie bez czatu, `chat: "gm"` lub
  `"public"`) i zwrot wylosowanych wyników. Publiczne losowanie MG zatwierdza, widząc już wynik.
- `table_sound`: playlisty i utwory (`play`, `stop`, `next`, `previous`, `volume` 0–100). MG zatwierdza
  włączenie, przełączenie utworu i pogłośnienie; zatrzymanie i ściszenie działają od razu.
- `table_show_journal`, `table_show_image`: pokazanie dziennika lub obrazu (tylko pliki z Foundry, bez
  adresów URL) wybranym albo wszystkim obecnym graczom, po zatwierdzeniu. Dziennik ukryty przed kimś
  przez uprawnienia wymaga `force: true`, a okno MG mówi o tym wprost. Przy obrazie okno ostrzega.
- `table_pause`: pauza od razu, wznowienie po zatwierdzeniu.
- `table_ping`: znacznik na aktywnej scenie, z `pull: true` także przesunięcie widoku graczy. MG musi
  oglądać tę scenę i zatwierdza.

`undo` cofa losowanie, reset, dźwięk i pauzę. Pokazanych rzeczy i znaczników nie da się cofnąć.

### Karty, prośby o rzut, przenoszenie graczy

Obszar „Stół” (karty, sceny) i „Czat” (prośba o rzut); wszystko wymaga karty MG.

- `cards_status`, `cards_move`: talie, ręce i stosy świata. `deal`, `draw`, `pass`, `play`, `shuffle`,
  `recall` (alias `reset`). MG zatwierdza, gdy gracze mogą to zauważyć (wpis na czacie, widoczny stos)
  i zawsze przy `recall`. `undo`: rozdanie, dobranie, przekazanie i zagranie wracają do własnej talii,
  tasowanie przywraca kolejność; `recall` i ruchy między stosami spoza talii pochodzenia nie są odwracalne.
- `roll_request`: karta na czacie z przyciskiem, którą może kliknąć tylko wskazany gracz (`to` albo
  `actor`). Przycisk `roll` rzuca formułą gracza w jego przeglądarce, `sheet` otwiera kartę postaci, by
  rzucić zgodnie z systemem. `visibility`: tylko gracz i MG (domyślnie) albo wszyscy. MG zatwierdza treść;
  `undo` usuwa kartę. Wynik pojawia się dopiero po kliknięciu.
- `scene_pull`: przełącza ekrany graczy na scenę bez jej aktywacji (`undo` odsyła ich z powrotem).
  `scene_preload`: wczytuje scenę z wyprzedzeniem na wszystkich ekranach, nic nie pokazuje.
- `target_tokens`: ustawia graczowi cele (żetony) na scenie, którą ogląda; działa w jego przeglądarce,
  więc wymaga, by był online i miał moduł. MG zatwierdza; bez `undo` (użyj `action: "clear"`).

## Zawartość scen

`scene_contents`, `token_place`, `scene_add`, `scene_change`, `scene_door`, `scene_remove` (wszystkie
wymagają karty MG; obszar „Sceny” w panelu mostka): tokeny, kafle, światła, dźwięki, ściany i drzwi,
notatki na mapie, rysunki i regiony. Pozycja to kratka `[kolumna, wiersz]` (`[1, 1]` to lewy górny róg
mapy) albo piksele `x`, `y`; najwyżej 100 obiektów naraz; `dryRun` i `undo` działają.

- MG zatwierdza każde usunięcie, zmianę kilku obiektów naraz i to, co gracze zobaczą od razu (aktywna
  lub oglądana scena).
- Token nie trafi na region uruchamiający skrypt lub makro (ani z niego nie wyjdzie); inne zachowania
  regionów MG widzi w oknie potwierdzenia.
- Zachowania regionów zmieniają osobne narzędzia `region_*` (niżej); flag i adresów zewnętrznych w grafikach
  i dźwiękach nie da się zapisać.
- Usunięcie tokenu usuwa go też z walki; `undo` przywraca token, ale nie udział w walce.

### Dodatkowe ustawienia ścian, świateł i kafli

- Ściany: `threshold` (`light`, `sight`, `sound` jako odległość albo `null`, `attenuation`; działa na ścianach
  „proximity” i „distance”) oraz `doorAnimation` (`type`: ascend, descend, slide, swing, swivel; `direction`
  -1 lub 1; `double`, `flip`, `duration` w ms, `strength` 0-2).
- Światła: `priority`, `attenuation`, `luminosity`, `saturation`, `contrast`, `shadows`, `coloration`.
- Kafle: `restrictions` (`light`, `weather`), `occlusion` (`modes`: fade, surface, radial, vision; `alpha`),
  `video` (`loop`, `autoplay`, `volume`). `scene_contents` z `details: true` pokazuje je przy kaflach.
- Nie ma skrótów klawiszowych (to ustawienie przeglądarki każdego użytkownika, nie świata: żadna bezpieczna
  ścieżka zapisu z mostka) ani odkrywania/zakrywania mgły wojny dla obszaru. Mgła graczy to obraz zapisywany
  przez ich własne przeglądarki; zapisać można tylko jej skasowanie (`scene_fog_reset`). Szczegóły i instalacja
  modułów/kopie zapasowe: `docs/setup-packages.md`.

### Zachowania i kształty regionów

`region_behaviors`, `region_behavior_add`, `region_behavior_change`, `region_behavior_enable`,
`region_behavior_delete`, `region_shapes` (karta MG, obszar „Sceny”; `dryRun` i `undo` działają).

- Typy: `teleportToken` (cele: regiony, które muszą istnieć), `toggleBehavior`, `adjustDarknessLevel`,
  `changeLevel`, `displayScrollingText`, `modifyMovementCost`, `suppressWeather`, `pauseGame`,
  `applyActiveEffect`, `defineSurface`. `executeScript` i `executeMacro` uruchamiają kod: nie da się ich
  dodać, zmienić, włączyć ani usunąć stąd (są tylko wymienione z `runsCode`), a `toggleBehavior` nie
  może na nie wskazywać.
- MG zatwierdza każdą zmianę. Okno pokazuje region, zdarzenia (np. „token zostaje przesunięty do
  regionu”) i efekt zwykłymi słowami; ostrzega, gdy gracze zobaczą to od razu lub region jest ukryty
  (ukryty region nie działa).
- `region_shapes`: kilka kształtów naraz, dziury (`hole: true`), przypięcie do tokenu (`attach`) lub
  odpięcie (`attach: null`). Odmowa dla regionu uruchamiającego kod.

### Tokeny, statusy i token domyślny

- `scene_change` i `token_place` obejmują wszystkie ustawienia tokenu: nazwę i paski (`displayName`,
  `bar1`...), nastawienie, `actorLink`, obraz (`src`, `scale`, `tint`, `fit`, `anchorX`...), światło
  (`lightDim`, `lightColor`, `lightAnimation`...), wzrok i wykrywanie (`sightRange`, `visionMode`,
  `detectionModes`), dynamiczny pierścień (`ring*`), znacznik tury (`turnMarker*`), `movementAction`.
  `scene_contents` z `details: true` je odczytuje.
- `status_list`, `token_status`, `actor_status`: statusy po id albo nazwie (`sleep`, „asleep”, nazwa
  w języku gry), także jako nakładka (`overlay`). Status zapisuje się na aktorze, więc dla tokenów
  potrzebne są obszary „Sceny” i „Aktorzy”. MG zatwierdza to, co zobaczą gracze, kilka celów naraz
  i usunięcie efektów z modyfikatorami. Statusu pochodzącego z przedmiotu nie da się stąd zdjąć.
- `prototype_token_get`, `prototype_token_change` (obszar „Aktorzy”): token domyślny aktora. Tokeny już
  stojące na scenach się nie zmieniają.
- Obrazy tylko z plików Foundry (bez adresów). Wzorzec `*` (np. `tokeny/ork-*.webp`) tylko w tokenie
  domyślnym z `randomImg: true`, gdy folder istnieje i pasuje do niego co najmniej jeden obraz.
  `dryRun` i `undo` działają.

### Efekty aktywne i dane własne tokenów

- `effect_list`, `effect_create`, `effect_update`, `effect_toggle`, `effect_delete`: Active Effects aktora,
  jego przedmiotu (`item`) albo tokenu (`scene` + `token`). Efekt: `name`, `img`, `description`, `disabled`,
  `transfer`, `origin`, `tint`, `showIcon`, `statuses`, `duration` (`value`, `units`, `expiry`) i `changes`
  (`key`, `type`: add/subtract/multiply/override/upgrade/downgrade/custom, `value`, `phase`, `priority`).
  `dryRun` mówi, co efekt robi (np. `system.hp.max: +5`) i czy MG zostanie zapytany. MG zatwierdza to, co
  zobaczą gracze, kilka efektów naraz, usunięcia i efekty zmieniające wartości. `undo` cofa.
- Token niepowiązany (`actorLink: false`) ma własnego aktora (ActorDelta): jego efekty, przedmioty i wartości
  zmienia się tylko u niego. Token powiązany to aktor ze świata: odpowiedź to mówi (`linked`, `note`).
- `token_actor_get` (z `paths`), `token_actor_update` (`set`: `system.*`, `name`, `img`), `token_items`
  (`add`, `update`, `remove`): dane aktora za tokenem, sprawdzane względem modelu danych systemu.
  Obszary „Sceny” i „Aktorzy”. Cofnięcie wartości niepowiązanego tokenu zapisuje je jako jego własne.

## Pozostałe dokumenty i kompendia

- `doc_create`, `doc_update`, `doc_move`, `doc_duplicate`, `doc_delete`, `bulk_update`, `bulk_delete`
  (najwyżej 100 naraz): przedmioty, tabele, playlisty, karty, sceny i foldery. MG zatwierdza każde
  usunięcie, każdą zmianę masową i to, co gracze zobaczą od razu. Nie da się usunąć aktywnej sceny,
  grającej playlisty ani niepustego folderu.
- `pack_info`, `pack_create`, `pack_add`, `pack_import`, `pack_update`, `pack_delete_entries`, `pack_delete`,
  `pack_rename`, `pack_lock`, `pack_move`, `pack_move_entries`, `pack_folder`: kompendia świata (tworzenie, dodawanie,
  import, edycja, usuwanie, zmiana nazwy, blokada).
  Zmiana nazwy to kopia pod nowym id, więc stare linki przestają działać. Cofnięcie jest zapisywane
  tylko do 4 MB danych na operację.

## Okno zatwierdzania i odmowy

- Każda zmiana, którą mogą zobaczyć gracze, i każde usunięcie trafia do okna w karcie MG. Okno liczy
  czas wstecz i czeka najwyżej `confirmSeconds` (3 do 45, domyślnie 45 s); po upływie czasu to odmowa
  i nic się nie zmienia. Zmiany tylko dla MG idą bez okna.
- Konto serwera ma rolę **Asystent MG**, nigdy pełnego MG; karta MG (przeglądarka z modułem) jest tym,
  co wykonuje zmiany i pokazuje okno.
- Mostek **odmawia** (nie naprawia po cichu): kodu uruchamianego przez efekty (klucze zmian w stylu
  `macro.*`, `onUse...`, `execute...`) i zachowań regionów `executeScript`/`executeMacro`; aktywnego HTML
  (skrypty, procedury zdarzeń, adresy `javascript:`) w tekstach, które zapisuje; formuł kości powyżej 100 kości w składniku, 300 łącznie
  (20, gdy któraś kość się powtarza lub eksploduje) oraz formuł z `[etykietami]` i `@danymi`.

## Panel mostka

Ustawienia modułu → okno mostka: wyłącznik awaryjny, tabela obszarów z kolumnami „Odczyt” i „Edycja”,
presety i dziennik wywołań. Edycja obejmuje odczyt. Domyślnie wszystko można czytać i zmieniać poza
makrami (ich edycja jest wyłączona). `status` i `bridge_status` pokazują to Claude, ale nie mogą tego
zmienić.

| preset | odczyt | edycja |
|---|---|---|
| Wyłączony | nic | nic |
| Tylko odczyt | wszystko | nic |
| Prowadzenie gry | wszystko | aktorzy, dzienniki, sceny, czat, walka, stół, akcje modułów |
| Przygotowanie | wszystko | aktorzy, dzienniki, inne dokumenty, kompendia, sceny, pliki |
| Domyślny | wszystko | wszystko poza makrami |
| Pełny dostęp (dev) | wszystko | wszystko, **również makra** |

„Własny” pojawia się, gdy zaznaczenia nie pasują do żadnego presetu. Preset nie zdejmuje zatrzymania
awaryjnego.

- **Ograniczenia odczytu stosują serwer MCP i mostek, a nie uprawnienia Foundry.** Konto MCP nadal
  dostaje z Foundry cały świat; limit pilnuje tego, co serwer pokazuje Claude. Nie chroni przed innym
  programem używającym tego konta.
- Jeden obszar może pokazywać nazwy lub szczegóły z innego (np. walka pokazuje zdrowie uczestników).
- `status` i `bridge_status` działają zawsze; `status` i `history` pomijają wyłączone obszary.
- `world_pull` kopiuje cały świat, więc wymaga odczytu wszystkich obszarów z danymi i plikami.
  `world_push` działa bez uruchomionego świata, więc tabela go nie obejmuje (tylko `allowWorldPush`).

### Opcje poszczególnych modułów

Pod tabelą obszarów jest druga, prosta tabela: Foundry, system i każdy zainstalowany moduł (także
wyłączony), z kolumnami „Odczyt” i „Edycja” oraz własnym presetem: „Odczyt i edycja wszystkich
modułów”, „Tylko odczyt, wszystkie moduły”, „Wyłączone dla wszystkich modułów” (albo „Własny”, gdy
któryś moduł ma własne zaznaczenia). Dotyczy `settings_list`, `settings_set` i `modules_set` (oraz
`devwatch_*`, które czytają ustawienia).

- Obszar „Moduły i ustawienia” ma pierwszeństwo: co tam wyłączone, zostaje wyłączone także w tej
  tabeli (jej pola są wtedy nieaktywne).
- Edycja obejmuje odczyt. Preset czyści zaznaczenia pojedynczych modułów.
- Moduł bez własnego zaznaczenia idzie za presetem; świat, w którym tabela nigdy nie była ruszana,
  działa jak dotąd (wszystko według obszaru „Moduły i ustawienia”).
- Ustawień samego mostka nie da się zmienić z zewnątrz (w tabeli edycja to „—”).
- Pilnują tego i serwer MCP, i mostek w karcie MG.

### Co Claude wie o uprawnieniach

- `status` zaczyna się od `capabilities`: dla każdego obszaru `edit`, `read` albo `off`, czy zmiany są
  w ogóle możliwe (i dlaczego nie: zatrzymanie awaryjne, `readOnly`, wyłączony moduł mostka, rola
  konta), opcje modułów (domyślny poziom, wyjątki, liczniki), konto i jego rola, system gry, moduły
  z akcjami oraz ile narzędzi jest na liście. `bridge_status` zaczyna się tak samo i dodaje to, co
  widzi karta MG.
- `capabilities.changes.check` mówi od razu, że zmiany są sprawdzane względem tego, co sesja przeczytała
  (patrz „Odczyt przed zapisem”), i że `force: true` to pomija.
- **Lista narzędzi jest lżejsza:** narzędzia wyłączonych obszarów znikają, narzędzia zmieniające
  w obszarach tylko do odczytu też, a przy zatrzymaniu awaryjnym (lub `readOnly`) wszystkie narzędzia
  zmieniające. Znikają też `sheet_*` poza światami systemu Invincible, `actions_*`, gdy żaden włączony
  moduł nie oferuje akcji (wiadomo po `status` lub `bridge_status` przy otwartej karcie MG), oraz
  `settings_list`/`settings_set`/`modules_set`, gdy opcje żadnego modułu nie są do odczytu/edycji.
  Zawsze są `status`, `bridge_status`, `field_help`, `describe`, `schema`, `history` i `undo`.
- Po każdej zmianie w panelu serwer wysyła klientowi `notifications/tools/list_changed`; lista może
  być trzymana w pamięci podręcznej najwyżej 60 s. Zanim serwer pozna świat, lista jest pełna.
- Lista tylko podpowiada: **każde wywołanie jest sprawdzane jak dotąd** (serwer i mostek), także
  narzędzia, którego nie ma na liście. Odmowa z powodu uprawnień kończy się linijką „Allowed now…”
  z tym, co jest dozwolone w tej chwili.

## Akcje modułów

Każdy moduł może dodać własne akcje dla Claude (konwencja „actions v1”, opis w `docs/actions.md`):
`actions_search`, `actions_describe`, `actions_plan`, `actions_run`, cofanie przez `undo`.
MG zatwierdza wszystko, co moduł nie oznaczył jako niewidoczne i niegroźne.

## Foldery

- dokumenty świata i foldery (także makr i paska kompendiów): `doc_create` (`type: "Folder"`), `doc_update`
  (nazwa), `doc_move`, `doc_delete` (tylko pusty); wiele dokumentów naraz: `bulk_update` z `changes.folder`;
- kompendia na pasku: `pack_move`, `pack_create` z `folder`; wewnątrz kompendium: `pack_folder`
  (tworzenie, nazwa, przenoszenie, usuwanie pustego), `pack_move_entries`, `pack_add` z `createFolder`;
- foldery makr wymagają włączonego obszaru „Makra”.

## Import z kompendiów

- `adventure_import` wczytuje dokument Przygody z kompendium do świata (jak przycisk Importuj w Foundry:
  aktorzy, przedmioty, sceny, dzienniki, tabele, playlisty, karty, walki i foldery z zachowaniem id). `dryRun`
  wypisuje, co powstanie, co zostanie nadpisane i co pominięto. Istniejące dokumenty świata **nie są
  nadpisywane**, chyba że `overwrite: true` (inaczej nie importuje się nic). Sceny nie są aktywowane i nie
  trafiają na pasek nawigacji, playlisty nie startują, sceny z regionami uruchamiającymi skrypty są pomijane,
  a **makra (kod) są pomijane, dopóki obszar „Makra” jest wyłączony**; po włączeniu MG widzi je w oknie
  w całości. Każdy rodzaj tworzonych dokumentów musi mieć włączony swój obszar. `fields` ogranicza import
  do części. `undo` usuwa utworzone i przywraca nadpisane.
- `macro_import` kopiuje jedno makro z kompendium do świata na zasadach `macro_create` (obszar „Makra”,
  cały kod w oknie, brak dostępu graczy, nie jest uruchamiane).

## Makra

`macro_list`, `macro_get` (bez karty MG), `macro_create`, `macro_update`, `macro_delete`, `macro_hotbar`
(tylko z otwartą kartą MG). Makro to kod, który działa z uprawnieniami klikającego, dlatego:

- obszar „Makra” w panelu mostka jest **domyślnie wyłączony**; włącza go tylko MG;
- każde utworzenie, zmianę i usunięcie (także makr czatu) MG zatwierdza w oknie z **całym kodem**
  w przewijanym polu, z listą graczy, którzy mają dostęp do makra;
- kod dłuższy niż 20 000 znaków lub 600 wierszy albo z niewidocznymi znakami jest odrzucany; takie
  istniejące makro zmienia się i usuwa ręcznie;
- nowego makra nie dostaje żaden gracz; **serwer żadnego makra nie uruchamia**;
- `img` (ikona w `macro_create`/`macro_update`) to tylko istniejący plik obrazu tego Foundry lub ikona
  z zestawu Foundry, bez adresów zewnętrznych;
- `folder` w `macro_create`/`macro_update` (nazwa, ścieżka „A/B” lub id; `""` to katalog główny) wkłada
  makro do folderu makr i tworzy brakujące (z nadrzędnymi); `macro_update` z `macros` i `folder` przenosi
  wiele makr jednym potwierdzeniem (bez kodu, sama lista); `macro_list`/`macro_get` pokazują ścieżkę;
  `undo` cofa przeniesienie i usuwa utworzone wtedy foldery, jeśli są puste;
- gotowy przycisk to jedno wywołanie i jedno potwierdzenie: `macro_create` albo (dla istniejącego
  makra) `macro_update` z `img` i `hotbar: true`; `undo` cofa wtedy i makro, i slot;
- `macro_list` pokazuje ikonę (`img`) i sloty paska kont MG, które trzymają makro (`hotbar`);
- `macro_hotbar` (oraz `hotbar`/`slot` w `macro_create` i `macro_update`) zmienia pasek wyłącznie MG, którego karta
  wykonuje prośbę: domyślnie pierwszy wolny slot, zajęty slot (1-50) tylko z `replace: true`; MG
  zatwierdza, `undo` przywraca poprzednią zawartość slotów;
- `undo` przywraca poprzedni kod dopiero po takim samym potwierdzeniu;
- makr nie da się zapisać inną drogą (`doc_*`, `bulk_*`, `pack_*`, zapis bez karty MG).
- link uruchamiający makro w dzienniku lub innym dokumencie: zob. „Przycisk makra w dzienniku” wyżej.

Czytaj cały kod, zanim zatwierdzisz. Na przeczytanie jest najwyżej 45 sekund (`confirmSeconds`); po tym
czasie okno się zamyka i nic się nie zmienia.

## Konsola przeglądarki (dla twórców modułów)

`console_read` czyta konsolę karty MG: `console.error/warn/info/log/debug`, nieobsłużone błędy,
odrzucone obietnice i pliki, które się nie wczytały. Filtry: poziom, moduł (zgadywany ze stosu), tekst,
`since`, limit. `mark: true` zwraca znacznik: odtwórz błąd i czytaj od niego przez `since`.

- Zbierane od wczytania mostka w tej karcie; po F5 od nowa. Trzymane w pamięci (do 500 błędów
  i ostrzeżeń oraz 1000 pozostałych wpisów).
- Odczyt można wyłączyć w panelu mostka (obszar „Konsola”).
- Klucze, hasła, ciasteczka, id sesji i adresy `data:` są zasłaniane w przeglądarce i drugi raz
  w serwerze, ale rozpoznawane po wzorcach: nie loguj sekretów.
- Narzędzia przeglądarki pokazują `console.mjs` jako miejsce wywołania. Dodaj ten plik do listy
  ignorowanych (DevTools → Settings → Ignore list), a zobaczysz właściwe.

## Odczyt przed zapisem

Serwer pamięta (osobno dla każdej sesji MCP), jak wyglądał każdy dokument, który Claude przeczytał
narzędziem odczytu (`actor_get`, `journal_get`, `get`, `scene_get`, `combat_get`, `macro_get`,
`effect_list`, `token_actor_get`, `status_list`, `prototype_token_get`, `scene_contents` z `type`,
`region_behaviors`, `chat_read`, `settings_list` do 50 pozycji). Wyszukiwania i listy się nie liczą.

- Zanim zmieni taki dokument, serwer pobiera jego obecny stan prosto z Foundry (nie ze swojej kopii,
  która może być o ułamek sekundy spóźniona) i porównuje. Jeśli ktoś inny coś w nim zmienił,
  **zmiana jest odrzucana**, a odpowiedź wymienia, co się zmieniło: `pole: przed -> teraz` (najwyżej 15
  pozycji i liczba pozostałych, długie wartości skrócone), kiedy dokument był czytany oraz, jeśli Foundry
  to zapisało, kto i kiedy go ostatnio zmienił. Claude ma przeczytać dokument ponownie i zdecydować.
- Porównywany jest cały dokument, nie tylko zmieniane pola. Pomijane są pola, które zmieniają się same:
  `_stats` (czas i autor zmiany), `sort` (kolejność w pasku bocznym), `_movementHistory` i `_regions`
  tokenu (wynikają z pozycji, która sama jest porównywana) oraz `pausedTime` grającego dźwięku.
- Aktor obejmuje swoje przedmioty i efekty, dziennik strony i kategorie, walka uczestników. Scena **nie**
  obejmuje tego, co na niej stoi: przesunięty token nie blokuje zmiany ustawień sceny, a token,
  ściana czy region są sprawdzane osobno. Dane własne tokenu (`token_actor_get`, efekty tokenu)
  to aktor tokenu, bez jego pozycji.
- Ponowny odczyt ustawia nowy punkt odniesienia. Własne udane zmiany tej sesji (także `undo`) też go
  przesuwają, więc kolejne własne edycje przechodzą. Dokumenty nieczytane w tej sesji i tworzenie nowych
  działają jak dotąd.
- `force: true` pomija sprawdzenie (tylko po ponownym odczycie albo na wyraźne życzenie użytkownika).
  `dryRun` też sprawdza i zamiast odmowy dopisuje `wouldBeRefused`.
- Kolejność zabezpieczeń: uprawnienia, potem to sprawdzenie, potem okno MG (z własnym sprawdzeniem
  zmian w czasie, gdy okno było otwarte). `undo` ma własne sprawdzenie w dzienniku zmian i nie jest
  tu sprawdzane drugi raz.
- Nie biorą udziału (z powodu): tworzenie (także kopie i importy), wysyłanie wiadomości i rzutów,
  `sheet_damage` i `table_show_journal` (ich `force` znaczy co innego), akcje przy stole (aktywacja sceny,
  losowanie, pauza, ping, karty...), pliki i kopie świata, `chat_clear`, `modules_set`, `time_set`,
  pasek makr, `actions_run` oraz ustawienia i foldery kompendiów. Pełna lista z powodami:
  `EXEMPT` w `server/src/stale-check.mjs`.
- Pamięć jest ograniczona (400 dokumentów, najdawniej używane wypadają; bardzo duże dokumenty tylko jako
  skrót, wtedy odmowa mówi „changed” bez listy pól). Bez karty MG nie da się odczytać ustawień modułów,
  więc ich zmiana nie jest wtedy sprawdzana.

## Cofanie

Przed każdą zmianą dokumenty trafiają do `~/.moinens-mcp/history/` (domyślnie 2000 ostatnich zmian na świat i najwyżej 1 GB; najstarsze znikają pierwsze; zmienne `MOINENS_MCP_HISTORY_KEEP` i `MOINENS_MCP_HISTORY_MB` to zmieniają).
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

## Dla twórców modułów: co zmieniło się po aktualizacji

- `devwatch_snapshot`: zapisuje pod nazwą wersje Foundry, systemu i modułów, ich manifesty, definicje
  i wartości ustawień oraz skróty klawiszowe. Ustawienia wymagają otwartej karty MG; bez niej migawka
  powstaje bez nich i mówi o tym.
- `devwatch_compare`: porównuje dwie migawki albo migawkę ze stanem teraz (moduły dodane, usunięte,
  zaktualizowane, włączone, wyłączone; ustawienia dodane, usunięte, ze zmienioną definicją, wartością
  domyślną lub wartością).
- `devwatch_report`: moduły niesprawdzone dla tej wersji Foundry, przekroczone maksimum, brakujące lub
  przestarzałe wymagane moduły, zły system, konflikty.
- `devwatch_list`: lista migawek.

Migawki leżą w `~/.moinens-mcp/history/_devwatch/`, bez kluczy i haseł. Gdy któreś z narzędzi
`devwatch_*` zauważy inne wersje niż w ostatniej migawce, samo zapisuje nową (20 ostatnich
automatycznych). Ustawienia „dla tej przeglądarki” pochodzą z karty MG, która odpowiedziała.

## Ograniczenia

- W działającym świecie nie można zmieniać użytkowników ani flag uruchamiających kod. Makra tylko przez
  `macro_*` (zob. „Makra”); ich uruchamiania nie ma.
- Widać wartości zapisane, bez tych, które system wylicza w przeglądarce.
- Kompendia przeszukiwane są po nazwach. Zapisywać można tylko kompendia świata.
- Strony w Markdown edytuje się jako Markdown (`journal_update`: `find`/`replace`, `insert`,
  `prepend`, `append`, `markdown`), ale HTML strony robi karta MG: bez otwartej karty zapis jest odrzucany.
- Strony z czymś, co wygląda na sekret, nie przyjmują zamiany fragmentu, tylko dopisywanie.

## Testy

`npm test` w `server/` (wymaga `npm install` z zależnościami deweloperskimi). `server/test/live.mjs`
działa tylko na lokalnym, jednorazowym świecie; opis na początku pliku.
