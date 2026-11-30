# Plan #488: Wunsch-Emotes, Kind K5: Bot-Frontend

Erstellt am 2026-11-29 im Worktree `EmotePurge-wt-488` (Branch `feat/488-wish-bot-frontend`, Basis `origin/main` @ `8389f330`
plus die Probe-Notizen `78ad448b` und `36d99e81`). K1 bis K3 und K6 sind live, K4 PR 1 und PR 2 sind gemergt (#507, #518),
der Bot-Schalter ist auf Prod aus. Alle Codestellen dieses Plans sind an diesem Stand gelesen.

**Status: Revision 3 (2026-11-29), Korrekturrevision.** Revision 0 (`e98a311f`) und Revision 1 (`5f317e2b`) wurden von
Codex Sol adversarial geprüft (Runde 1: 3 × P1, 7 × P2, 2 × P3; Runde 2: 2 × P1, 5 × P2; alle übernommen, zwei aus Runde 1
eingeschränkt). Revision 2 (`d91b0c81`) hat ein Opus-Reviewer auf Vollständigkeit geprüft; Revision 3 setzt dessen Punkte um
(Tabelle „Revision 3“), ohne neue Sol-Runde. **Wo die Tabellen „Revision 1“ und „Revision 2“ und der Text darunter
auseinandergehen, gilt der Text (Stand Revision 3).**

Quellen: [Spec](../superpowers/specs/2026-11-17-wunsch-emotes-spec.md) Abschnitt 5, E17, E19, E24, „K4: Bot-Backend“
(Kanal-Api) und „K5: Bot-Frontend“ (AK97 bis AK108); [Plan-487](Plan-487-Wunsch-Emotes-Bot-Backend.md) 1.3, 2.3, 2.5b, 2.9;
`docs/nachtlaeufe/probe-488-ak97-2026-11-29.md` (maßgeblich für die Mutation); `docs/nachtlaeufe/live-487-2026-11-28.md`
(Aufbau des Live-Stacks); DECISIONS 2026-11-29 „The manager's 7TV editor mutation and the consent test behind bot mode“;
`CLAUDE.md` (Regeln 3, 4, 7, 11 bis 16, 18, Sprache, Gates), `web/.claude/CLAUDE.md`, `docs/UI-Designsprache.md` (§4.2, §4.3,
§4.5, §7, §8.7).

Sprache: Plan deutsch. Code, Kommentare, Commits, PR, Übersetzungsschlüssel und DECISIONS-Eintrag englisch; Locale-Texte de
und en.

### Revision 3 (2026-11-29): Vollständigkeitsprüfung (Opus) und Vorgaben des Betreibers

Jede Codebehauptung der Prüfung ist am Stand `8389f330` nachgelesen.

| # | Punkt | Ergebnis | Wo |
|---|---|---|---|
| K1 | Der Stempel der 202 hat 100-ns-Ticks, Postgres hält Mikrosekunden; der Abgleich mit `activatedAtUtc` scheiterte immer | bestätigt (`WishBotService.cs:184`, `:413`; `Request` schreibt `now` roh). Der gemeinsame Kern stempelt mit Datenbank-Präzision; der Stempel reist in einem neuen Feld von `WishCommandResult`; ein Test mit Sub-Mikrosekunden-Uhr fängt es | 2.1 (b), T2 |
| K2 | Zweige nach dem Schreiben: Ende des Anspruchs, Wiedereintritt, fehlende Übergänge | umgesetzt: Tabelle „Folgeschritte“ mit Ziel und Anspruch je Knopf; jeder Schritt, der schreibt oder sendet, läuft erneut durch `preparing` | 2.5 |
| K3a | „Erneut versuchen“ doppelt belegt | umbenannt: „Erneut eintragen“ (zweite Mutation), „Nochmal starten“ (nach `notStarted`); „Erneut versuchen“ gibt es nicht mehr | 2.4, 2.5 |
| K3b | Vorgabe: keine automatische Wiederholung der Editor-Mutation nach 429 | umgesetzt mit einem kleinen, additiven Eingriff in die Engine (Wiederholungen je Operation einstellbar, Kennzeichen am Fehlschlag); 429 beendet den Durchgang als `throttled` | 2.2, 2.4, T4 |
| K3d | T1-Fixture „inaktive Kanalzeile“ | ergänzt | T1 |
| K4 | T4-Abhängigkeiten, Dateiliste, Editor-Read mit 429, Platzhalter | umgesetzt: T4 hängt an T3; das Ziel kommt als Argument des Starts; `seven-tv-run-engine.ts` in der Dateiliste; Read-429 → `skipped(stateUnreadable)`; Platzhalter benannt | 2.2, T4 |
| K5 | T1: Zustandsleser, Abbildung der Listen-Status, DI | umgesetzt | 2.1 (a), T1 |
| K6 | `targeting` bei schon offener Anfrage | umgesetzt: kein Schreiben, kein POST, Endzustand `requestOpen` mit dem Kanalstand | 2.5 |
| K7 | T2-Gate um die Web-Gates | ergänzt | T2 |
| K8 | R18 bestätigt, zwei Einschränkungen | in den Rollback-Text übernommen | 6 |
| K9 | Kosmetik (vier Felder; A-Liste; Zeile zu P1-3; Risikonummern; zwei Bedeutungen von „Erneut prüfen“; Stempel passt, Bot-ID nicht) | umgesetzt | 0.2, 1.1, 2.5, 2.8, 6, 8 |
| K10 | AK-Lücken: AK107 „Wunsch freigeben“, AK105 im E2E, BE2 bis BE4 in der Zuordnung | AK105 und BE-Zeilen ergänzt; **AK107: begründet beim Handeintrag geblieben** (siehe unten) | 4, 5.2, T9 |

Eine begründete Abweichung: **AK107 „Wunsch freigeben“ bleibt der Handeintrag.** Nach Spec Abschnitt 5 (Übergang
„(neu) → `approved`, Handeintrag, gilt als Freigabe“) ist der Handeintrag eine Freigabe, und für den Bot ist nur der Zustand
`approved` im Bot-Kanal der Auslöser, gleich woher er kommt. Ein freigegebener Chat-Kandidat bräuchte im Live-Stack
zusätzlich die Erfassung samt angelernter Belohnung und einer echten Kanalpunkte-Einlösung (K6, dort live geprüft) und
prüfte nichts von K5. Der K4-Live-Bericht ist denselben Weg gegangen (C1).

Vertragsänderungen dieser Revision: `WishCommandResult` bekommt ein optionales Feld für den Stempel; `RunOperation` und
`RunFailure` der Engine je ein optionales Feld; der Dialog bekommt die Endzustände `throttled` und `requestOpen`. Kein
Wire-Vertrag ändert sich gegenüber Revision 2.

### Revision 2 (2026-11-29): Sol-Runde 2 und Leitplanken des Betreibers

| Sol R2 | Befund (kurz) | Ergebnis | Wo |
|---|---|---|---|
| R2-P1a | Nach verlorener Antwort spielt „Erneut versuchen“ den POST neu ab, auch nach einem Zurückziehen; ein strukturiertes 500 gilt als endgültige Ablehnung | übernommen: Wiederherstellung liest nur. Jeder Transportfehler und jedes 5xx (auch mit `unexpected_error`) wird per `GET` abgeglichen; „Erneut versuchen“ entfällt; ein neuer POST entsteht nur aus einem frischen Zustimmungsdurchgang | 2.5 (`requesting`, `reconciling`, `unresolved`), T5, T9 Fall 9 |
| R2-P1b | Rollback nimmt den Identitätsschutz still weg; das alte `DELETE` holt den Wettlauf zurück | übernommen: der geschützte POST liegt auf einer **neuen** Route, die das Rollback-Image nicht kennt; die K4-Route bleibt unverändert; beide Richtungen des Versionsversatzes durchgespielt; Aufräumen im Rollback nur nach Ruhigstellen der Bestätigung | 2.1 (b), 2.12, 6, T2, T3, T5, T9 Fall 10, T11 |
| R2-P2a | Der Dialog bestätigt eine Ersatzanfrage oder einen Bot im Rückfall | übernommen: Stempel fest, Ersatz wird gemeldet, Erfolg nur bei passenden Ziel-IDs und `activatedAtUtc` = Stempel, Rückfall eigener Endzustand | 2.5 (`observing`), T5 |
| R2-P2b | Der Settings-Filter fängt den 409 des Zurückziehens ab | übernommen: die Route liegt nur hinter dem Verwalter-Filter, der Konflikt fällt unter dem Lock an `BotModeEnabled` | 2.1 (c), T2 |
| R2-P2c | Nach einer 429-Pause sendet der Browser mit veralteter Prüfung | übernommen: vor **jedem** Senden Verfügbarkeit und Editor-Zustand des genauen Paares neu, gesendet wird nur bei frischem `absent` | 2.2, T4 |
| R2-P2d | Der Token-Schritt kann das Ziel einer zugestimmten Aktion still austauschen | übernommen: die drei IDs werden an den zugestimmten Versuch gepinnt; ändert sich eine, zurück zur Zustimmung | 2.5 (`Ziel`), T5, T6 |
| R2-P2e | Rückfallhinweis ohne manuelle Aktionen in den Listen | übernommen: ein Moduswechsel im Leser lädt Offen, Laufend und die Zusammenfassung neu | 2.7, 2.8, T3, T8 |
| R2 „Next steps“ | verlorene Antwort mit Zurückziehen und Rollback bei offenem Tab als Freigabe-Szenarien | übernommen: Playwright-Fälle 9 und 10 sind Freigabe-Gates; der Rollback bei offenem Tab zusätzlich live (L20 bis L22) | T9, 5.2, 6 |

Keine Ablehnung. Kein Vertrag ändert sich grundlegend über die Leitplanken hinaus; zwei Folgen daraus, die sichtbar sind:
Der Dialog kennt statt „Erneut versuchen“ den Endzustand `unresolved`, und er unterscheidet am Ende `confirmed`,
`confirmedFallback`, `replaced` und `alreadyActive`.

### Revision 1 (2026-11-29): Sol-Runde 1 und Betreiberentscheidungen

Betreiberentscheidungen (verbindlich):

| # | Entscheidung | Wo im Plan |
|---|---|---|
| BE1 | Kleine, migrationsfreie Ergänzungen an den K4-Bot-Routen gehören in K5; „kein Backend außer K4“ ist aufgehoben | 2.1, T1, T2, T10 (Spec-Nachtrag) |
| BE2 | `GET …/wishes/bot` liefert die 7TV-ID des Kanalinhabers (über die Twitch-ID aufgelöst) und den tatsächlichen Kanalmodus aus `WishBotChannelState` | 2.1 (a) |
| BE3 | Die Aktivierung nimmt die erwartete Bot-7TV-ID entgegen und antwortet bei Abweichung unter dem Kanal-Lock 409 mit neuem Code (seit Revision 2 auf eigener Route) | 2.1 (b) |
| BE4 | Ein Zurückziehen, das nur eine offene Anfrage beendet und 409 antwortet, wenn der Modus inzwischen aktiv ist | 2.1 (c) |
| BE5 | B2: `activate` ohne Mutation ist erlaubt, wenn ein frisches Lesen den Bot als nutzbaren Editor oder als Einladung mit `emoteSet.manage` zeigt; nach einer gescheiterten Mutation geht nichts automatisch an die Api; AK99 bekommt einen Nachtrag | 2.4 |
| BE6 | B1 und B3 aus Revision 0 sind durch BE2 ersetzt; B4 bleibt im Live-Durchgang | 9 |

Zuordnung der Sol-Befunde:

| Sol | Befund (kurz) | Ergebnis | Wo |
|---|---|---|---|
| P1-1 | „Erneut prüfen“ kann eine zurückgezogene Aktivierung neu anlegen | übernommen: nur `GET` und ein neues Beobachtungsfenster, nie `activate`. Eine bedingte Anstoß-Route wird **nicht** gebaut (Einschränkung, siehe unten) | 2.5, T5 |
| P1-2 | „Anfrage zurückziehen“ kann einen bestätigten Kanal abschalten | übernommen: eigene Route, bedingt auf genau die gezeigte Anfrage, 409 bei aktivem Modus | 2.1 (c), 2.6, T2, T7 |
| P1-3 | Einladung und Aktivierung können verschiedene Bot-Konten treffen | übernommen: erwartete Bot-ID und Twitch-ID des Kanals im Körper der Aktivierungsanfrage, Prüfung unter dem Lock; Revalidierung vor dem Schreiben und vor jedem Wiederholen | 2.1 (b), 2.5, T2, T5 |
| P2-4 | Inhaber-ID aus dem Set-Picker-Cache | übernommen: Auflösung in der Api über die Twitch-ID des Kanals | 2.1 (a), T1 |
| P2-5 | B2 ändert AK99 ohne neue Regel | übernommen: AK99-Nachtrag wörtlich, Haken wird im Handler erzwungen | 2.4, 2.9, T5, T6 |
| P2-6 | Doppel-Editor-Behandlung passt nicht zu K4s Editor-Urteil | übernommen: fünf Zustände, Reparatur-Hinweis, Neu-Lesen nach jedem unklaren Schreiben. Die restlichen 7TV-Proben bleiben im Live-Durchgang (Einschränkung, siehe unten) | 2.3, 2.4, T4 |
| P2-7 | Verlorene und vertauschte Antworten | übernommen: ein sequenzierter Leser für Ablauf, Abschnitt und Seite; Abgleich eines unklaren `activate` per `GET`; Frist unabhängig von hängenden Reads | 2.5, 2.7, T3, T5 |
| P2-8 | Näherung kann „Bot aktiv“ zeigen, obwohl K4 nicht mehr schreibt | übernommen: `mode` aus der gemeinsamen Zustandsberechnung; Auffrischen auch ohne Ereignis | 2.1 (a), 2.7, T1, T3 |
| P2-9 | Arbiter gibt vor dem Ende der Aktivierung frei | übernommen: ein Anspruch über Vorbereitung, Mutation und begrenzte Api-Abwicklung, jede Phase mit Frist | 2.5, T4, T5 |
| P2-10 | Verschachtelter Token-Dialog bricht den Dialog-Vertrag | übernommen: Token-Eingabe als Schritt im Dialog; Sheet-Drag achtet `disableClose` | 2.9, T6 |
| P3-11 | AK100-Aufzeichnung deckt die Wiederherstellungswege nicht | übernommen: ein Recorder über alle Fälle der Datei, Positivprobe am 7TV-Aufruf | T9 |
| P3-12 | T9 ohne lauffähigen Aufbau, Pflicht auf einen flüchtigen Zustand | übernommen: Aufbau wie im K4-Live-Bericht, keine Pflicht auf flüchtige Zustände | 5 |
| Sol „Next steps“ | AK104 behält die Hinweise offener Wünsche; AK105 über Abschluss und über Verwerfen des Auftrags | übernommen | 2.8, T8 |

Die zwei Einschränkungen:

- **P1-1, bedingte Anstoß-Route:** Sol nennt sie als Möglichkeit, „falls ein Anstoß nötig ist“. Er ist es nicht: Der Runner
  läuft alle 30 s von selbst (`BotAccountWorker`), `activate` stößt beim Anlegen einmal an. Eine weitere Route wäre ein
  dritter Schreibweg auf dieselbe Zeile ohne Nutzen.
- **P2-6 und „Next steps“, Proben vor der Umsetzung:** Sol will die Probe „Schreiben mit Minimalrechten“ und die
  Doppel-Proben vor der Freigabe automatischer Wiederholungen. Diese Revision hat keine automatische Wiederholung eines
  Schreibens mehr, und kein Weg hängt am Code der Doppel-Ablehnung. Die Proben bleiben deshalb im Live-Durchgang (T11). Ob
  die eine davon, die den Schreibweg als Ganzes trägt (Annahme ohne `manageProfile`), vorgezogen wird, ist die neue
  Betreiberfrage N1.

---

## 0. Befund vor dem Plan

### 0.1 Was K4 liefert (gelesen in `WishBotEndpoints.cs`, `IWishBotService.cs`, `WishBotService.cs`, `WishEndpoints.cs`)

| Route | Antwort heute | Fehler heute |
|---|---|---|
| `GET /api/channels/{c}/wishes/bot` | 200 `WishBotChannelDto` | 404 `wishes_disabled`, 404 `channel_not_found` |
| `POST …/wishes/bot/activate` (ohne Körper) | 202 `{ activationPending: true }` | 403 `wish_bot_channel_not_listed`, 403 `wish_bot_activation_forbidden`, 503 `foreign_channel_seventv_unavailable`, 409 `wish_bot_unavailable`, 409 `wish_bot_already_active`, 404 `channel_not_found` |
| `DELETE …/wishes/bot` | 204; mit nur einer offenen Anfrage zieht es die Anfrage zurück, **mit aktivem Modus schaltet es ab** | 403 `wish_settings_restricted` |
| `POST …/wishes/{id}/bot-remove` | 202 `WishDto` | 409 `wish_state_conflict`, `wish_not_bot_owned`, `wish_start_unconfirmed`, `wish_bot_unavailable`; 404 `wish_not_found` |
| `POST …/wishes/{id}/recheck` | 200 `WishDto` | 409 `wish_state_conflict`, `wish_bot_unavailable`, `wish_bot_set_changed` |

`WishBotChannelDto` heute: `available`, `listed`, `enabled`, `activationPending`, `activationRequestedAtUtc`,
`activationError`, `canActivate` (`boolean | null`), `canDeactivate`, `suspendedReason`, `editorCheckedAtUtc`,
`activatedByLogin`, `activatedAtUtc`, `botSevenTvUserId`.

Feldwerte (`WishBotChannelReasons`, `WishStatus.cs:123-152`): `suspendedReason` ∈ `not_editor`, `not_listed`,
`invitation_pending`, `bot_account_changed`; `activationError` ∈ `not_editor`, `invitation_not_accepted`,
`bot_account_changed`, `invitation_accept_unresolved`, `invitation_accepted_after_abort`.

Drei Eigenschaften von `ActivateAsync` (`WishBotService.cs:134-216`), auf denen die P1-Befunde beruhen: Es bindet die
Bot-ID, die unter dem Lock gerade gilt, nicht die, die der Aufrufer gesehen hat. Es legt eine **neue** Anfrage an, wenn
keine liegt, die liegende älter als zehn Minuten ist oder einer anderen Bot-ID gilt. Es schreibt fest, bevor es `wish.changed`
veröffentlicht und antwortet, eine verlorene Antwort heißt also nicht „nichts geschehen“.

K4s Editor-Urteil (`BotAccountEditorEntry.Of`, `IBotAccountEditorCheck.cs:50-65`): `ACCEPTED` mit `emoteSet.manage` →
`editor`; `PENDING` mit `emoteSet.manage` → `invited`; alles andere, auch `ACCEPTED` oder `PENDING` ohne das Recht →
`not_editor`.

### 0.2 Abweichungen Spec ↔ Bestand

| # | Spec | Bestand | Folge für K5 |
|---|---|---|---|
| A1 | Files Reference nennt `features/wishes/wish-card.ts` | Die Karte heißt `wish-row.ts`; Regeln in `core/wishes/wish-view.ts`, Texte in `features/wishes/wish-labels.ts` | T8 ändert diese drei |
| A2 | Zustand `fallback`, „Rückfallhinweis“ | `WishDto.mode` kennt nur `bot` und `manual`; `WishBotChannelDto` trägt den effektiven Zustand nicht | T1 ergänzt `mode` (BE2) |
| A3 | `userId` (Kanalinhaber in 7TV) für die Mutation | kein K4-Vertrag liefert sie | T1 ergänzt sie (BE2) |
| A4 | Dialog wartet höchstens 60 s | Der Worker lässt eine frische Einladung bis `BotAccount:EditorVisibilitySeconds` (Default 300 s) plus einen Takt offen, bei unlesbarem 7TV länger | „noch nicht bestätigt“ ist ein normaler Ausgang; der Abschnitt trägt den Rest (2.5, 2.6) |
| A5 | i18n: `errors.api.wish_bot_*`, `audit.actions.wish.bot*` ergänzen | hat K4 geliefert | K5 legt nur `wishes.bot.*`, `wishes.reason.*`, zwei `wishes.actions.*`, `wishes.confirm.botRemove`, `sevenTvRun.kind.editor` und **einen** neuen Fehlercode an |
| A6 | DECISIONS-Einträge zu AK97 und AK108 schreibt K5 | existiert (`78ad448b`) | neu ist der Eintrag zum Vertragswechsel (T2) |
| A7 | AK105 nennt zwei 409 für „Bot entfernen lassen“ | dazu `wish_start_unconfirmed`, bei `recheck` `wish_bot_set_changed` | laufen über die vorhandene Fehlerzeile |
| A8 | „Erneut prüfen“ ruft `activate` (Plan-487 2.9) | `activate` kann dabei eine neue Anfrage anlegen | „Erneut prüfen“ liest nur (P1-1) |
| A9 | Aktion „erneut prüfen“ an `presented` (`unconfirmed`) | `WishService.recheck` existiert im Web, keine Karte bietet es an | T8 |
| A10 | Rückfallweg „nur Jetzt prüfen“ ohne Bedingung | – | Der Prüfweg hängt immer an einem gelesenen, nutzbaren Zustand (2.4) |
| A11 | „kein Backend außer K4“ | – | aufgehoben (BE1) |
| A12 | Abschalten und Zurückziehen über dieselbe Route | `DELETE …/wishes/bot` unterscheidet nicht, was der Aufrufer gesehen hat | eigene Route (BE4); `DELETE` bleibt, wie es ist |
| A14 | Token über den vorhandenen Dialog `seven-tv-token-prompt-dialog.ts` | ein zweiter Dialog über dem ersten bricht den Ein-Dialog-Vertrag (feste Titel-ID) | Token-Eingabe als Schritt im Aktivierungsdialog (2.9) |
| A13 | `activate` als einzige Aktivierungsroute | bindet die Bot-ID, die unter dem Lock gilt | eigene, geschützte Route `…/wishes/bot/activation` (BE3, Revision 2); `activate` bleibt, wie es ist |

---

## 1. Umfang

### 1.1 Drin

- Backend, migrationsfrei: vier neue Felder und ein Parameter an `GET …/wishes/bot`, eine neue, geschützte Aktivierungsroute mit
  neuem Fehlercode, eine neue Route zum Zurückziehen. Die K4-Routen bleiben unverändert.
- Abschnitt „Bot-Modus“ im Abschnitt „Wünsche“ des Settings-Tabs: Zustand, Einstieg, Abschalten, Anfrage zurückziehen.
- Aktivierungsdialog: drei Aussagen, Checkbox, Token-Schritt, Editor-Mutation im Browser, `activate`, Beobachten.
- Browser-Dienst für die Editor-Mutation und das Editor-Lesen, als Teilnehmer des `SevenTvRunArbiter`.
- Karten: alle Gründe aus Abschnitt 5 mit eigenem Text, Aktionen „Erneut prüfen“ und „Bot entfernen lassen“, Kennzeichen
  „Bot entfernt bei Ablauf“, Zeilen für laufende Bot-Schritte, Rückfallhinweis auf der Wünsche-Seite.
- Vitest, Playwright, Backend-Tests, Live-Durchgang AK107, Doku-Abschluss samt Spec-Nachtrag.

### 1.2 Draußen

- Migrationen, Worker-Änderungen, neue Audit-Aktionen, neue Konfiguration.
- Austragen des Bots in 7TV aus Emote Purge heraus (bleibt Handarbeit in 7TV).
- Eine bedingte Anstoß-Route (Revision 1, Einschränkung zu P1-1).
- `my-wishes`: bekommt die neuen Grundtexte über `wish-labels.ts` mit, keine neuen Aktionen, keinen Rückfallhinweis.
- K7b, #496.

---

## 2. Verträge

Kennzeichnung: **[E]** = Festlegung dieses Plans (Betreiber kann widersprechen), **[B]** = vom Betreiber entschieden.

### 2.1 Backend-Ergänzungen (T1, T2) [B]

Keine Migration: Alle Werte stehen in vorhandenen Spalten oder kommen aus einem vorhandenen Dienst. Schichten wie im
Bestand (Regel 4): Verträge in `IWishBotService` (Core), Logik in `WishBotService` (Infrastructure), Handler übersetzen nur.

**(a) `GET …/wishes/bot`, neue Felder (T1)**

| Feld | Inhalt | Herkunft |
|---|---|---|
| `mode` | `manual`, `bot` oder `fallback` | `WishBotChannelState.Of` mit denselben Eingaben, die `WishService` für `WishDto.mode` benutzt (Einstellungszeile, Kontostand aus **einem** Read, Deckung durch die Pilot-Liste, Aktivierender als Admin per ID). Kein zweiter Rechenweg |
| `twitchChannelId` | die unveränderliche Twitch-ID der Kanalzeile, `null` für eine Zeile ohne ID | Kanalzeile |
| `ownerSevenTvUserId` | 7TV-ID des Kontos, das an dieser Twitch-ID hängt, sonst `null` | nur mit Query-Parameter `includeOwner=true`: `ISevenTvEmoteSetListService.ListByTwitchIdAsync(twitchChannelId)` (60-s-Cache je Twitch-ID, Breaker und Provider-Budget des Bestands) |
| `ownerLookup` | `skipped` (Parameter fehlt), `ok`, `none` (kein 7TV-Konto, oder Kanalzeile ohne Twitch-ID), `unavailable` (7TV nicht lesbar, Budget erschöpft) | derselbe Aufruf; neue Konstanten neben `WishBotChannelReasons` |

- Der Parameter existiert **[E]**, damit die Reads beim Beobachten (alle 10 s, bei jedem Ereignis) nie einen 7TV-Aufruf
  auslösen; nur das Vorbereiten des Dialogs fragt mit `includeOwner=true`. Die Rate-Limit-Policy der Route bleibt
  `InteractiveRead`; den 7TV-Verbrauch begrenzen Cache und Budget des Listendienstes. T1 hält im Task-Bericht fest, wie
  viele 7TV-Aufrufe ein kalter und ein warmer Read kosten.
- `mode` ist die Antwort auf „schreibt der Bot hier gerade“. `enabled` bleibt die gespeicherte Aktivierung (an ihr hängt
  D7), `available` und `listed` bleiben, wie sie sind.
- Der Kommentar „without any 7TV call“ an `GetChannelAsync` wird auf den Parameter eingeschränkt.
- **Weg zu `mode` (Revision 3, K5):** der vorhandene `IWishBotChannelStateReader.ReadAsync(settings, twitchChannelId)`
  (`WishBotChannelStateReader`, scoped), derselbe, über den `WishService` zu `WishDto.mode` kommt. Er liest die Kontozeile
  höchstens einmal je Scope und nur für einen aktivierten Kanal; dass `GetChannelAsync` daneben `availability.GetStateAsync`
  für `available` liest, ist erlaubt (Plan-487 2.3: Api-Antworten buchen nichts und dürfen zweimal lesen).
- **Abbildung des Listendienstes auf `ownerLookup` (Revision 3, K5):**

  | `EmoteSetListStatus` | `ownerLookup` | `ownerSevenTvUserId` |
  |---|---|---|
  | `Ok` mit `SevenTvUserId` | `ok` | die ID |
  | `Ok` ohne `SevenTvUserId` | `unavailable` (7TV hat geantwortet, aber ohne die ID; nie raten, nie `none`) | `null` |
  | `NoSevenTvAccount` | `none` | `null` |
  | `RateLimited`, `Unavailable`, `BudgetExhausted` | `unavailable` | `null` |
  | Kanalzeile ohne Twitch-ID (kein Aufruf) | `none` | `null` |

- **DI:** `WishBotService` bekommt zwei weitere Abhängigkeiten (`IWishBotChannelStateReader`,
  `ISevenTvEmoteSetListService`); registriert ist er in `AddEmotePurgeInfrastructure` (`ServiceCollectionExtensions.cs:393`),
  wird also auch im Worker-Graph gebaut. T1 prüft, dass beide dort auflösbar sind und dass die Fabrik von `Api.Tests` nichts
  Neues substituieren muss (sonst im Task-Bericht nennen).

**(b) Neue Route `POST …/wishes/bot/activation` mit erwarteten IDs (T2)**

Die geschützte Aktivierung bekommt eine **eigene Route** (Revision 2, R2-P1b). `POST …/wishes/bot/activate` aus K4 bleibt
unverändert (ohne Körper, 202 `{ activationPending: true }`): Ein Rollback-Image kennt die neue Route nicht und antwortet
einem K5-Tab darauf mit 404 statt mit einem ungeprüften 202 (2.12).

- Filterfolge wie `activate`: Gruppe (Name, Verwalter) → `WishBotActivationAuthorizationFilter` → `Bookkeeping`. Der Filter
  wird wiederverwendet, nicht kopiert; die neue Zeile bekommt ihren Fall in `Api.Tests` (Regel 11).
- Körper `{ expectedBotSevenTvUserId, expectedTwitchChannelId }`, beide Pflicht. Fehlt eines oder ist der Körper nicht
  bindbar: 400 `invalid_request_body`. `expectedTwitchChannelId` ist eine Festlegung dieses Plans **[E]** über BE3 hinaus
  (Sol P1-3 verlangt beide IDs): Die Inhaber-ID des Browsers gehört zu einer Twitch-ID, nicht zu einem Namen, und ein Name
  kann nach Umbenennen und Neueintritt auf eine andere Zeile zeigen.
- Der Dienst bekommt dafür eine zweite Methode, die die Prüfungen vor den gemeinsamen Kern von `ActivateAsync` setzt; der
  Kern wird geteilt, nicht kopiert, und `ActivateAsync` selbst verhält sich wie bisher (K4-Tests unverändert grün).
- Reihenfolge, alles hinter dem Kanal-Lock: Bindung des Filters (Bestand) → `expectedTwitchChannelId` ≠ Twitch-ID der
  gesperrten Zeile → 404 `channel_not_found` (kein neuer Code) → Konto nicht verfügbar → 409 `wish_bot_unavailable` →
  `expectedBotSevenTvUserId` ≠ aktuelle Bot-ID → **409 `wish_bot_account_changed`** (neu), nichts geschrieben, kein Ereignis,
  kein Anstoß → Modus aktiv → 409 `wish_bot_already_active` → weiter wie der Kern.
- Die Abweichung steht bewusst **vor** „schon aktiv“: Eine Antwort, die der Dialog als Erfolg lesen könnte, gibt es nie für
  ein anderes Konto als das eingeladene.
- **Stempel mit Datenbank-Präzision (Revision 3, K1):** Der Kern schreibt den Anfragestempel heute mit der vollen Auflösung
  der Uhr (`Now()`, 100-ns-Ticks), Postgres hält Mikrosekunden. Der gemeinsame Kern kürzt den Stempel deshalb **vor** dem
  Schreiben auf Mikrosekunden, mit derselben Regel, die `WishService`, `WishCaptureService` und der Runner schon je für sich
  haben (`ToDatabasePrecision`); die Kopie in `WishBotService` wird nicht die vierte, sondern die drei vorhandenen ziehen in
  einen gemeinsamen Helfer in Infrastructure um, wenn das ohne Verhaltensänderung geht, sonst bleibt es bei einer weiteren
  privaten Kopie (im Task-Bericht nennen). Das gilt auch für die K4-Route, die denselben Kern benutzt; sichtbar ist es dort
  nicht (die Datenbank kürzte ohnehin).
- **Transport:** `WishCommandResult` bekommt ein optionales Feld `ActivationRequestedAtUtc` (Muster
  `ExtendedExpiresAtUtc`), gesetzt bei Erfolg der Aktivierung mit dem Wert der Zeile nach dem Schreiben: bei einer neuen
  Anfrage der gekürzte Stempel, bei einer wiederverwendeten der gespeicherte.
- Antwort 202 `{ activationPending: true, activationRequestedAtUtc }`: dieser Wert, in derselben Serialisierung wie im DTO. Der Browser beobachtet genau diese Anfrage (2.5)
  und zieht genau diese zurück (c). Der Worker kopiert den Stempel bei der Bestätigung nach `activatedAtUtc`
  (`WishBotPass.Invitations.cs:356`); daran erkennt der Browser, **welche** Anfrage bestätigt wurde.
- Neuer Code nach Regel 7: `ApiErrorCodes.WishBotAccountChanged`, `web/src/app/core/i18n/api-error.ts`, `errors.api.*` in
  beiden Locales, alles in T2. Neuer `WishOutcome`-Wert und Zeile in `WishEndpoints.MapResult`.
- Das Token des Verwalters gehört nicht in diesen Vertrag; `WishBotRoutesTokenBoundaryTests` wird um die neuen Felder und die
  beiden neuen Routen erweitert.
- Die ungeschützte K4-Route bleibt im neuen Image erreichbar. Das Frontend ruft sie nie; `docs/Operations.md` nennt für
  einen Aufruf von Hand ab jetzt die neue Route. Ob die alte nach dem Rollback-Fenster entfällt, ist Betreiberfrage N5.

**(c) Zurückziehen: eigene Route `DELETE …/wishes/bot/request?requestedAtUtc=<Stempel>` (T2)**

Eigene Route statt Parameter an `DELETE …/wishes/bot` **[E]**: Ein Parameter an der abschaltenden Route macht aus einem
vergessenen oder verlorenen Parameter stillschweigend ein Abschalten samt Ende jedes Bot-Eigentums. Mit eigener Route kann
ein Zurückziehen nie abschalten, was immer der Client sendet.

- Filter (Revision 2, R2-P2b): **nur die Gruppe** (Name, `ChannelManagementAuthorizationFilter`) und `Bookkeeping`, **kein**
  `WishSettingsAuthorizationFilter`. Der Settings-Filter liest die gespeicherte Aktivierung und antwortete einem Mod nach
  der Bestätigung 403, bevor der Dienst den Konflikt melden kann. Er bleibt an `DELETE …/wishes/bot`.
- Warum das niemandem mehr erlaubt als heute: Die Route fasst eine Zeile mit `BotModeEnabled = true` nie an (erste Prüfung
  unter dem Lock, auch im Rückfall, der dieselbe gespeicherte Aktivierung hat). Ein normaler Mod kann über sie also keinen
  aktiven Modus beenden, wem auch immer er gehört. Eine offene Anfrage darf heute schon jeder Verwalter zurückziehen (K4-Test
  `Deactivate_APendingRequest_IsCancelledByAModerator_PendingOnly`).
- `requestedAtUtc` ist die Zeichenkette aus dem DTO, unverändert durchgereicht (Postgres hält Mikrosekunden, ein `Date`
  nicht; Muster `deleteWish`, K7a W6). Fehlt sie oder ist sie kein Zeitstempel: 400 `invalid_request_body`.
- Hinter dem Kanal-Lock, in dieser Reihenfolge: `BotModeEnabled` → **409 `wish_bot_already_active`**, nichts geschrieben
  (unabhängig vom effektiven Modus und vom Aufrufer); keine Anfrage → 204 ohne Audit und ohne Ereignis; Anfrage mit anderem Stempel → 409 `wish_state_conflict` (jemand hat neu
  angefragt, die zieht dieser Klick nicht zurück); sonst genau das, was der Zweig „nur Anfrage“ von `DeactivateAsync` heute
  tut (Anfrage leeren; bei offenem Annahmeversuch bleiben Versuch, Bindung und Wiederholungsstempel, `activationError =
  invitation_accept_unresolved`; Audit `wish.botDeactivate` mit `pendingOnly`; ein `wish.changed`), 204.
- Der gemeinsame Teil wird aus `DeactivateAsync` herausgezogen, nicht kopiert. `DELETE …/wishes/bot` behält sein Verhalten
  einschließlich des Zweigs „nur Anfrage“ (K4-Vertrag, K4-Tests); das Frontend benutzt es nur noch zum Abschalten.

### 2.2 Editor-Mutation im Browser (`SevenTvEditorService`, T4)

- **Endpunkt:** `https://7tv.io/v4/gql`, `Authorization: Bearer <Token des Verwalters>`; das Token kommt ausschließlich aus
  `SevenTvTokenService` und geht ausschließlich an diese Adresse.
- **Mutation:** `userEditors { create(userId, editorId, permissions) }` mit `userId` = `ownerSevenTvUserId`, `editorId` =
  erwartete Bot-ID, `permissions` = vollständiges `UserEditorPermissionsInput` (alle Felder Pflicht): **nur
  `emoteSet.manage = true`, jedes andere Feld `false`**. Rückgabe-Auswahl `userId`, `editorId`, `state`. `resultPath` =
  `['userEditors', 'create']`.
- **Ausführung über die vorhandene `SevenTvRunEngine` [E]** mit genau einer Zeile und eigener Engine-Instanz (Muster
  `WishAddService`): das Erkennen von verkleidetem und echtem 429, Token-Löschen bei 401/403 und „abgelehnt“ gegen
  „Antwort verloren“ sind dort gebaut und getestet. Die Set-ID des Starts ist hier ein Platzhalter, `buildRequest` liest sie
  nicht. `transportLossIsUnknown = true`.
- **Platzhalter des Laufs:** Set-ID `'editor'` (nie gelesen); die eine Zeile trägt `key = 'editor-' + twitchChannelId`,
  `sevenTvEmoteId = ''` und `name` = Kanalname. Kein Feld davon erreicht 7TV; `buildRequest` baut die Variablen allein aus
  dem Ziel.
- **Keine automatische Wiederholung nach 429 (Revision 3, K3b) [B].** Die Engine wiederholt einen gedrosselten Schritt
  heute bis zu `MAX_RATE_LIMIT_RETRIES`-mal (`runWithBackoff`). Minimaler, additiver Eingriff in
  `seven-tv-run-engine.ts`: (1) `RunOperation` bekommt ein optionales `rateLimitRetries` (weggelassen = heutiger Wert);
  (2) `RunFailure` bekommt ein optionales Kennzeichen `rateLimited`, gesetzt genau beim Aufgeben nach Drosselung. Mit
  `rateLimitRetries = 0` endet die Zeile beim ersten 429 (verkleidet oder echt) sofort als `failed` mit dem Kennzeichen,
  ohne Pause und ohne zweites Senden. Kein anderer Lauf setzt das Feld; dessen Verhalten bleibt, wie es ist (Engine-Spec:
  ein Fall ohne das Feld unverändert, ein Fall mit 0).
- **Vor dem Senden** (Hook `beforeStep`; da es keine Wiederholung gibt, genau einmal je Lauf), in dieser Reihenfolge, jede
  Stufe mit Timeout 8 s:
  1. Das Token ist noch das, mit dem der Versuch begann.
  2. Ein frisches `GET …/wishes/bot` zeigt `available = true` und dieselbe Bot-ID und Twitch-ID wie das gepinnte Ziel (2.5).
  3. Ein frisches Editor-Lesen (2.3) für genau das gepinnte Paar zeigt `absent`.
  Nur wenn alle drei gelten, geht die Mutation hinaus; sonst wird die Zeile übersprungen. Ein Editor-Lesen, das selbst
  gedrosselt wird, zählt als `unreadable` und führt zu `skipped(stateUnreadable)`; der Hook gibt **nie**
  `StepGate.rateLimited` zurück (das hieße Pause und erneuter Anlauf). Die neuen Überspring-Gründe kommen als Schlüssel in
  `SkipReasonKey` (`wishes.bot.write.skipped.*`).
- **Übergabe des Ziels (Revision 3, K4):** Der Dienst hält keinen Ablaufzustand. `start(target, hooks)` bekommt das gepinnte
  Ziel (drei IDs, Kanalname) und das Token der Bestätigung als Argumente; die Reads des Hooks macht der Dienst selbst über
  `WishService.getBot` (T3) und sein eigenes Editor-Lesen.
- **Ergebnis (geschlossene Vereinigung):**

  | Ergebnis | Woran erkannt | Bedeutung |
  |---|---|---|
  | `created` | Zeile `done` | 7TV hat den Eintrag angelegt (in der Probe `state = PENDING`) |
  | `lackingPrivileges` | `errorCode = LACKING_PRIVILEGES` (nur der Code, nie der Text) | der Aufrufer darf in 7TV keine Editoren verwalten (AK108) |
  | `tokenInvalid` | `httpStatus` 401 oder 403 | 7TV nimmt das Token nicht; die Engine hat es gelöscht |
  | `throttled` | `failed` mit dem Kennzeichen `rateLimited` | 7TV drosselt; nichts wurde eingetragen |
  | `rejected` mit Text | jede andere GraphQL-Ablehnung | Grund unbekannt, 7TVs Text wird gezeigt |
  | `unknown` | Zeile `unknown` (Antwort verloren, Abbruch durch die Frist) | ob der Eintrag entstand, ist offen |
  | `skipped` mit Grund | `beforeStep` hat übersprungen: `tokenChanged`, `targetChanged`, `botUnavailable`, `editorPresent` (mit dem gelesenen Zustand), `stateUnreadable` | nichts gesendet |
  | `notStarted` | Engine startete nicht | nichts gesendet |

  Die Fehlerform für „Bot ist schon Editor oder schon eingeladen“ ist ungemessen. Sie fällt in `rejected`; kein Weg hängt an
  ihrem Code (2.4).

### 2.3 Editor-Lesen im Browser: fünf Zustände (T4)

`readBotEditorState(botSevenTvUserId, ownerSevenTvUserId)`, ohne Token, dieselbe öffentliche Abfrage wie der Worker
(`users.user(id).editorFor { userId state permissions { emoteSet { manage } } }`, `SevenTvApiClient.cs:68`), Timeout 8 s,
Muster `seven-tv-emote-lookup.ts`. Das Ergebnis folgt K4s `BotAccountEditorEntry.Of`, mit einer Verfeinerung von
`not_editor`, weil der Browser daraus verschiedene Schritte ableitet:

| Zustand | Bedingung am Eintrag für diesen Inhaber | Entspricht bei K4 |
|---|---|---|
| `absent` | kein Eintrag | `not_editor` (Absent) |
| `usableInvitation` | `PENDING` **und** `emoteSet.manage` | `invited` |
| `usableEditor` | `ACCEPTED` **und** `emoteSet.manage` | `editor` |
| `needsRepair` | Eintrag vorhanden, aber nicht nutzbar: `ACCEPTED` oder `PENDING` ohne `emoteSet.manage`, `REJECTED`, unbekannter Zustand | `not_editor` |
| `unreadable` | Fehler, Timeout, Rate-Limit, Antwort ohne `editorFor`-Liste | Read nicht verfügbar |

Zwei Einträge für denselben Inhaber oder ein Eintrag ohne `userId` machen die Antwort `unreadable` (nie raten). Der
Abgleich der Tabelle mit `BotAccountEditorEntry.Of` ist ein eigener Testfall mit denselben Wertepaaren wie K4s Test.

### 2.4 Wege durch den Dialog und der AK99-Nachtrag [B]

**AK99 (Nachtrag 2026-11-29, ersetzt den Wortlaut):** Die Aktivierungsanfrage (seit Revision 2
`POST …/wishes/bot/activation`; im Folgenden kurz `activate`) wird nur gesendet,

1. nach einer Editor-Mutation, deren Erfolg 7TV in der Antwort bestätigt hat (Ergebnis `created`), **oder**
2. ohne Mutation, wenn ein Editor-Lesen, das in diesem Dialogdurchgang nach dem Bestätigen der Zustimmung begonnen hat, für
   genau das Paar aus Inhaber-ID und erwarteter Bot-ID `usableEditor` oder `usableInvitation` zeigt.

Fall 2 läuft automatisch nur, solange in diesem Durchgang keine Mutation gescheitert oder ungeklärt geblieben ist. Danach
geht nichts mehr von selbst an die Api: Der Dialog liest neu, und nur wenn dieses Lesen einen der beiden nutzbaren Zustände
zeigt, bietet er „Jetzt prüfen“ an; erst dieser Klick sendet `activate`. Ohne gesetzten Haken löst weder ein Klick noch eine
Taste eine Anfrage aus. Je Zustimmung geht höchstens eine Aktivierungsanfrage hinaus; nach einer Antwort, die offen lässt,
ob sie ankam, liest der Dialog nur noch (2.5). Das Tor ist E24 auf dem Server; die Reihenfolge im Browser war nie eines.

| Lesen nach dem Bestätigen | Weg |
|---|---|
| `usableEditor`, `usableInvitation` | Prüfweg: kein Token, kein Schreiben, `activate`. Der Dialog sagt, dass der Bot schon eingetragen bzw. eingeladen ist |
| `absent`, feiner Zeiger | Schreibweg: Token-Schritt (falls nötig), Mutation, `activate` |
| `absent`, grober Zeiger [E] | kein Schreiben (Hausregel K3: keine 7TV-Schreibaktion auf dem Handy). Anleitung, den Bot in 7TV oder am Rechner einzutragen; „Erneut lesen“ |
| `needsRepair` | kein Schreiben (ein zweites `create` kann den vorhandenen Eintrag nicht reparieren). Anleitung: in 7TV dem Bot „Emote-Sets verwalten“ geben, oder ihn austragen und neu beginnen; „Erneut lesen“ |
| `unreadable` | kein Schreiben, kein `activate`. „Erneut lesen“ |

Nach einem Schreiben:

| Ergebnis | Danach |
|---|---|
| `created` | `activate` |
| `lackingPrivileges` | Grund nennen, neu lesen. Zeigt das Lesen einen nutzbaren Zustand: „Jetzt prüfen“ (ein Mod mit Editor-Grant darf nach E24 aktivieren, wenn der Bot schon Editor ist). Sonst: Hinweis, dass der Inhaber oder ein Editor mit „Editoren verwalten“ eintragen muss |
| `tokenInvalid` | zurück zum Token-Schritt, Zustimmung bleibt |
| `throttled` | Der Durchgang endet ohne Eintrag: „7TV drosselt gerade, später erneut“. Kein automatischer zweiter Versuch, kein „Erneut eintragen“; nur „Neu beginnen“ (neue Zustimmung) und „Schließen“ |
| `rejected`, `unknown` | neu lesen (P2-6): nutzbar → „Jetzt prüfen“; `absent` → „Erneut eintragen“ (eine zweite Mutation, läuft erneut durch `preparing`, 2.5); `needsRepair` → Anleitung; `unreadable` → „Erneut lesen“. Bei `rejected` steht 7TVs Text dabei |
| `skipped (targetChanged)` | zurück zur Zustimmung mit dem Hinweis, dass sich das Ziel geändert hat (2.5) |
| `skipped (botUnavailable)` | Hinweis „der Bot ist gerade nicht verfügbar“, kein `activate` |
| `skipped (editorPresent)`, nutzbarer Zustand | ging in diesem Durchgang noch keine Mutation hinaus: Prüfweg wie beim Lesen nach dem Bestätigen. War es ein „Erneut eintragen“ nach einer gescheiterten oder ungeklärten Mutation: „Jetzt prüfen“ als eigener Klick (AK99-Nachtrag) |
| `skipped (editorPresent)`, `needsRepair` | Anleitung |
| `skipped (stateUnreadable)`, `skipped (tokenChanged)` | „Erneut lesen“ bzw. Token-Schritt |

Warum Zustand statt Fehlercode: Nach dem Abschalten bleibt der Bot in 7TV Editor, erneutes Aktivieren ist also der
Normalfall für „schon eingetragen“. Der Dialog sieht deshalb vorher nach und schreibt dort gar nicht. Der Read kann einer
frischen Einladung hinterherhinken; dann lehnt 7TV das Schreiben ab, und das Neu-Lesen danach entscheidet, was angeboten
wird. `GET …/wishes/bot` taugt nicht zum Nachsehen: Die Api kennt den Editor-Status des Bots vor einer Aktivierung nicht.

### 2.5 Ablauf der Aktivierung (Zustandsmaschine, T5)

Träger: `WishBotActivationFlow` (core/wishes), eine Instanz je Dialog, alle Zustände als Signale (Regel 14).

```
consent ─► targeting ─► token ─► preparing ─► writing ─► requesting ─► observing ─► confirmed | confirmedFallback
   ▲           │          │          │           │           │             ├─► activationFailed(reason)
   │           │          │          │           │           │             ├─► withdrawn | replaced | supersededActive
   │           │          │          │           │           │             └─► unconfirmed ─erneut prüfen─► observing | Endzustand
   │           │          │          │           │           ├─► reconciling ─► unresolved(gelesener Stand)
   │           │          │          │           │           └─► apiRejected(code) | targetChanged | alreadyActive | versionMismatch
   │           │          │          │           └─► writeFailed(…) / skipped(…) / throttled ─► Folgeschritte (Tabelle unten)
   │           │          │          ├─► requesting                       (Prüfweg)
   │           │          │          └─► guidance(absentCoarse | needsRepair | unreadable)
   │           │          └─ Abbrechen ─► consent
   │           │          │          └─► notStarted(busy | timeout) ─ Nochmal starten ─► preparing
   │           └─► notStarted(botUnavailable | forbidden | ownerUnknown) | alreadyActive | requestOpen | versionMismatch
   └── targetChanged (Haken gelöscht, Hinweis) ◄── jede spätere Abweichung vom Ziel
```

- **Durchgang:** Jeder Start aus `consent` zählt eine Durchgangsnummer hoch. Jede Antwort (Api, 7TV, Timer) trägt die Nummer,
  unter der sie angefragt wurde; eine Antwort mit älterer Nummer oder nach einem Endzustand wird verworfen.
- **Ziel (Revision 2, R2-P2d):** `targeting` ist das erste Lesen nach dem Bestätigen, ohne Anspruch am Arbiter:
  `GET …/wishes/bot?includeOwner=true` (Timeout 8 s) und danach das Editor-Lesen. Die drei IDs **dieser** Antwort
  (`twitchChannelId`, `ownerSevenTvUserId`, `botSevenTvUserId`) sind das Ziel des zugestimmten Versuchs und bleiben bis zu
  seinem Ende fest. Jede spätere Antwort, die eine der drei anders zeigt (das Lesen nach dem Token-Schritt, die Prüfung vor
  dem Senden, 409 `wish_bot_account_changed`), beendet den Versuch **ohne Schreiben** und führt zurück zu `consent`: Haken
  gelöscht, Hinweis „das Ziel hat sich geändert“. Erst eine neue Zustimmung pinnt ein neues Ziel.
  In `targeting` entscheidet sich auch: `mode` fehlt in der Antwort → `versionMismatch` (2.12); `enabled` → `alreadyActive`;
  **`activationPending` → `requestOpen`** (Revision 3, K6): Es liegt schon eine Anfrage, womöglich die eines anderen
  Verwalters; ein POST würde sie nur wiederverwenden, und der Dialog hielte fremde Zustimmung für die eigene. Deshalb kein
  Schreiben und kein POST; der Dialog zeigt den Kanalstand („eine Anfrage ist offen, seit …“), der Abschnitt beobachtet sie
  und bietet das Zurückziehen an. Dieselbe Prüfung gilt beim frischen Lesen in `preparing`;
  `available = false` oder `botSevenTvUserId = null` → `notStarted(botUnavailable)`; `canActivate = false` →
  `notStarted(forbidden)`; `ownerLookup` ≠ `ok` → `notStarted(ownerUnknown)` mit dem Grund; sonst die Wegwahl nach 2.4.
- **token:** nur im Schreibweg und nur ohne Token in der Sitzung, als Schritt im selben Dialog (2.9), vor jedem Anspruch am
  Arbiter, weil er beliebig lange dauern darf. Abbrechen führt zurück zu `consent`.
- **preparing**, mit Anspruch am Arbiter (`startCheckPending` des Editor-Dienstes), Höchstdauer 30 s, danach
  `notStarted(timeout)`:
  1. Arbiter belegt (`activeRun() !== null` oder `foreignStartPending('editor')`) → `notStarted(busy)`,
     `noteRefusedStart('editor')`.
  2. Dasselbe Paar aus `GET` und Editor-Lesen wie in `targeting`, frisch. Weicht eine der drei IDs vom Ziel ab →
     `targetChanged`. Sonst gelten die Entscheidungen aus `targeting` erneut, mit dem frischen Stand; zeigt das Lesen jetzt
     einen nutzbaren Zustand, gilt der Prüfweg.
  3. Schreibweg: Engine starten. Der Anspruch geht ohne Lücke von `startCheckPending` auf `isRunning` über. Die Prüfung vor
     dem Senden (2.2) läuft im Lauf selbst, unmittelbar vor der einen Mutation.
- **writing:** Höchstdauer 90 s (die Prüfung vor dem Senden eingeschlossen; Rate-Limit-Pausen gibt es nicht mehr); danach bricht der Ablauf die Engine ab (`cancel()`),
  das Ergebnis ist `unknown`. Ergebnis nach 2.2, Folge nach 2.4.
- **requesting:** `POST …/wishes/bot/activation` mit den IDs des Ziels, Timeout 15 s, Anspruch am Arbiter als `isSettling`.
  Es gibt je Durchgang **höchstens einen** solchen POST.
  - 202 → `observing`; der Stempel `S` der Antwort ist die beobachtete Anfrage und bleibt fest.
  - 409 `wish_bot_account_changed` → `targetChanged` mit dem Zusatz, dass eine Einladung an das frühere Bot-Konto bestehen
    kann („in 7TV austragen, falls nicht gewollt“).
  - 409 `wish_bot_already_active` → ein `GET` → `alreadyActive` mit dem gelesenen Modus. Kein „von dir aktiviert“: Ohne
    Stempel lässt sich nicht sagen, wessen Anfrage das war.
  - **Eindeutige Ablehnung** = Status 4xx **mit** einem bekannten `errorCode` → `apiRejected` mit dem Schlüssel aus
    `apiErrorTranslationKey` (403 `wish_bot_activation_forbidden`, AK105; 403 `wish_bot_channel_not_listed`; 409
    `wish_bot_unavailable`; 400).
  - **Route unbekannt** = 404 oder 405 ohne bekannten `errorCode`, oder eine 2xx-Antwort ohne die erwartete Form →
    `versionMismatch` (2.12).
  - **Alles andere ist mehrdeutig** (Revision 2, R2-P1a): Status 0, Timeout, **jedes** 5xx, auch mit `errorCode`
    (`unexpected_error`, 503) → `reconciling`.
- **reconciling** liest genau einmal (`GET`, Timeout 8 s) und endet immer in **`unresolved`**. Der Dialog zeigt den
  gelesenen Stand als Stand des Kanals, nicht als Ergebnis dieses Versuchs: „eine Anfrage ist offen“ (der Abschnitt
  beobachtet sie weiter und bietet das Zurückziehen an), „der Bot-Modus ist aktiv“, „es liegt keine Anfrage“, oder „der Stand
  ließ sich nicht lesen“. **Es gibt kein „Erneut versuchen“.** Der einzige Weg zu einem weiteren POST ist „Neu beginnen“:
  zurück zu `consent` mit gelöschtem Haken, also neue Zustimmung, neues Ziel, frisches Editor-Lesen, neuer Anspruch am
  Arbiter. Zieht ein anderer Verwalter die Anfrage inzwischen zurück, kann ein Klick im alten Dialog sie so nicht
  wiederherstellen.
  - Der Anspruch `isSettling` endet mit dem Verlassen von `requesting` bzw. `reconciling`, spätestens nach 25 s.
- **observing** (liest nur, kein Anspruch am Arbiter): ein Fenster von 60 s. Gelesen wird über den sequenzierten Leser
  (2.7) bei jedem `wish.changed` des Kanals und alle 10 s; umgesetzt ist ein sofortiges Lesen beim Öffnen des Fensters und **kein** Lesen bei Fristende (ein am Fristende noch ausstehendes Lesen wird verworfen). Entscheidung je angewandter Antwort
  (Revision 2, R2-P2a), in dieser Reihenfolge:
  1. `activationPending` mit `activationRequestedAtUtc` = `S` → weiter beobachten.
  2. `activationPending` mit einem anderen Stempel → **`replaced`**: „die Anfrage wurde durch eine neuere ersetzt“. Die neue
     wird nicht übernommen; der Abschnitt zeigt sie.
  3. `enabled`, `activatedAtUtc` = `S`, Twitch-ID = Ziel: Diese Anfrage wurde bestätigt. Bot-ID = Ziel und `mode = bot` →
     **`confirmed`**; `mode = fallback` → **`confirmedFallback`** mit Grund (die Aktivierung ist gespeichert, der Bot
     schreibt gerade nicht); Bot-ID ≠ Ziel (das Konto wechselte nach der Bestätigung) → **`confirmedFallback`** mit Grund
     `bot_account_changed` (Revision 3), was immer `mode` sagt.
  4. `enabled` mit einem anderen `activatedAtUtc` oder einer anderen Twitch-ID → **`supersededActive`**: „der Bot-Modus ist
     aktiv, aber nicht durch diese Anfrage“.
  5. weder offen noch aktiv, `activationError` gesetzt → `activationFailed(reason)`. Der Grund trägt keinen Stempel; der Text
     nennt ihn als Stand des Kanals.
  6. sonst → `withdrawn`.
  Stempel werden als Zeichenketten verglichen, nie über `Date`. Die 60 s sind ein eigener Timer: Bei Ablauf wird
  `unconfirmed` gesetzt, auch wenn ein Read noch unterwegs ist; dessen Antwort gehört zu einem beendeten Fenster und wird
  verworfen. Ein gescheiterter Read entscheidet nichts.
- **unconfirmed** (AK101): Der Modus gilt nicht als aktiv. **„Erneut prüfen“ sendet genau ein `GET` und öffnet ein neues
  60-s-Fenster für denselben Stempel `S`; es ruft nie eine Aktivierungsroute** (P1-1). Der Text sagt, dass die Bestätigung
  bei einer frischen Einladung einige Minuten dauern kann, bei unlesbarem 7TV länger, und im Hintergrund weiterläuft.
- **Schließen:** in `preparing`, `writing`, `requesting`, `reconciling` gesperrt (alle vier haben eine Frist). Sonst frei;
  der Abschnitt zeigt eine offene Anfrage selbst.
- **Arbiter (AK106):** ein durchgehender Anspruch von `preparing` bis zum Ende von `requesting`/`reconciling`. `targeting`
  und das Beobachten des Workers liegen **bewusst außerhalb**: Beide schreiben nichts, und das Beobachten kann Minuten
  dauern; ein Anspruch dort würde jeden Löschlauf sperren, solange 7TV einen Read nicht liefert.
- **Abbau:** Wird der Ablauf zerstört, bricht er die Engine ab und gibt den Anspruch zurück. Als Rückhalt nimmt der
  Editor-Dienst seine Anspruchssignale nach ihrer Höchstdauer selbst zurück.
- **Folgeschritte (Revision 3, K2).** Regel: Jeder Schritt, der nach 7TV schreibt oder die Aktivierungsanfrage sendet, läuft
  **erneut durch `preparing`**: Belegt-Prüfung, 30-s-Frist, frisches `GET` und frisches Editor-Lesen gegen das gepinnte Ziel.
  Der Anspruch am Arbiter endet mit jedem Verlassen der Kette `preparing → writing → requesting → reconciling`, also auch
  beim Eintritt in `writeFailed`, `skipped`, `throttled`, `guidance` und `notStarted`; das Lesen danach hält keinen
  Anspruch. Zwischen zwei Ansprüchen desselben Dialogs kann ein anderer Lauf starten; der nächste Schritt wird dann in
  `preparing` als `busy` abgewiesen. So ist AK106 lückenlos: Kein Schreiben und kein POST ohne Anspruch, kein Anspruch ohne
  Frist.

  | Zustand | Knopf | Ziel | Anspruch |
  |---|---|---|---|
  | `writeFailed(rejected | unknown)`, Neu-Lesen `absent` | Erneut eintragen | `preparing` → `writing` (Schreibweg erzwungen; zeigt das Lesen dort einen nutzbaren Zustand, endet es als `skipped(editorPresent)`) | neu |
  | `writeFailed(…)` oder `skipped(editorPresent)`, Neu-Lesen nutzbar | Jetzt prüfen | `preparing` → `requesting`; zeigt das Lesen dort keinen nutzbaren Zustand mehr, zurück in den Hinweiszustand | neu |
  | `writeFailed(tokenInvalid)`, `skipped(tokenChanged)` | (Token-Schritt) | `token` → `preparing` | neu |
  | `guidance(…)`, `skipped(stateUnreadable)`, Neu-Lesen `unreadable` | Erneut lesen | ein `GET` und ein Editor-Lesen ohne Anspruch; danach Wegwahl nach 2.4, ein Schreibweg wieder über `preparing` | keiner |
  | `notStarted(busy | timeout)` | Nochmal starten | `preparing` (dieselbe Zustimmung, es ging nichts hinaus) | neu |
  | `notStarted(ownerUnknown: unavailable)` | Erneut lesen | `targeting` | keiner |
  | `throttled`, `unresolved`, `apiRejected`, `alreadyActive`, `requestOpen`, `supersededActive`, `replaced`, `withdrawn`, `activationFailed`, `notStarted(botUnavailable | forbidden | ownerUnknown: none)` | Neu beginnen (wo sinnvoll) | `consent`, Haken gelöscht, neuer Durchgang | – |
  | `unconfirmed` | Erneut prüfen | ein `GET`, neues Fenster | keiner |
  | `versionMismatch`, `confirmed`, `confirmedFallback` | Schließen | – | – |

  „Neu beginnen“ steht nicht bei `apiRejected` mit 403 (die Antwort bliebe dieselbe) und nicht bei `alreadyActive`.
- **Rückgabe des Dialogs:** `true` nur bei `confirmed`. Der Abschnitt liest nach jedem Schließen neu, was immer der Dialog
  meldet.

### 2.6 Abschnitt „Bot-Modus“ im Settings-Tab (T7)

Eigene Komponente `WishBotSection`, eingebunden in `WishSettingsSection` unter den Kanal-Vorgaben, als Unterblock (`h4`,
keine eigene Trennlinie, wie `WishRewardsSection`). Eingaben: `channelName`, `botModeAvailable` (aus `/permissions`). Zustand
aus dem sequenzierten Leser (2.7).

| Anzeige | Bedingung | Inhalt |
|---|---|---|
| nichts | `mode = manual`, keine offene Anfrage, kein `activationError`, `listed = false` und `botModeAvailable = false` | ein Betreiber ohne Bot und ein Kanal außerhalb der Pilot-Liste sehen keinen Block (AK103 „fehlt“) |
| „derzeit nicht verfügbar“ | wie oben, aber `listed = true` und `available = false` | ein Satz, kein Knopf (AK103 „erklärt den Grund“) |
| aus, aktivierbar | `mode = manual`, keine Anfrage, `botModeAvailable`, `canActivate !== false` | Kurztext, Knopf „Bot-Modus aktivieren“; ein gespeicherter `activationError` steht als Grund darüber |
| aus, nicht berechtigt | wie oben, `canActivate = false` | Satz, wer aktivieren darf; kein Knopf |
| Anfrage offen | `activationPending` | „Bestätigung steht aus“, seit wann; „Erneut prüfen“ (liest); „Anfrage zurückziehen“ für jeden, der den Block sieht |
| Seite veraltet | die Antwort trägt kein `mode` | Hinweis „Seite neu laden“, keine Knöpfe (2.12) |
| aktiv | `mode = bot` | „aktiv seit“, „aktiviert von“; „Abschalten“ nur bei `canDeactivate` |
| Rückfall | `mode = fallback` | Grund (`suspendedReason`; ohne Grund: Bot nicht verfügbar bzw. Editor-Status wird geprüft), Satz „bis dahin von Hand“; „Abschalten“ wie oben |

- `canActivate = null` zählt als „darf versuchen“.
- **Zurückziehen:** `DELETE …/wishes/bot/request` mit `activationRequestedAtUtc` der gezeigten Antwort. 204 → neu lesen,
  Meldung „zurückgezogen“. **409 `wish_bot_already_active` → neu lesen, Meldung „der Bot-Modus wurde inzwischen bestätigt“;
  kein Abschalten.** Der Block zeigt danach „aktiv“, und „Abschalten“ steht dort nur, wenn die neu gelesene Antwort
  `canDeactivate` trägt, mit der vollen Bestätigung. 409 `wish_state_conflict` → neu lesen, Meldung „die Anfrage wurde
  inzwischen erneuert“. Ein 403 `wish_settings_restricted` kann diese Route nicht mehr geben (2.1 (c)); 404 oder 405 ohne
  bekannten `errorCode` → Hinweis „Seite neu laden“ (2.12).
- **Abschalten (AK102):** Bestätigungsdialog (`openConfirmDialog`) mit „laufende Wünsche werden zu Erinnerungen, der Bot
  entfernt nichts mehr“ und „der Bot bleibt in 7TV Editor, bis du ihn dort austrägst“. Danach `DELETE …/wishes/bot`. 204 →
  neu lesen. 403 `wish_settings_restricted` → neu lesen, Knopf weg, Erklärsatz. Ohne `canDeactivate` gibt es den Knopf
  nicht, auch nicht gesperrt. Das 403 der Api für einen solchen Mod ist K4-Bestand (`WishEndpointsTests.cs:219`).
- Ein `activationError = invitation_accepted_after_abort` nach einem Zurückziehen steht als Grund im Block „aus“, mit dem
  Schritt „in 7TV austragen, falls nicht gewollt“.
- Der vorhandene Satz `wishes.settings.botActive` bleibt.
- Statusmeldungen nach §4.5: eine dauerhaft montierte `role="status"`-Zeile.

### 2.7 Ein sequenzierter Leser für den Kanalzustand (T3)

`WishBotStateReader` (core/wishes), benutzt vom Ablauf, vom Abschnitt und von der Wünsche-Seite; je Verwender eine Instanz.

- **Ein Read zur Zeit.** Ein Auslöser, während ein Read läuft, merkt nur „noch einmal“ vor; nach der Antwort folgt genau
  ein weiterer Read. Auslöser: `wish.changed` (über `liveReload`, 500 ms entprellt), ein Intervall, ein ausdrücklicher Aufruf.
- **Laufende Nummer.** Jeder Read bekommt eine; angewandt wird eine Antwort nur, wenn ihre Nummer größer ist als die der
  zuletzt angewandten.
- **Befehlsgrenze.** Ein eigener Schreibbefehl des Verwenders (`activate`, Zurückziehen, Abschalten) setzt bei seinem
  **Abschluss** eine Grenze: Antworten von Reads, die vor diesem Abschluss begonnen haben, werden verworfen, und ein frischer
  Read startet. So kann ein alter „Anfrage offen“-Stand die Anzeige nach einem Zurückziehen nicht zurückholen.
- **Timeout** je Read 8 s; ein gescheiterter Read ändert den gezeigten Zustand nicht.
- **Auffrischen ohne Ereignis [E]:** alle 60 s, solange das Dokument sichtbar ist, und einmal beim Zurückkehren in den Tab.
  Grund: Ein Notaus oder ein Token-Wechsel stößt den Worker an, erzeugt in einem ruhigen Kanal aber kein `wish.changed`
  (Sol P2-8). Im Beobachtungsfenster des Ablaufs sind es 10 s.
- **Moduswechsel (Revision 2, R2-P2e):** Der Leser meldet, wenn sich `mode` zwischen zwei angewandten Antworten ändert. Die
  Wünsche-Seite lädt darauf die Listen „Offen“ und „Laufend“ und die Zusammenfassung (Zähler der Kopfzeile) neu, wie nach
  einem `wish.changed`. Grund: Im Rückfall wandern freigegebene Wünsche serverseitig nach „Offen“ und bekommen erst mit
  `mode = manual` in ihrer eigenen Zeile die manuellen Aktionen; ohne das Neuladen stünde der Hinweis „von Hand erledigen“
  minutenlang über Karten ohne Knopf.
- Kanalwechsel verwirft alles und beginnt neu.

### 2.8 Karten (T8)

**Gründe (AK104).** `wish.model.ts` bekommt exportierte Listen, Spiegel von `WishStatusReason.Presented` und `.Failed`
(`WishStatus.cs:109-112`): zehn `presented`-Gründe (`expired`, `protected`, `coverage_gap`, `not_bot_owned`,
`ownership_lost`, `unconfirmed`, `bot_unavailable`, `unconfirmed_start`, `already_in_set`, `repair_review`) und fünf
`failed`-Gründe (`alias_conflict`, `set_full`, `emote_gone`, `not_editor`, `unknown`). `wishReasonKey` liefert für jeden
`wishes.reason.<grund>`, für Unbekanntes weiter `wishes.reason.other`. **Die Hinweise offener Wünsche
(`wishes.pending.hint.*`, vier Werte) bleiben unverändert** und kommen als dritte Liste in denselben Test. Dazu Listen für
`suspendedReason` (vier) und `activationError` (fünf) mit `wishes.bot.suspended.<wert>` und
`wishes.bot.activationError.<wert>`, je mit `other`. Der Abgleich C# → TypeScript bleibt Disziplin (wie Regel 7); der Test
hält TypeScript ↔ Locales.

**Aktionen.** Zwei neue `WishAction`-Werte:

| Aktion | Erscheint bei | Gruppe | Bestätigung | Route |
|---|---|---|---|---|
| `recheck` | `presented` mit Grund `unconfirmed` und `mode = 'bot'` | aufbauend, vor `adopt` | nein | `POST …/recheck` |
| `botRemove` | `presented`, `botOwned`, Grund ∈ `protected`, `coverage_gap`, `bot_unavailable`, `removalQueuedAtUtc = null` | zerstörend, vor `remove` | ja (`wishes.confirm.botRemove`) | `POST …/bot-remove` |

Beschriftung (Revision 3): Die Karten-Aktion heißt „Vom Bot erneut prüfen lassen“ (sie schreibt: ein Befehl an die Api).
„Erneut prüfen“ bleibt dem Dialog und dem Abschnitt vorbehalten, wo es nur liest (Wortlaut aus AK101).

- `botRemove` hängt bewusst nicht an `mode`: Ist der Bot nicht verfügbar, antwortet die Api 409 `wish_bot_unavailable`, und
  AK105 verlangt, dass diese Meldung erscheint.
- Beide sind keine 7TV-Aktionen des Browsers (`isSevenTvAction` unverändert): kein Token, keine Arbiter-Sperre, auch auf dem
  Handy sichtbar.
- Fehler laufen über die vorhandene Fehlerzeile der Seite; bei `wish_state_conflict`, `wish_not_found` und neu
  `wish_not_bot_owned` lädt die Seite neu.

**Zeilen ohne Aktion** (`wishes.bot.row.*`, normale Grundzeile, kein Farb-Badge, §4.3):

| Lage | Zeile |
|---|---|
| `approved`, `mode = 'bot'` | „Der Bot fügt das Emote hinzu“ (ersetzt dort `sevenTvHint`) |
| `unconfirmed` | „Hinzugefügt, die Bestätigung von 7TV steht aus“ |
| `removalQueuedAtUtc` gesetzt | „Der Bot entfernt das Emote“ (AK105 „wird entfernt“); `botRemove` fehlt so lange. Der Auftrag endet auf zwei Wegen, und beide zeigt die Karte allein aus dem DTO: Der Wunsch wird `removed`, oder der Auftrag wird verworfen (Verlängern, Rückfall, Abschalten) und `removalQueuedAtUtc` ist wieder leer; dann steht `botRemove` wieder da, sofern seine Bedingungen noch gelten |
| `active`, `botOwned` | Detailteil „Bot entfernt bei Ablauf“; **allein an `botOwned` gebunden** (AK102) |

**Rückfallhinweis [E]:** ein Hinweis je Seite, nicht je Karte. Die Wünsche-Seite hält einen eigenen Leser (2.7); bei
`mode = fallback` steht über den Listen ein `NoticeBanner` (`warning`) mit Grund und „bis dahin von Hand erledigen“. Die
Karten zeigen im Rückfall die manuellen Aktionen, sobald ihre Zeile `mode = manual` trägt; dafür sorgt das Neuladen der
Listen beim Moduswechsel (2.7). Ein gescheiterter Read zeigt weder Hinweis noch Fehler.

### 2.9 Dialog (T6)

`WishBotActivateDialog` über `DialogShell`, geöffnet über `openAppDialog`. **Genau ein Dialog ist montiert**: Die
Token-Eingabe ist ein Schritt darin (`SevenTvTokenInput` aus `shared/seven-tv`), kein zweiter Dialog. Damit bleibt die feste
Titel-ID `app-dialog-title` eindeutig und der zugängliche Name stimmt in jedem Schritt. Rückgabe: `true` nur beim Endzustand
`confirmed`, sonst `false`.

- **Zustimmung (AK98):** drei Aussagen als Liste mit den Schlüsseln `wishes.bot.dialog.statement.removes`,
  `.statement.mods`, `.statement.off` (Inhalt wörtlich nach Spec). Darunter eine Checkbox mit sichtbarem Label. Der
  Bestätigen-Knopf ist bis zum Haken `aria-disabled`, verweist per `aria-describedby` auf den Satz, der sagt, was fehlt
  (§4.2), **und sein Handler prüft den Haken selbst**: `aria-disabled` allein hält weder Klick noch Enter oder Leertaste auf.
- **Token-Schritt:** Überschrift des Dialogs bleibt, der Schritt hat eine eigene Zwischenüberschrift; „Zurück“ führt zur
  Zustimmung, der Haken bleibt gesetzt (das Ziel ist noch dasselbe). Bei `targetChanged` und bei „Neu beginnen“ dagegen
  wird der Haken gelöscht und der Hinweis steht über der Zustimmung. Sobald `tokenService.hasToken()` wahr ist, geht der Ablauf weiter. Der Fokus geht
  beim Schrittwechsel auf die Zwischenüberschrift bzw. das erste Feld des Schritts.
- **Verlauf:** eine dauerhaft montierte `role="status"`-Zeile spricht den Zustand; der sichtbare
  Zwilling ist `aria-hidden` (Muster `wish-row.ts`).
- **Fehl- und Hinweiszustände** nennen den Grund als Text und zeigen genau die Folgeknöpfe aus 2.4 und 2.5. `rejected`
  zeigt 7TVs Text als Parameter. Die Anleitungen (grober Zeiger, Reparatur) sind nummerierte Schritte mit einem Link auf die
  7TV-Profilseite der Bot-ID in neuem Tab (`common.opensInNewTab`); den Namen des Bot-Kontos nennt der Dialog nicht, die Api
  liefert nur die ID.
- **Schließsperre:** `dialogRef.disableClose` in den vier gesperrten Zuständen, Abbrechen-Knopf gesperrt. **`SheetDrag`
  (`shared/ui/sheet-drag.ts:184-186`) ruft `dialogRef.close()` heute ohne Blick auf `disableClose`**; T6 lässt den Zug bei
  gesetztem `disableClose` zurückfedern, statt zu schließen. Das ist eine Änderung an `shared/ui` mit Wirkung auf jeden
  Dialog, der `disableClose` setzt (heute `wish-edit-dialog`, `wish-readd-dialog`, `wish-approve-dialog`), und dort die
  Absicht.
- Knopftexte ohne „…“.
- Öffnen aus „Anfrage offen“ im Abschnitt gibt es nicht mehr: „Erneut prüfen“ dort liest nur (2.6).

### 2.10 Token-Grenze (AK100)

Das 7TV-Token steht nur in Anfragen an `https://7tv.io/v4/gql`, und dort nur in der Mutation; das Editor-Lesen trägt keinen
`Authorization`-Header. Kein Api-Vertrag dieses Plans hat ein Feld dafür. Geprüft an drei Stellen: Vitest (Ablauf und
Wunsch-Dienst), `WishBotRoutesTokenBoundaryTests` (Api), Playwright (Recorder über alle Fälle, T9).

### 2.11 Übersetzungsschlüssel (beide Locales, je Task)

`wishes.bot.title`, `.intro`, `.state.*`, `.activate`, `.deactivate`, `.withdraw`, `.recheck`, `.activatedBy`,
`.unavailable`, `.cannotActivate`, `.saved.*`, `.suspended.<4 + other>`, `.activationError.<5 + other>`, `.dialog.*`
(Titel, drei Aussagen, Zustimmung, fehlender Haken, Bestätigen, Token-Schritt, Jetzt prüfen, Erneut lesen, Anleitungen),
`.progress.*`, `.result.*`, `.write.*` (Ablehnungsgründe, schon eingetragen, schon eingeladen, Reparatur nötig, unlesbar,
Bot-Konto gewechselt, Inhaber unbekannt), `.deactivateConfirm.*`, `.row.*`, `.fallback.*`; `wishes.reason.<15>`;
`wishes.actions.recheck`, `wishes.actions.botRemove`; `wishes.confirm.botRemove`; `sevenTvRun.kind.editor`;
`errors.api.wish_bot_account_changed`; `wishes.bot.reload` (Hinweis „Seite neu laden“).

### 2.12 Versionsversatz zwischen Tab und Api (Revision 2, R2-P1b)

Das Web-Bundle kommt aus dem Api-Image; ein Versatz entsteht nur durch einen Tab, der über einen Image-Wechsel hinweg offen
bleibt.

| Richtung | Was der Tab sendet | Was die Api antwortet | Verhalten |
|---|---|---|---|
| K5-Tab gegen Rollback-Image (K4) | `GET …/wishes/bot?includeOwner=true` | 200 in der K4-Form, ohne `mode`, ohne `ownerLookup` | `versionMismatch` schon in `targeting`: **bevor** irgendetwas an 7TV geht. Abschnitt und Wünsche-Seite zeigen den Hinweis statt Zustand und Knöpfen |
| | `POST …/wishes/bot/activation` (der Wechsel fiel zwischen Lesen und POST) | 404 oder 405 ohne bekannten `errorCode`, je nach Fallback der Pipeline auch eine HTML-Antwort | `versionMismatch`; der Hinweis sagt zusätzlich, dass eine Einladung an den Bot in 7TV schon bestehen kann. **Kein** Ausweichen auf die K4-Route |
| | `DELETE …/wishes/bot/request` | 404 oder 405 | Hinweis „Seite neu laden“; kein Ausweichen auf `DELETE …/wishes/bot` |
| K4-Tab gegen K5-Image | – | – | gegenstandslos: Kein K4-Bundle hat eine Bot-Oberfläche. Ein Aufruf der K4-Route von Hand verhält sich wie bisher |
| K5-Tab gegen K5-Image nach erneutem Ausrollen | alles | alles | Normalfall |

„Bekannter `errorCode`“ heißt: ein Wert aus `api-error.ts`. Ein 404 **mit** `channel_not_found` oder `wishes_disabled` ist
eine fachliche Antwort, kein Versatz. Erkennung und Hinweis liegen an einer Stelle (Hilfsfunktion neben `wish-error.ts`),
die Ablauf, Abschnitt und Seite teilen.

---

## 3. Tasks

Reihenfolge: T1 → T2 → T3 → T4 → T5 → T6 → T7 → T8 → T9 → T10 → T11. **Strikt nacheinander**: T2 bis T8 schreiben in
`de.json` und `en.json`, und jede Frontend-Task baut auf den Verträgen der Backend-Tasks. Jede Task läuft als eigener
Subagent (Sonnet) mit diesem Plan und endet mit einem eigenen Commit (Conventional Commits, englisch). Gate je Backend-Task:
`dotnet test EmotePurge.slnx` (laufendes Docker) und `dotnet format EmotePurge.slnx`. Gate je Frontend-Task:
`npm --prefix web test -- --watch=false`, `npm --prefix web run lint`, `npm --prefix web run format`. Specs nach Regel 12:
Verhalten, nicht Vorlage.

### Task T1 (Backend): `GET …/wishes/bot` mit Modus, Twitch-ID und Inhaber-ID

Dateien: `Core/Services/IWishBotService.cs` (DTO, Signatur), `Core/Entities/WishStatus.cs` (Konstanten für `ownerLookup`),
`Infrastructure/Services/WishBotService.cs`, `Api/Endpoints/WishBotEndpoints.cs`,
`tests/EmotePurge.Infrastructure.Tests/Integration/WishBotServiceTests.Channel.cs`,
`tests/EmotePurge.Api.Tests/WishBotEndpointsTests.cs`.

- Vertrag 2.1 (a). `mode` über `IWishBotChannelStateReader` (kein zweiter Satz Eingaben für `WishBotChannelState.Of`).
  Zwei neue Abhängigkeiten von `WishBotService`, siehe 2.1 (a) „DI“.

Tests (Regel 11): `mode` für jeden Zweig der Zustandsfunktion, darunter die vier Fälle, die die Näherung der Revision 0
verfehlt hätte (abweichende Zustimmungs-ID; ältere Identitätsversion; nicht gelisteter Kanal, von einem Admin per ID
aktiviert und von einem Mod gelesen; Editor-Prüfung älter als 15 Minuten) und ein Kanal ohne Wünsche; `mode` stimmt für
denselben Stand mit `WishDto.mode` überein (`fallback` ↔ `manual`); `ownerLookup` für alle vier Werte, darunter eine
Kanalzeile ohne Twitch-ID, ein umbenannter Kanal (die Auflösung folgt der ID, nicht dem Namen) und **eine inaktive
Kanalzeile** (`IsBotActive = false`: der Read findet sie über den Namen wie heute und löst den Inhaber trotzdem auf); jede
Zeile der Abbildungstabelle aus 2.1 (a), darunter `Ok` ohne ID und `BudgetExhausted`; ohne Parameter kein Aufruf
des Listendienstes (Substitut zählt); Wire-Form der Route mit und ohne Parameter.

### Task T2 (Backend): geschützte Aktivierungsroute, Zurückziehen, neuer Code

Dateien: `IWishBotService.cs`, `IWishService.cs` (`WishOutcome`, `WishCommandResult.ActivationRequestedAtUtc`), `WishBotService.cs`, `WishBotEndpoints.cs`,
`WishEndpoints.cs` (`MapResult`), `Api/Validation/ApiErrorCodes.cs`, `web/src/app/core/i18n/api-error.ts`, beide Locales,
`WishBotServiceTests.Channel.cs`, `WishBotEndpointsTests.cs`, `WishBotRoutesTokenBoundaryTests.cs`, `docs/DECISIONS.md`.
Abhängig von: T1.

- Verträge 2.1 (b) und (c). `POST …/wishes/bot/activate` und `DELETE …/wishes/bot` behalten Route, Filter, Körper und
  Antwortform; ihre K4-Tests bleiben unverändert und grün. Der gemeinsame Kern der Aktivierung kürzt den Stempel (2.1 (b)).
- **Gate dieser Task zusätzlich** (sie ändert `api-error.ts` und beide Locales): `npm --prefix web test -- --watch=false`,
  `npm --prefix web run lint`, `npm --prefix web run format`.
- **DECISIONS im selben Commit (Regel 3):** englischer Eintrag „Wish bot routes: a guarded activation route with expected
  identities, a pending-only withdrawal, the effective mode on the read (#488)“ mit `**Betrifft:**`-Zeile; Inhalt: die zwei
  neuen Routen und die neuen Felder, warum eigene Routen statt geänderter (Versionsversatz beim Rollback, kein stilles
  Abschalten), warum das Zurückziehen ohne Settings-Filter auskommt, dass die K4-Routen unverändert bleiben, und dass Api und
  Web gemeinsam ausgeliefert werden.

Tests, Dienst: neue Aktivierung: abweichende Bot-ID → `BotAccountChanged`, Zeile unverändert, kein Ereignis, kein Anstoß,
kein Audit; abweichende Twitch-ID → `ChannelNotFound`; die Abweichung gewinnt gegen „schon aktiv“; Kontowechsel zwischen
Read und Aufruf (Hand-`PUT` im Test); das Ergebnis trägt den Stempel der liegenden Anfrage, auch bei Wiederverwendung; **Stempel-Test
(K1), Integration gegen echtes Postgres mit einer Uhr, deren Wert Ticks unterhalb der Mikrosekunde trägt:** der Stempel im
Ergebnis, `activationRequestedAtUtc` eines `GetChannelAsync` aus einem frischen Kontext und, nach der Bestätigung durch den
Runner, `activatedAtUtc` sind als serialisierte Zeichenketten gleich (ohne die Kürzung im Kern schlägt genau dieser Test
fehl); dasselbe für eine wiederverwendete Anfrage.
Zurückziehen: passender Stempel → Erfolg, Audit mit `pendingOnly`, ein Ereignis; `BotModeEnabled` → `BotAlreadyActive`,
**keine Wunsch-Zeile verändert, kein Eigentum beendet**, und zwar für Mod, Aktivierenden und Broadcaster gleich, im Modus
`bot` wie im Rückfall; anderer Stempel → `StateConflict`, Anfrage bleibt; keine Anfrage → Erfolg ohne Audit; offener
Annahmeversuch → Verhalten wie K4; beide Reihenfolgen des Wettlaufs mit der Bestätigung (Bestätigung vor dem Lock;
Bestätigung nach dem Zurückziehen samt `invitation_accepted_after_abort`).

Tests, `Api.Tests` (Regel 11, echte Pipeline): Filterleiter beider neuen Routen (400 Name, 401, 403 ohne Verwalter-Rolle,
404 bei ausgeschaltetem Schalter); neue Aktivierung hinter dem Aktivierungsfilter (403 `wish_bot_activation_forbidden`, 403
`wish_bot_channel_not_listed`, 503) und mit dem 400-Vertrag des Körpers; **Zurückziehen als normaler Mod nach der
Bestätigung → 409 `wish_bot_already_active`, nicht 403**, ebenso bei aktiviertem Kanal im Rückfall (der Fall, den der
Settings-Filter abgefangen hätte); `DELETE …/wishes/bot` antwortet demselben Mod weiter 403; die K4-Route `activate` nimmt
weiter einen leeren Körper und antwortet 202 in der alten Form. Token-Grenze: Weder Anfrage- noch Antwortform der Routen hat
ein Feld für Token-Material.

### Task T3 (Web): Modell, Routen, sequenzierter Leser

Dateien: `core/wishes/wish.model.ts`, `wish.service.ts` (+ Spec), neu `core/wishes/wish-bot-state-reader.ts` (+ Spec).
Abhängig von: T1, T2.

- Typ `WishBotChannel` (alle Felder aus 0.1 plus 2.1 (a)); Typen und Listen für `mode`, `ownerLookup`, `suspendedReason`,
  `activationError`, die Grund-Listen aus 2.8 (bekannte Literale plus `string`).
- `WishService`: `getBot(channel, { includeOwner })`, `requestBotActivation(channel, expected)` (neue Route; die K4-Route
  bekommt **keine** Methode), `withdrawBotRequest(channel, requestedAtUtc)` (Stempel unverändert durchgereicht),
  `deactivateBot`, `requestBotRemoval`. Der Kommentar an `recheck` wird richtiggestellt.
- `WishBotStateReader` nach 2.7, mit der Meldung eines Moduswechsels.
- Erkennung des Versionsversatzes nach 2.12 als reine Funktion neben `wish-error.ts` (+ Spec).

Tests: je Route Methode, Pfad, Körper bzw. Query; der Stempel geht zeichengleich hinaus (Mikrosekunden). Leser: ein Read
zur Zeit bei drei gleichzeitigen Auslösern; Antworten in vertauschter Reihenfolge; Befehlsgrenze (ein „offen“-Stand, der
nach dem Abschluss des Zurückziehens eintrifft, wird verworfen); Timeout ändert nichts; Intervall nur bei sichtbarem
Dokument; Kanalwechsel; Moduswechsel wird genau einmal je Wechsel gemeldet, nicht beim ersten Stand. Versatz: 404 und
405 ohne bekannten Code, HTML-Antwort mit 200, DTO ohne `mode` zählen; 404 mit `channel_not_found` oder `wishes_disabled`
nicht. Kein Aufruf dieser Task trifft `…/wishes/bot/activate`.

### Task T4 (Web): Editor-Dienst und Arbiter-Teilnehmer

Dateien: neu `core/seven-tv/seven-tv-editor.service.ts` (+ Spec), `seven-tv-run-engine.ts` (+ Spec: `rateLimitRetries`,
`RunFailure.rateLimited`, neue `SkipReasonKey`-Werte), `seven-tv-run-arbiter.ts` (+ Spec, Wert `'editor'`), beide Locales
(`sevenTvRun.kind.editor`, `wishes.bot.write.skipped.*`). **Abhängig von: T3** (`WishService.getBot` und der Typ
`WishBotChannel` für die Prüfung vor dem Senden). Vom Ablauf (T5) hängt der Dienst nicht ab: Das gepinnte Ziel bekommt er
als Argument von `start` (2.2 „Übergabe des Ziels“).

- Mutation, Platzhalter, Prüfung vor dem Senden und Ergebnis nach 2.2; Editor-Lesen nach 2.3.
- Engine-Eingriff nach 2.2 (zwei optionale Felder, kein geändertes Verhalten für vorhandene Läufe).
- Arbiter: Registrierung im Konstruktor (Root-Dienst) mit `isRunning` der Engine, **`isSettling` und `startCheckPending` als
  eigene Signale**, `destructiveOpen` fest `false`. Der Dienst gibt die beiden Signale nur über Methoden heraus, jede mit
  Höchstdauer (30 s Vorbereitung, 25 s Abwicklung), nach der der Dienst sie selbst zurücknimmt.
- Abbruch der Engine von außen (Frist aus 2.5) ergibt `unknown`.

Tests (`HttpTestingController`, Hilfen aus `seven-tv-mutation.testing.ts`): Erfolg mit `state = PENDING`; gesendete
Variablen (genau ein `true`, alle Pflichtfelder; kein Platzhalter in der Anfrage); `LACKING_PRIVILEGES` als HTTP 200 mit
`data: null`; **verkleidetes 429 und echtes HTTP 429 enden je sofort als `throttled`: genau eine Mutation, keine Pause,
kein zweites Senden**; die Prüfung vor dem Senden überspringt bei gewechseltem Token, gewechselter Bot- oder Twitch-ID,
`available = false`, einem Editor-Zustand außer `absent`, bei jedem gescheiterten Read und bei einem gedrosselten
Editor-Lesen (`stateUnreadable`, kein erneuter Anlauf), und dann geht keine Mutation hinaus; HTTP 401 löscht das Token;
verlorene Antwort und Abbruch ergeben `unknown`; unbekannte Ablehnung ergibt `rejected` mit Text; `Authorization` nur an
7tv.io und nur an der Mutation. Engine-Spec: ein Lauf ohne `rateLimitRetries` wiederholt wie bisher; mit 0 endet er beim
ersten 429 als `failed` mit `rateLimited`. Editor-Lesen: jede Zeile der Tabelle 2.3, mit denselben Wertepaaren wie K4s Test
zu `BotAccountEditorEntry.Of`; fremder Inhaber; doppelter Eintrag; kein `Authorization`. Arbiter: `startLocked` ist wahr
während Vorbereitung, Lauf und Abwicklung, ohne Lücke zwischen den Phasen; jedes Signal fällt nach seiner Höchstdauer von
selbst.

### Task T5 (Web): Aktivierungsablauf

Dateien: neu `core/wishes/wish-bot-activation.ts` (+ Spec). Abhängig von: T3, T4.

- `WishBotActivationFlow` nach 2.4 und 2.5. Kein Template; Zeiger-Art und „Token liegt vor“ kommen als Eingaben, damit der
  Ablauf ohne DOM testbar ist.

Tests (gefälschte Zeit, `HttpTestingController`, Live-Stub über `EVENT_SOURCE_FACTORY`):
- AK99 mit Nachtrag: die Aktivierungsanfrage erst nach der Antwort der Mutation, nie vor ihr (verzögerte Antwort); Prüfweg
  nur bei `usableEditor` und `usableInvitation`; nach `lackingPrivileges`, `rejected`, `unknown` **keine** Api-Schreibanfrage
  ohne Klick, und „Jetzt prüfen“ nur nach einem nutzbaren Lesen; `needsRepair` und `unreadable` führen nie dorthin; je
  Durchgang höchstens ein POST; kein Aufruf trifft die K4-Route.
- Ziel: die Anfrage trägt die IDs aus `targeting`; dieselbe Kanalbezeichnung mit anderer Twitch-ID nach dem Token-Schritt →
  zurück zur Zustimmung, Haken gelöscht, **keine** Mutation; ebenso bei gewechselter Inhaber- oder Bot-ID; 409
  `wish_bot_account_changed` → `targetChanged` mit dem Zusatz zur Einladung.
- „Erneut prüfen“: genau ein `GET`, **kein** `POST`, in drei Lagen (Anfrage inzwischen zurückgezogen; mit `activationError`
  beendet; älter als zehn Minuten).
- Mehrdeutige Antwort (R2-P1a): Status 0, Timeout, 500 mit `unexpected_error`, 503 → genau ein `GET`, Endzustand
  `unresolved` mit dem gelesenen Stand; **verlorene Antwort, danach von jemand anderem zurückgezogen: der Dialog bietet
  keinen Weg, der ohne neue Zustimmung, neues Editor-Lesen und neuen Arbiter-Anspruch einen zweiten POST sendet**; „Neu
  beginnen“ löscht den Haken.
- Eindeutige Antworten: 403 `wish_bot_activation_forbidden` → `apiRejected` (AK105); 409 `wish_bot_already_active` →
  `alreadyActive`; 404 ohne Code, 405, HTML → `versionMismatch`; `GET` ohne `mode` in `targeting` → `versionMismatch`, bevor
  eine Anfrage an 7TV geht.
- Beobachten (R2-P2a): Bestätigung mit passendem Stempel und `mode = bot` → `confirmed`; dieselbe mit `mode = fallback` →
  `confirmedFallback`; `enabled` mit anderem `activatedAtUtc` → `supersededActive`; passender Stempel mit anderer Bot-ID →
  `confirmedFallback` mit `bot_account_changed`; offene Anfrage mit anderem Stempel → `replaced`, die neue wird nicht weiter beobachtet; jeder
  `activationError`; `withdrawn`; Bestätigung über den 10-s-Takt ohne Ereignis; Fristende bei hängendem Read →
  `unconfirmed`, die späte Antwort ändert nichts; vertauschte Antworten; eine nach 300 s noch offene Anfrage bleibt
  `unconfirmed` und nicht aktiv (AK101); Stempel mit Mikrosekunden werden als Zeichenketten verglichen.
- Arbiter (AK106): ein echter Startpunkt (der Wunsch-Add) wird während verzögerter Mutation, während verzögertem POST **und**
  während `reconciling` abgewiesen, während `targeting`, Token-Schritt und Beobachten nicht; belegter Arbiter → nichts
  gesendet.
- Folgeschritte (K2): „Erneut eintragen“ und „Jetzt prüfen“ laufen je erneut durch `preparing` (bei belegtem Arbiter
  `notStarted(busy)`, nichts gesendet); nach `writeFailed`, `skipped`, `throttled`, `guidance` und `notStarted` ist
  `startLocked` falsch; „Nochmal starten“ nach `busy` sendet erst, wenn der Arbiter frei ist; „Erneut lesen“ hält keinen
  Anspruch.
- 429 (K3b): `throttled` beendet den Durchgang; kein Knopf außer „Neu beginnen“ und „Schließen“; „Neu beginnen“ löscht
  den Haken.
- Offene Anfrage (K6): `targeting` mit `activationPending` → `requestOpen`, weder Mutation noch POST; dieselbe Lage erst
  beim Lesen in `preparing`.
- Fristen: Vorbereitung 30 s, Schreiben 90 s, Abwicklung 25 s enden je in ihrem Zustand und geben den Anspruch frei;
  Zerstören des Ablaufs in jeder Phase gibt den Anspruch frei.
- AK100: Kein Aufruf des Wunsch-Dienstes bekommt das Token.

### Task T6 (Web): Aktivierungsdialog

Dateien: neu `features/wishes/wish-bot-activate-dialog.ts` (+ Spec), `shared/ui/sheet-drag.ts` (+ Spec), beide Locales.
Abhängig von: T5.

- Dialog nach 2.9.

Tests: ohne Haken löst weder Klick noch Enter noch Leertaste auf „Bestätigen“ eine Anfrage aus; mit Haken genau ein
Durchgang; Rolle `dialog`, zugänglicher Name in jedem Schritt derselbe und genau eine Überschrift mit der Titel-ID; die drei
Aussagen über ihre Schlüssel (AK98); Token-Schritt: „Zurück“ erhält den Haken, das Speichern eines Tokens führt weiter;
Schließen (Escape, Abbrechen) in den vier gesperrten Zuständen wirkungslos, danach wieder möglich; je Zustand aus 2.4 genau
die genannten Folgeknöpfe; Rückgabe `true` nur bei `confirmed` (nicht bei
`confirmedFallback`, `supersededActive`, `alreadyActive`, `unresolved`); `unresolved` zeigt keinen Knopf, der sendet, nur
„Neu beginnen“ und „Schließen“; `targetChanged` zeigt die Zustimmung mit gelöschtem Haken und Hinweis; Statuszeile bleibt
montiert. `SheetDrag`: ein Zug über die
Schwelle schließt bei gesetztem `disableClose` nicht und federt zurück, ohne es schließt er wie bisher.

### Task T7 (Web): Abschnitt „Bot-Modus“

Dateien: neu `features/channel-workspace/wish-bot-section.ts` (+ Spec), `wish-settings-section.ts` (+ Spec),
`channel-settings-page.ts`, beide Locales. Abhängig von: T3, T6.

- Nach 2.6.

Tests: jede Zeile der Tabelle in 2.6; `canActivate = null` zeigt den Knopf; ohne `canDeactivate` kein Abschalten-Knopf
(AK102); Zurückziehen sendet die neue Route mit dem gezeigten Stempel und **nie** `DELETE …/wishes/bot`; 409
`wish_bot_already_active` beim Zurückziehen → Anzeige „aktiv“, Meldung, kein weiterer Schreibaufruf, und zwar für einen Mod
(kein Abschalten-Knopf) wie für den Broadcaster (Knopf mit voller Bestätigung); 409 `wish_state_conflict` → neu gelesen; ein
verspäteter „offen“-Stand nach dem Zurückziehen ändert nichts; „Erneut prüfen“ liest nur; Abschalten erst nach Bestätigung;
403 beim Abschalten → Knopf weg, Erklärung; Antwort ohne `mode` → Hinweis „Seite neu laden“, keine Knöpfe;
Zurückziehen gegen 404 ohne Code → Hinweis, **kein** Ausweichen auf `DELETE …/wishes/bot`; ein Notaus ohne Ereignis erscheint nach dem 60-s-Takt als Rückfall;
`botModeAvailable = false` bei `mode = fallback` zeigt den Rückfall (AK103).

### Task T8 (Web): Karten und Wünsche-Seite

Dateien: `core/wishes/wish-view.ts` (+ Spec), `features/wishes/wish-labels.ts` (+ Spec), `wish-row.ts` (+ Spec),
`channel-wishes-page.ts` (+ Spec), neu `core/wishes/wish-reason-locales.spec.ts`, beide Locales. Abhängig von: T3.

- Nach 2.8. `OFFERED_ACTIONS` und `command` der Seite um `recheck` und `botRemove`, `isConfirmedAction` und die zerstörende
  Gruppe der Karte um `botRemove`.

Tests: `wishActions` als Tabelle (jede Bedingung von `botRemove` einzeln verletzt; `recheck` nur bei Grund `unconfirmed` und
`mode = 'bot'`; Reihenfolge der Gruppen); `wishReasonKey` für alle fünfzehn Gründe, einen unbekannten, und unverändert für
die vier Hinweise offener Wünsche; **Listen-Test gegen `de.json` und `en.json`** für `wishes.reason.*`,
`wishes.pending.hint.*`, `wishes.bot.suspended.*`, `wishes.bot.activationError.*` (AK104); Karte: Kennzeichen genau bei
`botOwned`; die drei Bot-Zeilen; **Auftrag über beide Enden** (AK105): „wird entfernt“ bis `removed`, und nach verworfenem
Auftrag (Verlängern, Rückfall) steht `botRemove` wieder da; Seite: 409 `wish_not_bot_owned` und `wish_bot_unavailable` als
Meldung, `botRemove` erst nach Bestätigung, Rückfallhinweis genau bei `mode = fallback`, auch in einem Kanal ohne Wünsche;
**Moduswechsel ohne `wish.changed`** (Notaus, während ein freigegebener Bot-Wunsch sichtbar ist): Hinweis erscheint, „Offen“,
„Laufend“ und die Zusammenfassung werden genau einmal neu geladen, und der Wunsch zeigt danach „In 7TV hinzufügen“.

### Task T9 (Web): Playwright

Dateien: neu `web/e2e/wishes-bot.e2e.spec.ts`, `web/e2e/support/mocks.ts`. Abhängig von: T6 bis T8. Importe aus
`e2e/support/test.ts`; 7tv.io über `page.route('https://7tv.io/v4/gql', …)`; `page.clock.install()` vor `goto`, `runFor`
statt `fastForward`.

**Recorder (AK100) für die ganze Datei:** Eine Fixture zeichnet in jedem Fall jede Anfrage des Browser-Kontexts auf. Das
Token ist ein festes Kennwort. Nach jedem Fall: Es steht in keiner Anfrage an `/api/**` (URL, alle Header, Körper), und es
steht in den Anfragen an 7tv.io **genau** an der Mutation (`Authorization`), nicht am Editor-Lesen. Der Recorder läuft
bewusst weiter, nachdem ein Token in der Sitzung liegt (Fälle 2 bis 13).

1. Schreibweg bis bestätigt: Settings-Tab → Dialog → Haken → Token-Schritt → Lesen `absent` → Mutation (`PENDING`) →
   `POST …/activation` mit den IDs des Ziels → Read zeigt `enabled`, `activatedAtUtc` = Stempel, `mode = bot` → Abschnitt
   „aktiv“. Reihenfolge der Anfragen geprüft (AK99); keine Anfrage an die K4-Route.
2. Prüfweg: Lesen `usableEditor` → kein Token-Schritt, keine Mutation, `activate` (AK99-Nachtrag).
3. Ablehnung durch 7TV (`LACKING_PRIVILEGES`, HTTP 200), danach Lesen `absent`: keine Anfrage an `activate`, Grund im Dialog,
   kein „Jetzt prüfen“.
4. Unklares Schreiben (abgebrochene Antwort), danach Lesen `usableInvitation`: „Jetzt prüfen“ erscheint, erst der Klick
   sendet `activate`.
5. Nicht bestätigt nach 60 s; „Erneut prüfen“ sendet nur `GET`; Abschnitt zeigt „Anfrage offen“; Zurückziehen mit 409
   `wish_bot_already_active` zeigt „aktiv“ und schaltet nichts ab.
6. Rückfall: `mode = fallback` → Hinweis auf der Wünsche-Seite und Rückfall im Abschnitt (AK103).
7. Abschalten: Bestätigung → `DELETE …/wishes/bot` → danach zeigt keine Karte „Bot entfernt bei Ablauf“ (AK102).
8. Dialog-Vertrag: genau ein Dialog im DOM während des Token-Schritts; zugänglicher Name; Fokus kehrt nach dem Schließen auf
   den auslösenden Knopf zurück; im Touch-Projekt schließt ein Zug am Griff während des Schreibens nicht.
9. **Freigabe-Gate, verlorene Antwort mit Zurückziehen (R2-P1a):** der POST wird nach dem Absenden abgebrochen; das `GET`
   danach zeigt keine Anfrage (jemand hat zurückgezogen) → `unresolved`, kein zweiter POST, auch nicht nach jedem im Dialog
   erreichbaren Klick außer einer neuen Zustimmung; dieselbe Lage mit 500 `unexpected_error`.
10. **Freigabe-Gate, Rollback bei offenem Tab (R2-P1b):** (a) `GET` antwortet in der K4-Form → Hinweis „Seite neu laden“ im
    Abschnitt und im Dialog, keine Anfrage an 7TV; (b) K5-Form beim Lesen, danach 404 ohne Code auf `…/activation` →
    Hinweis samt Satz zur Einladung, keine Anfrage an `…/activate`; (c) 404 auf das Zurückziehen → Hinweis, kein
    `DELETE …/wishes/bot`.
11. Zielwechsel über den Token-Schritt (R2-P2d): das Lesen nach dem Token zeigt eine andere Twitch-ID → Zustimmung mit
    gelöschtem Haken, keine Mutation.
12. 429 (K3b): die Mutation wird verkleidet gedrosselt → „7TV drosselt“, genau eine Mutation in der Aufzeichnung, keine
    Aktivierungsanfrage; dazu: das Editor-Lesen unmittelbar vor dem Senden zeigt `usableInvitation` → keine Mutation, Prüfweg.
13. AK105: die Aktivierungsanfrage antwortet 403 `wish_bot_activation_forbidden` → der Dialog nennt den Grund, kein
    „Neu beginnen“.

Gate zusätzlich: `npm --prefix web run e2e`, ohne Api auf `:5151`. Rote Fälle quer durch fremde Dateien zuerst auf eine
laufende Api oder Speicherdruck prüfen, dann die Suite allein wiederholen.

### Task T10: Gates und Doku-Abschluss

Abhängig von: T1 bis T9.

- Gates vollständig: `dotnet test EmotePurge.slnx`, `dotnet format EmotePurge.slnx`, `npm --prefix web test --
  --watch=false`, `npm --prefix web run e2e`, `npm --prefix web run lint`, `npm --prefix web run format`,
  `node scripts/coverage-local.mjs` (beide Hälften, weil Backend berührt ist).
- UI-Checkliste „Neue UI bauen“ für Dialog, Abschnitt, Karte; Audit-Harness für Settings-Tab und Wünsche-Seite.
- **Spec-Nachtrag zu K5** (`docs/superpowers/specs/2026-11-17-wunsch-emotes-spec.md`): „Kein Backend außer dem, was K4
  liefert“ aufgehoben, Umfang wie 2.1 (zwei neue Routen, die K4-Routen unverändert); AK99 mit dem Wortlaut aus 2.4; Ergebnis der Probe statt „Probe vor Baubeginn“; die
  Abweichungen A1 bis A14; Verweis auf diesen Plan. Die Zeile der Kanal-Api im K4-Abschnitt bekommt einen Verweis auf den
  Nachtrag.
- `docs/Operations.md` „Bot account“: Abschnitt „Upgrade and rollback (#488)“ nach Abschnitt 6 dieses Plans: ein Image für
  Api und Web, keine Migration, die Reihenfolge vor einem Rollback, was ein offener Tab sieht; der dokumentierte Aufruf von
  Hand nennt die neue Route `…/wishes/bot/activation` mit Körper statt der K4-Route.
- `docs/Feature-Ideen-2026-08-01.md`: Statuszeile `A18` (Tabelle und Abschnitt); nach T11 nachziehen.
- `CLAUDE.md`, Umsetzungsstand, Zeile „Wunsch-Emotes“.
- `docs/DECISIONS.md`: zweiter englischer Eintrag für die reinen Frontend-Verträge (Arbiter-Teilnehmer `editor` samt
  Anspruch über die Api-Abwicklung; die Mutation sendet allein `emoteSet.manage`; fünf Editor-Zustände und der AK99-Nachtrag;
  `SheetDrag` achtet `disableClose`; Wiederherstellung nach einer mehrdeutigen Antwort liest nur). Der Backend-Eintrag steht
  schon in T2.

### Task T11: Live-Durchgang AK107 und Regel 16 (Betreiber am Browser, Agent begleitet)

Abhängig von: T10. Ablauf in Abschnitt 5. Ergebnis: `docs/nachtlaeufe/live-488-<Datum>.md`, Nachtrag in DECISIONS zu den
offenen Probe-Punkten, Statuszeilen aus T10 nachgezogen.

---

## 4. AK-Zuordnung

| AK | Inhalt (kurz) | Task | Nachweis |
|---|---|---|---|
| AK97 | Probe der Mutation dokumentiert | erledigt (`78ad448b`) | Probe-Notiz, DECISIONS 2026-11-29; Reste in T11 |
| AK98 | Bestätigen gesperrt bis Haken, drei Aussagen, Rolle, Name | T6 | Vitest, Playwright 8 |
| AK99 (mit Nachtrag) | wann die Aktivierungsanfrage gesendet werden darf | T5, T9 | Vitest; Playwright 1 bis 4, 9, 11, 12 |
| AK100 | Token in keiner `/api/**`-Anfrage | T2, T5, T9 | Api-Test, Vitest, Recorder über alle Fälle |
| AK101 | 60 s ohne Bestätigung → „noch nicht bestätigt“, nicht aktiv | T5, T6, T9 | Vitest, Playwright 5 |
| AK102 | Abschalten nicht angeboten ohne Recht; kein Kennzeichen nach dem Abschalten | T7, T8, T9 | Vitest, Playwright 7; Api-403 ist K4-Bestand |
| AK103 | `wishBotModeAvailable = false`: Einstieg fehlt oder erklärt; Rückfallhinweis | T1, T7, T8, T9 | Backend-Test für `mode`, Vitest, Playwright 6 |
| AK104 | Schlüssel für jeden Grund in beiden Sprachen | T8 | Listen-Test |
| AK105 | „Bot entfernen lassen“, „wird entfernt“, 409-Meldungen, 403 beim Aktivieren | T8 (Karte), T5/T6 (403), T9 | Vitest, Playwright 13 |
| BE2 | Read mit Inhaber-ID und tatsächlichem Modus | T1 | Infrastructure- und Api-Tests; live V4, L11 |
| BE3 | geschützte Aktivierung mit erwarteten IDs | T2 | Infrastructure- und Api-Tests; live L5 |
| BE4 | Zurückziehen nur einer offenen Anfrage | T2, T7 | Infrastructure- und Api-Tests, Vitest, Playwright 5; live L15, L17 |
| AK106 | Arbiter-Sperre während des Aktivierungslaufs | T4, T5 | Vitest mit echtem Startpunkt |
| AK107 | Live im Browser | T11 | Protokoll |
| AK108 | Ablehnung ohne Editor-Verwaltung | erledigt (`78ad448b`) | Probe-Notiz; im Dialog `lackingPrivileges` (T4, Playwright 3) |

---

## 5. Live-Durchgang (T11)

Regeln: Der Agent gibt **eine Anweisung je Schritt** und wartet auf die Rückmeldung. Token nie im Chat; in der Shell verdeckt
(`read -s`). Kein Zugriff auf `vps` oder `nas`. Protokoll ohne Token, Cookies, Schlüssel und Antwortkörper.

### 5.1 Aufbau (genau der des K4-Live-Berichts `live-487-2026-11-28.md`, „Rahmen“)

| Teil | Wert |
|---|---|
| Stack | eigener Wegwerf-Stack: Postgres 16 und Redis 7.2 als Container auf eigenen Loopback-Ports und eigenem Docker-Netz; Migrationen per `dotnet ef database update` (letzte `AddBotAccount`, K5 bringt keine). Weder `docker compose` noch der geteilte Dev-Stack |
| Prozesse | einmal `dotnet build EmotePurge.slnx`, dann Api und Worker per `dotnet run --no-build` aus diesem Worktree, Api auf `:5151`; Web per `npm --prefix web start` (`:4200`, Proxy auf `:5151`). Regel 15 betrifft Compose-Images und greift hier nicht; der frische Build ist der erste Schritt |
| Schalter | `BotAccount:Enabled`, `Wishes:Enabled` an; `Wishes:PilotChannelIds` = Twitch-ID von `olaf_olaf_son`; `BotAccount:EditorVisibilitySeconds` und `WriteDelaySeconds` auf Default |
| Schlüssel | frisches RSA-Paar nach `docs/Operations.md` „Generating the key pair“, nach dem Lauf vernichtet |
| Bot-Token | 7TV-Token von `emotepurgebot`, vom Betreiber (Admin per ID, eigenes Browser-Profil) über die Admin-Seite gesetzt |
| Sitzung der Schritte | zweites Browser-Profil, angemeldet als `olaf_olaf_son` (Inhaber, **kein** Admin); die Deckung kommt aus der Pilot-Liste |
| Testobjekte | zwei Emotes, die nicht im Set sind, mit eigenen Aliasen; Set-Snapshot vorher (öffentlicher Read) |

Vorbedingungen, geprüft in der Sitzung der Schritte:

| # | Zustand | Woran geprüft |
|---|---|---|
| V1 | Worker-Log zeigt den Lock des Bot-Kontos und „token verified“ | Log |
| V2 | `/permissions` des Kanals zeigt in **dieser** Sitzung `wishBotModeAvailable = true` | Netzwerkansicht |
| V3 | Der Bot ist kein Editor von `olaf_olaf_son`, keine Einladung liegt (Stand seit `36d99e81`) | öffentlicher Read, 7TV |
| V4 | `GET …/wishes/bot?includeOwner=true`: `mode = manual`, `ownerLookup = ok`, `ownerSevenTvUserId` = die 7TV-ID von `olaf_olaf_son` aus der Probe-Notiz | Netzwerkansicht |
| V5 | kein 7TV-Token in der Sitzung | neuer Tab |

### 5.2 Schritte

| # | Anweisung an den Betreiber | Erwartung | Deckt |
|---|---|---|---|
| L1 | Settings-Tab des Kanals öffnen | Abschnitt „Bot-Modus“: „aus“, Knopf „Bot-Modus aktivieren“ | AK103 Gegenprobe |
| L2 | Netzwerkansicht öffnen, „Bot-Modus aktivieren“ klicken | Dialog mit drei Aussagen; „Bestätigen“ ohne Haken löst nichts aus | AK98 |
| L3 | Haken setzen und bestätigen | Editor-Lesen ohne `Authorization`; danach Token-Schritt **im selben Dialog** | 2.9 |
| L4 | 7TV-Token von `olaf_olaf_son` einfügen | genau eine Mutation an `7tv.io/v4/gql`, nur `emoteSet.manage = true`; Antwort `state = PENDING`. **Offener Punkt 1:** nimmt 7TV die Berechtigungen ohne `user.manageProfile` an? Lehnt 7TV ab: Durchgang anhalten, Betreiber entscheidet (B4) | AK99, Probe-Rest |
| L5 | Warten, nichts klicken | `POST …/wishes/bot/activation` mit beiden erwarteten IDs, 202 mit Stempel; nach der Bestätigung trägt der Read `activatedAtUtc` = Stempel. Zeit bis zur Bestätigung notieren. Bestätigt binnen 60 s → „aktiv“; sonst „noch nicht bestätigt“ | AK99, AK101 |
| L6 | Nur falls „noch nicht bestätigt“: nach zwei Minuten „Erneut prüfen“ | genau ein `GET`, kein `POST`; Abschnitt zeigt später „aktiv seit“, „aktiviert von“ | P1-1 live |
| L7 | In der Netzwerkansicht nach dem Token-Anfang in allen Anfragen an `/api/` suchen | kein Treffer | AK100 |
| L8 | Wünsche-Tab: Handeintrag für das erste Test-Emote (gilt nach Spec Abschnitt 5 als Freigabe; Begründung in „Revision 3“) | `freigegeben` mit „Der Bot fügt das Emote hinzu“, dann `aktiv` mit „Bot entfernt bei Ablauf“; das Emote ist in 7TV im Set | AK107 Kern, **offener Punkt 1b:** der Bot kann mit diesem Recht schreiben |
| L9 | Vorbereiteten `curl` ausführen (Agent liefert ihn; Token per `read -s`): dieselbe Mutation noch einmal als `olaf_olaf_son` | **Offener Punkt 2a:** Antwortform bei angenommenem Editor ins Protokoll; danach per öffentlichem Read festhalten, ob der Bot weiter `ACCEPTED` mit dem Recht ist | Probe-Rest |
| L10 | In 7TV den Bot als Editor austragen | nichts in Emote Purge ändert sich sofort | AK107 |
| L11 | Wünsche-Tab: Handeintrag für das zweite Test-Emote | binnen eines Schreibversuchs: Rückfallhinweis auf der Wünsche-Seite, der Wunsch zeigt „In 7TV hinzufügen“; Abschnitt: Rückfall mit Grund „kein Editor“, `mode = fallback` im Read | AK107, AK103 |
| L12 | „Abschalten“ klicken und bestätigen | Abschnitt „aus“; keine Karte zeigt „Bot entfernt bei Ablauf“; der erste Wunsch bleibt `aktiv` | AK102 |
| L13 | Den Worker-Prozess anhalten (Strg+C im Worker-Fenster) | – | Vorbereitung, hält den Zustand „Anfrage offen“ gezielt fest |
| L14 | „Bot-Modus aktivieren“, Haken, bestätigen (Token liegt noch in der Sitzung) | Lesen `absent` → Mutation `PENDING` → `…/activation` 202 → nach 60 s „noch nicht bestätigt“ | AK101 |
| L15 | Dialog schließen; im Abschnitt „Anfrage zurückziehen“ | `DELETE …/wishes/bot/request` mit dem Stempel, 204; Abschnitt „aus“ | BE4 live (Regel 16) |
| L16 | Vorbereiteten `curl` ausführen: dieselbe Mutation noch einmal | **Offener Punkt 2b:** Antwortform bei offener Einladung ins Protokoll | Probe-Rest |
| L17 | Den Worker wieder starten, zwei Takte warten | Abschnitt bleibt „aus“; der Bot nimmt die Einladung **nicht** an (keine Anfrage, keine Zustimmung) | Zurückziehen wirkt |
| L18 | Tab neu öffnen (Token weg), „Bot-Modus aktivieren“, Haken, bestätigen | Lesen `usableInvitation` → **kein** Token-Schritt, keine Mutation; `activate` → der Bot nimmt an → „aktiv“; der zweite Wunsch wird hinzugefügt. Ob zwischendurch „Einladung offen“ erscheint, wird nur notiert | Prüfweg, AK99-Nachtrag |
| L19 | Aufräumen, je ein Schritt: Bot-Modus abschalten; beide Test-Emotes über Emote Purge entfernen; in 7TV den Bot austragen; in 7TV prüfen, dass `sensitron` kein Editor von `olaf_olaf_son` ist (seit `36d99e81` ausgetragen), sonst austragen; Set mit dem Snapshot vergleichen. Stack und Schlüssel bleiben bis nach L22 | Ausgangszustand V3 wiederhergestellt | Aufräumen |

Rollback bei offenem Tab (Freigabe-Szenario, R2-P1b), nach L19 und vor dem Abbau des Stacks; der Bot ist ausgetragen, der
Modus aus:

| # | Anweisung an den Betreiber | Erwartung | Deckt |
|---|---|---|---|
| L20 | Settings-Tab offen lassen, „Bot-Modus aktivieren“ klicken, Haken setzen, **nicht** bestätigen | Dialog wartet in der Zustimmung | Vorbereitung |
| L21 | Die Api anhalten und den Stand `8389f330` (K4, eigener Worktree von `main`, gebaut) gegen dieselbe Datenbank auf `:5151` starten | Api-Log zeigt den Start; der Tab bleibt offen | Rollback-Image |
| L22 | Im offenen Dialog „Bestätigen“ klicken | Hinweis „Seite neu laden“; in der Netzwerkansicht **keine** Anfrage an 7tv.io mit `Authorization` und keine an `…/wishes/bot/activate`; der Abschnitt zeigt nach dem nächsten Lesen denselben Hinweis | 2.12 |

Danach die K5-Api wieder starten oder den Stack abbauen.

Nicht live herstellbar und deshalb nur durch Tests gedeckt: die verlorene Antwort mit Zurückziehen (Playwright Fall 9),
der Wechsel des Bot-Kontos (409 `wish_bot_account_changed`,
bräuchte ein zweites Bot-Konto), `needsRepair` (bräuchte einen Editor-Eintrag ohne das Recht; der Betreiber kann ihn in 7TV
von Hand anlegen, Kür nach L19) und der Wettlauf Zurückziehen gegen Bestätigung.

Zeigt L9, dass ein doppeltes Anlegen den angenommenen Editor zurücksetzt, ist das ein Befund (R6); die Erwartung von L11
gilt dann schon vor L10.

Nach dem Durchgang: Protokoll schreiben; die Antwortformen und das Ergebnis zu Punkt 1 als englischen Nachtrag in DECISIONS.

---

## 6. Gates, Auslieferung, Rollback

- „Fertig“: alle Gates aus T10 grün und T11 bestanden. **Freigabe-Gates** darüber hinaus, einzeln im PR genannt: Playwright
  Fall 9 (verlorene Antwort mit Zurückziehen) und Fall 10 (Rollback bei offenem Tab), der Api-Test „Zurückziehen als Mod
  nach der Bestätigung“, und L20 bis L22.
- **Keine Migration.** Ein neuer Fehlercode (`wish_bot_account_changed`), zwei neue Routen, vier neue Felder am Read, keine
  neue Audit-Aktion, keine neue Konfiguration. Die K4-Routen `…/wishes/bot/activate` und `DELETE …/wishes/bot` sind
  unverändert.
- **Api und Web werden gemeinsam ausgeliefert**, und das ergibt sich von selbst: Das Api-Image trägt das Web-Bundle. Der
  Worker ändert sich nicht und muss nicht neu ausgerollt werden.
- **Upgrade:** Api-Image tauschen. Offene Tabs aus der Zeit davor haben keine Bot-Oberfläche; nichts zu beachten.
- **Rollback auf das Image vor K5**, in dieser Reihenfolge, solange das K5-Image noch läuft:
  1. Notaus des Bot-Kontos einschalten (Admin-Seite). Damit bestätigt der Worker keine Anfrage mehr und beginnt keine
     Annahme; die Anfrage bleibt liegen (am Code bestätigt, Revision 3: `BotAccountAvailabilityState`,
     `WishBotInvitationPolicy.DecideRequest`, `WishBotPass.Invitations.cs`, `BotAccountService.cs`). **Zwei Grenzen:** Ein
     Annahme-Senden, das die Sperre schon passiert hat, läuft zu Ende. Und ein schon gesendeter Annahmeversuch wird auch
     unter Notaus per Read aufgelöst; der Bot kann also trotzdem 7TV-Editor werden. Wird die Anfrage danach zurückgezogen,
     steht am Kanal `invitation_accepted_after_abort`: Der Bot ist dann Editor ohne Zustimmung und muss in 7TV ausgetragen
     werden, wenn das nicht gewollt ist. Das Runbook nennt nach Schritt 2 die Prüfung auf diesen Wert.
  2. Offene Anfragen zurückziehen, je Kanal über den Abschnitt (die bedingte Route). Welche Kanäle eine haben, zeigt eine
     Abfrage auf `ChannelWishSettings` (`BotActivationRequestedAtUtc` gesetzt, `BotModeEnabled` falsch); das Runbook in
     `docs/Operations.md` nennt sie.
  3. Image tauschen.
  4. Notaus wieder aus, wenn der Bot weiterlaufen soll.
  **Nicht empfohlen** und im Runbook ausdrücklich ausgeschlossen: eine offene Anfrage nach dem Tausch mit dem alten
  `DELETE …/wishes/bot` aufzuräumen, solange der Worker bestätigen kann. Das ist der Wettlauf, den die neue Route beseitigt
  (bestätigt der Worker dazwischen, schaltet das `DELETE` ab und beendet jedes Bot-Eigentum). Muss nach dem Tausch doch
  aufgeräumt werden: erst Notaus, dann per Read prüfen, dass der Modus nicht aktiv ist, dann erst `DELETE`.
- **Offene K5-Tabs nach dem Rollback** (2.12): Sie zeigen „Seite neu laden“ und senden weder an 7TV noch an die K4-Routen.
  Der Identitätsschutz kann so nicht still entfallen: Die geschützte Route gibt es im alten Image nicht.
- Der Bot-Schalter auf Prod bleibt aus, bis der Betreiber den Pilot freigibt (Spec Abschnitt 12, Punkte 7 bis 9); mit
  ausgeschaltetem Schalter zeigt K5 auf Prod nur in Kanälen aus `WISHES_PILOT_CHANNEL_IDS` einen Satz „derzeit nicht
  verfügbar“, sonst nichts (2.6, erste Zeile).
- Vor dem Merge: Opus-Review, `/codex:review --model gpt-6.2-sol` über den Branch, Ergebnis dem Betreiber vorlegen. Der Merge
  gehört dem Betreiber.

---

## 7. Was offen bleibt, obwohl der Plan es behandelt

- AK101 gegen A4: 60 s im Dialog, Minuten im Worker. Der Plan hält die 60 s als Fenster des Dialogs und macht den Rest im
  Abschnitt sichtbar; eine Obergrenze für „Anfrage offen“ gibt es nicht, weil K4 keine hat.
- `canActivate = null` für einen Mod: Der Knopf steht, das 403 kommt erst nach Haken und gegebenenfalls Token und Mutation.
  Die Mutation eines solchen Mods lehnt 7TV in der Regel vorher ab (`LACKING_PRIVILEGES`); bleibt als R10.
- Eine Aktivierungsanfrage, deren Antwort verloren ging, lässt sich dem Versuch nicht zuordnen (die Zeile trägt keine
  Kennung des Versuchs, und eine solche bräuchte eine Spalte). Der Dialog zeigt deshalb nur den Stand des Kanals; der
  Abschnitt übernimmt. Das ist gewollt, nicht übersehen.
- `activationError` trägt keinen Stempel. Endet eine Ersatzanfrage eines anderen Verwalters mit einem Fehler, während der
  Dialog noch beobachtet, zeigt er diesen Fehler als Stand des Kanals.
- Die ungeschützte K4-Route bleibt erreichbar (N5).

---

## 8. Risiken und Annahmen

| # | Annahme oder Risiko | Woran man merkt, dass sie falsch ist |
|---|---|---|
| R1 | 7TV nimmt `permissions` mit nur `emoteSet.manage = true` an | L4: `errors` statt `state = PENDING` |
| R2 | Der Bot kann eine solche Einladung annehmen und danach Sets schreiben | L5/L6 enden mit `invitation_not_accepted` oder `not_editor`; L8: Wunsch wird `failed` mit `not_editor` |
| R3 | Die 7TV-ID, die der Listendienst für die Twitch-ID des Kanals liefert, ist die des Kontos, dessen Editoren 7TV verwaltet | V4 zeigt eine andere ID als die Probe-Notiz; L4 antwortet mit einer Ablehnung, obwohl der Inhaber schreibt |
| R4 | Der öffentliche Read `user(id).editorFor` ist aus dem Browser ohne Token erlaubt (CORS) und zeigt `PENDING`-Einträge | L3: CORS-Fehler in der Konsole, der Dialog endet in „unlesbar“; in Vitest unsichtbar. Dann fehlt der Prüfweg, und der Read muss über die Api laufen (neue Betreiberfrage) |
| R5 | Der Read hinkt einer frischen Einladung hinterher; dann lehnt 7TV ein Schreiben ab | L18 zeigt `absent` statt `usableInvitation`, die Mutation wird abgelehnt, das Neu-Lesen bietet „Erneut lesen“ oder „Jetzt prüfen“. Hinnehmbar |
| R6 | Doppeltes Anlegen verändert einen angenommenen Editor nicht | L9: der Bot steht danach als `PENDING` oder ohne das Recht |
| R7 | Die Engine verträgt einen Lauf mit Platzhaltern statt Set und Emote und einen Abbruch von außen mit Ergebnis `unknown` | T4: ein Engine-Test verlangt eine gültige Set-ID, oder `cancel()` ergibt `cancelled`. Dann bekommt der Dienst einen eigenen, schmalen Sendeweg mit den Helfern aus `seven-tv-rate-limit.ts`; im Task melden, nicht still bauen |
| R8 | Der 60-s-Cache des Listendienstes und sein Budget reichen, damit `includeOwner=true` 7TV nicht belastet | T1-Bericht nennt mehr als einen 7TV-Aufruf je kaltem Read, oder der Dialog zeigt im Betrieb wiederholt „7TV gerade nicht lesbar“ |
| R9 | Eine Bestätigung binnen 60 s ist bei einer frischen Einladung nicht die Regel | L5: wiederholt „noch nicht bestätigt“. Dann trägt der Text des Zustands die Hauptlast |
| R10 | Ein Mod mit `canActivate = null` erlebt die Ablehnung spät | Rückmeldungen von Mods, die nach Haken und Token ein 403 sehen |
| R11 | Ein Schreiben mit verlorener Antwort hinterlässt höchstens eine offene Einladung; ohne Anfrage nimmt der Bot sie nie an | L17 widerlegt es, wenn der Bot ohne Anfrage annimmt |
| R12 | Die Listen der Gründe in TypeScript und C# bleiben gleich (kein Test hält das) | ein neuer Grund erscheint als „Hier ist eine Entscheidung nötig“ |
| R13 | Das Herausziehen des gemeinsamen Teils aus `DeactivateAsync` ändert das K4-Verhalten nicht | ein K4-Test zu `DELETE …/wishes/bot` wird rot oder muss angepasst werden (darf er nicht) |
| R14 | Der Stempel `activationRequestedAtUtc` kommt verlustfrei durch JSON und Query zurück | T2/T3: Zurückziehen antwortet 409 `wish_state_conflict` für die eigene Anfrage |
| R15 | Das 60-s-Auffrischen kostet nichts Spürbares (`InteractiveRead`, kein 7TV-Aufruf) | Rate-Limit-Ausnahmen der Policy auf `/admin/monitoring` nach dem Pilot |
| R16 | Parallele Sessions teilen den Git-Index; `de.json`/`en.json` sind Konfliktherde | fremde Schlüssel im Diff einer Task. Dateien exakt stagen, Tasks nacheinander |
| R17 | Ein unbekannter Pfad unter `/api/` antwortet im K4-Image mit 404 oder 405 und nicht mit der SPA-Startseite als 200 | L22 zeigt weder Hinweis noch Fehler; die Erkennung behandelt deshalb auch eine 2xx-Antwort ohne die erwartete Form als Versatz (2.12) |
| R18 | Der Notaus hält jede Bestätigung und jede neue Annahme an (am Code bestätigt, mit den zwei Grenzen aus Abschnitt 6) | Vor einem Rollback bestätigt der Worker trotz Notaus eine Anfrage |
| R19 | Der Engine-Eingriff (zwei optionale Felder) ändert keinen vorhandenen Lauf | ein Test der Lösch-, Import-, Restore-, Undo- oder Wunsch-Läufe wird rot |
| R20 | Nach der Kürzung im Kern sind der Stempel der 202, `activationRequestedAtUtc` und `activatedAtUtc` zeichengleich serialisiert | Stempel-Test in T2; live L5. Sonst endet jede Bestätigung als `supersededActive` |
| R21 | Der Runner kopiert den Anfragestempel unverändert nach `activatedAtUtc` (`WishBotPass.Invitations.cs:356`) und kürzt ihn nicht anders als der Kern | derselbe Test |

---

## 9. Betreiberfragen

Entschieden: BE1 bis BE6 (Tabelle „Revision 1“). B1 und B3 aus Revision 0 sind durch BE2 ersetzt, B2 ist BE5.
**N1 bis N5 am 2026-11-29 vom Betreiber wie voreingestellt entschieden** (Spalte „Voreinstellung“ unten gilt). Offen bleibt nur B4, im Live-Durchgang.

Stand vor der Entscheidung:

| # | Frage | Voreinstellung des Plans |
|---|---|---|
| B4 | Falls L4 zeigt, dass 7TV `manageProfile` verlangt (oder L8, dass der Bot ohne es nicht schreiben kann): mitsenden? | nicht vorentschieden; der Durchgang hält an |
| N1 | Die Probe zu B4 (Anlegen mit Minimalrechten per `curl`, Annahme durch den Bot im K4-Stack, ein Schreibversuch) vor T4 vorziehen? Sie kostet einen kurzen Lauf mit dem vorhandenen Stack und entscheidet, ob der Schreibweg mit einem oder zwei Rechten gebaut wird | nein, bleibt in T11; fällt sie dort durch, ändert sich eine Konstante und ein Test |
| N2 | Die neue Aktivierungsroute verlangt neben der erwarteten Bot-ID auch die erwartete Twitch-ID des Kanals (über BE3 hinaus, Sol P1-3) | ja |
| N3 | Die Inhaber-ID kommt nur mit `includeOwner=true`, nicht bei jedem Read | ja; sonst löst jeder Beobachtungs-Read den Listendienst aus |
| N4 | `DELETE …/wishes/bot` behält seinen Zweig „nur Anfrage“ (K4-Vertrag), obwohl das Frontend ihn nicht mehr benutzt | ja; ihn zu entfernen wäre ein zweiter Vertragswechsel ohne Not |
| N5 | Die ungeschützte K4-Route `POST …/wishes/bot/activate` bleibt im K5-Image erreichbar (Leitplanke: unverändert lassen). Soll sie nach dem ersten Deploy, der hinter K5 liegt, entfallen? | bleibt in K5; Entfernen als Folge-Issue nach dem Rollback-Fenster, nicht Teil dieses Plans |

---

## 10. Selbstprüfung

- Kein fertiger Code; Signaturen, Zustände und Tabellen nur als Vertrag.
- Jede AK97 bis AK108 hat eine Task (Abschnitt 4).
- Jeder Sol-Befund der Runden 1 und 2 steht in einer Zuordnungstabelle mit Abschnitt und Task; keiner ist abgelehnt, zwei
  aus Runde 1 sind eingeschränkt und begründet.
- Kein Weg im Plan sendet nach einer mehrdeutigen Antwort erneut; kein Weg weicht auf eine K4-Route aus; keine Mutation
  wird automatisch wiederholt.
- Jeder Knopf des Dialogs hat in 2.5 ein Ziel und eine Aussage zum Arbiter-Anspruch.
- Backend-Tasks stehen vor den Frontend-Tasks, die sie brauchen (T1, T2 vor T3).
- Jede Task nennt Dateien, Abhängigkeiten und was ihre Tests prüfen.
- Regeln 3, 4, 7, 11, 16 für das Backend: DECISIONS in T2, Service-Interface statt Handler-Logik, neuer Code in drei
  Dateien, Tests in beiden Testprojekten, Live in T11 (L5, L15, L20 bis L22).
