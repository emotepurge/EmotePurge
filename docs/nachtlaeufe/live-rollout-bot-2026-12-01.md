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

## Offen

- **Punkt 10** (Entfernen oder Vorlegen zum Ablauf): Prüfung am oder nach 2026-12-08.
- **Punkt 11**: vollständige Doku-Aktualisierung (Architectur.md, PRODUCT.md, DECISIONS) in einem späteren PR.
