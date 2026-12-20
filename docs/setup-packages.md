# Instalacja i aktualizacja pakietów, kopie zapasowe, mgła wojny, skróty klawiszowe: wnioski (nie wdrożone)

Stan: sprawdzone w kodzie Foundry v14 (`resources/app/dist/server/views/setup.mjs`, `common/documents/fog-exploration.mjs`,
`client/canvas/perception/fog.mjs`). Nic z tego nie jest wdrożone w narzędziach, celowo.

## Instalacja / aktualizacja modułów i systemów, kopie zapasowe

Akcje istnieją: `POST /setup` z `action` = `installPackage`, `checkPackage`, `getPackages`, `uninstallPackage`,
`createBackup`, `createSnapshot`, `restoreBackup`, `restoreSnapshot`, `deleteBackup`, `deleteSnapshot`, `listBackups`
(to samo, czego używa `world_push` przy logowaniu administratora hasłem z konfiguracji).

Warunek twardy: `handlePost` wykonuje je tylko gdy `!game.world && admin` (`c = !t.world && n.success`). Przy
uruchomionym świecie serwer odpowiada 403. Wynika z tego:

1. Nie ma wtedy żadnej karty Mistrza Gry, więc nie da się użyć potwierdzenia w oknie Foundry (`dialog-view`),
   które chroni wszystkie inne zmiany. Jedyne co zostaje to flaga w pliku konfiguracji i `dryRun` (jak `world_push`),
   czyli zgoda udzielona z góry, a nie na konkretną czynność.
2. Instalacja pakietu pobiera z internetu i instaluje kod, który potem wykonuje się w przeglądarce MG i graczy
   (moduł/system to dowolny JavaScript). Adres manifestu pochodziłby od modelu, czyli potencjalnie z treści świata
   lub strony (prompt injection). Zgoda z góry w pliku to za mało przy takim ryzyku. `restoreBackup` / `restoreSnapshot` /
   `deleteBackup` nadpisują lub kasują dane bez cofnięcia.

Decyzja: nie wdrażamy instalacji, aktualizacji, przywracania ani kasowania kopii. Po stronie użytkownika zostaje
ekran Setup Foundry. Jeśli kiedyś potrzebne: bezpieczny podzbiór to tylko odczyt (`listBackups`, `checkPackage`
bez instalacji) przez ten sam `adminSession` co `world_push`, wymagający zatrzymanego świata; nie został dodany,
bo nie da się go sprawdzić bez zatrzymania świata.

## Mgła wojny: odkrywanie / zakrywanie obszaru

`FogExploration` to jeden dokument na (użytkownik, scena, poziom), z polem `explored` jako obraz base64 tekstury mgły
w rozdzielczości i układzie kanałów liczonych przez przeglądarkę gracza (`fog.mjs`). Dokument może zmienić jego właściciel
albo Asystent+ (`#canModify`), ale:

- nie ma API „odkryj kształt”: trzeba by samemu wyrenderować PNG zgodny z teksturą (skala, przesunięcie sceny, kanały),
  czego nie da się sprawdzić bez żywego klienta;
- przeglądarka gracza trzyma mgłę w pamięci i przy następnym zapisie nadpisuje dokument, więc zmiana MG by przepadła
  lub zepsuła obraz.

Dostępne i wdrożone jest tylko `scene_fog_reset` (zakrycie wszystkiego, bez cofania). Odkrywanie obszaru: nie wdrożone.
Realna droga to światło/region/wizja tokenu w samej grze.

## Skróty klawiszowe

`game.keybindings` zapisuje przypisania w ustawieniu klienta (przeglądarki użytkownika, `core.keybindings`), nie w świecie.
MG-owy mostek mógłby zapisać tylko własną przeglądarkę MG, a zmiana skrótów nie jest czymś, co ma robić agent. Pominięte.
