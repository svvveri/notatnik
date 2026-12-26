# Trwałe logowanie Notatnika — kroki właściciela

## Co już jest w kodzie

- Notatnik nadal używa tego samego OAuth client ID i zakresu `drive.file`. Nie tworzy nowego projektu ani klienta OAuth.
- Jednorazowe parowanie urządzenia przechowuje Google refresh grant zaszyfrowany na serwerze. Mac i iPhone mają osobne klucze urządzeń w IndexedDB.
- Notatnik nie tworzy nowego folderu ani pliku `teksty.json` w trybie trwałym. Jeśli serwer lub klient nie potwierdzi dokładnie jednego prywatnego `!Teksty/teksty.json`, synchronizacja zatrzymuje się z zachowaniem lokalnej kopii i oczekujących zmian.
- Tryb trwały zaczyna działać dopiero po skonfigurowaniu backendu i ustawieniu jego adresu w `config.js`. Pusta konfiguracja nadal korzysta z obecnego Google Identity Services.

## Konfiguracja Google Cloud wymagana od właściciela

Tych kroków nie wykonano w tej zmianie.

1. W istniejącym projekcie OAuth Notatnika i w tym samym kliencie internetowym zachowaj dotychczasowy client ID, JavaScript origin `https://svvveri.github.io` i zakres Drive `https://www.googleapis.com/auth/drive.file`. Backend prosi dodatkowo o OIDC `openid email`, tylko by zweryfikować konto właściciela; nie dodaje szerszego zakresu Drive.
2. Do tego klienta dodaj jeden dokładny redirect URI: `https://<kanoniczny-adres-usługi>/oauth/callback`. Użyj kanonicznego URL usługi Cloud Run, nie automatycznego aliasu domeny.
3. Właściciel sam sprawdza ekran zgody, konto, tryb publikacji i komunikat Google. Przy ekranie consent wyłącz Consent-O-Matic w samym PWA, jeśli automatyzacja formularza zakłóca akceptację. Nie rozszerzaj zakresu Drive.
4. Tryb Google OAuth „Testowanie” ogranicza trwałość refresh tokena (zwykle do 7 dni). Właściciel ocenia i zatwierdza przejście ekranu zgody do „Produkcja”, jeśli oczekuje dłuższego działania. To wymaga świadomej decyzji właściciela; kod nie zmienia ustawień Google.
5. Sekret istniejącego klienta internetowego wprowadź bezpośrednio do Secret Managera/backendu. Nie wysyłaj go w czacie i nie zapisuj w publicznym repo. Osobno ustaw backendowe: `NT_GOOGLE_CLIENT_ID`, `NT_GOOGLE_CLIENT_SECRET`, `NT_OWNER_EMAIL`, `NT_ENCRYPTION_KEY` (32 losowe bajty zakodowane base64), `NT_PAIRING_CODE` (osobny losowy kod, minimum 20 znaków), `NT_BASE_URL` (kanoniczny pełny URL usługi) i `NT_APP_ORIGIN=https://svvveri.github.io`.

## Backend i kolejność aktywacji

Kod serwera leży w `backend/`. Zasoby planowane są jako oddzielna usługa Cloud Run, osobne konto usługi, własna kolekcja `notatnik-auth-v1` w Firestore oraz osobne sekrety. Nie współdzielą kolekcji, tokenów ani klucza szyfrującego Rozliczeń. Sam kod nie tworzy zasobów ani nie wdraża usługi.

1. Najpierw właściciel wybiera istniejący projekt GCP do hostowania backendu, sprawdza koszty, włącza wymagane API i przygotowuje sekrety oraz konto usługi. Cloud Run, Firestore, Secret Manager i logowanie mogą generować koszty; nie ma gwarancji 0 zł. Bez tej osobnej decyzji niczego nie wdrażaj.
2. Wdróż backend i sprawdź `/health` oraz callback w izolowanych mock testach. Potwierdź dokładny redirect URI, `NT_BASE_URL` i że sekrety wskazują wyłącznie na klienta Notatnika.
3. Dopiero po sprawdzeniu backendu ustaw jego kanoniczny URL jako `durableBackend` w `config.js`. Nie scalaj/publikuj frontendowego przełączenia przed działającym backendem.
4. Właściciel przekazuje `NT_PAIRING_CODE` bezpiecznie i poza repo. Na każdym urządzeniu wpisz go raz w pole „Kod konfiguracji” i wybierz „Połącz z Google”; pole jest czyszczone po wysłaniu. Backend odrzuca brakujący lub błędny kod przed zapisem próby. Kod nie trafia do URL, nie jest logowany ani utrwalany przez frontend. Potem właściciel wybiera konto i potwierdza zgodę Google; backend nadal weryfikuje zweryfikowany adres i tożsamość właściciela. Nie kopiuj kodu OAuth.
5. Najpierw sprawdź odczyt istniejącego pliku. Zapis produkcyjny nie należy do tej zmiany; nie twórz testowego wpisu w danych Veri. Jeśli plik nie zostanie rozpoznany albo pozostaną oczekujące edycje, zatrzymaj migrację i zachowaj stary PWA oraz lokalny cache.

## Walidacja lokalna

`cd backend && npm test` używa tylko neutralnych wartości technicznych oraz mocków OAuth/Firestore. `node test-durable-pwa.cjs` otwiera `index.html` w Chromium, mockuje backend i Drive, sprawdza kod parowania, odtworzenie klucza po restarcie, brak utrwalenia kodu/tokenu, scalenie lokalnej kolejki z istniejącym plikiem i brak tworzenia pustej bazy. Żadne testy nie łączą się z kontem właściciela ani z jego Dyskiem.
