# Rollout Bot-Modus (K4/K5) auf Prod – Stufe 0 und Freigabe 2 – 2026-12-01

Grundlage: Spec `docs/superpowers/specs/2026-11-17-wunsch-emotes-spec.md`, Abschnitt 12 (Punkte 7 bis 11). Betrieb:
`docs/Operations.md` „Bot account“ und „Automatic token renewal“. Kein Token, kein Secret, keine Kanalkennung in diesem Protokoll.

## Deploy

- Stack von `main` f39505b2 (K5 #520; davor K4 PR 1 #507, PR 2 #518, PR 3 #519; K7a war schon als #506 am 2026-11-24 gemergt).
- **Keine Migration**: die neueste bleibt `AddBotAccount` (Prod seit 2026-11-25).
- Schalter an: `WISHES_ENABLED`, `WISHES_CAPTURE_ENABLED`, `BOT_ACCOUNT_ENABLED`, `BOT_ACCOUNT_RENEWAL_ENABLED`.
  Schlüsselpaar gesetzt (Api öffentlich, Worker privat).

## Erneuerer-Host

- Eigener Host außerhalb des Stacks, eigenes Docker-Netz. Die Host-Firewall verwirft für dieses Netz alle privaten Ziele und den Host selbst.
- Weil die Firewall den lokalen Resolver sperrt, trägt der Container öffentliche DNS-Resolver.
- Datenverzeichnis und Secret-Datei liegen außerhalb jedes Backups, das den Host verlässt.
- `self-check` des Images bestanden.

## Erstes Token

- „Jetzt erneuern“ ist ohne gespeichertes Token gesperrt (`canRequestRenewal` verlangt `tokenPresent`,
  `web/src/app/features/admin/admin-bot-account-view.ts`). Das erste 7TV-Token ging deshalb von Hand über `/admin/bot-account`.
- Version 1 von Hand 18:01 MEZ; „Jetzt erneuern“ als Probe 18:06 erfolgreich, Version 2 noch in derselben Minute vom Worker
  geprüft, Ablauf 2026-12-31. Bot-7TV-ID `01M7XAHYKT63HSZMS71AW0C5TG`.

## Stufe 0 (Spec 12 Punkt 7, AK120): bestanden

| Prüfpunkt | Ergebnis |
|---|---|
| Kuma-Monitor auf `GET /api/health/bot-account` (300 s, 1 Wiederholung, erneute Meldung) mit Telegram | eingerichtet |
| Zustellprobe einmal über eine 404-URL | Meldung kam an |
| Echter Fehlertest: Kopie der Sitzungsdatei mit verfälschtem `persistent`-Cookie (die Datei enthält nur `persistent`, nicht `auth-token` wie im Spectext) über `incoming.json` | „Jetzt erneuern“ → `twitch_login_required` → Endpunkt 503 → Telegram „down“ |
| Original über `incoming.json` zurückgelegt | „Jetzt erneuern“ erfolgreich → Telegram „up“ |
| Uptime-Monitor gestoppt (unabhängiger Heartbeat) | healthchecks.io-Mail und Entwarnung kamen an |

Während aller Stufe-0-Prüfungen war die Pilotliste leer und in keinem Kanal der Bot-Modus aktiv (Admin-Seite: „Kanäle mit Bot 0“). Die erste und einzige Aktivierung erfolgte um 20:10 MEZ, nach Stufe 0 und nachdem die Pilotliste gesetzt war.

Hinweis fürs Runbook: `incoming.json` wird nur zu Beginn eines Ticks (alle 5 min) übernommen, nachdem sie mindestens
1 min unverändert lag. Erst auf die Logzeile „Incoming session file adopted as the active one.“ warten, dann „Jetzt erneuern“
drücken, sonst läuft der Durchgang noch mit der alten Sitzung.

## Freigabe 2 (gestartet 2026-12-01)

- Pilotliste auf genau einen Pilotkanal gesetzt.
- Der Kanalinhaber hat den Bot als 7TV-Editor eingetragen, nur mit „Emote-Sets verwalten“. Die Website wählt „Profil verwalten“
  mit vor; es muss abgewählt werden.
- Der Betreiber hat den Bot-Modus im Dialog ohne Token aktiviert (Weg B2: frisches Lesen zeigt einen nutzbaren Editor).
- Erster echter Wunsch: Kanalpunkte-Einlösung mit 7TV-Link, freigegeben, der Bot hat das Emote um 20:12 MEZ hinzugefügt.
  Die Karte zeigt aktiv, Probezeit, 7 Tage Laufzeit, „Bot entfernt zum Ablauf“.
- Spec Punkt 9 damit erfüllt (Live-Proben AK86 bis AK91 in `docs/nachtlaeufe/live-487-probe-2026-11-24.md`, AK108 in
  `docs/nachtlaeufe/probe-488-ak97-2026-11-29.md`, AK116 in `docs/nachtlaeufe/live-487-renewal-probe-2026-11-28.md` und `docs/nachtlaeufe/live-487-renewal-2026-11-28.md`, Fall 2 und Teil 2, R4 bis R7).

## Punkt 10: Endweg eines Bot-Wunsches (abgeschlossen 2026-12-05, mit Abweichung)

Die Spec verlangt, einen Wunsch mit 7 Tagen Laufzeit bis zu seinem Ende zu beobachten. Stattdessen hat der Betreiber am
2026-12-05 entschieden, einen zweiten Testwunsch mit **2 Tagen** Laufzeit zu zählen. Er wurde am Abend des 2026-12-01 im
Pilotkanal angelegt; der Bot hat das Emote zum Ablauf selbstständig aus dem Set entfernt, und die Wunschkarte steht jetzt
unter „Beendet“. Die genauen Zeitpunkte von Anlegen und Entfernen sind nicht protokolliert (Zeitpunkte nicht protokolliert).

Das ist ein **Verzicht des Betreibers auf die Bedingung „7 Tage“** aus der Abschlussliste der Spec (Abschnitt 12, Punkt 10),
keine gleichwertige Abdeckung. Die Spec selbst bleibt unverändert; der Verzicht steht hier und in DECISIONS (2026-12-05).

- **Belegt:** automatische Entfernung durch den Bot zum Ablauf; die Karte steht unter „Beendet“.
- **Nicht belegt:** ein volles 7-Tage-Nutzungsfenster. Bei eingeschaltetem Schutz beginnt das Bewertungsfenster beim
  späteren von Wunschstart und sieben Tagen vor der Bewertung (Spec E4, E5); ein 7-Tage-Wunsch prüft also ein anderes
  Fenster und Mittel, und eine andere Zähllücke könnte zu „vorgelegt“ statt zur Entfernung führen.
- Der 7-Tage-Wunsch vom 2026-12-01 läuft weiter und endet voraussichtlich um den 2026-12-08; er ist eine zusätzliche
  Beobachtung, keine Bedingung mehr.

## Pilotliste geöffnet und Datenschutztext (2026-12-05)

- Der Betreiber hat `WISHES_PILOT_CHANNEL_IDS=*` auf Prod gesetzt und neu ausgerollt (keine Migration, kein neues Image).
  Geprüft: `GET /api/channels/<anderer Kanal>/wishes/bot` für einen Kanal, der nie auf der Pilotliste stand, liefert
  `available: true`, `listed: true`, `canActivate: true`. Das ist **API-seitig geprüft**; der Worker liest dieselbe
  Stack-Variable (`Wishes__PilotChannelIds` in Api und Worker) und der Stack wurde neu ausgerollt, eine Aktivierung
  außerhalb der bisherigen Liste steht aber noch aus. Der Bot-Modus ist damit für alle Kanäle freigegeben.
- Die Datenschutzerklärung (de/en, Betreibertext außerhalb dieses Repos) nennt jetzt, dass die Aktivierung des Bot-Modus
  die Twitch-Nutzer-ID und den Login-Namen der aktivierenden Person speichert
  (`ChannelWishSettings.BotModeActivatedByTwitchUserId`, `BotModeActivatedByLogin`), bis der Bot-Modus ausgeschaltet wird;
  bei Kontolöschung werden sie durch einen Platzhalter ersetzt. Hochgeladen und über `GET /api/legal/privacy/de|en` geprüft.

## Punkt 11: Doku (mit dem Abschluss-PR erledigt)

DECISIONS, Operations.md, CLAUDE.md (Umsetzungsstand) und Backlog `A18` sind nachgezogen. `Architectur.md` und `PRODUCT.md`
beschreiben den Bot-Modus nicht als Pilot und blieben unverändert.

## Offen

Aus Spec Abschnitt 12 nichts mehr (Punkt 10 per Verzicht, s. oben). Als Beobachtung: der 7-Tage-Wunsch (Ende um den
2026-12-08, ein abweichendes Ergebnis wäre ein neuer Befund, kein Gate) und die erste Aktivierung außerhalb der bisherigen
Liste (Worker-Seite der offenen Pilotliste).
