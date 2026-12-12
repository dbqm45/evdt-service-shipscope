# Bezpieczeństwo

Decyzje i zabezpieczenia, których nie widać od razu w kodzie: dlaczego są, przed czym chronią i czego nie
załatwiają. Szczegóły działania aplikacji (RLS, sesje, tokeny) są w `CLAUDE.md` i `server/README.md`.

## Akcje GitHub przypięte do SHA

**Stan:** wszystkie `uses:` w `.github/workflows/` wskazują pełny SHA commitu z wersją w komentarzu
(`actions/checkout@3d3c42e… # v7.0.1`). Pilnuje tego `test/workflows.test.js`. Aktualizacje proponuje Dependabot
(`.github/dependabot.yml`): raz w miesiącu jeden PR ze wszystkimi akcjami.

### Przed czym to chroni

`uses: actions/checkout@v7` wskazuje **tag**, a tag to ruchoma etykieta. Właściciel akcji albo ktoś, kto przejmie
jego konto lub token, może przesunąć `v7` na inny commit. Nasz workflow przy następnym uruchomieniu pobrałby nowy
kod bez żadnej zmiany w naszym repo i bez śladu w naszym PR. Tak się zdarzało: w marcu 2025 przejęto
`tj-actions/changed-files` i przestawiono wszystkie jej tagi na kod, który wypisywał sekrety do logów w tysiącach
repozytoriów.

Kod akcji działa w jobie z jego uprawnieniami i tokenem `GITHUB_TOKEN`. U nas:

| Job | Uprawnienia | Co mogłaby zrobić podmieniona akcja |
| --- | --- | --- |
| `release.yml` → `prepare` | `contents: write` | wypchnąć dowolny commit na `main`, zmienić wersję lub kod |
| `release.yml` → `publish` | `contents: write` | utworzyć albo przesunąć tag `vX.Y.Z` i wydanie |
| `release.yml` → `verify`, `test.yml`, `server-test.yml` | odczyt | odczytać kod (repo jest prywatne), zafałszować wynik testów |

Najgroźniejszy jest tag: inne repozytoria używają `adapters/flags@vX.Y.Z`, więc fałszywy tag to obcy kod w ich
potokach, z ich tokenami ShipScope — szkoda wychodzi poza to repo.

### Co daje przypięcie

- **SHA jest niezmienny** — commit o tym hashu ma zawsze tę samą treść; przesunięcie tagu po stronie akcji nas nie
  dotyczy.
- **Każda zmiana wersji akcji przechodzi przez nasz PR** — Dependabot otwiera „ci(deps): bump …” z listą zmian i
  dopiero merge wpuszcza nowy kod. Bez tego aktualizacja działa się po cichu.
- **Powtarzalność** — ten sam commit naszego repo zawsze uruchamia ten sam kod akcji.

### Czego to nie załatwia

- **Zależności samych akcji.** Akcja przypięta do SHA może w środku wołać inną akcję po tagu albo pobierać pliki
  (`setup-node` ściąga Node). Przypięcie chroni pierwszy poziom.
- **Obrazów Dockera.** `postgres:16-alpine` w `verify` i `server-test.yml` jest przypięty do tagu; można go
  przypiąć po digeście (`postgres@sha256:…`), ale te joby mają tylko odczyt.
- **Złego kodu w wersji, którą sami zatwierdzimy.** PR Dependabota trzeba przeczytać, nie mergować automatycznie.
- **Naszych własnych tagów.** To osobna sprawa: ruleset na `refs/tags/v*` (Settings → Rules → Rulesets) blokuje
  przesuwanie i usuwanie tagów wydań. Chroni tych, którzy używają naszego adaptera — przypięcie u nas tego nie robi.
  Uwaga: w tym repo rulesety dziś nie działają (niżej, „Rulesety a plan GitHub”). Zespoły, które chcą tej samej
  pewności po swojej stronie, mogą przypiąć adapter do SHA zamiast do tagu.

### Ocena

Ryzyko **niskie**: używamy tylko akcji GitHuba (`actions/checkout`, `actions/setup-node`), nie zewnętrznych
autorów, więc przejęcie jest dużo mniej prawdopodobne niż przy `tj-actions`. Skutek byłby jednak poważny (zapis do
`main` i tagi używane przez inne repo), a koszt poprawki mały: jednorazowa zmiana w trzech workflowach i jeden PR
Dependabota miesięcznie (kilka minut Actions na jego testy).

### Utrzymanie

- Nowy `uses:` w workflowie: pełny SHA i wersja w komentarzu (`git ls-remote --tags https://github.com/<owner>/<repo>`
  daje SHA dla tagu). Bez tego `npm test` nie przejdzie.
