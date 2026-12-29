# ServiceNow Watcher (Edge)

Co kilka minut sprawdza wybrane listy ServiceNow (jedną lub wiele, także z różnych adresów) na Twojej zalogowanej sesji i pokazuje zgłoszenia w stanie **Pending Dispatch** / **Assigned**. Każde możesz odhaczyć. Na ikonie widać licznik, a nowe zgłoszenie wywołuje powiadomienie.

## Instalacja
1. Rozpakuj ZIP do folderu, którego nie usuniesz (np. `Dokumenty\sn-watcher`).
2. W Edge wejdź na `edge://extensions`.
3. Włącz **Tryb dewelopera** (lewy dolny róg).
4. Kliknij **Załaduj rozpakowane** i wybierz rozpakowany folder.
5. Same otworzą się ustawienia. Wpisz adres ServiceNow (np. `https://firma.service-now.com`) i kliknij **Zapisz i sprawdź teraz**.
6. Przypnij ikonę: puzzle obok paska adresu → oko przy „ServiceNow Watcher”.

Musisz być zalogowany do ServiceNow w tym samym Edge. Rozszerzenie nie zna Twojego hasła, korzysta z sesji przeglądarki.

## Wiele stron
- W ustawieniach kliknij **+ Dodaj stronę**, wklej link do listy i kliknij **Zapisz i sprawdź teraz**. Każda strona ma własną nazwę, filtry i przełącznik.
- W okienku zgłoszenia są pogrupowane według stron. To samo zgłoszenie na dwóch listach pokazuje się raz.
- Błąd jednej strony nie zatrzymuje pozostałych. Na ikonie widać wtedy licznik z wykrzyknikiem, np. `3!`.
- Z każdej strony pobieranych jest do 2000 pozycji. Gdy lista jest dłuższa, zobaczysz ostrzeżenie; zawęź wtedy filtr.
- Obsługiwane są tylko strony ServiceNow.

## Aktualizacja z wersji 1.3
Podmień pliki w tym samym folderze i kliknij ⟳ przy rozszerzeniu w `edge://extensions`. Nie usuwaj rozszerzenia: dotychczasowe ustawienia i odhaczenia przejdą na pierwszą stronę.

## Ustawienia strony
- **Link do listy (najprościej)**: ustaw w ServiceNow listę z filtrami, skopiuj adres z paska i wklej. Potem kliknij **Wczytaj z linku**, a na koniec **Zapisz i sprawdź teraz**. Działają linki klasyczne (`…_list.do?sysparm_query=…`) i z nowego interfejsu (`/now/nav/ui/classic/…`). Linki z Workspace nie działają, bo nie zawierają filtrów.
- **Tabela**: domyślnie `wm_task` (zadania Field Service, w których występują stany Pending Dispatch i Assigned). Dla incydentów wpisz `incident`, dla zadań katalogowych `sc_task`.
- **Stany**: nazwy dokładnie takie, jak widać w kolumnie State, oddzielone przecinkami.
- **Assignment group / Dispatch group**: nazwy grup po przecinku. Gdy wypełnisz oba pola, rozszerzenie pokaże zgłoszenia z dowolnej z tych grup.
- **Filtr**: zawęź do swojej grupy. Ustaw filtr na liście w ServiceNow, kliknij prawym na breadcrumb filtra, wybierz **Copy query** i wklej.
- **Tylko przypisane do mnie**: dodaje warunek Assigned to = ja. Uwaga: zgłoszenia w Pending Dispatch zwykle nie mają jeszcze przypisanej osoby.

## Odhaczanie
- Zaznaczone pole przenosi zgłoszenie do „Odhaczone”. Odznaczenie tam przywraca je na listę.
- Gdy zgłoszenie zmieni stan albo osobę i potem znów trafi do obserwowanego stanu, wróci na listę jako nowe.

## Wykrywanie awarii
- Przy każdym sprawdzeniu rozszerzenie sprawdza też, czy strona działa. Po pierwszym błędzie ponawia próbę po ok. 30 sekundach.
- Wygasła sesja: powiadomienie od razu. Inny błąd: po dwóch nieudanych próbach z rzędu. Przypomnienie co 10 minut, a na koniec informacja, że znów działa.
- Zapytanie bez odpowiedzi jest przerywane po 20 sekundach.
- Gdy Edge jest zamknięty albo komputer śpi, rozszerzenie nie działa i nie może o niczym powiadomić.

## Sesja
- **Podtrzymuj sesję** (osobno dla każdej strony, domyślnie wyłączone dla nowych): co 10 minut rozszerzenie po cichu wczytuje stronę ServiceNow, żeby sesja nie wygasła z bezczynności.
- **Automatyczne logowanie**: gdy sesja jednak wygaśnie, rozszerzenie otwiera ServiceNow w karcie w tle. Jeśli logujesz się przez konto firmowe (SSO) i to logowanie jest jeszcze ważne, sesja odnowi się sama, a karta się zamknie. Gdy trzeba wpisać hasło albo kod MFA, karta zostaje otwarta i dostajesz powiadomienie. Rozszerzenie nie zapisuje i nie wpisuje haseł.
- Jeśli firma ustawiła sztywny maksymalny czas sesji, rozszerzenie go nie obejdzie i co jakiś czas trzeba będzie zalogować się ręcznie.

## Gdy pojawia się „!” albo „Brak sesji”
Otwórz ServiceNow w Edge, zaloguj się i kliknij ⟳ w okienku rozszerzenia.

## Gdy pojawia się „Brak uprawnień (błąd 403)”
Sesja działa, ale Twoje konto nie ma dostępu do tej tabeli przez API. Sprawdź nazwę tabeli albo zapytaj administratora ServiceNow.
