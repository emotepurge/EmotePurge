# Live-Probe T0b (#487 PR 3, Tor G0b) – Erneuerung, 2026-11-28

Grundlage: Plan-487 „Tor G0b“ und T0b (R0 bis R7), Spec 18.1, 18.2, 18.4, 18.6. Werkzeug: Wegwerf-Skripte `probe.cjs` und
`sandbox-check.cjs` im Scratchpad (`…/scratchpad/g0b/`), NAS-Kit unter `…/scratchpad/g0b/nas-kit/`; nichts davon im Repo.
Alle Zeiten UTC. Gelaufen auf der Devbox am 2026-11-28 zwischen 12:19 und 12:34. Ausgaben ohne Cookie-Werte, JWTs,
OAuth-`code` und ohne Adressen mit Query; JWTs nur über `users.me` geprüft (gültig/ungültig, ID-Abgleich, `exp`).

## Rahmen

| Feld | Wert |
|---|---|
| Bot-Konto | Twitch `emotepurgebot`, 7TV `01M7XAHYKT63HSZMS71AW0C5TG` |
| Sitzungsdatei | `~/.config/ep-probe/twitch-session.json`, nur gelesen (Kopie im Probe-Verzeichnis, 700/600), Prüfsumme vorher = nachher; 15 Cookies, alle `.twitch.tv`; Cookies gesetzt 2026-11-24 gegen 15:48, Datei 15:49 |
| Abstand zum interaktiven Login | Lauf 1 am 2026-11-28 12:21:55, also **rund 92,5 h (≥ 24 h) nach dem Login** — die Wiederholung „nach ≥ 24 h“ aus R1 ist damit gegeben |
| Browser | Playwright 1.63.0 aus `web/node_modules`, Chromium-Headless-Shell 153.0.8010.12 (Revision 1243), User-Agent = echte Hauptversion ohne „Headless“, `de-DE` (Läufe) bzw. `en-US` (Merkmale) |
| Login-Ablauf | `7tv.app/` → `api.7tv.app/v4/auth/login` (303) → `id.twitch.tv/oauth2/authorize` (302) → `7tv.app/login/callback` → `api.7tv.app/v4/auth/login/finish` (200) → `localStorage["7tv-token"]` |
| Logins | **7 von 14** (L1 bis L7), Abstand je ≥ 30 s; L3 ohne Token (keine 7TV-Sitzung), also **6 neue 7TV-Sitzungen** |

| # | Zeit | Cookies | Zusatz | Ergebnis |
|---|---|---|---|---|
| L1 | 12:21:55 | alle 15 aus der Kopie (`sudo` war abgelaufen und wurde vom Browser verworfen, effektiv 14) | Hosts aufgezeichnet, Rückschreiben → Datei W1 | Token, gültig |
| L2 | 12:22:27 | W1 (14) | Rückschreiben → W2 | Token, gültig |
| L3 | 12:23:02 | nur `auth-token` | – | **kein Token**, Twitch-Anmeldeseite |
| L4 | 12:23:34 | `auth-token` + `persistent` | – | Token, gültig |
| L5 | 12:24:06 | nur `persistent` | – | Token, gültig |
| L6 | 12:24:38 | nur `persistent` (aus W2) | Hosts aufgezeichnet, Rückschreiben → M1 | Token, gültig (Bestätigung 1) |
| L7 | 12:25:11 | M1 (nur `persistent`, zurückgeschrieben) | Host-Liste + Abbruch, Sandbox an, leere Browser-Umgebung, Rückschreiben → M2 | Token, gültig (Bestätigung 2) |

---

## R1 – Rückschreiben und Wiederholung

- **Erwartung:** Lauf 1 liefert ein gültiges JWT; die danach zurückgeschriebenen Cookies tragen Lauf 2. Offen, ob Twitch die
  Cookies dabei verlängert (Gleiten), verkürzt, löscht oder rotiert.
