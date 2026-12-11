# TODO

Dług techniczny i otwarte sprawy, które nie są nowymi funkcjami (te są w [FEATURES.pl.md](FEATURES.pl.md)).
Zdecydowane prace na przyszłość, w kolejności: [ROADMAP.md](ROADMAP.md).
Każdy punkt sprawdzony z kodem 2026-10-17.

## Testy — czego jeszcze brakuje poza kodem

`test.yml` (`npm test`) i `server-test.yml` (serwer na prawdziwym Postgresie) działają na PR, a `main` testuje job
`verify` w `release.yml`.
Brakuje:

- reguły ochrony gałęzi `main`, która wymaga zielonych checków (ustawienia repozytorium).

Układ w prawdziwej przeglądarce sprawdza od 2026-12-07 `browser-test.yml` (`browser-test/`, Playwright i Chromium, na
PR-ach zmieniających `docs/`): wiersze macierzy wyrównane między kartami środowisk, listy flag przewijane razem,
każda zakładka bez błędu skryptu i bez poziomego paska przy 1440 i 1024 px. Nie działa na `main` (job `verify` w
`release.yml` go nie uruchamia). Od S4b sprawdza też dostępność i politykę CSP Ustawień i kreatora (`server/ui/`) na
prawdziwym serwerze z Postgresem, ale dashboardu w trybie API (`/t/<id>/` z danymi z bazy) nadal nie. Wersję Playwrighta
(`browser-test/package.json`) podbija się ręcznie, jak `actionlint`.

## Limit pamięci parsera plików flag znika przy fladze sterty w `NODE_OPTIONS`

Sprawdzone 2026-11-22. `lib/flag-file-parser.js` czyta pliki flag klientów w osobnym wątku z
`resourceLimits` (domyślnie 64 MB). Flagi V8 obowiązują cały proces, więc `--max-old-space-size` (albo inna flaga
sterty) w `NODE_OPTIONS` lub w linii poleceń zastępuje limit wątku: wątek dostaje stertę procesu (przy 64 MB
`heap_size_limit` wątku to 88 MB, z `--max-old-space-size=8192` – 8216 MB). Dziś `render.yaml` nie ustawia
`NODE_OPTIONS`, a pozostałe limity (256 KB na plik, liczba węzłów, głębokość, czas) i tak ograniczają pamięć, więc
to obrona w głąb, nie dziura.

Zrobione: `web.js` i `worker.js` przy starcie mierzą raz próbnym wątkiem z tymi samymi `resourceLimits`
(`lib/worker-heap-check.js`, `checkWorkerHeapLimit()`; decyzja w czystej `judgeWorkerHeap()`, testy w
`server/test/worker-heap-check.test.js`) i gdy limit wątku przekracza dwukrotność `LIMITS.memoryMb`, logują jedno
ostrzeżenie z nazwą flagi i skutkiem. Nie odmawiają startu i nie zmieniają parsowania. Test pamięci w
`server/test/flag-file-parser.test.js` w takim środowisku jest pomijany z powodem.

Zostaje: ostrzeżenie nie przywraca limitu. Nie ustawiać flagi sterty w `NODE_OPTIONS` na Renderze; gdyby była
potrzebna, parser musiałby czytać pliki w osobnym procesie (`child_process` z własnym `--max-old-space-size`), nie w
wątku.
