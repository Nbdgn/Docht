# Docht – Musteratlas für BTC- und ETH-Perps

Chrome-Erweiterung (Manifest V3, Side Panel) und normale Browserseite. Zeigt den aktuellen
Kerzenchart, erkennt drei Musterfamilien (je Long/Short) und stellt ähnliche historische Fälle
daneben – ausgewählt nur mit Daten bis zum damaligen Entscheidungszeitpunkt.

## Starten als Browserseite
    cd docht
    python3 -m http.server 8080
Dann http://localhost:8080/app.html öffnen. `?offline` erzwingt die mitgelieferten Daten.

## Als Erweiterung laden
1. Chrome → `chrome://extensions` → oben rechts **Entwicklermodus** an.
2. **Entpackte Erweiterung laden** → Ordner `docht` wählen (der mit `manifest.json`).
3. Puzzle-Symbol → Docht anpinnen → Klick öffnet den Seitenbereich neben Phantom.

Berechtigungen: nur `sidePanel` und Zugriff auf `https://api.hyperliquid.xyz/*`.

## Daten
- Live: `POST https://api.hyperliquid.xyz/info` (`candleSnapshot`), Kontrakte BTC-USD / ETH-USD Perpetual.
  Laut Doku nur die letzten 5000 Kerzen je Intervall.
- Mitgeliefert: `data/dataset.js`, echte abgeschlossene Kerzen (15m/1h/4h), Abrufzeit im Feld `meta.fetchedAt`.
  Neu laden: `python3 tools/fetch_dataset.py && node tools/curate.mjs`.
- Funding: live über `metaAndAssetCtxs` + `fundingHistory`, mitgeliefert stündlich in `data/funding.js`.
  Als Merkmal „Funding Ø 8 h“ im Matching – nur Stunden, die zum Entscheidungszeitpunkt feststanden.
- Open Interest: nur live (`metaAndAssetCtxs`). Die API hat keine OI-Historie; Docht speichert
  lokal alle 10 Minuten einen Wert, solange die App offen ist, und zeigt daraus die Veränderung.

## Tests
    node --test tests/unit.test.mjs   # Regeln, keine Zukunftsdaten im Matching
    node tests/e2e.mjs                # kompletter Ablauf im Chromium + als Erweiterung

## Aufbau
- `src/patterns.js` Regeln (bekommt nur Kerzen bis zur Entscheidung)
- `src/library.js` Fallsammlung, `src/match.js` Ähnlichkeit (ohne Ausgang)
- `src/outcome.js` Verlauf danach – nur für Aufdecken, Üben, kuratierte Beispiele
- `src/chart.js` Canvas-Kerzenchart, `src/main.js` Oberfläche

## Neu in 0.3
- Musterkarte: getestete Marke (lokales vs. 7-Tage-Tief/-Hoch), Bestätigung vor X abgeschlossenen Kerzen
  mit Datum, Bewegung seit dem Bestätigungs-Schluss, Abstand zur Marke separat; Bruch/Rückeroberung/
  Bestätigung im Chart (gleiche Kerze = eine Beschriftung). Die laufende Kerze bestätigt nie.
- Keine Spoiler vor dem Aufdecken; Gegenüberstellung der Ausgänge erst, wenn alle Fälle aufgedeckt sind.
- Üben: „Marke hält / bricht / unklar“ und „Selbst markieren“ (Linie + Bestätigungskerze) mit Vergleich zur Regel.
- Vergleichskarten: ein Satz „Gleich“, ein Satz „Anders“ aus Merkmalen vor der Entscheidung.
- „Meinen Plan testen“: Einstieg/Stop/Ziel per Tap oder Eingabe, Margin/Hebel, Gebühren, Liquidation (geschätzt),
  Versuche werden vor dem Aufdecken gespeichert; Änderungen danach zählen als neuer Versuch.

## Neu in 0.4
- Chat unten rechts (Sprechblase): Text jederzeit, Diktat auf Deutsch per Klick (Chrome Web Speech; Audio geht zur
  Umwandlung an Google-Server, Docht speichert nichts). Transkript ist vor dem Senden editierbar.
  Mikrofon im Seitenbereich gesperrt? „Zugriff in neuem Tab erteilen“ öffnet app.html#mic.
- Satzverständnis regelbasiert (src/nlu.js), keine externe KI. Alle Zahlen aus Code: Positionsrechnung und
  Regelprüfung (src/rules.js), historische Bilanz (src/history.js) – dieselbe Funktion für Karte und Chat.
- Regel-Check mit editierbaren Regeln (Trend 4h, Musterbestätigung, max. Verlust inkl. Gebühren, max. Gebühren in R,
  Abstand Liquidation, Tageslimit nur aus erfassten Trades, Ereignissperren). Vorschläge gelten erst nach Auswahl.