- **Befund:** L1 und L2 je Token (225 Zeichen), `users.me` HTTP 200, ID = Bot, `sub` = Bot, Laufzeit 30,00 d
  (`exp` 2026-12-28T12:21:55Z bzw. 12:22:27Z). Ablauf je Cookie (O = Original, W1 nach L1, W2 nach L2; Wert geändert nur als
  ja/nein):

  | Cookie | O | W1 | W2 | Wert geändert O→W1, W1→W2 | Attribute geändert |
  |---|---|---|---|---|---|
  | `persistent` | 2027-05-23T15:48:01 | gleich | gleich | nein, nein | nein |
  | `auth-token` | 2027-05-23T15:48:03 | gleich | gleich | nein, nein | nein |
  | `unique_id`, `unique_id_durable` | 2027-05-23T15:48:02 | gleich | gleich | nein, nein | nein |
  | `spare_key`, `name`, `last_login`, `api_token` | 2027-05-23T15:48:01 | gleich | gleich | nein, nein | nein |
  | `login`, `twilight-user`, `twitch.lohp.countryCode` | 2027-05-23T15:48:03 | gleich | gleich | nein, nein | nein |
  | `experiment_overrides` | 2027-05-23T15:47:15 | gleich | gleich | nein, nein | nein |
  | `bits_sudo` | 2026-12-01T15:48:01 | gleich | gleich | nein, nein | nein |
  | `server_session_id` | Sitzungs-Cookie | gleich | gleich | nein, nein | nein |
  | `sudo` | 2026-11-24T16:48:01 (vor L1 abgelaufen) | fehlt | fehlt | – | – |

  Ursache sichtbar im Ablauf: Twitch wird im Lauf **genau einmal** berührt, ein Dokument-Request an
  `id.twitch.tv/oauth2/authorize`, der mit 302 direkt zu `7tv.app/login/callback` weiterleitet. Keine Twitch-Seite wird
  gerendert, kein Cookie gesetzt; auch mit nur `persistent` (L6) kam kein weiteres Cookie hinzu.
- **Folge für G0b/T17:** **Gleiten: nein** — weder verlängert noch rotiert ein Lauf die Pflicht-Cookies, auch nicht 92 h nach
  dem Login. Es gilt der schlechteste Fall aus 18.1: fester Ablauf rund 180 Tage nach dem interaktiven Login (hier
  2027-05-23T15:48), also etwa alle 150 Tage ein Login über den Helfer; das Runbook „Wiederanmeldung nur bei Alarm“ entfällt.
  Ob Twitch die Sitzung serverseitig schon vor dem Cookie-Ablauf beendet, ist damit nicht gemessen. Das Rückschreiben nach
  18.4 bleibt korrekt, ändert nach heutigem Befund aber nichts (Verkürzung/Löschung wären weiter zu übernehmen). Abgelaufene
  Nicht-Pflicht-Cookies (`sudo`) verwirft der Browser beim Laden still.

## Kleinste Cookie-Menge

- **Erwartung:** `auth-token` allein oder mit wenigen Begleitern genügt.
- **Befund:** `auth-token` allein (L3) → Twitch-Anmeldeseite (`www.twitch.tv/login`), kein Token. `auth-token` + `persistent`
  (L4) → Token. **`persistent` allein (L5) → Token.** Bestätigt zweimal: L6 (nur `persistent`) und L7 mit der von L6
  **zurückgeschriebenen** Ein-Cookie-Datei, dazu mit Host-Liste, Abbruch und Sandbox. L7 zählt damit zugleich als zweiter
  R1-Lauf mit der zurückgeschriebenen Datei in Minimalform. Attribute von `persistent` unverändert übernommen: Domain
  `.twitch.tv`, Pfad `/`, `httpOnly`, `secure`, `SameSite=Lax`, Ablauf 2027-05-23T15:48:01Z.
- **Beleg je gestrichenem Namen:** L5, L6, L7 liefen ohne jeden der übrigen 13 Namen (`auth-token`, `unique_id`,
  `unique_id_durable`, `twitch.lohp.countryCode`, `experiment_overrides`, `spare_key`, `sudo`, `bits_sudo`, `login`, `name`,
  `last_login`, `api_token`, `twilight-user`, `server_session_id`) erfolgreich; keiner davon ist nötig. `auth-token` ist allein
  nicht hinreichend (L3).
- **Folge für G0b/T17:** **Pflichtname: `persistent`** (genau einer). Formprüfung und konservativer Ablauf (18.2) rechnen nur
  mit diesem Cookie. Abwägung für den Betreiber siehe „Offen“.

## R3 – Merkmale, Hosts, Dauer, Speicher, Sandbox (Devbox-Teil)

### Seitenmerkmale (positiv)