- PR Dependabota: przejrzeć listę zmian (notatki wydania akcji) przed merge'em; tytuł jest w formacie Conventional
  Commits, więc przechodzi sprawdzenie w `test.yml`.
- actionlint w `test.yml` to nie akcja, tylko plik binarny z wydania na GitHubie, sprawdzany przed uruchomieniem
  sumą SHA-256 zapisaną w workflowie (`VERSION`, `SHA256`). Dependabot go nie podbija: nowa wersja to ręczna zmiana
  obu wartości (suma z pliku `actionlint_X.Y.Z_checksums.txt` w wydaniu). Inaczej niż obraz Dockera po tagu, podmiana
  pliku w wydaniu skończy się błędem sumy, nie cudzym kodem w jobie.
- Opcjonalnie, w ustawieniach repozytorium (Settings → Actions → General) można wymusić, żeby workflowy używały
  wyłącznie akcji przypiętych do SHA — wtedy reguła nie zależy od testu. Do zrobienia ręcznie.

## Rulesety a plan GitHub

**Stan (sprawdzony 2026-10-19):** rulesety na `main` i tagi `v*` są zapisane w ustawieniach, ale **GitHub ich nie
egzekwuje**. Repo jest prywatne, a konto `dbqm45` jest na darmowym planie; rulesety i ochrona gałęzi działają tam
tylko w repozytoriach publicznych.

Jak to sprawdzono:

- API rulesetów (`GET /repos/dbqm45/evdt-service-shipscope/rulesets`) i reguł gałęzi
  (`GET …/rules/branches/main`) odpowiada 403: *„Upgrade to GitHub Pro or make this repository public to enable this
  feature.”* To samo zwraca klasyczna ochrona gałęzi (`GET …/branches/main/protection`).
- `GET …/branches/main` podaje `protected: false` — gdyby ruleset obejmował `main`, byłoby `true`.
- Próba wypchnięcia tymczasowego tagu `v*` nic nie rozstrzygnęła: odrzuciło ją proxy sesji Claude (pozwala pisać
  tylko do jej gałęzi), nie ruleset.

Co to znaczy: każdy z prawem zapisu do repo może dziś przesunąć albo usunąć tag wydania (`adapters/flags@vX.Y.Z`
w innych repo wykona wtedy inny kod) i zrobić force-push na `main`. Przypięcie akcji do SHA (wyżej) tego nie
zmienia — chroni nas przed cudzymi tagami, nie innych przed naszymi.

Możliwości:

1. **GitHub Pro** (ok. 4 USD/mies. dla konta osobistego) — rulesety i ochrona gałęzi w prywatnych repo zaczynają
   działać bez zmian w kodzie; przy okazji pula minut Actions rośnie z 2000 do 3000. Rekomendowane, jeśli adapter
   trafia do innych zespołów.
2. **Repo publiczne** — rulesety i nielimitowane minuty Actions za darmo, ale kod staje się widoczny dla wszystkich
   (dane klientów są w bazie, nie w repo). Decyzja biznesowa, nie techniczna.
3. **Bez zmiany planu** — zespoły używające adaptera przypinają go do SHA commitu zamiast do tagu (jak my akcje
   GitHuba), a prawo zapisu do repo ma tylko wąski, zaufany krąg osób.

Po zmianie planu albo widoczności: powtórzyć dwa pierwsze sprawdzenia (API odpowie listą rulesetów, `protected`
będzie `true`) i zaktualizować tę sekcję.

## Tryb lokalny: odbiornik pdi na pętli zwrotnej

`lib/safe-fetch.js` chroni przed SSRF: każdy adres podany przez klienta to https na porcie 443 z publicznym adresem.
Żeby cały przepływ działał na jednym komputerze (`npm run dev` obok pdi-receivera, decyzja DL2 w dbqm45/pdi), jest
jeden wyjątek (`design-docs/LOCAL-PDI-PLAN.pl.md`). Dlaczego jest bezpieczny:

- **Tylko z lokalnym `PUBLIC_BASE_URL`.** Tryb lokalny (`localModeEnabled()`, `lib/local-mode.js`) włącza się tylko,
  gdy `PUBLIC_BASE_URL` to `http://localhost[:port]` albo `http://127.0.0.1[:port]` i `NODE_ENV` nie jest `production`
  — ten sam warunek co `SHIPSCOPE_MOCK_DATA`. Wdrożenie na Renderze ma publiczny adres https (inaczej nie działałoby
  logowanie przez GitHub ani bezpieczne ciasteczka), więc tam tryb jest wyłączony. Decyzja zapada raz przy starcie i
  jest przekazywana jawnie; oba procesy logują ją ostrzeżeniem, więc nie da się jej przeoczyć w logach.