- Historische Bilanz des Standardplans auf der Musterkarte: Fallzahl, Testzeitraum, Ziel-vor-Stop mit Nenner,
  Ø Netto-R, offene und uneindeutige Fälle getrennt.

## Neu in 0.5 – „Warum bewegt sich der Kurs gerade so?“
- Chatfragen wie „Warum schießt BTC gerade hoch?“, „Was war bei diesem Dip los?“ (Kerze antippen), „Gibt’s News dazu?“.
- Bewegung aus Hyperliquid-Kerzen: 1m (ca. 3,5 Tage), sonst 5m (ca. 17 Tage), sonst 15m/1h. Beginn per Knick-Suche,
  Volumen gegenüber den 24 h davor, Vergleich mit ETH bzw. BTC. Die Formulierung der Frage gibt die Richtung nicht vor.
- Quellen (nur in der Erweiterung, Feeds erlauben kein CORS): Federal Reserve (offiziell, RSS), CoinDesk, Cointelegraph,
  Decrypt (RSS), GDELT (Suche). BLS blockiert automatische Abrufe. Keine öffentlichen Liquidationsdaten → kein „Squeeze“-Urteil.
- Auslöser nur, wenn eine marktbewegende Meldung bis 30 min (offiziell 60 min) vor dem Beginn kam. Kursberichte zählen nicht.
  Ereigniszeit schlägt Veröffentlichungszeit; fehlt sie, bleibt die Zuordnung offen. Kopien derselben Meldung zählen einmal.
- Status: Quellen nicht erreichbar / Zeitraum nicht abgedeckt / geprüft, nichts gefunden – getrennt ausgewiesen.
- Übungsmodus: vor dem Aufdecken nur Meldungen bis zum Entscheidungszeitpunkt.
- Tests mit TESTDATEN: tests/fixtures/why-testdata.mjs, tests/e2e-why.mjs.

## iPad / Safari (Web-App, ab 0.6)
- Docht läuft als Web-App auf GitHub Pages: `https://nbdgn.github.io/docht/`
- iPad: in Safari öffnen → Teilen → „Zum Home-Bildschirm“. Dann Docht und Phantom per Split View nebeneinander.
- Nachrichten: GitHub Actions ruft die Feeds alle 30 Minuten ab (`tools/fetch-news.mjs`) und legt sie unter `news/`
  neben die App. Docht zeigt den Nachrichtenstand an; ist er älter als eine Bewegung, sagt Docht das.
- Offline-Speicher per Service Worker (`sw.js`), nur über https aktiv.
- Kurse kommen live direkt von Hyperliquid (CORS erlaubt). Diktat: Mikrofon der iPad-Tastatur oder Safari-Spracherkennung.

## Neu in 0.7 – S&P 500
- Dritter Markt: S&P 500 Perpetual (Hyperliquid, XYZ-Markt, HIP-3, API-Name `xyz:SP500`), seit 18.03.2026 handelbar.
- Eigene Marktgruppe: Vergleichsfälle, historische Bilanz und kuratierte Beispiele getrennt von Krypto.
- Gebühren laut offizieller Formel (Growth Mode): Hyperliquid 0,009 % Taker; Phantom-Gebühr 0,05 % angenommen.
- Funding-Normalwert 0,000625 %/h; Hinweis auf US-Handelszeiten (15:30–22:00 Uhr Berlin).
- Warum-Frage: Vergleich mit BTC, Aktienmarkt- und Makro-Meldungen statt Krypto-Meldungen.
- 0.7.1: Aktien-Nachrichten für den S&P 500 – Google News (Suche „S&P 500“, mit Originalquelle) und BEA (offizielle US-Wirtschaftsdaten: BIP, PCE-Inflation). Quellen werden je Markt abgefragt.

## Neu in 0.8 – wie Phantom: Euro, deutsche Zeit, LIVE

- **Euro:** Preise werden standardmäßig in € angezeigt (Umschalter € / $ oben). Umgerechnet mit dem EUR/USD-Kurs von Hyperliquid (Markt `xyz:EUR`), alle 15 s aktualisiert. Intern rechnet Docht weiter in USD. Phantom nutzt evtl. eine andere Kursquelle – Abweichungen von wenigen Euro sind möglich.
- **Preise eingeben:** Im Chat und im Plan-Test gelten Preise ohne Einheit in der Anzeigewährung. „Dollar“ oder „Euro“ hinter einer Zahl gilt für alle Preise der Nachricht.
- **Deutsche Zeit:** Alle Uhrzeiten in Europe/Berlin, unabhängig von der Geräte-Einstellung.
- **LIVE:** wie Phantom „LIVE“ – 1-Minuten-Kerzen der letzten 60 Minuten, Prozent = Veränderung in diesen 60 Minuten. Die Muster-Erkennung darunter läuft auf 15m-Kerzen weiter.
