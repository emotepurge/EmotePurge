# CLAUDE.md

Schneller Einstieg für Claude Code. Drei Dokumente daneben, alle verbindlich:

- **[docs/Architectur.md](docs/Architectur.md)** — die vollständige Spezifikation (Module A–D, DB-Schema, Docker-Topologie, Kommunikationsfluss). **Bei Architektur-Fragen zuerst dort lesen.**
- **[docs/DECISIONS.md](docs/DECISIONS.md)** — die vollständige Historie aller Architektur-/Infrastruktur-Entscheidungen, absteigend nach Datum, jeder Eintrag mit `**Betrifft:**`-Zeile. Durchsuchbar per `grep <dateiname> docs/DECISIONS.md`. **„Warum ist X so gebaut?"** steht dort, nicht hier.
- **[docs/Feature-Ideen-2026-08-01.md](docs/Feature-Ideen-2026-08-01.md)** — der Produkt-Backlog (Ideen `A1`–`A17`, `B1`–`B10`, plus eine begründete „würde ich nicht bauen"-Liste). Der Umsetzungsstand steht in der Tabelle oben im Dokument und in einer Statuszeile je Idee. **„Was bauen wir als Nächstes?"** und **„haben wir das schon?"** stehen dort. Wer eine Idee umsetzt, pflegt ihre Statuszeile im selben Commit (analog Regel 3).

## Projekt-Überblick

Emote Purge: plattformübergreifende Webanwendung zur Analyse, Community-Bewertung und Bereinigung von 7TV-Emote-Sets auf Twitch. .NET 10, Clean/Layered Architecture, PostgreSQL (EF Core) als Single Source of Truth, Redis Pub/Sub zur Entkopplung von API und Worker, Angular 22 als Frontend. Produktion läuft auf `emotepurge.app` (VPS, GHCR-Images + Portainer-Stack).

## Umsetzungsstand

| Modul | Inhalt | Stand |
|---|---|---|
| **1 / A** | Chat-Analytics & Live-Synchronisation: Channel-Join/Leave über Redis, anonymes Twitch-IRC, hybrider 7TV-Sync (EventAPI-WebSocket-Live-Deltas hinter Feature-Flag + periodischer REST-Vollsync als Reconciliation), Chat-Matching + 30-Sekunden-Batch-Flush, Worker-Health | ✅ vollständig |
| **B** | Twitch-OAuth-Login (Cookie-Session, kein JWT), Live-Rollenprüfung (Admin-Allowlist / Broadcaster / Live-Moderator / 7TV-Editor), serverseitig wirksames Logout | ✅ vollständig |
| **C** | Voting Engine: `VoteSession`/`Vote`, rollengesteuerte Abstimmung, Score = Keep-Votes − Delete-Votes (Chat-Nutzung ist bewusst **kein** Bestandteil, nur Manager-Kontext neben der Karte — s. DECISIONS „kein Rückweg von Chat-Nutzung in den Beliebtheits-Score") | ✅ vollständig |
| **D** | Angular-Frontend: Login, Übersicht, Usage-Stats-Grid, Voting-UI, 7TV-Mass-Delete-Engine, i18n (de/en), Pagination | ✅ vollständig |
| **Admin** | Globaler Admin-Bereich (`/admin/*`, Allowlist `Auth:AdminTwitchUserIds`, Login-Liste nur als Übergang): Monitoring, Channel-Liste inkl. Resync/Purge, Nutzerliste inkl. Session-Revoke und Rollen-Cache-Invalidierung, Audit-Log (`AuditLogEntry`), eigener SSE-Stream. Dashboard Schnitt A (#381): Aktivitätsverlauf (beobachtete Live-Channels/Tag, 30 Tage/90 Tage/13 Monate) und Rate-Limit-Ausnahmen exception-first mit 24-h-Trend und Details-Dialog auf `/admin/monitoring`; Schnitt B (Last und Arbeit): elf Small Multiples auf gemeinsamer Zeitachse; 1 h/24 h aus Rohsamples (Buckets 1/5 min), 7 d/30 d/90 d/13 Monate aus den Stunden-Rollups; Zählbeginn auf Prod 2026-10-11 18:47 CEST; 30/60 s Cache mit Single-Flight und seriellem Neuaufbau-Gate (bei Stau 503 + `Retry-After`); Log-Viewer (#383): `/admin/logs` mit Filterzeile, Histogramm, Facetten, gespeicherten Filtern und Live-Updates, dazu die Fehlerzeile auf `/admin/monitoring`; die Erfassung in Postgres liegt hinter `LogCapture:Enabled` (`LOG_CAPTURE_ENABLED`), seit 2026-10-17 auf Prod live, die Erfassung ist an (Migration `AddLogCapture` angewendet, das Backup-Skript des Hosts schließt die Log-Daten aus, der Datenschutztext nennt die Erfassung) — s. [docs/Operations.md](docs/Operations.md) „Log viewer“; Join-Fehler-Erkennung (#516): der Worker erkennt und meldet fehlgeschlagene Channel-Joins (`GET /api/health/channels`, zweiter Uptime-Kuma-Monitor, Kapazitätsbalken gegen `MaxActiveChannels` auf `/admin/monitoring`) — s. [docs/Operations.md](docs/Operations.md) „Channel join health“ | ✅ vollständig |
| **E** | Launch-Vorbereitung: Ressourcenlimits, Container-Healthchecks (S3-35), Log-Aggregation/Alerting (S3-36), Rechtstexte | ✅ vollständig — technische Seite seit 2026-08-05 komplett: Ressourcenlimits (S2-21), Migration-Fail-Fast (S3-34), getrennte Dev-Compose-Namen (S3-38), payloadfreier `GET /api/health` mit 503-Semantik + Container-HEALTHCHECKs (Z1/S3-35), Monitoring-Kette Uptime Kuma + Telegram + Backup VPS→NAS→OneDrive + Log-Rotation (S3-36, VPS-Härtung), CI-/Lieferkette (SHA-Pins, Dependabot, schlanke Docker-Kontexte, AGPL-3.0-LICENSE), Kuma-Monitor auf `/api/health` seit 2026-09-04. **Seit 2026-09-24 sind auch die Rechtstexte live:** Impressum und Datenschutzerklärung (de/en, #247) lesen operator-eigenes Markdown aus einem read-only gemounteten Verzeichnis (`Legal:ContentPath`, s. [docs/Operations.md](docs/Operations.md) „Legal pages"), die Löschfristen aus `RetentionPolicy` sind scharf geschaltet (`RETENTION_ENFORCE=true`, #244), und das Kontaktformular (#262, providerneutrales SMTP) ist die zweite elektronische Kontaktmöglichkeit nach § 5 DDG. **`robots.txt` bleibt bewusst gesperrt** (Betreiberentscheidung 2026-09-24, s. `PRODUCT.md` Brand Commitment 5 „Erklären statt verkaufen") — das Öffnen ist keine Launch-Voraussetzung mehr, sondern eine eigene, spätere Produktentscheidung. Seit 2026-10-08 sind die Nachläufer #243 (Selbstlöschung, live seit 2026-10-03) und #260 (Harness respektiert die Ausschlussliste, #334) erledigt; #245 (Broadcaster-Selbstbereinigung mit DB-Sperre, Admin-Allowlist per Twitch-ID) ist auf dem Branch `feat/245-broadcaster-self-purge` umgesetzt und nach dem Merge deploybar (Deploy-Datum offen; unabhängig vom #69-Folgeentscheid, Migration `AddBroadcasterChannelLocks` von Hand vor den Images, `ADMIN_TWITCH_USER_IDS` setzen — s. docs/Operations.md „Deploying this feature") |
| **Chat-Log-Backfill** (Epic #346) | Channel-Manager füllen die Tage vor dem Zählbeginn aus einem Chat-Archiv (`logs.cyex.app`): je Lauf 1/3/6 Monate für ein gewähltes 7TV-Set, `ChatLogBackfillWorker` arbeitet die Warteschlange wochenweise ab, importierte Zeilen tragen `UsageStat.Source = 1`, die Nutzungsseite nennt den importierten Bereich samt Quellenlink (Coverage pro Set). Settings-Tab im Channel-Workspace. Manager können die importierten Daten eines Kanals im Settings-Tab wieder entfernen (#384, gemergt und deployt). **Hinter `ChatLogBackfill:Enabled` (Default `false` für andere Betreiber)**; auf Prod an seit 2026-10-17 (`CHAT_LOG_BACKFILL_ENABLED`), Epic #346 geschlossen — Einschalten, Rollback-Reihenfolge und Konfiguration in [docs/Operations.md](docs/Operations.md) „Chat-log backfill“ | ✅ umgesetzt 2026-10-09, auf Prod an seit 2026-10-17 (Spec: `docs/superpowers/specs/2026-10-09-chat-log-backfill-spec.md`) |
| **Emote-Slots** (Epic #365) | Gezählt wird der Set-Eintrag (Slot), nicht die 7TV-Emote-ID: ein Emote unter zwei Aliasen ist zwei Slots, Nutzung je Slot (`UsageStats.SlotId`), Slot-Reconcile im REST-Vollsync und Slot-Deltas über die EventAPI, Mehrfach-Slot-Karten mit eigenem Hinzufügedatum, Löschen und Restore je Eintrag, Backfill-Snapshot je Slot. Drei Migrationen (M1–M3) liefen als eigene Fenster. **Phase 1 live seit 2026-10-13 17:27 UTC** (Schalter `SevenTv:SlotReconcile:Enabled` an); **Teil B (#379) entfernt den Schalter und alle Aus-Zweige** — Variable wird ignoriert, keine Migration, zeilenlose Seeds per Runbook-SQL (`EmoteSlotRollbackSql`). **Teil B seit 2026-10-17 auf Prod deployt** (main 1f4db8f4). Das Rollback-Fenster läuft bis zum ersten Deploy nach #379, der eine Migration mitbringt, und mindestens 14 Tage (frühestens etwa 2026-10-31); danach folgt das Aufräumen: Compose-Mapping und Operations-Hinweis entfernen, die Portainer-Variable `SevenTv__SlotReconcile__Enabled` löschen. Bis dahin: Rollback auf ein Image vor Teil B nur mit dem Compose-Mapping (Default `true`) und `printenv`-Prüfung — Upgrade, Zulassungsfolge und Rollback in [docs/Operations.md](docs/Operations.md) „Upgrade and rollback (#379, part B)“ | ✅ live (Teil B seit 2026-10-17), Aufräumen nach dem Rollback-Fenster offen (Spec: `docs/superpowers/specs/2026-10-10-emote-slots-spec.md`, Plan: `docs/plans/Plan-379-Emote-Slots-Rollout.md`) |
| **Wunsch-Emotes** (Epic #481) | Ein Kanal wünscht sich ein 7TV-Emote auf Zeit im Set; der Server gleicht Wünsche zustandsbasiert mit den Slots ab. **K1 Backend-Kern (#483, PR #492), K2 Ablauf-Lauf (#484, PR #493), K3 Verwalter-UI (#485, PR #494) und K6 Chat-Erfassung (#486, PR #495) gemergt und seit 2026-11-20 auf Prod live, beide Schalter an** (`WISHES_ENABLED`, `WISHES_CAPTURE_ENABLED` als gemeinsame Stack-Variablen für Api und Worker; Migrationen `AddWishes` und `AddWishCapture` angewendet; Datenschutztext ergänzt). K2: `WishExpiryWorker`, `WISHES_EXPIRY_INTERVAL_MINUTES` (nur Worker). K3: Tab „Wünsche“, Abschnitt im Settings-Tab, Seite `my-wishes`, Zähler in der Kopfzeile, Hinzufügen und Entfernen über die Browser-Engine. K6: Kanalpunkte-Einlösungen mit Texteingabe über den IRC-Tag `custom-reward-id` (Belohnung anlernen, Link oder Name aus dem Text, offene Wünsche mit Zuordnung, Freigabe/Ablehnen/Lösen, Erfassungslücken als Näherung, Monitoring-Zeile), sechzehnter Hosted Service `WishCaptureWorker`; der Worker ist für die Erfassung maßgeblich; Live-Verifikation in `docs/nachtlaeufe/live-486-2026-11-20.md` (AK70 bestanden). Betrieb, Ein- und Abschalten: [docs/Operations.md](docs/Operations.md) „Wish emotes“ und „Chat capture (child 6, #486)“. K4 (#487, Bot-Konto-Backend; PR 1 mit Token, Admin-Seite, Notaus und Migration `AddBotAccount` #507, PR 2 mit Bot-Wunsch-Durchgang im Worker, Kanalrouten und Rückfall #518, PR 3 mit automatischer Token-Erneuerung durch den separaten Dienst `EmotePurge.BotAccountRenewer` außerhalb des Stacks, Maschinenroute, Admin-Seite, Alarm `/api/health/bot-account` #519) und K5 (#488, Bot-Frontend: Aktivierungsdialog mit Editor-Mutation im Browser, Abschnitt „Bot-Modus“ im Settings-Tab, Bot-Zustände auf den Karten; zwei neue Routen und vier Felder am Read, keine Migration; #520) sind gemergt. **Seit 2026-12-01 auf Prod** (main f39505b2, keine Migration): Bot-Konto und Erneuerung an (`BOT_ACCOUNT_ENABLED`, `BOT_ACCOUNT_RENEWAL_ENABLED`), Stufe 0 (Spec Abschnitt 12 Punkt 7, AK120) vollständig bestanden, der Der Bot-Modus ist seit 2026-12-05 für alle Kanäle offen (`WISHES_PILOT_CHANNEL_IDS=*`, keine Migration); Spec Punkt 10 ist per Betreiberverzicht auf die 7 Tage mit einem Testwunsch von 2 Tagen Laufzeit geschlossen (Bot hat zum Ablauf selbst entfernt, Karte unter „Beendet“; ein volles 7-Tage-Nutzungsfenster ist damit nicht belegt; der 7-Tage-Wunsch läuft bis etwa 2026-12-08 als Zusatzbeobachtung weiter), Punkt 11 (Doku) ist mit dem Abschluss-PR erledigt; Protokoll: `docs/nachtlaeufe/live-rollout-bot-2026-12-01.md`. Betrieb, Notaus und Rollback: [docs/Operations.md](docs/Operations.md) „Bot account“ und „Automatic token renewal“. K7a (#500, Löschen beendeter Wünsche, `DELETE …/wishes/{id}`) ist gemergt (PR #506, 2026-11-24); K7b (Erneut auf Zeit) zurückgestellt. Offen: Folge-Issue #496 (P3) | 🟡 K1 bis K6 gemergt und auf Prod live (Bot-Modus seit 2026-12-05 für alle Kanäle offen), K7a gemergt; offen: Handy-Test am echten Gerät (AK45), K7b (zurückgestellt) und Folge-Issue #496 (P3) (Spec: `docs/superpowers/specs/2026-11-17-wunsch-emotes-spec.md`, Pläne: `docs/plans/Plan-483-Wunsch-Emotes-Backend-Kern.md`, `docs/plans/Plan-486-Wunsch-Emotes-Chat-Erfassung.md`) |
| **Review 2026-07-29** | 81 Befunde; Wellen A–E umgesetzt (D am 2026-08-02: Autorisierungs-Tests, Api-Filter-Matrix, Struktur-Test; E am 2026-09-24 mit den Rechtstexten abgeschlossen, `robots.txt` bleibt per Entscheidung zu) — s. [Review-2026-07-29-Umsetzung.md](docs/Review-2026-07-29-Umsetzung.md) | ✅ abgeschlossen |
| **Review 2026-08-01** | Struktur, Formatter-Tooling, Fremd-Wartbarkeit — s. [Review-2026-08-01-Struktur-und-Wartbarkeit.md](docs/Review-2026-08-01-Struktur-und-Wartbarkeit.md) | 🟡 laufend |

## Commands

### Build

```
dotnet build EmotePurge.slnx                              # ganze Solution
dotnet build src/EmotePurge.Api/EmotePurge.Api.csproj      # einzelnes Projekt
```

Solution-Datei ist `EmotePurge.slnx` (neues .NET-10-SDK-Format), keine `.sln`. `dotnet build`/`dotnet sln` funktionieren identisch damit.

### Lokal ausführen (ohne Docker)

```
dotnet run --project src/EmotePurge.Api
dotnet run --project src/EmotePurge.Worker
```

Erwartet Postgres/Redis erreichbar über die in `appsettings.json` hinterlegten `localhost`-Connection-Strings (Default-Credentials matchen `.env.example`: `emotepurge`/`change-me`), z. B. via `docker compose up postgres redis`. Api lauscht lokal per `launchSettings.json` auf `http://localhost:5151` (nicht `8080` — das gilt nur im Container). Login zuerst im Browser: `http://localhost:5151/api/auth/twitch/login` — `join`/`leave` erfordern eine authentifizierte Session.

### Frontend (Angular) lokal ausführen

```
npm --prefix web install     # einmalig
npm --prefix web start       # ng serve mit Dev-Proxy (web/proxy.conf.json, /api -> :5151)
```

Erwartet die Api parallel laufend per `dotnet run --project src/EmotePurge.Api` (Port `5151`) — **nicht** die VS-Code-`Api`-Launch-Config, die hart auf `:8080` bindet und damit den lokal registrierten Twitch-OAuth-Redirect (`http://localhost:5151/api/auth/twitch/callback`) bricht. `ng serve` läuft dann auf `http://localhost:4200`.

#### Auf einem echten Handy testen

**Sobald es um Mobile-Ansichten geht („ich will das auf dem Handy sehen", Touch-/`pointer: coarse`-Verhalten, Sheet-Dialoge), ist das der Startweg — nicht `npm start`:**

```
docker compose up -d postgres redis
dotnet run --project src/EmotePurge.Api --launch-profile lan
__VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS=<eigener-hostname> npm --prefix web run start:lan
```

Das Handy ruft im heimischen WLAN einen eigenen Hostnamen auf, hinter dem ein Reverse Proxy TLS terminiert und an den Dev-Server auf `:4200` durchreicht. Gleiche Datenbank, gleiche Testdaten, Hot Reload, echter Twitch-Login. Die beiden `lan`-Varianten unterscheiden sich vom Alltagsstart nur darin, dass der Dev-Server auf allen Schnittstellen lauscht und die Twitch-Redirect-URI auf den Hostnamen umgestellt ist — **weder `appsettings.Development.json` noch `npm start` sind davon berührt**.

**Der Hostname steht nicht im Repo** (es ist öffentlich, s. DECISIONS 2026-09-10). Das `lan`-Profil setzt nur das Flag `EMOTEPURGE_LAN`; der Hostname selbst liegt in der gitignorierten `src/EmotePurge.Api/appsettings.Lan.json`. Einmalig anlegen:

```
cp src/EmotePurge.Api/appsettings.Lan.json.example src/EmotePurge.Api/appsettings.Lan.json
```

und darin die beiden Platzhalter durch den echten Hostnamen ersetzen. Fehlt die Datei, startet `--launch-profile lan` trotzdem und fällt auf die `localhost`-Redirect-URI zurück — der Login schlägt dann sichtbar fehl, statt still etwas Falsches zu tun. Die Datei ist zusätzlich aus `dotnet publish` und aus dem Docker-Build-Kontext ausgeschlossen, kann also nicht in ein Image geraten. **Der Dev-Server braucht denselben Hostnamen getrennt**, über `__VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS`; `ng serve --allowed-hosts` ist ausdrücklich **nicht** der Weg, weil die Angular-CLI die Option nur als Boolean kennt und damit Vites Schutz gegen DNS-Rebinding ganz abschaltet. Der projektöffentliche Teil steht in [docs/Operations.md](docs/Operations.md); die eigene Netz-Topologie (Proxy-Manager, DNS-Rewrite, Zertifikat) liegt in `infra-docs`.

Es gibt keine Staging-Stage; die Umgebung *ist* die lokale, nur unter anderem Namen erreichbar. Von außen (Mobilfunk) ist sie bewusst nicht erreichbar.

### Tests

```
dotnet test EmotePurge.slnx                # Backend, braucht laufendes Docker (Testcontainers)
npm --prefix web test -- --watch=false     # Frontend Unit (Vitest)
npm --prefix web run e2e                   # Frontend E2E (Playwright, /api/** gemockt)
node scripts/coverage-local.mjs            # Coverage-Vorabschätzung gegen die 80-%-Schwelle
```

**Die E2E-Suite läuft nur, wenn auf `:5151` keine Api lauscht.** Gemockt wird pro Test einzeln; was ein Test nicht mockt, fällt durch den Dev-Proxy. Ist dort nichts, scheitert die Anfrage sofort und die Seite rendert trotzdem — antwortet dort eine echte Api mit `401`, schickt der `apiAuthInterceptor` die App auf die Login-Seite, und ab da findet kein Test mehr seine Inhalte. Das Fehlerbild ist irreführend: rund die halbe Suite fällt mit „element not found" durch, quer über Dateien, die mit der Änderung nichts zu tun haben. Gemessen am 2026-08-07: mit laufender Api 38 von 76 rot in 5 min, ohne sie 76 grün in 52 s. Die Suite ist seither gewachsen — Stand 2026-08-30 sind es **96 Tests in rund 1,5 min**. Die beiden Fälle zum Sync-Fehlergrund (aus #32), die früher je rund 31 Sekunden echt gewartet haben, laufen seit #33 auf Playwrights `page.clock`; die Suite hat damit keine realzeitwartenden Fälle mehr. Wer selbst einen zeitgesteuerten Fall schreibt: `page.clock.install()` **vor** `goto` (sonst rennt die zoneless-Change-Detection gegen die gefälschten Timer), danach `runFor(...)` und nicht `fastForward(...)` — Letzteres feuert jeden fälligen Timer höchstens einmal und macht ein wiederkehrendes Intervall falsch grün. **`install()` hält die Uhr nicht an** — die Zeit läuft danach normal weiter, bis `pauseAt(...)` fällt (Playwright-Doku, `Clock.pauseAt`). Soll Echtzeit während einer Phase keinen Timer auslösen (z. B. eine 200-ms-Verweilzeit beim Scrollen), vorher `pauseAt` aufrufen. Wer gerade [mobil getestet](docs/Operations.md) hat, beendet also erst `dotnet run`.

**E2E-Specs importieren `test`/`expect` aus `web/e2e/support/test.ts`, nie direkt aus `@playwright/test`** (ESLint erzwingt das für `e2e/**/*.spec.ts`). Die reguläre Playwright-Config macht `cdn.7tv.app` für Chromium unauflösbar, die Fixture beantwortet das 7TV-CDN suiteweit mit einem 1×1-PNG und lässt jeden Test scheitern, dessen CDN-Request an allen Stubs vorbei mit `net::ERR_NAME_NOT_RESOLVED` an der Sperre landet; wer andere Bilder braucht oder Requests aufzeichnet, legt eine eigene `page.route` an und antwortet über `fulfillCdnStub` (s. DECISIONS 2026-09-28).

**`scripts/coverage-local.mjs` schätzt vor dem PR, ob die SonarCloud-Quality-Gate reißt.** Es fährt beide Suiten mit Coverage (`--collect:"XPlat Code Coverage;Format=opencover"` bzw. `--coverage --coverage-reporters=lcov` — `dotnet test` allein erzeugt **keine** Coverage-Datei) und rechnet die Quote über die gegen `origin/main` geänderten Dateien. Die Schwelle ist 80 % auf neuem Code, und seit dem 2026-09-06 blockiert sie: `analyze` wartet auf das Gate und ist ein required check (s. DECISIONS). **Die Zahl ist eine dateigenaue Näherung, Sonar misst zeilengenau — und sie ist in _beide_ Richtungen unscharf, ohne Schranke.** Eine einzelne neue Zeile in einer großen, gut gedeckten Bestandsdatei sieht hier gut aus, während Sonar für genau diese Datei 0 % auf neuem Code meldet. Umgekehrt zieht eine schlecht gedeckte Bestandsdatei die Zahl hier nach unten, obwohl die wenigen neuen Zeilen von einem neuen Test voll gedeckt sind und Sonar 100 % zählt. Bei **neuen** Dateien ist die Näherung nah an der Wahrheit, weil dort fast alle Zeilen neu sind; bei kleinen, chirurgischen Änderungen in großen Dateien ist sie am schwächsten. Seit der Frontend-Lauf **alle** Produktivdateien in den Report zwingt, wiegt zudem eine große, ungetestete Datei mit vollem Zeilen- und Zweiggewicht im Nenner, auch wenn nur wenige Zeilen darin geändert wurden — die Gesamtquote fällt dadurch tendenziell strenger aus als Sonars. Lies das Ergebnis als Anlass hinzusehen, nicht als Urteil. `--skip-tests` wertet vorhandene Reports erneut aus, `--frontend-only`/`--backend-only` halbieren die Laufzeit.

Drei Backend-Testprojekte (xUnit):

- **`tests/EmotePurge.Infrastructure.Tests`** deckt `EmotePurge.Infrastructure` ab — Integrationstests laufen per Testcontainers gegen echte, ephemere Postgres-/Redis-Container (kein Mocking von `AppDbContext`/`IConnectionMultiplexer`), reine Logik-Tests (z. B. `EmoteMatchCache`, `SevenTvDispatchParser`, `ChannelAccessService`) ohne Container. Ausschlaggebend für `Unit/` vs. `Integration/` ist allein, ob die Klasse unter Test echte Infrastruktur berührt — `VoteEligibilityService` und `MyChannelsService` nehmen `AppDbContext` und liegen deshalb trotz reiner Entscheidungslogik in `Integration/`.
- **`tests/EmotePurge.Worker.Tests`** ist bewusst container-frei und testet die puren Entscheidungs-/Zustandsklassen der Worker-Transporte (`TwitchReconnectBackoffPolicy`, `TwitchReconnectSignalSlot`, `TwitchWatchdogPolicy`, `SevenTvSubscriptionRegistry`, `SevenTvBackoffPolicy`, `EmoteUsageCounter`).
- **`tests/EmotePurge.Api.Tests`** (seit 2026-08-02) fährt per `WebApplicationFactory` die echte `Program.cs`-Pipeline und prüft die Endpoint-Filter-Matrix (401/403/404/409 plus den 400-Vertrag der Namensvalidierung) an den echten Routen. Ebenfalls container-frei: substituiert werden nur `IChannelAccessService`, `IVoteEligibilityService`, `IChannelService` und `IConnectionMultiplexer` — Letzteres, weil `RequestDelegateFactory` die Handler-Services **vor** der Filter-Pipeline auflöst, ein abgelehnter Request also trotzdem den ganzen Service-Graph konstruiert.

### EF Core Migrationen

`dotnet-ef` ist als globales Tool installiert. Migrationen liegen in `EmotePurge.Infrastructure/Migrations/`, Startprojekt für die Connection-String-Auflösung ist `EmotePurge.Api`:

```
dotnet ef migrations add <Name> --project src/EmotePurge.Infrastructure --startup-project src/EmotePurge.Api
dotnet ef database update --project src/EmotePurge.Infrastructure --startup-project src/EmotePurge.Api
```

#### Prod-Migration (manuell, über SSH-Tunnel)

Migrationen laufen in Produktion **nicht** automatisch beim App-Start — sie werden von Hand nachgezogen, **bevor** die neuen Images deployt werden (additive Migrationen ignoriert das noch laufende alte Image; umgekehrt liefe die neue Api gegen fehlende Spalten). Prod-Postgres ist auf dem VPS nur an `127.0.0.1:5433` gebunden (`docker-compose.prod.yml`), also erst tunneln:

```
ssh -N -L 15432:127.0.0.1:5433 vps
```

`vps` ist der Host-Alias aus `~/.ssh/config` auf der Devbox, und er ist **nicht** nur Bequemlichkeit: seit dem Cloudflare-Umzug (s. DECISIONS 2026-08-29) zeigt `emotepurge.app` auf Cloudflare, nicht mehr auf den Origin — ein `ssh …@emotepurge.app` läuft ins Leere. Der Alias trägt die echte Origin-Adresse und den Benutzer, beides gehört nicht ins Repo.

Dann lokal, in einer zweiten Shell. `--connection` statt einer Umgebungsvariable, damit nichts für spätere lokale Läufe hängen bleibt; in PowerShell **einfache** Anführungszeichen, sonst interpoliert die Shell ein `$` im Passwort:

```
dotnet ef migrations list --project src/EmotePurge.Infrastructure --startup-project src/EmotePurge.Api --connection 'Host=localhost;Port=15432;Database=emotepurge;Username=emotepurge;Password=<PROD-PW>'
dotnet ef database update --project src/EmotePurge.Infrastructure --startup-project src/EmotePurge.Api --connection 'Host=localhost;Port=15432;Database=emotepurge;Username=emotepurge;Password=<PROD-PW>'
```

Erst `list` (zeigt, was `(Pending)` ist — mehr als erwartet heißt: Prod hängt mehrere Feature-Runden zurück, dann vorher die Migrationen durchsehen), dann `update`, dann `list` zur Gegenprobe. Das Passwort steht in der `.env` auf dem VPS und gehört nirgends ins Repo (Regel 17).

### Docker Compose (voller Stack)

```
docker compose up -d --build      # redis, postgres, api, worker
docker compose logs -f api
docker compose down                # -v zum Löschen des Postgres-Volumes
```

Konfiguration über `.env` am Repo-Root (Vorlage: `.env.example`). Der `api`-Build enthält eine `web-build`-Stage (Node), die `web/` baut und das Ergebnis nach `wwwroot/` kopiert — die Angular-App wird direkt von der Api unter `http://localhost:8080/` mitausgeliefert, kein eigener Frontend-Service/Port nötig. Produktion läuft über `docker-compose.prod.yml` (GHCR-Images, s. Architectur.md Abschnitt 6b).

### Backup

`scripts/backup-postgres.sh` plus [docs/Operations.md](docs/Operations.md) — dort stehen Aufrufform, Umgebungsvariablen, Restore-Probe und der Katastrophenfall. Was auf dem **eigenen** VPS einmalig einzurichten ist (Cron, Zielkette, Monitoring), steht nicht mehr im Repo, sondern in `infra-docs`.

## Architektur

Fünf .NET-Projekte plus ein Angular-Workspace. Verweise: `Api`/`Worker` → `Infrastructure` → `Core`; `BotAccountRenewer` → nur `Core` (siehe unten).

- **`EmotePurge.Core`** — Entitäten, Service-**Interfaces**, Messaging-Abstraktion (`IRedisPublisher`/`IRedisSubscriber`), 7TV-/Twitch-DTOs. Hat bewusst **keine** Abhängigkeit auf EF Core, StackExchange.Redis, HTTP-Clients oder ASP.NET Core: die Redis-Interfaces arbeiten mit reinen `string`-Signaturen, die DTOs sind reine `record`s.
- **`EmotePurge.Infrastructure`** — `AppDbContext` (Npgsql), Redis-Implementierungen, alle Service-Implementierungen, die typisierten 7TV-/Twitch-`HttpClient`s, und `ServiceCollectionExtensions.AddEmotePurgeInfrastructure(configuration)` als zentraler DI-Registrierungspunkt für alles, was Api und Worker teilen. Daneben gibt es genau vier bewusst getrennte Einstiege, die nur Api und Worker aufrufen und nie `AddEmotePurgeInfrastructure` selbst: `AddLogCapture(configuration, source)` (Log-Erfassung; steht **vor** allen anderen eigenen Hosted Services, damit der Schreiber als letzter Hosted Service stoppt, und wird nie aus `AddEmotePurgeInfrastructure` aufgerufen) und `AddSystemLoadSampler(source)` (Lastmessung) — beide brauchen die Quelle des Prozesses —, dazu für das Bot-Konto (#487) `AddBotAccountTokenSealing(configuration)` (nur Api: versiegelt das Bot-Token mit dem öffentlichen Schlüssel, registriert nie den Opener) und `AddBotAccountWriter(configuration)` (nur Worker, in `AddWorkerCore`: öffnet mit dem privaten Schlüssel, registriert nie den Sealer). Die beiden Bot-Einstiege lesen ihren Schlüssel selbst aus der Konfiguration und brechen bei `BotAccount:Enabled = true` und fehlendem oder ungültigem Schlüssel den Start ab, ohne den Wert zu nennen.
- **`EmotePurge.BotAccountRenewer`** — separater Worker-Dienst für die automatische Erneuerung des Bot-Tokens (#487, PR 3), eigenes GHCR-Image, **nie** Teil von `docker-compose.prod.yml` und nicht auf dem Internet-Server: referenziert nur `Core` (plus Microsoft.Playwright; `RenewerAssemblyReferenceTests` erzwingt das), kein Datenbank-, Redis- oder Schlüsselzugriff. Spricht ausgehend die Maschinenroute der Api an und hält die Twitch-Sitzung des Bot-Kontos als Cookie-Datei. Zusätzlicher Modus `capture-session` (Helfer, hängt sich nur an einen von Hand gestarteten Browser an). Runbook, Isolation und Notaus-Reihenfolge: [docs/Operations.md](docs/Operations.md) „Automatic token renewal“.
- **`EmotePurge.Api`** — ASP.NET Core **Minimal API**, keine Controllers. `Program.cs` ist reines Bootstrapping; die Endpoints liegen nach Domäne getrennt in `Endpoints/*.cs` (je eine `Map<X>Endpoints(this WebApplication app)`-Extension-Method, registriert per `MapGroup`). Autorisierung läuft über `IEndpointFilter`-Klassen in `Auth/`, Validierung über `Validation/`. Hört im Container auf `:8080`, lokal auf `:5151`. Der erste Hosted Service der Api ist die Log-Erfassung (`LogCaptureWriter`, bzw. `LogCaptureHeartbeat` bei `LogCapture:Enabled=false`), registriert über `AddLogCapture` **vor** `AddEmotePurgeInfrastructure`; `AddEmotePurgeInfrastructure` registriert sie nie.
- **`EmotePurge.Worker`** — .NET Worker Service mit siebzehn Hosted Services: `LogCaptureWriter` (Log-Erfassung nach Postgres; bei `LogCapture:Enabled=false` stattdessen `LogCaptureHeartbeat`; immer der **erste** Hosted Service, damit er als letzter stoppt und den Puffer leert), `Worker` (Boot-Recovery + Redis-Kommandos), `UsageFlushWorker`, `SevenTvPeriodicResyncWorker` (der Vollsync gleicht seit #379 Teil B immer je Slot ab, `SevenTvSyncService`), `SevenTvEventWorker` (7TV-EventAPI-WebSocket, Feature-Flag `SevenTv:EventApi:Enabled`; Deltas ebenfalls je Slot), `TwitchConnectionWatchdog`, `WorkerHealthPublisher`, `WorkerRosterPublisher` (Per-Channel-Roster nach `worker:roster`, 60-s-Takt), `TwitchLivePollWorker` (Helix-Streams-Poll per App-Access-Token, `Twitch:LivePollIntervalSeconds` Default 300 s, schreibt `ChannelLiveDay`), `TwitchIdentityReconcileWorker` (hält Channel-Zeilen anhand der unveränderlichen Twitch-ID mit Helix in Sync, folgt Umbenennungen und führt Duplikate zusammen, `Twitch:IdentityReconcileIntervalMinutes` Default 60), `DataRetentionWorker` (setzt die Aufbewahrungsfristen aus `RetentionPolicy` durch — Tokens, inaktive Konten, beendete Abstimmungen, Audit-Log, deaktivierte Kanäle sowie Systemlast (Rohwerte 7 Tage erst nach Rollup der eigenen und gegebenenfalls der unmittelbaren Nachfolger-Stunde, Stundenwerte 13 Kalendermonate); wartet auf die Boot-Recovery plus `Retention:StartupDelayMinutes` Default 10, danach Takt `Retention:IntervalHours` Default 24; schreibt nur, wenn `Retention:Enforce` = `true` ist, Default `false` — der Trockenlauf loggt pro Durchlauf eine Warnung mit reinen Zählwerten; daneben läuft eine eigene, stündliche Schleife für den Log-Ablauf (`RetentionPolicy.LogEntry` 7 Tage, erster Lauf 1 min nach Start, wartet **nicht** auf die Boot-Recovery, löscht in Batches zu 5.000, ebenfalls nur bei `Retention:Enforce` = `true`, im Trockenlauf höchstens eine Warnung je UTC-Tag), `SystemLoadSampler` (misst alle 30 s in Api und Worker, Default an, `SystemLoad:Enabled`/`SystemLoad:IntervalSeconds`), `SystemLoadRollupWorker` (rechnet direkt beim Start und danach stündlich unabhängig von `Retention:Enforce` nach, mit `SystemLoad:RollupGraceMinutes` Default 5), `ChatLogBackfillWorker` (Chat-Log-Backfill #346: arbeitet die Backfill-Runs strikt nacheinander in 7-Tage-Blöcken gegen das Chat-Archiv ab, nur unter einem Postgres-Advisory-Lock, mit Status-Monitor je Run und persistiertem Provider-Cooldown nach einem 429; hinter `ChatLogBackfill:Enabled`, Default `false` — dann beendet er sich nach einer Logzeile; Spec in `docs/superpowers/specs/2026-10-09-chat-log-backfill-spec.md` §4), `WishExpiryWorker` (Wunsch-Emotes K2 #484: Ablauf-Lauf, wartet eine Minute, dann Takt `Wishes:ExpiryIntervalMinutes` Default 15; legt einen abgelaufenen `active`-Wunsch den Verwaltern vor — `presented` mit Grund — und schreibt je Ablauf genau ein `wish.due`, nie nach 7TV; hinter `Wishes:Enabled`, ohne die Variable beendet er sich nach einer Logzeile; als letzter Dienst registriert in K2; seit K6 steht `WishCaptureWorker` dahinter, seit K4 davor noch `BotAccountWorker`), `BotAccountWorker` (Bot-Konto K4 #487: einziger Schreiber des Bot-Kontos; ohne `BotAccount:Enabled` **und** `Wishes:Enabled` eine Logzeile und Ende, ohne Scope, das Token wird nie geöffnet; sonst alle 30 s ein Durchgang von `IBotAccountRunner`, vorgezogen durch das Redis-Kommando `BOTACCOUNT:` (`BotAccountSignal`); wartet nicht auf die Boot-Recovery. Der Runner hält den Advisory-Lock `emotepurge:bot-account` auf eigener Verbindung, erhöht direkt nach jedem Erwerb `RunnerEpoch` auf genau dieser Verbindung und pflegt das Token (Ablauf, Prüfung alle 6 h, `invalid`/`expired` nur bedingt auf die geprüfte `CredentialVersion`); ohne Lock läuft nur der Fristschritt der Wünsche, kein 7TV-Aufruf. Mit Lock und gültigem, im Durchgang geprüftem Token folgt der Bot-Wunsch-Durchgang `IWishBotPass`: Annahme von Editor-Einladungen, Editor-Lesen und Kanalzustände (`bot`/`fallback`/ausgesetzt), Rückfall-Lauf, danach die Warteschlange (Hinzufügen und Bestätigen, Entfernen, Reparatur; je Schreibzugriff Versuch vor dem Senden, Kanalzeile `FOR SHARE`, Fence über `RunnerEpoch`, Sperrfrist 28 s); der Rückfall-Lauf läuft zusätzlich als Schritt 0 des Ablauf-Lauf-Dienstes, auch bei ausgeschaltetem Bot-Konto; registriert vor `WishCaptureWorker`), `WishCaptureWorker` (Wunsch-Emotes K6 #486: leert die begrenzte Warteschlange der Einlösungen, die `TwitchChatManager` aus dem IRC-Tag `custom-reward-id` füllt, über `IWishCaptureService` in Kandidaten und offene Wünsche; führt die Erfassungslücken nach (`CaptureGapTracker`, eine Näherung) und schreibt den Lebensstempel; **der Haushalts-Takt (Anlern-Zeilen, Nachweise, Verfall offener Wünsche) läuft jede Minute auch bei ausgeschalteter Erfassung**, nur Abarbeitung, Lücken und Stempel hängen an `Wishes:Enabled` + `Wishes:Capture:Enabled`, und für die Erfassung ist der Wert des Workers maßgeblich; als letzter Dienst registriert, hält beim Stopp zuerst und leert die Warteschlange in einem eigenen 5-s-Budget). Das Worker-Image hat seit der Entfernung des Messharness (#69, s. DECISIONS 2026-11-03) nur noch diesen einen Einstiegspunkt. `TwitchChatManager` kapselt genau **einen** langlebigen `TwitchLib.Client` für die gesamte Worker-Lebensdauer — **nie** pro Channel/Join neu instanziieren. „Einen" heißt seit 2026-09-08 *einen zur Zeit*: TwitchLib rekonnektiert selbst nicht mehr (`NoReconnectionPolicy`), jeder Verbindungsverlust ist ein Signal, und der Watchdog trägt die Wiederaufbau-Schleife allein — Ersatz des Objekts statt Reparatur, Warten auf den Handshake (`004`), danach ein gedrosselter Rejoin außerhalb der Lese-Schleife (Issue #68/#114, s. DECISIONS). Die Backoff-Entscheidung liegt TwitchLib-frei in `TwitchReconnectBackoffPolicy`, die Stale-Erkennung des Watchdogs (empfangene IRC-Frames; nach 60 s Stille ein eigener `PING`, Neuaufbau ab 120 s Stille und erst, wenn ein `PING` auf diesem Client 30 s unbeantwortet blieb, Takt 15 s — seit 2026-12-29, #554, s. DECISIONS) ebenso TwitchLib-frei in `TwitchWatchdogPolicy`. Analog kapselt `SevenTvEventClient` genau **eine** EventAPI-Verbindung; dessen Subscription-Zustand liegt in `SevenTvSubscriptionRegistry` (Desired-State-first), das Reconnect-Pacing in `SevenTvBackoffPolicy` — beide pur und getestet.
- **`web/`** — Angular 22, Standalone Components + Signals (kein NgModule), Tailwind CSS, `@angular/cdk` fürs Virtual Scrolling, Transloco für i18n. `core/` = injectable Services, Guards, Models · `shared/` = wiederverwendbare Bausteine · `features/` = geroutete Seiten. Auth ist cookie-basiert wie das Backend, kein Token im Frontend. Details in [`web/.claude/CLAUDE.md`](web/.claude/CLAUDE.md). Die visuelle Sprache steht in [docs/UI-Designsprache.md](docs/UI-Designsprache.md) (verbindlich, handgeschrieben) und zusätzlich als maschinenlesbare Ableitung in [DESIGN.md](DESIGN.md) am Repo-Root — bei Widerspruch gilt die Designsprache.

Connection-Strings/Redis-Config kommen aus `appsettings.json` (`ConnectionStrings:DefaultConnection`, `Redis:ConnectionString`), in Docker per Environment-Variablen (`ConnectionStrings__DefaultConnection`, `Redis__ConnectionString`) überschrieben. Der 7TV-Endpunkt (`https://7tv.io/v3/`) ist fest im Code verdrahtet — externer Drittanbieter-URL, kein Umgebungsunterschied wie bei DB/Redis.

### Schichtentreue

Verbindlich, und beim Review vom 2026-07-29 über alle `using`-Direktiven geprüft:

| Schicht | Erlaubt | Verboten |
|---|---|---|
| **`EmotePurge.Core`** | nur BCL | EF Core, StackExchange.Redis, `System.Net.Http`, ASP.NET Core — auch transitiv. 0 `PackageReference`, 0 `ProjectReference`. **Seit 2026-08-02 von `CoreAssemblyReferenceTests` erzwungen**, nicht mehr nur Review-Disziplin |
| **`EmotePurge.Infrastructure`** | → Core; EF/Redis/HTTP | ASP.NET-Core-Typen, Rückverweis auf Api/Worker |
| **`EmotePurge.Api`** | → Infrastructure, → Core | direkter `AppDbContext`- **oder** `IConnectionMultiplexer`-Zugriff aus Handlern; alles über Service-Interfaces |
| **`EmotePurge.Worker`** | → Infrastructure, → Core | direkter `AppDbContext`-Zugriff — seit 2026-08-02 verstoßfrei (die zwei Stellen laufen über `IChannelService.ListActiveChannelNamesAsync`) |
| **`EmotePurge.BotAccountRenewer`** | → Core; Microsoft.Playwright | Infrastructure, Api, Worker, EF Core, Redis, Datenbankzugriff — pinnt `RenewerAssemblyReferenceTests` |
| **`web/core/`** | nichts aus `features/` oder `shared/` | Verweise „nach oben" |
| **`web/shared/`** | → `core/` | nichts aus `features/` |
| **`web/features/`** | → `core/` + `shared/` | — |

## Geltende Regeln

Die Begründung zu jeder Regel steht in [docs/DECISIONS.md](docs/DECISIONS.md).

1. **Committen, auf einen Feature-Branch pushen und PRs aufmachen darf eine Session selbstständig — mergen nicht.** Der Merge gehört dem Nutzer, und **direkt auf `main` pushen ist ihm gleichgestellt**: Git nennt es anders, wirksam ist es dasselbe. Drei Dinge hebt diese Freiheit ausdrücklich **nicht** auf — die Fertigmeldungs-Gates aus [Arbeitsweise](#arbeitsweise) gelten vor dem Commit, nicht statt seiner; die Zweitmeinung aus Regel 22 wird eingeholt und dem Nutzer **vorgelegt**, nicht ihm erspart; und ein Push ist kein Deploy, ein Stack-Update bleibt eine getrennte, ausdrücklich abgestimmte Handlung.
2. **Conventional Commits** (`feat:`, `fix:`, `chore:`, `docs:`, …), in mehreren logisch getrennten Commits statt einem Sammel-Commit pro Feature.
3. **Ein Commit, der eine Konvention, einen Vertrag oder eine Topologie ändert, enthält seinen Eintrag in `docs/DECISIONS.md` im selben Commit.**
4. **Kein `AppDbContext` und kein `IConnectionMultiplexer` direkt aus Minimal-API-Handlern.** Neue Backend-Fähigkeiten bekommen ein Interface in `Core/Services/` und eine Implementierung in `Infrastructure/Services/`. Ausdrücklich **kein** generisches Repository-Pattern über EF Core.
5. **Klassen mit nicht-trivialer Logik oder externer Abhängigkeit (DB, Redis, TwitchLib, 7TV) bekommen ein Interface**, reine Daten-/DTO-Typen nicht. Ausnahme: ein `BackgroundService`, der ausschließlich per `AddHostedService<T>()` läuft und nirgends injiziert wird, wird als konkrete Klasse registriert.
6. **Minimal API, keine Controllers.** Neue Endpoints kommen in `Endpoints/*.cs`, nicht in `Program.cs`. Autorisierung über `IEndpointFilter`, nicht über ASP.NET-Core-Policies.
7. **Die API liefert bei Fehlern nur sprachneutrale Codes** (`ApiErrorCodes`), nie fertigen Text. Ein neuer Code braucht denselben Eintrag in `web/src/app/core/i18n/api-error.ts` **und** in beiden Locale-Dateien. `api-error-locales.spec.ts` erzwingt seit 2026-08-02 die beiden hinteren Schritte (Code ↔ Übersetzung in beiden Sprachen); der Schritt von `ApiErrorCodes.cs` nach `api-error.ts` bleibt Disziplin — genau dort war die Liste vorher zweimal auseinandergelaufen.
8. **`Emote.Id` ist ein interner Guid, nicht die 7TV-ObjectID.** Die 7TV-ID steht in `SevenTvEmoteId` und ist nur pro Channel eindeutig (Unique-Index `(ChannelId, SevenTvEmoteId)`), weil dasselbe Emote in mehreren Channels aktiv sein kann.
9. **Channel-Namen laufen immer durch `ChannelName.Normalize`.** Die DB hält sie getrimmt und lowercase; jeder Lookup filtert auf die normalisierte Form. Client-Validatoren müssen die serverseitige *Normalisierung* mitdenken, nicht nur die Regex kopieren — Twitch-Namen werden mit Großbuchstaben getippt (`HandOfBlood`).
10. **Aggregat-Queries in `Infrastructure`: Navigations-Joins vor einem `GroupBy` erst auf eine skalare ID-Liste reduzieren**, nicht direkt darauf gruppieren — EF Core/Npgsql übersetzt das sonst nicht.
11. **Neue Services/Logik in `EmotePurge.Infrastructure` bekommen einen Test** in `tests/EmotePurge.Infrastructure.Tests` (Fixture pro externer Abhängigkeit unter `Fixtures/`, `Integration/` oder `Unit/` je nachdem, ob echte Infrastruktur gebraucht wird). **Neue reine Logik in `EmotePurge.Worker`** (Policies, Registries — alles ohne Postgres/Redis-Berührung) bekommt ihren Test im container-freien `tests/EmotePurge.Worker.Tests`; Transport-Klassen selbst (`TwitchChatManager`, `SevenTvEventClient`) werden bewusst live statt gegen Fakes verifiziert (Regel 16). **Ein neuer `IEndpointFilter` oder eine Änderung an der Filter-Reihenfolge einer `MapGroup` bekommt seinen Fall in `tests/EmotePurge.Api.Tests`** — Endpoint-*Handler* dagegen nicht: die bleiben dünn und delegieren an die getestete Infrastructure-Schicht.
12. **Neue Services/Guards/reine Utilities in `web/src/app/core/` + `shared/` bekommen einen co-located `*.spec.ts`** (Vitest; `HttpTestingController` für alles mit `HttpClient`, `TestBed.runInInjectionContext` für Guards). **Komponenten mit eigener, nicht-trivialer Entscheidungslogik ebenso — aber nur für diese Logik: Verhalten ja, Vorlage nein.** Rein darstellende Komponenten bekommen keinen Spec. **Erlaubt** sind Zustandsübergänge und `computed()`-Ergebnisse, Outputs und Dialog-Rückgaben, Sperrentscheidungen samt ihrem Grund, Accessibility-Semantik (Rolle, zugänglicher Name, `aria-*`-Bezüge) sowie eine Zeilen- oder Meldungsreihenfolge, **sofern sie anderswo als Vertrag dokumentiert ist** (z. B. `docs/UI-Designsprache.md` §7.2). **Nicht erlaubt** sind CSS-Klassen, Tailwind-Ketten, nicht-semantische Tags und Verschachtelung, Snapshots, und der Wortlaut einer Übersetzung als Selbstzweck — er darf eine Meldung identifizieren, er ist nicht der Prüfgegenstand. Faustregel im Zweifel: Was sich beim Umgestalten ändern darf, ohne dass ein Nutzer etwas anderes erlebt, gehört in keinen Spec; dafür bleibt Live-Testen im Browser das Mittel. Größere User-Flows über mehrere Seiten zusätzlich als Playwright-E2E mit gemockten `/api/**`-Responses.
13. **Nie ein required Signal-Input im Konstruktor lesen** — immer über `effect()`, `rxResource({ params })` oder `ngOnInit()` deferren, sonst `NG0950`.
14. **Ein `computed()`, das über eine Klasseninstanz auf mutable State zugreift statt auf ein Signal, reagiert nie auf Änderungen** daran. State, den ein `computed()` liest, gehört in ein Signal.
15. **Nach Code-Änderungen an `Api`/`Worker` vor jedem `docker compose up -d <service>`-Test entweder `--build` mitgeben oder vorher `docker compose build <service>` laufen lassen** — `up` allein reused ein vorhandenes, potenziell uraltes Image klaglos.
16. **Backend-Features vor dem Commit live gegen echte Postgres-/Redis-/Twitch-/7TV-Zugänge verifizieren**, nicht nur `dotnet build`.
17. **Twitch-Client-Secrets nie ins Repo**: lokal `dotnet user-secrets` im `EmotePurge.Api`-Projekt, im Container `.env` (gitignored, Platzhalter in `.env.example`).
18. **Formatierung ist Werkzeugsache, nicht Geschmackssache**: `npm --prefix web run format` (Prettier) und `dotnet format EmotePurge.slnx`. Die CI prüft beides plus `npm --prefix web run lint`. Repoweite Reformatierungen kommen in einen eigenen `style:`-Commit, der **nichts anderes** enthält, und wandern in `.git-blame-ignore-revs`.
19. **Member-Reihenfolge in C#-Klassen**: `const`/`static readonly` → `readonly` Felder → veränderliche Felder → öffentliche Properties → öffentliche Methoden → private Methoden → `private static` Helper; verschachtelte Typen ans Klassenende. Kein StyleCop — das ist Review-Disziplin, nicht erzwungen (Begründung im Entscheidungslog). Die Angular-Entsprechung steht in [`web/.claude/CLAUDE.md`](web/.claude/CLAUDE.md) und wird dort per ESLint teilweise erzwungen.
20. **Orchestrieren statt selbst ausführen** — Delegation, Modellwahl und Fable-Einsatz stehen global in `~/.claude/CLAUDE.md`.
21. **Plan-Tasks laufen immer als Subagent, und Pläne enthalten keinen fertigen Code** — ebenfalls global. Was hier zusätzlich gilt, steht unter [Arbeitsweise](#arbeitsweise).
22. **Vor jedem Merge auf `main` eine unabhängige Zweitmeinung** (Codex Sol), Konzepte und Pläne zusätzlich adversarial — global geregelt.

## Arbeitsweise

Orchestrierung, Modellwahl, Fable-Einsatz, Pläne ohne fertigen Code, Plan-Tasks als Subagent und die Codex-Zweitmeinung stehen **global** in `~/.claude/CLAUDE.md` und gelten hier unverändert. Die Datei ist versioniert: sie liegt in `sensitron/infra-docs` unter `claude/` und ist nach `~/.claude/` gesymlinkt — eine Änderung daran gehört in einen Commit dort. Hier steht nur, was projektspezifisch ist:

- **„Fertig" heißt in diesem Repo:** `dotnet test EmotePurge.slnx` (braucht laufendes Docker, Testcontainers), `npm --prefix web test -- --watch=false`, und bei UI-Änderungen zusätzlich `npm --prefix web run e2e` — Letzteres nur, wenn auf `:5151` keine Api lauscht. Ein `dotnet build` allein ist keine Fertigmeldung, und bei Backend-Features ersetzt keine Suite die Live-Verifikation aus Regel 16.
- **Vor dem PR zusätzlich `node scripts/coverage-local.mjs`.** Die SonarCloud-Quality-Gate verlangt 80 % Coverage auf neuem Code und blockiert den Merge (`analyze` ist required check). Keine der drei Suiten oben misst Coverage — wer nur sie laufen lässt, erfährt erst am PR, dass das Gate reißt. Das Skript ist eine dateigenaue Näherung an Sonars zeilengenaue Messung und in beide Richtungen unscharf — es ersetzt den PR-Befund nicht, macht ihn aber vorhersehbar (s. [Tests](#tests)).
- **Keine Abweichung von der globalen Arbeitsweise.** Sollte hier je eine nötig werden, steht sie an dieser Stelle und nicht als Kopie der ganzen Regel.

## Sprache

Die Sprachmischung im Bestand ist historisch gewachsen. Seit dem 2026-09-10 (#152) verläuft die
Grenze nicht mehr zwischen Code und Dokumentation, sondern zwischen **Außenwirkung und
Denkwerkzeug**: Was ein fremder Contributor liest, ist englisch; was der Betreiber zum Denken
schreibt, bleibt deutsch. Begründung im Entscheidungslog.

**Englisch:**

- Bezeichner, Typen und öffentliche APIs.
- Kommentare in neuem Code. Die Regel gilt seit Welle A und hat faktisch durchgegriffen (Messung
  2026-09-10: noch 48 von 7.984 C#-Kommentarzeilen und 6 von 2.017 in TypeScript sind deutsch).
  Verbliebene deutsche Kommentare bleiben stehen, werden aber nicht fortgeführt; gemischtsprachige
  Dateien wie `ITwitchChatManager.cs` sind Altlast, kein Muster.
- Log- und `throw`-Messages. **Das ist seit #152 umgedreht**, vorher galt hier deutsch. Wer einen
  Worker-Fehler debuggt, liest genau diese Zeilen — ein Fremder so oft wie der Betreiber.
- Commit-Messages, PR-Titel und -Beschreibungen, Issue-Titel und -Bodies, Release Notes.
- `README.md`, `CONTRIBUTING.md`, `SECURITY.md`, die GitHub-Templates, die Kommentare in
  `.github/workflows/`, Repo-Beschreibung und Topics.
- **Neue** Einträge in `docs/DECISIONS.md`.
- `docs/Architectur.md`, `docs/UI-Designsprache.md`, `DESIGN.md` und `docs/Operations.md`.
  Die drei früheren Betriebsanleitungen sind dabei **nicht** übersetzt, sondern aufgeteilt worden:
  was für jeden Betreiber gilt, steht englisch in `docs/Operations.md`; die eigene Infrastruktur
  (Proxy-Manager, NAS-Kette, Heimnetz) ist nach `infra-docs` gewandert.

**Deutsch:**

- Diese Datei und `PRODUCT.md`.
- Pläne, Konzepte, Specs, Design- und Untersuchungsberichte unter `docs/`. Das sind Denkwerkzeuge
  des Betreibers, kein Außenauftritt — sie in einer Fremdsprache zu schreiben kostet Genauigkeit,
  ohne jemandem zu nützen.
- Die **bestehenden** Einträge in `docs/DECISIONS.md`. Das Dokument wird dadurch dauerhaft
  zweisprachig; die Alternative wären 6.106 Zeilen Übersetzung gewesen.

Kein Bestandscode und keine Bestandsdokumentation wird rückwirkend umgeschrieben, und die offenen
deutschen Issues bleiben, wie sie sind.

## Bekannte offene Grenzen

- **Twitchs JOIN-Limits — zwei getrennte, das härtere ist ein Bestandslimit.** (1) *Rate*: eine nicht-verifizierte Verbindung darf 20 JOINs pro 10 Sekunden; TwitchLib drosselt JOINs überhaupt nicht, aber seit 2026-09-08 (#68) laufen **alle** unsere JOIN-Pfade — auch der Rejoin nach einem Reconnect — über dieselbe 600-ms-Drossel außerhalb von TwitchLibs Lese-Schleife; die Rejoin-Dauer eines einzelnen Ereignisses wächst dadurch linear mit der Kanalzahl (0,6 s × N). (2) *Bestand*: **seit 2024-05-15 darf ein Account maximal 100 Chatrooms gleichzeitig gejoint haben** ([dev.twitch.tv/docs/chat](https://dev.twitch.tv/docs/chat/)) — ausgenommen sind nur Kanäle, in denen der Account Broadcaster oder Moderator ist. Die Decke gilt je Account; unsere anonyme Verbindung (`justinfan`) hat sie am 2026-09-08 bis 120 Kanäle nicht ausgelöst, das benannte Konto `emotepurgebot` dagegen bei Kanal 101 (`msg_concurrent_channel_limit_reached`). Für anonyme Verbindungen ist das undokumentiert und kann sich jederzeit ändern — der Worker erkennt und meldet eine solche Ablehnung bisher nicht. Am 2026-11-25 hat die anonyme Verbindung bis 240 Kanäle ohne Ablehnung gehalten und neu betreten (Messung, keine Zusicherung); der Worker erkennt und meldet Join-Fehler inzwischen (`GET /api/health/channels`), das Anheben der Decke über ~90 ist an sieben Tage Teil A auf Prod gebunden (s. [docs/Operations.md](docs/Operations.md) „Raising the active-channel cap“). Die Messung vom 2026-07-30 (28 ungedrosselte JOINs in 5 s, 0 Fehler) hat die *Rate* auf dem inzwischen abgeschafften ungedrosselten Rejoin-Pfad geprüft und sagt über diese Decke nichts. Bindend sind seither Twitchs 100-Chatroom-Decke und die 7TV-EventAPI-Subscription-Grenze (docs/Konzept-Worker-Reconnect-2026-09-08.md, 7.2). Seit 2026-09-23 setzt die Api dem selbst eine Grenze: `Channels:MaxActiveChannels` (Default 80) blockt jeden Join, der die Zahl aktiver Channels über diese konfigurierbare Decke triebe, außer für globale Admins (s. DECISIONS). Sie ist die erste Grenze, die greift (aktuell rund 65 aktive Channels); angehoben wird sie erst, nachdem der Worker Join-Ablehnungen erkennt und meldet. Ein verifizierter Bot hebt nur die Raten (2.000 JOINs/10 s), **nicht** die 100er-Decke (Ausnahme seit 2024-06-26 entfallen; Prüfungen derzeit pausiert). **EventSub mit User-Token ist kein Ausweg**: Twitch wendet beide Limits wortgleich an ([Untersuchung-Twitch-EventSub-2026-08-01.md](docs/Untersuchung-Twitch-EventSub-2026-08-01.md)). Mit App-Access-Token entfallen die Limits, verlangen aber je Kanal die Einwilligung des Broadcasters (`channel:bot`); Moderatoren können sie nicht erteilen, und die meisten Channels legen Moderatoren an — am 2026-11-25 verworfen. Es bleibt bei der anonymen IRC-Verbindung; Rückfall, falls sie je gedeckelt wird: Bot-Konto als Moderator (zählt nicht zu den 100), bewusst nicht bevorzugt. Sharding ungetestet. Entscheidung und Begründung: DECISIONS 2026-11-25.
- **Twitch-Token-Refresh ist in-process.** Seit 2026-07-30 werden Access Tokens serverseitig per Refresh-Token erneuert (lazy, Single-Flight — s. DECISIONS-Eintrag); der Lock ist aber ein In-Process-Semaphor: bei mehr als einer Api-Replica bräuchte es einen verteilten Lock. Idle gespeicherte Tokens werden zudem nicht stündlich validiert, nur benutzte.
- **7TV-EventAPI-Grenzen.** `subscription_limit` ist 500 pro Verbindung (2 Subscriptions je Channel → Connection-Sharding nötig ab ~250 Channels; bisher nur eine 90-%-Warnung im Log). Kein Resume/Replay und ~1-h-Verbindungs-TTL — der periodische REST-Resync ist deshalb Pflicht, nicht Optimierung. Zustellqualität bei ~900er-Sets (HandOfBlood) ungemessen; 7TVs REST-Cache kann 10–30 min veraltet sein (SevenTV/SevenTV#81), das Mess-Log „archiviert <15 min altes Emote" in `ReconcileAsync` quantifiziert die Folgen. Details: [docs/Untersuchung-7TV-WebSocket-2026-07-30.md](docs/Untersuchung-7TV-WebSocket-2026-07-30.md).

## Skill routing

When the user's request matches an available skill, invoke it via the Skill tool. When in doubt, invoke the skill.

Key routing rules:
- Product ideas/brainstorming → invoke /office-hours
- Strategy/scope → invoke /plan-ceo-review
- Architecture → invoke /plan-eng-review
- Design system/plan review → invoke /design-consultation or /plan-design-review
- Full review pipeline → invoke /autoplan
- Bugs/errors → invoke /investigate
- QA/testing site behavior → invoke /qa or /qa-only
- Code review/diff check → invoke /review
- Visual polish → invoke /design-review
- Ship/deploy/PR → invoke /ship or /land-and-deploy
- Save progress → invoke /context-save
- Resume context → invoke /context-restore
- Author a backlog-ready spec/issue → invoke /spec