| Seite | Adresse (ohne Query) | Positives Merkmal | Beobachtet |
|---|---|---|---|
| Einstieg 7TV | `api.7tv.app/v4/auth/login` | HTTP 303 nach `id.twitch.tv/oauth2/authorize` | jeder Lauf |
| Twitch, Freigabe vorhanden | `id.twitch.tv/oauth2/authorize` | HTTP 302 direkt nach `7tv.app/login/callback`, keine gerenderte Twitch-Seite | L1, L2, L4–L7 |
| 7TV-Callback | `7tv.app/login/callback` | Titel „Logged in“; `localStorage["7tv-token"]` dort oft schon gesetzt | L2, L4, L6 |
| Erfolg (Helfer und Erneuerer) | Host `7tv.app` | `localStorage["7tv-token"]` vorhanden, Länge 225 (Wert nie gelesen außer zur Prüfung per `users.me`); `/v4/auth/login/finish` HTTP 200 | alle Erfolgsläufe |
| Twitch-Anmeldeseite (`twitch_login_required`) | `www.twitch.tv/login` | `input#login-username` und `[data-a-target="passport-login-button"]` (`type=submit`); Titel „Log In - Twitch“ (`en-US`) / „Anmelden - Twitch“ (`de-DE`); Überschrift „Log in to Twitch“; zweistufig: das Passwortfeld erscheint erst nach „Continue“ | ohne Cookies (sicher), L3 (nur `auth-token`), auch unter Host-Liste |
| Zustimmungsseite (`consent_required`) | `auth.twitch.tv/authorize` | Titel „Twitch Auth“, Knöpfe „Authorize“ und „Cancel“ (`en-US`; ohne `data-a-target`, nur Text) | beobachtet mit `force_verify=true` an der Authorize-Adresse von 7TV, Sitzung nur mit `persistent`, **nichts geklickt**, Callback zusätzlich per Route gesperrt; auch unter Host-Liste |
| Captcha / Gerätebestätigung | – | nicht beobachtet | offen |

Hinweis: Der echte Fall „Freigabe widerrufen“ (R6) kann von `force_verify` abweichen; das Merkmal ist bis R6 vorläufig. Die
Merkmale von Anmelde- und Zustimmungsseite hängen am Text, deshalb fest `locale: en-US` im Erneuerer.

### Hosts aller Anfragen

Normaler Erfolgslauf ohne Sperren (L1, L6): `7tv.app` (document, script 238, stylesheet 61, fetch, font, image), `api.7tv.app`
(document, fetch), `cdn.7tv.app` (image), `id.twitch.tv` (document, 1×), `region1.google-analytics.com` (fetch),
`www.googletagmanager.com` (script). Nur auf Fehlerseiten zusätzlich: `www.twitch.tv`, `auth.twitch.tv`, `assets.twitch.tv`,
`gql.twitch.tv`, `static-cdn.jtvnw.net`, `k.twitchcdn.net` (Fingerprint-Skript und `/fp`-Dokument), `cloudflare.com`,
`reporting.cdndex.io`.

Test mit Host-Liste **nur `7tv.app` (inkl. Subdomains) und `id.twitch.tv`** plus Abbruch von Bildern, Schriften, Medien
(L7): Token, gültig. Abgebrochen: `7tv.app` font/image, `cdn.7tv.app`, `static-cdn.jtvnw.net`, `www.googletagmanager.com`
(dadurch fällt auch `google-analytics` weg). Anmelde- und Zustimmungsseite erscheinen mit ihren Merkmalen auch unter der
Liste `7tv.app, id.twitch.tv, www.twitch.tv, auth.twitch.tv, assets.twitch.tv` (abgebrochen dort `gql.twitch.tv`,
`k.twitchcdn.net`, `static-cdn.jtvnw.net`, Schriften).

### Dauer

Start bis Token 2,0 bis 2,7 s (Browserstart 55–80 ms); Login-Navigation bis Callback 0,43 bis 0,57 s, bis Token 1,2 bis 1,9 s
(L7 mit Sperren und Sandbox 1,85 s). Anmeldeseite erkannt (L3) in rund 0,4 s nach Login-Navigation plus 3 s Wartezeit des
Skripts; Erkennungszeit misst R4.

### Speicher und Platte