- **Tylko pętla zwrotna.** Dopuszczone są wyłącznie nazwy hosta `localhost`, `127.0.0.1` i `::1`; połączenie idzie
  wprost na adres pętli, bez DNS, więc nazwa publiczna wskazująca na 127.0.0.1 (rebinding) nadal jest odrzucana.
  Sieci prywatne (10/8, 172.16/12, 192.168/16), metadane chmury (169.254.169.254), inne adresy 127/8 i http albo inny
  port na publicznym hoście — odrzucane jak dotąd. Bez przekierowań, z limitem czasu i rozmiaru.
- **Tylko odbiornik pdi.** Opcję `loopback` dostają: adres odbiornika przy łączeniu, ping i dostawy do subskrypcji
  należącej do aktywnego połączenia z pdi. Zwykłe subskrypcje zdarzeń i źródła flag z endpointów zostają przy
  pełnych regułach także w trybie lokalnym.
- **Kogo to dotyczy.** Na komputerze dewelopera administrator workspace'u to ta sama osoba, która uruchomiła serwer i
  ma dostęp do pętli zwrotnej tak czy inaczej; tryb nie daje mu nic, czego nie miał.

Testy: `server/test/local-mode.test.js`, `server/test/safe-fetch.test.js` (pętla odrzucana bez trybu, przyjmowana z
nim; adresy prywatne, publiczny http, przekierowanie odrzucone), `server/test/pdi-connection.test.js` (Connect, ping
i dostawa do lokalnego serwera http).

## Content-Security-Policy bez `'unsafe-inline'` (S4)

Każda strona i każdy plik serwowany przez usługę web ma nagłówek z `server/lib/content-security-policy.js`. Skrypty i
style pochodzą tylko z plików tego serwera (`script-src 'self'`, `style-src 'self'`): przeglądarka blokuje skrypt
wpisany w stronę, atrybut `on…=`, blok `<style>` i atrybut `style=`.

### Przed czym to chroni

Treść z Jiry, GitHuba i od nadawców flag (tytuły, nazwy, wiadomości commitów) trafia do znaczników przez szablon
`html`, który ją ucieka. Gdyby gdzieś ucieczka zawiodła, wstrzyknięty znacznik nie uruchomi skryptu ani nie zmieni
wyglądu strony stylem (np. nie przykryje przycisku fałszywym, nie ukryje ostrzeżenia, nie wyciągnie danych selektorem
CSS z obrazkiem w tle). Do S4 `style-src` miał `'unsafe-inline'`, bo szerokości pasków i wysokości kolumn szły w
atrybucie `style`.

### Jak to działa

Rozmiar wyliczony z danych idzie w `data-w` (szerokość w %) albo `data-h` (wysokość w px); `applySizes()` w
`docs/app-html.js` ustawia go przez DOM (`el.style.width`), na co polityka pozwala, bo nie jest to styl wpisany w
znaczniki. `watchSizes()` robi to dla każdego węzła dodanego do strony, przed narysowaniem. Kolory i stałe style to
klasy w `style.css`.

### Jak tego pilnujemy

`server/test/content-security-policy.test.js` sprawdza źródła (strony, skrypty, które budują znaczniki, i strony
renderowane przez serwer), a `browser-test/accessibility.test.js` ładuje dashboard i strony serwera w Chromium z tym
samym nagłówkiem i nie dopuszcza żadnego naruszenia polityki. `browser-test/settings.test.js` (S4b) robi to samo
z Ustawieniami i kreatorem pierwszego uruchomienia, podanymi przez prawdziwy serwer na testowej bazie.

### Czego to nie załatwia

Nie zastępuje uciekania treści: wstrzyknięty znacznik (np. link albo obrazek z `'self'`) nadal by się pokazał. Atrybut
`data-w` z danych jest liczbą przyciętą do 0–100; tekst, który nie jest liczbą, jest pomijany.

## Do zrobienia ręcznie (ustawienia, nie kod)

- Rulesety na tagi `v*` (blokada tworzenia, przesuwania i usuwania poza administratorami) i na `main` (blokada
  force-push i usuwania gałęzi): ustawione, ale **nie egzekwowane** do czasu przejścia na GitHub Pro albo
  upublicznienia repo (sekcja wyżej).
- Limit wydatków na Actions ($0) i pomiar zużycia (Settings → Billing).
- Uprawnienia produkcyjnej GitHub App: tylko odczyt `actions`, `contents`, `deployments`, `metadata` (serwer i tak
  prosi o tokeny tylko z tymi uprawnieniami, `TOKEN_PERMISSIONS` w `server/lib/github-app.js`).
