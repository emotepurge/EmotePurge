# Plan #488: Wunsch-Emotes, Kind K5: Bot-Frontend

Erstellt am 2026-11-29 im Worktree `EmotePurge-wt-488` (Branch `feat/488-wish-bot-frontend`, Basis `origin/main` @ `8389f330`
plus `78ad448b`, der Probe-Notiz zu AK97 und AK108). K1 bis K3 und K6 sind live, K4 PR 1 und PR 2 sind gemergt (#507, #518),
der Bot-Schalter ist auf Prod aus. Alle Codestellen dieses Plans sind an diesem Stand gelesen.

**Status:** Entwurf, Revision 0. Die adversariale Prüfung durch Codex Sol steht aus (Aufgabe des Orchestrators). Vor T1 sind
die Betreiberentscheidungen B1 bis B4 aus Abschnitt 9 nötig; für jede steht eine Voreinstellung im Plan, nach der die Tasks
geschrieben sind.

Quellen: [Spec](../superpowers/specs/2026-11-17-wunsch-emotes-spec.md) Abschnitt 5, E17, E19, E24, „K4: Bot-Backend“
(Kanal-Api) und „K5: Bot-Frontend“ (AK97 bis AK108); [Plan-487](Plan-487-Wunsch-Emotes-Bot-Backend.md) 1.3, 2.3, 2.5b, 2.9;
`docs/nachtlaeufe/probe-488-ak97-2026-11-29.md` (maßgeblich für die Mutation); DECISIONS 2026-11-29 „The manager's 7TV
editor mutation and the consent test behind bot mode“; `CLAUDE.md` (Regeln 7, 12, 13, 14, 18, Sprache, Gates),
`web/.claude/CLAUDE.md`, `docs/UI-Designsprache.md` (§4.2, §4.3, §4.5, §7, §8.7).

Sprache: Plan deutsch. Code, Kommentare, Commits, PR und Übersetzungsschlüssel englisch; Locale-Texte de und en.

---

## 0. Befund vor dem Plan

Was am Stand `8389f330` tatsächlich da ist, und wo es von der Spec abweicht. Wo beides auseinandergeht, gilt der Bestand.

### 0.1 Was K4 liefert (gelesen in `WishBotEndpoints.cs`, `IWishBotService.cs`, `WishBotService.cs`, `WishEndpoints.cs`)

| Route | Antwort | Fehler, die das Frontend sehen kann |
|---|---|---|
| `GET /api/channels/{c}/wishes/bot` | 200 `WishBotChannelDto` | 404 `wishes_disabled`, 404 `channel_not_found` |
| `POST …/wishes/bot/activate` (ohne Körper) | 202 `{ activationPending: true }` | 403 `wish_bot_channel_not_listed`, 403 `wish_bot_activation_forbidden`, 503 `foreign_channel_seventv_unavailable`, 409 `wish_bot_unavailable`, 409 `wish_bot_already_active`, 404 `channel_not_found` |
| `DELETE …/wishes/bot` | 204 (auch ohne Aktivierung, idempotent; mit nur einer offenen Anfrage zieht es die Anfrage zurück) | 403 `wish_settings_restricted` |
| `POST …/wishes/{id}/bot-remove` | 202 `WishDto` | 409 `wish_state_conflict`, `wish_not_bot_owned`, `wish_start_unconfirmed`, `wish_bot_unavailable`; 404 `wish_not_found` |
| `POST …/wishes/{id}/recheck` | 200 `WishDto` | 409 `wish_state_conflict`, `wish_bot_unavailable`, `wish_bot_set_changed` |

`WishBotChannelDto`: `available`, `listed`, `enabled`, `activationPending`, `activationRequestedAtUtc`, `activationError`,
`canActivate` (**`boolean | null`**, `null` = für einen Mod unbekannt, solange seine Editor-Grants nicht im Cache stehen),
`canDeactivate`, `suspendedReason`, `editorCheckedAtUtc`, `activatedByLogin`, `activatedAtUtc`, `botSevenTvUserId` (`null` ohne
Zeile oder bei ausgeschaltetem Schalter).

Feldwerte (Konstanten `WishBotChannelReasons`, `WishStatus.cs:123-152`): `suspendedReason` ∈ `not_editor`, `not_listed`,
`invitation_pending`, `bot_account_changed`; `activationError` ∈ `not_editor`, `invitation_not_accepted`,
`bot_account_changed`, `invitation_accept_unresolved`, `invitation_accepted_after_abort`.

`WishDto` trägt schon `botOwned`, `botWritePending`, `botNextAttemptAtUtc`, `removalQueuedAtUtc`, `mode`; das Web-Modell
(`wish.model.ts`) hat alle fünf. `/permissions` trägt `wishBotModeAvailable`, das Web-Modell (`channel.model.ts`) ebenfalls.

### 0.2 Abweichungen Spec ↔ Bestand

| # | Spec | Bestand | Folge für K5 |
|---|---|---|---|
| A1 | Files Reference nennt `features/wishes/wish-card.ts` | Die Karte heißt `wish-row.ts`; ihre Regeln liegen in `core/wishes/wish-view.ts`, ihre Texte in `features/wishes/wish-labels.ts` | T6 ändert diese drei Dateien |
| A2 | „Rückfallhinweis“, Zustand `fallback` | `WishDto.mode` kennt nur `bot` und `manual` (`WishService.cs:2076`: `fallback` wird als `manual` gesendet). `WishBotChannelDto` trägt den effektiven Zustand **nicht**; er hängt zusätzlich an der Frische der Editor-Prüfung (15 min), der Zustimmungs-ID und der Identitätsversion | Rückfall wird abgeleitet (2.6); Betreiberentscheidung B3 |
| A3 | `userId` (Kanalinhaber in 7TV) für die Mutation | Kein K4-Vertrag liefert die 7TV-ID des Inhabers. `botSevenTvUserId` (das `editorId`) liefert `GET …/wishes/bot` | Auflösung über einen Bestandsweg (2.2); Betreiberentscheidung B1 |
| A4 | Dialog wartet höchstens 60 s auf den Worker | Der Worker lässt eine frische Einladung bis `BotAccount:EditorVisibilitySeconds` (Default 300 s) plus einen Takt offen; `activationPending` bleibt so lange wahr | „noch nicht bestätigt“ ist bei einer frischen Einladung ein normaler Ausgang, kein Fehler; Text und Abschnitt müssen das sagen (2.4, 2.5) |
| A5 | i18n: `errors.api.wish_bot_*`, `audit.actions.wish.bot*` ergänzen | Beides hat K4 schon geliefert (`api-error.ts:119-126`, beide Locales; `audit.actions.wishBot*`, `shared/audit/audit-actions.ts`) | K5 legt nur `wishes.bot.*`, `wishes.reason.*`, zwei `wishes.actions.*`, `wishes.confirm.botRemove`, `sevenTvRun.kind.editor` an. `api-error.ts` bleibt unverändert |
| A6 | DECISIONS-Einträge zu AK97 und AK108 schreibt K5 | Eintrag vom 2026-11-29 existiert (`78ad448b`) | T8 ergänzt nur, was der Live-Durchgang Neues über 7TV ergibt |
| A7 | AK105 nennt zwei 409 für „Bot entfernen lassen“ | `bot-remove` kennt zusätzlich `wish_start_unconfirmed`, `recheck` zusätzlich `wish_bot_set_changed` | Beide werden über die vorhandene Fehlerzeile gezeigt, keine Sonderbehandlung |
| A8 | `activate` „Erneut prüfen“ | Eine Anfrage, die jünger als 10 Minuten ist, wird von `activate` nur erneut angestoßen; eine erledigte Anfrage startet eine **neue** und löscht `activationError` | „Erneut prüfen“ liest zuerst und ruft `activate` nur, wenn die Anfrage noch offen ist (2.4) |
| A9 | Aktion „erneut prüfen“ an `presented` (`unconfirmed`) | `WishService.recheck` existiert im Web, keine Karte bietet es an („Until K4 the server refuses every state“) | T6 bietet es an |
| A10 | Rückfallweg nur bei durchgefallener Probe | Die Probe hat bestanden; der Rückfallweg („nur prüfen“) bleibt trotzdem nötig, aus drei anderen Gründen (2.3) | Der Dialog hat zwei Wege |

---

## 1. Umfang

### 1.1 Drin

- Abschnitt „Bot-Modus“ im Abschnitt „Wünsche“ des Settings-Tabs: Zustand, Einstieg, Abschalten, Anfrage zurückziehen.
- Aktivierungsdialog mit den drei Aussagen, Checkbox, Token-Abfrage, Editor-Mutation im Browser, `activate`, Warten.
- Browser-Dienst für die Editor-Mutation und den Vorab-Read, als neuer Teilnehmer des `SevenTvRunArbiter`.
- Karten: alle Gründe aus Abschnitt 5 mit eigenem Text, Aktionen „Erneut prüfen“ und „Bot entfernen lassen“, Kennzeichen
  „Bot entfernt bei Ablauf“, Zeilen für laufende Bot-Schritte, Rückfallhinweis auf der Wünsche-Seite.
- Vitest, Playwright, Live-Durchgang AK107, Doku-Abschluss.

### 1.2 Draußen

- Jede Backend-Änderung (Voreinstellung; siehe B1 und B3).
- Austragen des Bots in 7TV aus Emote Purge heraus. Der Abschnitt erklärt den Schritt und verlinkt nichts Schreibendes; das
  Austragen bleibt Handarbeit in 7TV (Spec: „getrennter, optionaler Schritt“).
- `my-wishes`: bekommt die neuen Grundtexte über `wish-labels.ts` mit, aber keine neuen Aktionen und keinen Rückfallhinweis
  (die Seite kennt den Kanalzustand nicht).
- K7b, #496.

---

## 2. Verträge

Kennzeichnung: **[E]** = Festlegung dieses Plans (Betreiber kann widersprechen), **[B]** = Betreiberentscheidung offen,
Voreinstellung genannt.

### 2.1 Editor-Mutation im Browser (`SevenTvEditorService`, T2)

- **Endpunkt:** `https://7tv.io/v4/gql`, `Authorization: Bearer <Token des Verwalters>`; das Token kommt ausschließlich aus
  `SevenTvTokenService` und geht ausschließlich an diese Adresse.
- **Mutation:** `userEditors { create(userId, editorId, permissions) }` mit `userId` = 7TV-ID des Kanalinhabers, `editorId` =
  `botSevenTvUserId`, `permissions` = vollständiges `UserEditorPermissionsInput` (alle Felder Pflicht): **nur
  `emoteSet.manage = true`, jedes andere Feld `false`**, `superAdmin = false`. Rückgabe-Auswahl: `userId`, `editorId`, `state`.
  `resultPath` = `['userEditors', 'create']`.
- **Ausführung über die vorhandene `SevenTvRunEngine` [E]** mit genau einer Zeile, eigener Engine-Instanz, nach dem Muster
  `WishAddService`. Begründung: verkleidetes 429 (HTTP 200 mit `errors`), echtes 429, Pausen-Countdown, Token-Löschen bei
  401/403 und die Unterscheidung „abgelehnt“ gegen „Antwort verloren“ sind dort gebaut und getestet; ein zweiter Sendeweg
  wäre eine zweite Fehlerklassifikation. Die Engine ist set-zentriert geschnitten: die Set-ID des Starts ist hier ein
  Platzhalter ohne Bedeutung, `buildRequest` liest sie nicht. `transportLossIsUnknown = true`.
- **Arbiter:** neuer Wert `'editor'` in `SevenTvRunKind`, Eintrag in `SEVEN_TV_RUN_KIND_LABEL_KEY`
  (`sevenTvRun.kind.editor`), Registrierung im Konstruktor des Dienstes mit `isRunning` der Engine, `isSettling` und
  `destructiveOpen` fest `false`, `startCheckPending` als eigenes Signal. Der Dienst ist Root-Dienst (der Arbiter kennt kein
  Abmelden).
- **Ergebnis (geschlossene Vereinigung):**

  | Ergebnis | Woran erkannt | Bedeutung |
  |---|---|---|
  | `created` | Zeile `done` | 7TV hat den Eintrag angelegt (in der Probe `state = PENDING`) |
  | `lackingPrivileges` | `errorCode = LACKING_PRIVILEGES` (nur der Code, nie der Text) | der Aufrufer darf in 7TV keine Editoren verwalten (AK108) |
  | `tokenInvalid` | `httpStatus` 401 oder 403 | 7TV nimmt das Token nicht; die Engine hat es schon gelöscht |
  | `rejected` mit Text | jede andere GraphQL-Ablehnung, auch das aufgegebene Rate-Limit | Grund unbekannt, 7TVs Text wird gezeigt |
  | `unknown` | Zeile `unknown` | Antwort verloren, ob der Eintrag entstand, ist offen |
  | `notStarted` | Engine startete nicht (kein Token, Engine belegt) | nichts gesendet |

  Die Fehlerform für „Bot ist schon Editor oder schon eingeladen“ ist ungemessen (Probe, „Offen“). Sie fällt in `rejected`;
  der Plan hängt an keiner Stelle an ihrem Code (2.3).
- **Vorab-Read [B2, Voreinstellung: ja]:** `readBotEditorState(botSevenTvUserId, ownerSevenTvUserId)`, ohne Token, dieselbe
  öffentliche Abfrage, die der Worker benutzt (`users.user(id).editorFor { userId state permissions { emoteSet { manage } } }`,
  `SevenTvApiClient.cs:68`). Ergebnis: `editor` (Eintrag für diesen Inhaber mit `state = ACCEPTED` und `emoteSet.manage`),
  `invited` (`PENDING`), `none` (kein Eintrag, oder `ACCEPTED` ohne `emoteSet.manage`, oder `REJECTED`), `unavailable`
  (Fehler, Timeout 8 s, Rate-Limit, unlesbare Antwort). Muster und Fehlerbehandlung wie `seven-tv-emote-lookup.ts`.

### 2.2 Woher die beiden 7TV-IDs kommen (T3)

- `editorId`: `botSevenTvUserId` aus `GET …/wishes/bot`, gelesen **nach** dem Bestätigen des Dialogs (nicht aus einem älteren
  Stand der Seite). `null` → kein Schreibweg, Fehlzustand „Bot derzeit nicht verfügbar“.
- `userId` **[B1, Voreinstellung: Variante A, kein Backend]:** `SevenTvEmoteSetService.loadCachedEmoteSetTargets()` (Route
  `GET /api/seventv/me/emote-set-targets`, 60 s Cache im Dienst). Gesucht ist das Konto mit `trackedChannelName` = normalisierter
  Kanalname; dessen `sevenTvUserId` ist die 7TV-ID des Inhabers. Die Liste enthält das eigene Konto und jedes Konto, für das
  der Aufrufer einen 7TV-Editor-Grant hat. Das deckt genau die Aufrufer, die die Mutation überhaupt ausführen können
  (Inhaber, Editor mit „Editoren verwalten“).
  - Kein passendes Konto (globaler Admin ohne Grant) → kein Schreibweg, der Dialog bietet nur „Nur prüfen“ (2.3).
  - Passendes Konto, aber `sevenTvUserId = null` oder `sevenTvUnavailable` → Fehlzustand „7TV gerade nicht lesbar“, mit
    „Erneut versuchen“ (Read mit `refresh`).
  - Variante B (kleines Backend, nicht Voreinstellung): Feld `ownerSevenTvUserId` in `WishBotChannelDto`. Braucht einen
    7TV-Lookup oder eine gespeicherte ID in der Api und bricht „kein Backend außer K4“.

### 2.3 Zwei Wege durch den Dialog, und der Umgang mit dem unbekannten Doppel-Fehler

Der Dialog kennt den **Schreibweg** (Mutation, dann `activate`) und den **Prüfweg** (nur `activate`). Die Zustimmung
(drei Aussagen, Checkbox) steht vor beiden.

| Lage nach dem Bestätigen | Weg |
|---|---|
| grober Zeiger (`pointer: coarse`) [E] | Prüfweg, mit der Anleitung, den Bot in 7TV einzutragen. Hausregel aus K3: 7TV-Schreibaktionen gibt es auf dem Handy nicht |
| keine Inhaber-ID (2.2) | Prüfweg, mit Anleitung |
| Vorab-Read `editor` oder `invited` | Prüfweg ohne Token-Abfrage; der Dialog sagt, dass der Bot schon eingetragen bzw. eingeladen ist |
| Vorab-Read `none` oder `unavailable` | Schreibweg |

**Warum so (Umgang mit dem ungemessenen Fehler):** Nach dem Abschalten bleibt der Bot in 7TV Editor. Erneutes Aktivieren
ist deshalb der Normalfall für „schon eingetragen“, und der Schreibweg liefe dort jedes Mal in einen Fehler, dessen Code
niemand kennt. Statt den Code zu raten, sieht der Dialog vorher nach (Zustand statt Fehlertext). Der Read kann einer
frischen Einladung hinterherhinken (deshalb gibt es im Worker die Sichtbarkeitsfrist); dann schreibt der Dialog doch und
7TV lehnt ab. Für diesen Rest gilt:

- **Nach einer gescheiterten Mutation sendet der Dialog nichts an die Api** (AK99, wörtlich). Er nennt den Grund und bietet
  zwei Folgeschritte an: „Erneut versuchen“ (Schreibweg von vorn, nur bei `rejected`, `unknown`, `tokenInvalid`) und „Der Bot
  ist schon eingetragen: nur prüfen“ (Prüfweg, ein eigener Klick des Verwalters). Auch bei `lackingPrivileges` steht der
  zweite Knopf: Ein Mod mit Editor-Grant, aber ohne „Editoren verwalten“, darf nach E24 aktivieren, wenn der Bot schon
  Editor ist.
- Der Prüfweg ist ohne Kenntnis des Codes sicher, weil die Entscheidung nicht im Browser fällt: `activate` prüft den Aufrufer
  (E24), und der Worker liest den Editor-Status selbst. Ist der Bot nicht eingetragen, endet die Anfrage mit `not_editor`.
- `GET …/wishes/bot` taugt **nicht** zum Nachsehen: Die Api kennt den Editor-Status des Bots vor einer Aktivierung nicht
  (kein 7TV-Aufruf, `editorCheckedAtUtc` entsteht erst im Worker).

**Verhältnis zu AK99 [B2]:** AK99 verlangt `activate` „erst nach erfolgreicher Editor-Mutation“. Der Prüfweg nach
Vorab-Read sendet `activate` ohne Mutation. Das ist der Rückfallweg der Spec („Jetzt prüfen, der nur `activate` aufruft“)
auf den Fall „Eintrag existiert schon“ angewandt, keine Umgehung der Zustimmung: Dieselbe Anfrage ist heute per Hand an die
Api möglich, die Prüfung sitzt im Server. Lehnt der Betreiber B2 ab, entfällt der Vorab-Read, der Schreibweg ist der einzige
automatische, und „schon eingetragen“ läuft immer über den Fehlzustand mit dem Knopf „nur prüfen“.

### 2.4 Ablauf der Aktivierung (Zustandsmaschine, T3)

Träger: `WishBotActivationFlow` (core/wishes), eine Instanz je Dialog, alle Zustände als Signale (Regel 14).

```
consent ──bestätigen──► preparing ──► writing ──► requesting ──► waiting ──► confirmed
                           │             │            │             ├──────► activationFailed(reason)
                           │             │            │             ├──────► unconfirmed  ──erneut prüfen──► (lesen) ──► waiting | Endzustand
                           │             │            │             └──────► withdrawn
                           │             │            └──► apiRejected(code)
                           │             └──► writeFailed(lackingPrivileges | tokenInvalid | rejected | unknown)
                           ├──► requesting            (Prüfweg)
                           └──► notStarted(reason)    (zurück zu consent möglich)
```

- **preparing**, in dieser Reihenfolge, `startCheckPending` des Editor-Dienstes ist ab hier wahr:
  1. Arbiter belegt (`activeRun() !== null` oder `foreignStartPending('editor')`) → `notStarted(busy)`,
     `noteRefusedStart('editor')`.
  2. `GET …/wishes/bot` frisch. `enabled` → `confirmed` (jemand war schneller). `available = false` oder
     `botSevenTvUserId = null` → `notStarted(botUnavailable)`. `canActivate = false` → `notStarted(forbidden)`.
  3. Wegwahl nach 2.3 (Zeiger, Inhaber-ID, Vorab-Read).
  4. Schreibweg ohne Token in der Sitzung → Token-Dialog (`openSevenTvTokenPromptDialog`); abgebrochen → zurück zu `consent`,
     kein Fehlzustand.
  5. Arbiter erneut prüfen (zwischen 1 und 5 liegt Zeit), dann Engine starten. `startCheckPending` endet mit dem Start oder
     mit jedem Abbruch.
- **writing:** Ergebnis nach 2.1. `created` → `requesting`. Alles andere → `writeFailed`, keine Api-Anfrage.
- **requesting:** `POST activate`. 202 → `waiting`. 409 `wish_bot_already_active` → einmal lesen, `enabled` → `confirmed`.
  Jeder andere Fehler → `apiRejected` mit dem Schlüssel aus `apiErrorTranslationKey` (deckt 403
  `wish_bot_activation_forbidden`, AK105, und 503).
- **waiting:** höchstens 60 s ab dem 202. Gelesen wird `GET …/wishes/bot` bei jedem `wish.changed` des Kanals
  (`liveReload`, 500 ms Entprellung), dazu als Rückhalt alle 10 s und einmal bei Fristende [E] (SSE kann fehlen). Ausgewertet
  wird nur eine Antwort, deren Anfrage **nach** dem 202 begann. Entscheidung je Antwort:
  `activationPending` → weiter warten; sonst `enabled` → `confirmed`; sonst `activationError` gesetzt →
  `activationFailed(reason)`; sonst → `withdrawn` (jemand hat die Anfrage zurückgezogen). Fristende ohne Entscheidung →
  `unconfirmed`. Ein fehlgeschlagener Read zählt nicht und beendet nichts.
- **unconfirmed** (AK101): Der Modus gilt nicht als aktiv. „Erneut prüfen“ liest zuerst; ist die Anfrage noch offen, ruft es
  `activate` (stößt nur an, A8) und wartet erneut 60 s; ist sie entschieden, zeigt es den Endzustand. Der Text sagt, dass die
  Bestätigung bei einer frischen Einladung einige Minuten dauern kann und im Hintergrund weiterläuft (A4).
- **Schließen:** in `preparing`, `writing` und `requesting` gesperrt (`dialogRef.disableClose`, Abbrechen-Knopf gesperrt),
  damit keine Einladung ohne Anfrage zurückbleibt. In `waiting` und allen Endzuständen frei; der Abschnitt zeigt eine offene
  Anfrage selbst (2.5).
- **Arbiter-Sperre (AK106):** gilt von `preparing` bis zum Ende von `writing`. Das Warten auf den Worker schreibt nicht nach
  7TV und hält die anderen Startknöpfe nicht [E].
- **Kanalwechsel und Zerstörung:** Jede Antwort wird gegen den Kanal geprüft, für den sie angefragt wurde; Timer und
  Abos enden mit der Instanz.

### 2.5 Abschnitt „Bot-Modus“ im Settings-Tab (T5)

Eigene Komponente `WishBotSection`, eingebunden in `WishSettingsSection` unter den Kanal-Vorgaben, als Unterblock (Überschrift
`h4`, keine eigene Trennlinie, wie `WishRewardsSection`). Eingaben: `channelName`, `botModeAvailable` (aus `/permissions`,
durchgereicht von `ChannelSettingsPage` über `WishSettingsSection`). Liest `GET …/wishes/bot`, lädt bei `wish.changed` neu.

| Anzeige | Bedingung | Inhalt |
|---|---|---|
| nichts | `enabled = false`, keine offene Anfrage, kein `activationError`, und (`listed = false` und `botModeAvailable = false`) | Ein Betreiber ohne Bot und ein Kanal außerhalb der Pilot-Liste sehen keinen Block (AK103 „fehlt“) |
| „derzeit nicht verfügbar“ | wie oben, aber `listed = true` und `available = false` | ein Satz, kein Knopf (AK103 „erklärt den Grund“) |
| aus, aktivierbar | `enabled = false`, keine Anfrage, `botModeAvailable`, `canActivate !== false` | Kurztext, Knopf „Bot-Modus aktivieren“; ein gespeicherter `activationError` steht als Grund darüber |
| aus, nicht berechtigt | wie oben, `canActivate = false` | Satz, wer aktivieren darf; kein Knopf |
| Anfrage offen | `activationPending` | „Bestätigung steht aus“, seit wann; „Erneut prüfen“ (öffnet den Dialog im Zustand `waiting`/`unconfirmed`) und, bei `canDeactivate`, „Anfrage zurückziehen“ |
| aktiv | effektiver Zustand `bot` (2.6) | „aktiv seit“, „aktiviert von“; Knopf „Abschalten“ nur bei `canDeactivate` |
| Rückfall | effektiver Zustand `fallback` | Grund (`suspendedReason`, sonst „Bot derzeit nicht verfügbar“ bzw. „Editor-Status wird geprüft“), Satz „bis dahin von Hand“; „Abschalten“ wie oben |

- `canActivate = null` zählt als „darf versuchen“: der Knopf steht, der Server entscheidet, ein 403 erscheint im Dialog.
- **Abschalten (AK102):** Bestätigungsdialog (`openConfirmDialog`) mit den Aussagen „laufende Wünsche werden zu
  Erinnerungen, der Bot entfernt nichts mehr“ und „der Bot bleibt in 7TV Editor, bis du ihn dort austrägst“. Danach
  `DELETE`. 204 → neu lesen. 403 `wish_settings_restricted` → Knopf verschwindet, Erklärsatz (wie `canDeactivate = false`).
  „Anfrage zurückziehen“ ist dieselbe Route ohne die Aussage zu laufenden Wünschen.
- Ohne `canDeactivate` gibt es keinen Abschalten-Knopf, auch nicht gesperrt (AK102 „nicht angeboten“). Dass die Api einem
  solchen Mod 403 antwortet, ist K4-Bestand (`WishEndpointsTests.cs:219`, `WishBotEndpointsTests.cs`); K5 prüft es nicht neu.
- Der vorhandene Satz `wishes.settings.botActive` bleibt; er erklärt die gesperrten Vorgaben, nicht den Bot-Zustand.
- Statusmeldungen nach §4.5: eine dauerhaft montierte `role="status"`-Zeile für „aktiviert“, „abgeschaltet“, „zurückgezogen“.

### 2.6 Effektiver Kanalzustand im Frontend (T1)

Reine Funktion `wishBotChannelView(bot, now, sampleWishMode?)` in `core/wishes/wish-bot-view.ts` mit Ergebnis
`off` | `pending` | `bot` | `fallback`:

- `enabled = false` → `pending`, wenn `activationPending`, sonst `off`.
- `enabled = true` und ein Wunsch desselben Kanals liegt vor (`sampleWishMode`): `bot` genau bei `mode = 'bot'`, sonst
  `fallback`. Das ist die Antwort des Servers und exakt.
- `enabled = true` ohne Wunsch **[B3, Voreinstellung: Näherung]:** `fallback`, wenn `available = false`, oder
  `suspendedReason` gesetzt, oder `editorCheckedAtUtc` fehlt oder älter als 15 Minuten ist; sonst `bot`. Die 15 Minuten
  spiegeln `WishBotChannelState.EditorCheckFreshness`; die Näherung kennt weder Zustimmungs-ID noch Identitätsversion und
  nicht die Deckung über einen Admin als Aktivierenden.
- Variante zu B3 (kleines Backend, nicht Voreinstellung): Feld `mode` (`manual`/`bot`/`fallback`) in `WishBotChannelDto`,
  berechnet mit der vorhandenen `WishBotChannelState.Of`; dann entfällt die Näherung.

Die Wünsche-Seite hat immer Wünsche zur Hand, wenn sie etwas zeigt; der Settings-Abschnitt nutzt die Näherung.

### 2.7 Karten (T6)

**Gründe (AK104).** `wish.model.ts` bekommt zwei exportierte Listen, Spiegel von `WishStatusReason.Presented` und
`.Failed` (`WishStatus.cs:109-112`): zehn `presented`-Gründe (`expired`, `protected`, `coverage_gap`, `not_bot_owned`,
`ownership_lost`, `unconfirmed`, `bot_unavailable`, `unconfirmed_start`, `already_in_set`, `repair_review`) und fünf
`failed`-Gründe (`alias_conflict`, `set_full`, `emote_gone`, `not_editor`, `unknown`). `wishReasonKey` liefert für jeden
davon `wishes.reason.<grund>`, für alles andere weiter `wishes.reason.other`. Ebenso zwei Listen für `suspendedReason`
(vier Werte) und `activationError` (fünf Werte) mit `wishes.bot.suspended.<wert>` und `wishes.bot.activationError.<wert>`,
je mit `other` für Unbekanntes. Der Abgleich C# → TypeScript bleibt Disziplin (wie Regel 7 für Fehlercodes); der Test hält
nur TypeScript ↔ Locales.

**Aktionen.** Zwei neue `WishAction`-Werte:

| Aktion | Erscheint bei | Gruppe | Bestätigung | Route |
|---|---|---|---|---|
| `recheck` | `presented` mit Grund `unconfirmed` und `mode = 'bot'` | aufbauend, vor `adopt` | nein | `POST …/recheck` |
| `botRemove` | `presented`, `botOwned`, Grund ∈ `protected`, `coverage_gap`, `bot_unavailable`, `removalQueuedAtUtc = null` | zerstörend, vor `remove` | ja (`wishes.confirm.botRemove`) | `POST …/bot-remove` |

- `botRemove` hängt bewusst nicht an `mode`: Ist der Bot gerade nicht verfügbar, antwortet die Api 409
  `wish_bot_unavailable`, und AK105 verlangt, dass diese Meldung erscheint.
- Beide sind keine 7TV-Aktionen des Browsers (`isSevenTvAction` bleibt unverändert): kein Token, keine Arbiter-Sperre, auch
  auf dem Handy sichtbar.
- Fehler laufen über die vorhandene Fehlerzeile der Seite (`wishErrorKey`); bei `wish_state_conflict` und `wish_not_found`
  lädt die Seite neu (Bestand), neu dazu bei `wish_not_bot_owned`.
- `my-wishes` bietet beide nicht an.

**Zeilen ohne Aktion** (Texte unter `wishes.bot.row.*`, als normale Grundzeile, kein Farb-Badge, §4.3):

| Lage | Zeile |
|---|---|
| `approved`, `mode = 'bot'` | „Der Bot fügt das Emote hinzu“ (ersetzt dort den 7TV-Hinweis `sevenTvHint`) |
| `unconfirmed` | „Hinzugefügt, die Bestätigung von 7TV steht aus“ |
| `removalQueuedAtUtc` gesetzt | „Der Bot entfernt das Emote“ (AK105 „wird entfernt“); `botRemove` ist dann weg, bis der Wunsch `removed` ist oder eine Verlängerung den Auftrag verwirft |
| `active`, `botOwned` | Detailteil „Bot entfernt bei Ablauf“; **allein an `botOwned` gebunden**, an nichts sonst (AK102) |

**Rückfallhinweis [E]:** ein Hinweis je Seite, nicht je Karte (§4.3 „wie oft auffällig“). Die Wünsche-Seite liest
`GET …/wishes/bot` einmal und bei `wish.changed`; ergibt `wishBotChannelView` mit dem `mode` eines geladenen Wunsches
`fallback`, steht über den Listen ein `NoticeBanner` (Variante `warning`): Grund und „bis dahin von Hand erledigen“. Die
Karten selbst zeigen im Rückfall ohnehin die manuellen Aktionen, weil ihr `mode` dann `manual` ist. Ein fehlgeschlagener
Read zeigt keinen Hinweis und keinen Fehler.

### 2.8 Dialog (T4)

`WishBotActivateDialog` über `DialogShell` (Rolle `dialog`, zugänglicher Name aus `dialogTitle`), geöffnet über
`openAppDialog`. Rückgabe: `true`, wenn der Modus bestätigt wurde, sonst `false`.

- **Zustimmung (AK98):** drei Aussagen als Liste mit festen Schlüsseln `wishes.bot.dialog.statement.removes`,
  `.statement.mods`, `.statement.off` (Inhalt wörtlich nach Spec: Der Bot entfernt Wunsch-Emotes bei Ablauf selbst; alle
  Twitch-Mods des Kanals dürfen Wünsche freigeben und ihre Laufzeit setzen; Abschalten geht hier oder durch Austragen des
  Bots in 7TV). Darunter eine Checkbox mit sichtbarem Label. Der Bestätigen-Knopf ist bis zum Haken `aria-disabled` und
  verweist per `aria-describedby` auf den Satz, der sagt, was fehlt (§4.2, fokussierbar statt `disabled`).
- **Verlauf:** eine dauerhaft montierte `role="status"`-Zeile spricht den Zustand (`preparing`, `writing` samt
  Pausen-Countdown, `requesting`, `waiting`, Endzustand); der sichtbare Zwilling ist `aria-hidden` (Muster `wish-row.ts`).
- **Fehlzustände** nennen den Grund als Text (`role="alert"` nicht nötig, die Statuszeile trägt es) und zeigen die
  Folgeknöpfe aus 2.3 und 2.4. `rejected` zeigt 7TVs eigenen Text als Parameter.
- **Prüfweg mit Anleitung** (kein Schreibweg möglich): nummerierte Schritte „in 7TV den Bot als Editor eintragen, nur
  ‚Emote-Sets verwalten‘“, dazu ein Link auf die 7TV-Profilseite der Bot-ID in neuem Tab (mit `common.opensInNewTab`); den
  Namen des Bot-Kontos nennt der Dialog nicht, die Api liefert nur die ID. Knopf „Jetzt prüfen“.
- Knopftexte ohne „…“.
- Einstieg aus dem Abschnitt im Zustand „Anfrage offen“: der Dialog überspringt die Zustimmung nicht, wenn eine neue
  Anfrage entsteht; bei einer **noch offenen** Anfrage öffnet er direkt in `waiting` (die Zustimmung wurde für genau diese
  Anfrage schon gegeben).

### 2.9 Token-Grenze (AK100)

Das 7TV-Token steht nur in Anfragen an `https://7tv.io/v4/gql`. `activate`, `DELETE`, `bot-remove`, `recheck` und `GET
…/wishes/bot` haben keinen Körper bzw. keinen Token-Parameter. Geprüft an zwei Stellen: Vitest (der Ablauf übergibt dem
Wunsch-Dienst nichts außer dem Kanalnamen) und Playwright (alle aufgezeichneten `/api/**`-Anfragen: URL, Header, Körper).

### 2.10 Übersetzungsschlüssel (beide Locales, je Task)

`wishes.bot.title`, `.intro`, `.state.*`, `.activate`, `.deactivate`, `.withdraw`, `.recheck`, `.activatedBy`,
`.unavailable`, `.cannotActivate`, `.saved.*`, `.suspended.<4 + other>`, `.activationError.<5 + other>`,
`.dialog.*` (Titel, drei Aussagen, Zustimmung, fehlender Haken, Bestätigen, Nur prüfen, Anleitung),
`.progress.*`, `.result.*`, `.write.*` (vier Ablehnungsgründe, schon eingetragen, schon eingeladen, Inhaber unbekannt,
7TV nicht lesbar), `.deactivateConfirm.*`, `.row.*`, `.fallback.*`; `wishes.reason.<15>`; `wishes.actions.recheck`,
`wishes.actions.botRemove`; `wishes.confirm.botRemove`; `sevenTvRun.kind.editor`. Kein neuer Schlüssel unter `errors.api`.

---

## 3. Tasks

Reihenfolge: T1 → T2 → T3 → T4 → T5 → T6 → T7 → T8 → T9. **Strikt nacheinander**, auch wo es fachlich parallel ginge (T6
hängt nur an T1): Jede Task schreibt in `de.json` und `en.json`. Jede Task läuft als eigener Subagent (Sonnet) mit diesem
Plan; jede endet mit `npm --prefix web test -- --watch=false`, `npm --prefix web run lint`, `npm --prefix web run format`
grün und einem eigenen Commit (Conventional Commits, englisch). Specs nach Regel 12: Verhalten, nicht Vorlage.

### T1: Modell, Routen, Kanalzustand

Dateien: `core/wishes/wish.model.ts`, `wish.service.ts` (+ Spec), neu `core/wishes/wish-bot-view.ts` (+ Spec).

- Typ `WishBotChannel` nach 0.1 (`canActivate: boolean | null`); Typen und Listen für `suspendedReason`,
  `activationError`, `presented`- und `failed`-Gründe nach 2.7 (bekannte Literale plus `string`, wie die übrigen Typen der
  Datei).
- `WishService`: `getBot`, `activateBot` (ohne Körper, Antwort `{ activationPending }`), `deactivateBot`,
  `requestBotRemoval`. Der Kommentar an `recheck` („Until K4 …“) wird richtiggestellt.
- `wishBotChannelView` nach 2.6.

Tests: je Route Methode, Pfad, fehlender Körper; `wishBotChannelView` als Tabelle (aus, Anfrage, Bot, jeder Rückfallgrund,
Frische genau an der 15-Minuten-Grenze, Vorrang des Wunsch-Modus vor der Näherung).

### T2: Editor-Dienst und Arbiter-Teilnehmer

Dateien: neu `core/seven-tv/seven-tv-editor.service.ts` (+ Spec), `seven-tv-run-arbiter.ts` (+ Spec, neuer Wert), beide
Locales (`sevenTvRun.kind.editor`). Abhängig von: nichts aus T1.

- Mutation, Engine, Ergebnis-Vereinigung, Registrierung nach 2.1. `startCheckPending` ist ein schreibbares Signal, das der
  Ablauf aus T3 setzt (Muster `WishAddService.startCheckPending`).
- Vorab-Read nach 2.1.
- Pausen-Sekunden der Engine nach außen als Signal (für die Statuszeile des Dialogs).

Tests (`HttpTestingController`, Hilfen aus `seven-tv-mutation.testing.ts`): Erfolg mit `state = PENDING`; gesendete
Variablen (genau ein `true`, alle Pflichtfelder vorhanden); `LACKING_PRIVILEGES` als HTTP 200 mit `data: null`;
verkleidetes 429 wird nach der Pause wiederholt und endet im Erfolg; HTTP 401 löscht das Token und ergibt `tokenInvalid`;
verlorene Antwort ergibt `unknown`; unbekannte Ablehnung ergibt `rejected` mit 7TVs Text; `Authorization`-Header nur an
7tv.io. Vorab-Read: `editor`, `invited`, `none` (kein Eintrag; `ACCEPTED` ohne `emoteSet.manage`; fremder Inhaber),
`unavailable` (Fehler, Rate-Limit, unlesbar), kein `Authorization`-Header. Arbiter: der Teilnehmer `editor` sperrt
`startLocked` während `startCheckPending` und während des Laufs.

### T3: Aktivierungsablauf

Dateien: neu `core/wishes/wish-bot-activation.ts` (+ Spec). Abhängig von: T1, T2.

- `WishBotActivationFlow` nach 2.2 bis 2.4, inklusive Inhaber-Auflösung, Wegwahl, Warten, „Erneut prüfen“. Kein Template,
  kein Dialog; Token-Abfrage und Zeiger-Art kommen als Eingaben (Funktion bzw. Wert), damit der Ablauf ohne DOM testbar ist.

Tests (gefälschte Zeit, `HttpTestingController`, Live-Stub über `EVENT_SOURCE_FACTORY`): Reihenfolge Mutation vor
`activate` (AK99); nach jeder der vier Ablehnungen keine Api-Anfrage (AK99); Prüfweg je Auslöser aus 2.3; Arbiter belegt →
nichts gesendet; Token-Abfrage abgebrochen → zurück zur Zustimmung; `enabled` schon beim ersten Read; 409
`wish_bot_already_active` → bestätigt; 403 `wish_bot_activation_forbidden` → Grund (AK105); Warten: Bestätigung nach
`wish.changed`, Bestätigung über den 10-s-Rückhalt ohne Ereignis, jeder `activationError`, zurückgezogene Anfrage, 60 s
ohne Entscheidung → `unconfirmed` und der Modus gilt nicht als aktiv (AK101); „Erneut prüfen“ bei offener und bei
erledigter Anfrage (A8); eine vor dem 202 begonnene Antwort entscheidet nichts; `startCheckPending` ist nach jedem Ausgang
wieder falsch; `activate` trägt keinen Körper (AK100).

### T4: Aktivierungsdialog

Dateien: neu `features/wishes/wish-bot-activate-dialog.ts` (+ Spec), beide Locales. Abhängig von: T3.

- Dialog nach 2.8 über dem Ablauf aus T3; Schließsperre nach 2.4.

Tests: Bestätigen gesperrt bis zum Haken, mit Verweis auf den Grund; Rolle `dialog` und zugänglicher Name; die drei
Aussagen über ihre Schlüssel vorhanden (AK98); Schließen in den drei gesperrten Zuständen nicht möglich, danach wieder;
je Fehlzustand die richtigen Folgeknöpfe (insbesondere „nur prüfen“ nach `lackingPrivileges`); Rückgabe `true` nur nach
Bestätigung; Statuszeile bleibt montiert und wechselt ihren Inhalt.

### T5: Abschnitt „Bot-Modus“

Dateien: neu `features/channel-workspace/wish-bot-section.ts` (+ Spec), `wish-settings-section.ts` (+ Spec, neue Eingabe und
Einbindung), `channel-settings-page.ts` (reicht `wishBotModeAvailable` durch), beide Locales. Abhängig von: T1, T4.

- Anzeigezustände, Abschalten und Zurückziehen nach 2.5.

Tests: jede Zeile der Tabelle in 2.5 als Fall; `canActivate = null` zeigt den Knopf; ohne `canDeactivate` kein
Abschalten-Knopf (AK102); 403 beim Abschalten → Knopf weg und Erklärung; Abschalten erst nach Bestätigung; `wish.changed`
lädt neu; Kanalwechsel verwirft späte Antworten; `botModeAvailable = false` bei aktivem Kanal zeigt den Rückfall (AK103).

### T6: Karten und Wünsche-Seite

Dateien: `core/wishes/wish-view.ts` (+ Spec), `features/wishes/wish-labels.ts` (+ Spec), `wish-row.ts` (+ Spec),
`channel-wishes-page.ts` (+ Spec), neu `core/wishes/wish-reason-locales.spec.ts`, beide Locales. Abhängig von: T1.

- Gründe, Aktionen, Zeilen, Rückfallhinweis nach 2.7. `OFFERED_ACTIONS` und `command` der Seite um `recheck` und
  `botRemove` erweitert, `isConfirmedAction` und die zerstörende Gruppe der Karte um `botRemove`.

Tests: `wishActions` als Tabelle (jede Bedingung von `botRemove` einzeln verletzt; `recheck` nur bei Grund `unconfirmed`
und `mode = 'bot'`; Reihenfolge der Gruppen); `wishReasonKey` für alle fünfzehn Gründe und einen unbekannten; **Test über
die Listen der Konstanten gegen `de.json` und `en.json`** für `wishes.reason.*`, `wishes.bot.suspended.*`,
`wishes.bot.activationError.*` (AK104, Muster `api-error-locales.spec.ts`); Karte: Kennzeichen genau bei `botOwned`, die
drei Bot-Zeilen, „wird entfernt“ verdrängt `botRemove`; Seite: 409 `wish_not_bot_owned` und `wish_bot_unavailable`
erscheinen als Meldung (AK105), `botRemove` erst nach Bestätigung, Rückfallhinweis genau bei aktiviertem Kanal mit
Wunsch-Modus `manual`.

### T7: Playwright

Dateien: neu `web/e2e/wishes-bot.e2e.spec.ts`, `web/e2e/support/mocks.ts` (Mocks für `wishes/bot`, `activate`, `DELETE`,
`bot-remove`; die Kanal-Mocks für `emote-set-targets` sind Bestand). Abhängig von: T4 bis T6. Importe aus
`e2e/support/test.ts`; 7tv.io über `page.route('https://7tv.io/v4/gql', …)` wie in `wishes-seven-tv.e2e.spec.ts`;
`page.clock.install()` vor `goto`, `runFor` statt `fastForward`.

1. Aktivieren bis bestätigt: Settings-Tab → Dialog → Haken → Token → Mutation (gemockt, `PENDING`) → `activate` → Read
   zeigt `enabled` → Abschnitt zeigt „aktiv“. Dabei die Reihenfolge der Anfragen (AK99).
2. Ablehnung durch 7TV (`LACKING_PRIVILEGES`, HTTP 200): keine Anfrage an `activate`, der Dialog nennt den Grund.
3. Nicht bestätigt nach 60 s (Uhr vorgestellt): „noch nicht bestätigt“, „Erneut prüfen“, Abschnitt zeigt „Anfrage offen“.
4. Rückfallanzeige: aktivierter Kanal, `wishBotModeAvailable = false`, Wünsche mit `mode = 'manual'` → Hinweis auf der
   Wünsche-Seite und Rückfall im Abschnitt (AK103).
5. AK100: über Fall 1 hinweg alle Anfragen an `/api/**` aufgezeichnet; das Token steht in keiner URL, keinem Header, keinem
   Körper.
6. Abschalten: Bestätigung → `DELETE` → danach zeigt keine Karte „Bot entfernt bei Ablauf“ (Liste nach dem Abschalten ohne
   `botOwned`, AK102).

Gate dieser Task zusätzlich: `npm --prefix web run e2e`, ohne Api auf `:5151`. Rote Fälle quer durch fremde Dateien zuerst
auf eine laufende Api oder Speicherdruck prüfen, dann die Suite allein wiederholen.

### T8: Gates und Doku-Abschluss

Abhängig von: T1 bis T7.

- Gates vollständig: `npm --prefix web test -- --watch=false`, `npm --prefix web run e2e`, `npm --prefix web run lint`,
  `npm --prefix web run format`, `node scripts/coverage-local.mjs --frontend-only` (Näherung; neue Dateien sind dort nah an
  Sonars Zahl). Die Backend-Suite läuft nur, wenn B1 oder B3 auf die Backend-Variante entschieden wurden.
- UI-Checkliste „Neue UI bauen“ aus `docs/UI-Designsprache.md` für Dialog, Abschnitt und Karte; Audit-Harness für den
  Settings-Tab und die Wünsche-Seite (ohne Api auf `:5151`).
- `docs/Feature-Ideen-2026-08-01.md`: Statuszeile `A18` (Tabelle und Abschnitt), K5 als „auf dem Branch umgesetzt,
  Live-Durchgang und PR offen“; nach T9 nachziehen.
- `CLAUDE.md`, Umsetzungsstand, Zeile „Wunsch-Emotes“: K5 mit Branch und Stand.
- `docs/DECISIONS.md`: ein englischer Eintrag, **nur** weil K5 Verträge festlegt, die vorher nirgends standen: neuer
  Arbiter-Teilnehmer `editor`; die Mutation sendet allein `emoteSet.manage`; der Vorab-Read entscheidet zwischen Schreib- und
  Prüfweg (B2); die Herkunft der Inhaber-ID (B1); der Rückfall wird im Frontend abgeleitet (B3). `**Betrifft:**`-Zeile mit
  den neuen Dateien.
- Spec, Abschnitt K5: kurzer Absatz „Stand der Umsetzung“ mit Verweis auf diesen Plan und die Abweichungen A1 bis A10.

### T9: Live-Durchgang AK107 (Betreiber am Browser, Agent begleitet)

Abhängig von: T8. Ablauf und Protokoll in Abschnitt 5. Ergebnis: `docs/nachtlaeufe/live-488-<Datum>.md`, Nachtrag in
DECISIONS zu den beiden offenen Probe-Punkten, Statuszeilen aus T8 nachgezogen.

---

## 4. AK-Zuordnung

| AK | Inhalt (kurz) | Task | Nachweis |
|---|---|---|---|
| AK97 | Probe der Mutation dokumentiert | erledigt (`78ad448b`) | `probe-488-ak97-2026-11-29.md`, DECISIONS 2026-11-29; zwei Restpunkte in T9 |
| AK98 | Bestätigen gesperrt bis Haken, drei Aussagen, Rolle, Name | T4 | Vitest |
| AK99 | `activate` erst nach Mutation; nach Fehlschlag keine Api-Anfrage | T3, T7 | Vitest, Playwright 1 und 2; Prüfweg siehe B2 |
| AK100 | Token in keiner `/api/**`-Anfrage | T3, T7 | Vitest, Playwright 5 |
| AK101 | 60 s ohne Bestätigung → „noch nicht bestätigt“, nicht aktiv | T3, T4, T7 | Vitest, Playwright 3 |
| AK102 | Abschalten nicht angeboten ohne Recht; kein Kennzeichen nach dem Abschalten | T5, T6, T7 | Vitest, Playwright 6; Api-403 ist K4-Bestand |
| AK103 | `wishBotModeAvailable = false`: Einstieg fehlt oder erklärt; Rückfallhinweis | T5, T6, T7 | Vitest, Playwright 4 |
| AK104 | Schlüssel für jeden Grund in beiden Sprachen | T6 | Listen-Test gegen beide Locales |
| AK105 | „Bot entfernen lassen“, „wird entfernt“, 409-Meldungen, 403 beim Aktivieren | T6 (Karte), T3/T4 (403) | Vitest |
| AK106 | Arbiter-Sperre während des Aktivierungslaufs | T2, T3 | Vitest |
| AK107 | Live im Browser | T9 | Protokoll |
| AK108 | Ablehnung ohne Editor-Verwaltung | erledigt (`78ad448b`) | Probe-Notiz; im Dialog als `lackingPrivileges` (T2, T7 Fall 2) |

---

## 5. Live-Durchgang AK107 (T9)

Regeln: Der Agent gibt **eine Anweisung je Schritt** und wartet auf die Rückmeldung. Token nie im Chat; in der Shell
verdeckt (`read -s`). Kein Zugriff auf `vps` oder `nas`; alles läuft lokal und gegen 7TV. Ausgaben im Protokoll ohne
Header und ohne Token. Aufbau des lokalen Stacks wie in `docs/nachtlaeufe/live-487-2026-11-28.md`.

### Vorbereitung (Agent prüft, Betreiber bestätigt)

| # | Zustand | Woran geprüft |
|---|---|---|
| V1 | Lokaler Stack aus diesem Worktree, Api und Worker frisch gebaut (`--build`, Regel 15), `Wishes:Enabled` und `BotAccount:Enabled` an | Logzeilen beim Start |
| V2 | Bot-Token gültig, Notaus aus | Admin-Seite „Bot-Konto“ |
| V3 | `olaf_olaf_son` ist gelistet (`Wishes:PilotChannelIds`) oder der Betreiber ist Admin per ID | `/permissions` zeigt `wishBotModeAvailable = true` |
| V4 | Der Bot ist **kein** Editor von `olaf_olaf_son`, es liegt keine Einladung | 7TV, Editorenliste des Kanals |
| V5 | Bot-Modus des Kanals aus, keine offene Anfrage | Settings-Tab |
| V6 | Angemeldet in Emote Purge als `olaf_olaf_son` (Inhaber); kein 7TV-Token in der Sitzung | neuer Tab |

### Schritte

| # | Anweisung an den Betreiber | Erwartung | Deckt |
|---|---|---|---|
| L1 | Settings-Tab des Kanals öffnen | Abschnitt „Bot-Modus“ zeigt „aus“, Knopf „Bot-Modus aktivieren“ | AK103 Gegenprobe |
| L2 | Netzwerkansicht öffnen, dann „Bot-Modus aktivieren“ klicken | Dialog mit drei Aussagen, Bestätigen gesperrt | AK98 |
| L3 | Haken setzen und bestätigen | Token-Dialog erscheint; andere 7TV-Startknöpfe der App sind gesperrt | AK106 |
| L4 | 7TV-Token von `olaf_olaf_son` einfügen | Genau eine Anfrage an `7tv.io/v4/gql` mit `emoteSet.manage = true`, alles andere `false`; Antwort `state = PENDING`, kein `errors`. **Offener Punkt 1:** nimmt 7TV die Berechtigungen ohne `user.manageProfile` an? Antwort im Protokoll. Lehnt 7TV ab: Durchgang anhalten, Betreiber entscheidet (B4) | AK99, Probe-Rest |
| L5 | Warten, nichts klicken | Danach eine Anfrage `activate` (202). Dialog wartet. Zeit bis zur Bestätigung notieren. Bestätigt binnen 60 s → „aktiv“; sonst „noch nicht bestätigt“ | AK99, AK101 |
| L6 | Nur falls „noch nicht bestätigt“: nach zwei Minuten „Erneut prüfen“ klicken | Bestätigung spätestens nach der Sichtbarkeitsfrist; Abschnitt zeigt „aktiv seit“, „aktiviert von“ | A4 |
| L7 | In der Netzwerkansicht nach dem Token-Anfang in allen Anfragen an `/api/` suchen | kein Treffer | AK100 |
| L8 | Wünsche-Tab: Handeintrag für ein Emote, das nicht im Set ist | Wunsch `freigegeben`, Zeile „Der Bot fügt das Emote hinzu“; binnen eines Takts `unbestätigt`, dann `aktiv` mit „Bot entfernt bei Ablauf“; das Emote ist in 7TV im Set | AK107 Kern |
| L9 | Vorbereiteten `curl` ausführen (Agent liefert ihn; Token per `read -s`): dieselbe Mutation noch einmal als `olaf_olaf_son` | **Offener Punkt 2a:** Antwortform bei schon angenommenem Editor (HTTP-Status, `extensions.code`, `extensions.status`) ins Protokoll. Danach in 7TV nachsehen, ob der Bot weiter als angenommener Editor steht | Probe-Rest |
| L10 | In 7TV den Bot als Editor austragen | nichts in Emote Purge ändert sich sofort | AK107 |
| L11 | Wünsche-Tab: zweiten Handeintrag anlegen | Binnen eines Schreibversuchs: Rückfallhinweis auf der Wünsche-Seite, der neue Wunsch zeigt „In 7TV hinzufügen“; Abschnitt zeigt Rückfall mit Grund „kein Editor“ | AK107, AK103 |
| L12 | Vorbereiteten `curl` ausführen: Mutation als `olaf_olaf_son` (legt eine Einladung an) | `state = PENDING` | Vorbereitung |
| L13 | Denselben `curl` sofort noch einmal | **Offener Punkt 2b:** Antwortform bei offener Einladung ins Protokoll | Probe-Rest |
| L14 | Settings-Tab beobachten, bis zu zwei Takte | Abschnitt zeigt zuerst „Einladung offen, wird angenommen“, dann wieder „aktiv“; der zweite Wunsch wird vom Bot hinzugefügt | `invitation_pending`, Wiederaufnahme |
| L15 | „Abschalten“ klicken und bestätigen | Abschnitt „aus“; keine Karte zeigt mehr „Bot entfernt bei Ablauf“; die Wünsche bleiben `aktiv` | AK102 |
| L16 | 7TV-Token aus der Sitzung entfernen (Tab neu öffnen), dann „Bot-Modus aktivieren“, Haken, bestätigen | **Keine** Token-Abfrage, keine Anfrage an 7TV mit `Authorization`; der Dialog sagt „Bot ist bereits eingetragen“; `activate` → „aktiv“ | Prüfweg, B2 |
| L17 | Aufräumen, je ein Schritt: Bot-Modus abschalten; beide Test-Emotes über Emote Purge entfernen; in 7TV den Bot austragen; in 7TV `sensitron` als Editor von `olaf_olaf_son` austragen, falls noch eingetragen; Set mit dem Stand vor dem Durchgang vergleichen | Ausgangszustand V4 und V5 wiederhergestellt | Aufräumen |

Zeigt L9, dass ein doppeltes Anlegen den angenommenen Editor auf „eingeladen“ zurücksetzt, ist das ein Befund (Risiko R6):
Im Protokoll festhalten, L10 entfällt dann nicht, aber die Erwartung von L11 gilt schon vorher.

Nach dem Durchgang: Protokoll schreiben; die beiden Antwortformen als englischen Nachtrag in DECISIONS; liefert Punkt 2 einen
eindeutigen Code, entscheidet der Betreiber, ob ein Folge-Issue den Fehlzustand „schon eingetragen“ daran erkennt (heute:
Text plus Knopf „nur prüfen“).

---

## 6. Gates, Auslieferung

- „Fertig“: alle Gates aus T8 grün und T9 bestanden. Ein `ng build` allein ist keine Fertigmeldung.
- Keine Migration, keine neue Konfiguration, kein neuer Fehlercode, keine neue Audit-Aktion.
- Auslieferung: nur das Api-Image (es trägt das Web-Bundle). Der Bot-Schalter auf Prod bleibt aus, bis der Betreiber den
  Pilot freigibt (Spec Abschnitt 12, Punkte 7 bis 9); mit ausgeschaltetem Schalter zeigt K5 auf Prod nichts (2.5, erste
  Zeile).
- Vor dem Merge: Opus-Review, `/codex:review --model gpt-6.2-sol` über den Branch, Ergebnis dem Betreiber vorlegen. Der
  Merge gehört dem Betreiber.

---

## 7. Widersprüche und Lücken, die der Plan nicht selbst auflöst

- A3 und A2 (Abschnitt 0.2) sind Lücken im K4-Vertrag gegenüber dem, was die Spec von K5 verlangt. Der Plan arbeitet ohne
  Backend-Änderung; beide Auswege stehen in 2.2 und 2.6.
- AK99 gegen den Prüfweg (2.3): wörtlich gelesen verbietet AK99 `activate` ohne Mutation, während dieselbe Spec den
  Rückfallweg „nur `activate`“ vorsieht.
- AK101 gegen A4: 60 s im Dialog, bis zu rund fünf Minuten im Worker. Der Plan hält die 60 s und macht den Rest im Abschnitt
  sichtbar.

---

## 8. Risiken und Annahmen

| # | Annahme oder Risiko | Woran man merkt, dass sie falsch ist |
|---|---|---|
| R1 | 7TV nimmt `permissions` mit nur `emoteSet.manage = true` an (die Website sendet `manageProfile` mit) | L4: `errors` statt `state = PENDING` |
| R2 | Der Bot kann eine Einladung ohne `manageProfile` annehmen und danach Sets schreiben | L5/L6 enden mit `invitation_not_accepted` oder `not_editor`; L8: Wunsch wird `failed` mit `not_editor` |
| R3 | `emote-set-targets` enthält den Kanal mit `trackedChannelName` und `sevenTvUserId` für jeden, der die Mutation ausführen darf | Ein Inhaber oder Editor mit „Editoren verwalten“ landet im Prüfweg mit Anleitung statt im Schreibweg (T3-Test grün, aber L3/L4 zeigen keine Mutation) |
| R4 | Der öffentliche Read `user(id).editorFor` ist aus dem Browser ohne Token erlaubt (CORS) und zeigt `PENDING`-Einträge | L16: der Dialog fragt doch nach dem Token, oder die Konsole meldet einen CORS-Fehler; im Vitest unsichtbar |
| R5 | Der Vorab-Read hinkt einer frischen Einladung hinterher; dann läuft der Schreibweg in die unbekannte Doppel-Ablehnung | L13 direkt gefolgt von einem Dialog-Start zeigt den Fehlzustand mit „nur prüfen“ statt „bereits eingeladen“. Hinnehmbar, der Knopf führt weiter |
| R6 | Doppeltes Anlegen verändert einen angenommenen Editor nicht (setzt weder Zustand noch Berechtigungen zurück) | L9: der Bot steht danach als „eingeladen“ oder mit anderen Rechten; der Kanal fällt ohne Austragen in den Rückfall |
| R7 | Die Engine verträgt einen Lauf ohne echte Set-ID (der Wert wird nur an `buildRequest` gereicht) | T2: ein Engine-Test oder eine Laufzeitprüfung verlangt eine gültige Set-ID; dann bekommt der Dienst einen eigenen, schmalen Sendeweg mit den Helfern aus `seven-tv-rate-limit.ts` (Rückfall, im Task zu melden, nicht still zu bauen) |
| R8 | Die Näherung für den Rückfall ohne Wunsch (2.6) weicht selten vom Server ab | Der Abschnitt zeigt „aktiv“, während die Wünsche-Seite desselben Kanals den Rückfallhinweis zeigt (oder umgekehrt) |
| R9 | Eine Bestätigung binnen 60 s ist bei einer frischen Einladung nicht die Regel (A4) | L5: wiederholt „noch nicht bestätigt“. Dann ist der Text des Zustands wichtiger als gedacht; kein Vertragsbruch |
| R10 | `canActivate = null` für Mods ist häufig; der Knopf steht, der Server lehnt erst im Dialog ab | Rückmeldungen von Mods, die erst nach Haken und Token ein 403 sehen. Dann: `activate`-Recht vor der Mutation prüfen lassen (bräuchte eine Vorprüf-Route, Backend) |
| R11 | Ein Schreibversuch, dessen Antwort verloren geht (`unknown`), hinterlässt höchstens eine offene Einladung; ohne Anfrage nimmt der Bot sie nie an | In 7TV steht eine Einladung an den Bot, in Emote Purge ist der Modus aus; der nächste Dialog-Start erkennt `invited` |
| R12 | Die Listen der Gründe in TypeScript und C# bleiben gleich (kein Test hält das) | Ein neuer Grund vom Server erscheint als „Hier ist eine Entscheidung nötig“ statt mit eigenem Text |
| R13 | Parallele Sessions teilen den Git-Index; `de.json`/`en.json` sind Konfliktherde | Fremde Schlüssel im Diff einer Task. Dateien exakt stagen, Tasks nacheinander |

---

## 9. Betreiberentscheidungen vor der Umsetzung

| # | Frage | Voreinstellung des Plans | Alternative |
|---|---|---|---|
| B1 | Woher bekommt das Frontend die 7TV-ID des Kanalinhabers? | Variante A: `GET /api/seventv/me/emote-set-targets` (Bestand, kein Backend); wer dort nicht steht, bekommt nur den Prüfweg | Variante B: Feld `ownerSevenTvUserId` in `GET …/wishes/bot` (Backend, bricht „kein Backend außer K4“) |
| B2 | Darf der Dialog `activate` ohne Mutation senden, wenn ein Vorab-Read den Bot schon als Editor oder eingeladen zeigt (AK99 wörtlich gelesen: nein)? | Ja, als Anwendung des Rückfallwegs der Spec; die Zustimmung (Haken) bleibt davor | Nein: kein Vorab-Read; „schon eingetragen“ läuft über den Fehlzustand und den Knopf „nur prüfen“. Erneutes Aktivieren kostet dann jedes Mal einen abgelehnten Schreibversuch |
| B3 | Rückfall im Settings-Abschnitt aus einer Näherung ableiten? | Ja (2.6) | Feld `mode` in `WishBotChannelDto` (Backend, eine Zeile über die vorhandene reine Funktion) |
| B4 | Falls L4 zeigt, dass 7TV `manageProfile` verlangt: mitsenden? | Nicht vorentschieden; der Durchgang hält an | Mitsenden (weicht vom Minimalprinzip der Spec ab, neuer DECISIONS-Eintrag) oder bei der Anleitung bleiben |

---

## 10. Selbstprüfung

- Kein fertiger Code im Plan; Signaturen, Zustände und Tabellen nur als Vertrag.
- Jede AK97 bis AK108 hat eine Task (Abschnitt 4); AK97 und AK108 sind durch die Probe erledigt, ihre Reste liegen in T9.
- Jede Task nennt Dateien, Abhängigkeiten und was ihre Tests prüfen.
- Jede Abweichung von der Spec ist in 0.2 benannt und in Abschnitt 7 oder 9 aufgelöst oder als offen markiert.
- Nichts außerhalb von `web/` und `docs/` wird in der Voreinstellung angefasst.