| Messung | Wert |
|---|---|
| Browser-Prozessbaum, Spitze Summe RSS (Devbox, ohne Container, 150-ms-Takt) | 642 bis 748 MiB (zählt geteilte Seiten mehrfach) |
| dasselbe als Summe PSS | 369 bis 438 MiB (L7 mit Sperren: 392 MiB) |
| Node-Prozess (Treiber) | 149 bis 177 MiB RSS |
| Container-cgroup, anonymer Anteil `memory.stat anon`, Trockenlauf des Kits (Anmeldeseite, ohne Cookie) | Spitze 215–219 MiB inkl. Node, davon vor Browserstart 81–82 MiB, also **+134 bis 137 MiB Browser**; `memory.peak` zum Vergleich 302–304 MiB; kein OOM |
| Erfolgslauf im Container (anon) | **offen** (nur mit Cookie, also am NAS) |
| Headless-Shell auf Platte | 261 MiB (`chromium_headless_shell-1243`, Devbox und Image gleich); Playwright-Image gesamt rund 3,5 GB |

### Sandbox

- **Devbox nativ:** `chromiumSandbox: true` startet; Renderer in eigenem User- und PID-Namensraum, `Seccomp: 2` (BPF-Filter),
  kein `--no-sandbox` im Prozessbaum. Ohne die Option tragen alle Prozesse `--no-sandbox`. L7 lief mit Sandbox und leerer
  Browser-Umgebung (`HOME`, `TMPDIR`) erfolgreich.
- **Container (Devbox, Image `mcr.microsoft.com/playwright:v1.63.0-noble`, `--user 99:100`, `--cap-drop ALL`,
  `no-new-privileges`, `--read-only`):**

  | seccomp | Capabilities | Sandbox-Start |
  |---|---|---|
  | Docker-Standard | keine | scheitert |
  | Playwrights `seccomp_profile.json` (v1.63.0) | keine | scheitert: `Check failed: sys_chroot("/proc/self/fdinfo/") == 0`, Zygote stirbt |
  | Playwrights Profil | `--cap-add SYS_CHROOT` | läuft |
  | Playwrights Profil **+ `chroot` im Namensraum-Block** | keine | **läuft**, Renderer eigener User-Namensraum, Seccomp 2 |

  Grund: Docker gibt `chroot` nur bei `CAP_SYS_CHROOT` frei; die Sandbox braucht es in ihrem eigenen User-Namensraum.
- **Folge für G0b/T17:** Sandbox läuft im Container **ohne** `--no-sandbox`. Eines von zwei Mitteln ist nötig: abgeleitetes
  seccomp-Profil (Playwright + `chroot`, keine Capability; im Kit gewählt) oder Playwrights Profil mit `--cap-add SYS_CHROOT`
  (für einen Nicht-Root-Nutzer mit `no-new-privileges` ohne wirksames Recht, aber eine Capability im Satz). Beides weicht von
  „Playwrights Profil unverändert“ ab und gehört als benannte Entscheidung nach DECISIONS. Voraussetzung am Host: unprivilegierte
  User-Namensräume erlaubt (Devbox: `max_user_namespaces` 113946); am NAS zeigt das der Trockenlauf.

## R3 – NAS-Kit (vorbereitet, nicht am NAS gelaufen)

Kit: `…/scratchpad/g0b/nas-kit/` (`Dockerfile`, `renew-probe.cjs`, `run.sh`, beide seccomp-Profile, `node_modules` mit
`playwright` 1.63.0, `README.de.md`). Version: Image `v1.63.0-noble` = `web/node_modules/playwright` 1.63.0, Chromium
153.0.8010.12, Headless-Shell 1243 im Image vorhanden — **kein Versionsunterschied**. Der Browser kommt aus dem Image, das Kit wird
per `docker build` eingebacken (keine Installation ins `tmpfs`, anders als Probe 3). Speicher wird als `anon` aus `memory.stat` der
Container-cgroup im 100-ms-Takt gemessen, `memory.peak` nur zum Vergleich.

Lokale Prüfung ohne Cookies (Devbox, dieselben Flags wie am NAS, eigenes Bridge-Netz):

- `dry`: `code=twitch_login_required`, `sandbox ok=true`, `pass=true`, 2,9 s gesamt, Speicher wie oben.
- `run` mit einer **Attrappe** (`persistent` mit Fantasiewert): Formprüfung bestanden, `code=twitch_login_required` — der
  Fehlerpfad mit Cookie-Datei funktioniert. Der Erfolgspfad im Container ist nur am NAS mit echter Datei prüfbar.
- LAN-Sperre: auf der Devbox gibt es keine Regeln, die Prüfung meldete erwartungsgemäß `lan_check_FAILED_reachable`; am NAS
  muss `lan_check_ok_…` kommen (README Schritt 3/4).

## Überlappung (Nebenbefund zu R2)

Schlussprüfung 12:33: alle sieben Bot-JWTs gültig (`users.me` 200, ID = Bot) — das gespeicherte vom 2026-11-24 17:38 (T0/T14)
und die sechs von heute. Damit bestehen mindestens sieben parallele 7TV-Sitzungen ohne Entwertung (dazu die älteren vom
2026-11-20 und 2026-11-24, hier nicht geprüft).

## Ergebnis für Tor G0b

| Frage | Ergebnis | Folge für T17 |
|---|---|---|
| Kleinste Cookie-Menge | **`persistent`** allein, zweimal bestätigt, einmal aus zurückgeschriebener Datei | Pflichtnamen = `persistent`; Formprüfung „genau einmal, nicht leer, Ablauf in der Zukunft“ nur dafür |
| R1 zwei Läufe mit zurückgeschriebener Datei | bestanden (L1→L2 volle Menge, L6→L7 Minimalmenge) | wie geplant |
| Gleiten | **nein**: kein Lauf setzt oder verlängert ein Cookie (Twitch nur ein 302 an `id.twitch.tv`), 92 h nach dem Login gemessen | schlechtester Fall 180 Tage gilt; Login über den Helfer etwa alle 150 Tage, 30 Tage Vorwarnung |
| Token-Ort | `localStorage["7tv-token"]` auf `7tv.app` | Erfolgsmerkmal wie geplant; `finish`-Antwort (200) nur als Zusatz |
| Seitenmerkmale | Tabelle oben; Anmelde- und Zustimmungsseite positiv belegt, Captcha offen | Fehlerklassen nach der Tabelle, `locale: en-US` |
| Host-Liste Erfolgspfad | `7tv.app` (inkl. `api.7tv.app`), `id.twitch.tv` | dazu für die Fehlermerkmale `www.twitch.tv`, `auth.twitch.tv`, `assets.twitch.tv` |
| Abbrechbar | Bilder, Schriften, Medien; `cdn.7tv.app`, `static-cdn.jtvnw.net`, `www.googletagmanager.com`, `region1.google-analytics.com`, `gql.twitch.tv`, `k.twitchcdn.net`, `cloudflare.com`, `reporting.cdndex.io` | alles außerhalb der Liste abbrechen |
| Sandbox | Devbox nativ ja; Container ja mit seccomp + `chroot` (oder `SYS_CHROOT`), nicht mit Playwrights Profil allein | DECISIONS-Eintrag zur Profilwahl; kein `--no-sandbox` |
| Speicher | Devbox PSS bis 438 MiB; Container `anon` Trockenlauf bis 219 MiB inkl. Node | Erfolgslauf am NAS messen; Planwert 500–700 MB bleibt bis dahin |
| Dauer | 2,0–2,7 s Start bis Token | Budget 90 s reichlich |
| Überlappung | 7 parallele Sitzungen gültig | `LeadDays` 21 unkritisch |

## Offen

- **R3 am NAS:** Erfolgslauf im Container mit Sandbox, `anon`-Speicher des Erfolgslaufs, LAN-Sperre — Kit liegt bereit, der
  Betreiber startet es (`README.de.md`). Ein Lauf genügt.
- **R4 bis R7** (zerstörend) nicht gelaufen: verfälschte Sitzung, „Sign Out Everywhere“, Widerruf der 7TV-Freigabe, Abmelden
  auf allen Geräten; damit auch das echte Merkmal der Zustimmungsseite (R6) und die Erkennungszeiten.
- Captcha- oder Gerätebestätigungsseite: kein Merkmal beobachtet.
- Serverseitiges Ende der Twitch-Sitzung vor dem Cookie-Ablauf: nicht messbar ohne Warten.

## Aufräumen

Cookie-Kopien und die JWT-Ablage im Probe-Verzeichnis nach dem Protokoll mit `shred -u` gelöscht; die Originaldatei blieb
unverändert (Prüfsumme). Lokales Image `ep-g0b-probe:1.63.0`, das Basis-Image und das Docker-Netz `ep-probe-net` auf der
Devbox bleiben bis zur Auswertung des NAS-Laufs.
