# Operations

The parts of running this project that live as code in this repository: what the API expects
from whatever reverse proxy sits in front of it, the backup script and how to restore from what
it produces, and how to reach a local development build from a phone. No particular hosting
setup is assumed.

## Running behind a reverse proxy

The API process serves both the JSON API and the Angular SPA from `wwwroot/`; there is no
separate frontend process to proxy. It listens on `:8080` inside the container and on `:5151`
locally. TLS is terminated by the proxy — the app calls no `UseHttpsRedirection()`, because
Kestrel only ever listens on plain HTTP. Five contracts matter, each enforced or relied on by
code in `src/EmotePurge.Api/`:

- **The application sets its own security headers.** `Program.cs` writes
  `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, `Strict-Transport-Security`
  and `Content-Security-Policy` on every response. Setting them again in the proxy produces
  duplicates; a site-wide header block applied to all virtual hosts must exclude this one.
- **Buffering must be off for the Server-Sent-Events streams.** The API sets
  `X-Accel-Buffering: no` on SSE responses (`Endpoints/LiveEndpoints.cs`), which nginx and
  compatible proxies honour, but set the equivalent explicitly too (`proxy_buffering off` for
  `/api/`). Without it the live stream stays invisible until a buffer fills — which looks like
  a broken feature, not a proxy setting.
- **The read timeout has to outlast an idle stream.** The API itself writes at least every 5
  seconds (`LiveStreamKeepaliveOptions.KeepaliveInterval` in `Endpoints/LiveEndpoints.cs`) —
  immediately on open, then whenever the subscription has been idle that long; the broker's own
  15-second heartbeat (`HeartbeatInterval` in `Infrastructure/Redis/RedisLiveEventStream.cs`)
  still exists underneath but rarely fires first. nginx defaults to 60. Raise it generously for
  the SSE paths rather than relying on either heartbeat staying under a default somebody may
  lower. Behind a proxy like Cloudflare, an abandoned stream keeps its per-login slot for roughly
  15–25 s regardless of how often the origin writes — the keepalive alone does not make the proxy
  chain notice a cancelled browser tab promptly (measured 2026-09-11, see the DECISIONS entry of
  that date correcting the diagnosis, #128). That is why the SPA releases a stream explicitly, via
  `DELETE /api/live/connections/{id}`, the moment it closes an `EventSource` on purpose, instead of
  waiting on the proxy. A reverse proxy in front of `/api/` must pass the `DELETE` method through
  like any other verb — ordinary configurations already do this without extra setup.
- **`X-Forwarded-Proto` and `X-Forwarded-For` must be set.** Both cookies are `Secure`
  unconditionally — the auth cookie through `CookieSecurePolicy.Always`, the OAuth state cookie in
  `Endpoints/AuthEndpoints.cs` through a hard `Secure = true` since 2026-09-16 — so neither depends
  on the proxy any more. `X-Forwarded-For` still matters on its own: the rate limiter partitions
  anonymous requests by remote address, and without the header every anonymous caller shares one
  bucket, which is enough to push a monitoring probe into `429`.
- **The proxy must reach the container from `127.0.0.0/8`, `[::1]` or `172.16.0.0/12`.**
  `app.UseForwardedHeaders` trusts those two and nothing else: the loopback defaults plus Docker's
  default address pool, which covers the bridge gateway a host-native proxy arrives from. A proxy
  placed outside both ranges has its forwarded headers dropped without a log line. The trust list is
  deliberately not empty — an empty one trusts any sender, see the DECISIONS entry of 2026-09-16.
- **Do not expose the container port beyond loopback.** In `docker-compose.prod.yml` it is published
  as `127.0.0.1:<port>:8080`. Binding it to `0.0.0.0` would put a spoofable path in front of the
  trusted-network check rather than behind it.

Three smaller points. Responses under `/api` carry `Cache-Control: no-store` (`Program.cs`) as
per-user, cookie-authenticated data — do not cache those paths at the proxy. Enable HTTP/2
explicitly if the proxy does not: under HTTP/1.1 the six-connections-per-origin limit applies,
and several tabs holding open SSE streams can starve each other. And the API rate-limits per
user, answering `429` (`RejectionStatusCode` in `Program.cs`), while a limit added at the proxy
usually answers differently — nginx `limit_req` returns `503` — so the status code tells you
which layer rejected a throttled client. No raw WebSocket endpoint exists; SSE needs no
`Upgrade` handling.

## Legal pages (imprint, privacy policy)

The repository is public and self-hostable, so it ships no imprint or privacy policy text of its
own (issue #247) — a fork must not carry the original operator's legal identity. Content comes
from Markdown files the operator supplies on the host, mounted read-only into the container and
never baked into an image.

1. Create a directory on the host, e.g. `/opt/emotepurge/legal`, and put up to four files in it:

   | File | Required | Content |
   |---|---|---|
   | `imprint.de.md` | for the imprint to appear at all | German imprint |
   | `imprint.en.md` | optional | English imprint |
   | `privacy.de.md` | for the privacy policy to appear at all | German privacy policy |
   | `privacy.en.md` | optional | English privacy policy |

   **German is authoritative.** A document is considered configured only once its German file
   exists — an English file with no German counterpart next to it is treated the same as no file
   at all (`ILegalContentService`/`LegalContentService` in `EmotePurge.Infrastructure/Services/`).
   If the English file is missing, an English request answers with the German text plus a flag
   the frontend reads to show "only available in German" instead of silently mixing languages.
   The frontend pages live at `/imprint` and `/privacy`; they read from the API's
   `GET /api/legal/availability` and `GET /api/legal/{imprint,privacy}/{de,en}`.
2. `docker-compose.prod.yml`'s `api` service already carries the mount and the variable, pointed
   at `/opt/emotepurge/legal:/legal:ro` — create that directory on the VPS and put the files from
   step 1 there. `docker-compose.yml` (local dev) mounts `./legal-content` the same way, so the
   feature is testable locally by creating that (gitignored, empty-by-default) directory next to
   the repo — neither line needs editing, only the host directory needs to exist and be filled.
3. Redeploy (`docker compose up -d --build` locally, or pull + recreate in Portainer for prod —
   this needs no database migration and no code change, only the mount and the environment
   variable). The two endpoints and the footer links appear as soon as the container restarts
   with the new configuration; nothing needs to be rebuilt.

An edit to an existing file is picked up on the **next request**, not only on a restart —
`LegalContentService` caches each file's rendered HTML keyed by its own last-write time and
re-renders only when that changes, so there is no cache to flush by hand. Markdown is rendered
to HTML **server-side** with raw HTML disabled (Markdig `DisableHtml()`), so a literal
`<script>` typed into the source file cannot execute — it is escaped like any other text. The same
pipeline does **not** enable the pipe-table extension, so a Markdown table renders as plain text
with literal `|` characters instead of an HTML table — write lists instead of tables in these
files. Both
`/api/legal/availability` (tells the frontend which links to show) and the document endpoints are
anonymous and IP-partitioned like `GET /api/health`, but behind their own `PublicLegal` policy
(`RateLimiting:PublicLegal`, 60/min by default) rather than a share of `PublicHealth`'s — the two
have unrelated legitimate callers (browser visitors vs. two machines on fixed cadences) and must
not be able to exhaust each other's budget.

**The privacy policy must name the log capture** before `LOG_CAPTURE_ENABLED=true` is set in
production (see "Log viewer"). The operator's text is not in this repository, so this is guidance
only: state what is stored (technical log entries of the Api and the Worker, which may contain
Twitch channel and login names, numeric Twitch user IDs and requested application paths, but no chat
messages), that only the operators can read them, the retention of seven days (deletion runs hourly,
so an entry can exist about one hour longer), that they are not part of the backups, the purpose
(detecting and fixing faults) and the legal basis (legitimate interest). If the deletion pass is
ever changed back to daily, the "about one hour longer" has to say "about one day longer".

`.env.example`-style template: none is checked in, because every line would either be empty or a
placeholder path with nothing to demonstrate — `Legal:ContentPath` is documented here instead,
the way `BACKUP_DIR`/`RETENTION_DAYS` above are.

## Contact form

The imprint § 5 DDG requires a second, rapid contact route besides the listed e-mail address —
`/contact` (docs/DECISIONS.md 2026-09-24, "contact form") is that route: a small form, protected
by a Cloudflare Turnstile challenge, that e-mails whatever a visitor submits to the operator over
plain SMTP. Like the legal pages above, the repository is public and self-hostable and ships no
mailbox or Turnstile credentials of its own — an unconfigured instance shows a notice pointing at
the imprint's e-mail address instead of a broken form, not an error.

**You are responsible for linking `/contact` from your own imprint text** (`imprint.de.md`/
`imprint.en.md`, see "Legal pages" above) — the form exists independently of the imprint, but § 5
DDG's second-route requirement is about the imprint pointing somewhere fast, so add a line such as
"You can also reach us via our [contact form](https://your-domain/contact)." once you have set the
form up.

### 1. Create a Turnstile widget

1. In the [Cloudflare dashboard](https://dash.cloudflare.com/), go to **Turnstile** (left sidebar)
   and **Add widget**.
2. **Domain:** your instance's public hostname (e.g. `emotepurge.app`) — Turnstile validates the
   token's origin against this, so a mismatch fails every real submission.
3. **Widget mode:** Managed is the sensible default; any mode works, `ContactPage` always renders
   it explicitly (`turnstile.render()`, not the auto-render `data-sitekey` attribute).
4. Copy the **Site Key** and **Secret Key** it generates — the site key is public by design (it
   ships to the browser via `GET /api/contact/config`), the secret key never leaves the API and
   goes only into `TURNSTILE_SECRET_KEY` below.

### 2. Pick an SMTP account

Any account that speaks SMTP works — a dedicated mailbox is recommended so the credentials in
`.env` are scoped to exactly this one purpose, not a personal inbox. Two examples, in general
terms (exact steps change on the provider's side over time, so check their current documentation
rather than following these as a literal walkthrough):

- **A dedicated Gmail account:** enable 2-Step Verification, then create an **App Password**
  (Google Account → Security → App passwords) — use that, not the account's login password, as
  `CONTACT_SMTP_PASSWORD`. Host `smtp.gmail.com`, port `587`, security `StartTls`.
- **A dedicated Proton Mail account (paid plan, SMTP submission requires Proton Mail Bridge or a
  paid plan's SMTP/IMAP support):** Proton's own documentation covers the current setup; the
  resulting host/port/security values go into the same three variables below.

Either way, `CONTACT_FROM_ADDRESS` is that mailbox's own address (what recipients see as the
sender), and `CONTACT_TO_ADDRESS` is wherever submissions should actually land — the same address,
or a different inbox the account forwards to.

### 3. Fill in `.env`

```
CONTACT_SMTP_HOST=smtp.example.com
CONTACT_SMTP_PORT=587
CONTACT_SMTP_USERNAME=contact@example.com
CONTACT_SMTP_PASSWORD=<app password, not the account login password>
CONTACT_SMTP_SECURITY=StartTls
CONTACT_FROM_ADDRESS=contact@example.com
CONTACT_TO_ADDRESS=contact@example.com
TURNSTILE_SITE_KEY=<from step 1>
TURNSTILE_SECRET_KEY=<from step 1>
```

`CONTACT_SMTP_SECURITY` is one of `StartTls` (the common case on port 587), `SslOnConnect`
(implicit TLS, typically port 465), or `Auto` (let MailKit negotiate) — case-insensitive.
`CONTACT_SMTP_USERNAME`/`_PASSWORD` may stay empty for an SMTP relay that does not require
authentication (e.g. a local network relay); every other variable is required for the feature to
report itself available at all (`GET /api/contact/config`, `ContactOptions.IsAvailable`) — a
partially filled-in set behaves exactly like an empty one, not a startup error. **Since the
2026-09-24 revision, `CONTACT_FROM_ADDRESS`/`CONTACT_TO_ADDRESS` are also checked for shape**: a
typo that leaves either one non-blank but unparseable as a mailbox (a stray `user@` with no domain,
a leading `@example.com` with no local part) reads as "not available" the same way an empty value
does, rather than the form accepting submissions it would then fail to send. If `/contact` shows the
"currently unavailable" notice right after filling in `.env`, double-check both addresses for a typo
before suspecting the SMTP account itself.

Redeploy (`docker compose up -d --build` locally, pull + recreate in Portainer for prod) — no
database migration, only environment variables. `/contact` and `GET /api/contact/config` pick up
the new configuration as soon as the container restarts.

### What ships in Development

`appsettings.Development.json` already points Turnstile at Cloudflare's own official,
publicly-documented always-passing test pair (site key `1x00000000000000000000AA`, secret key
`1x0000000000000000000000000000000AA` — see
[developers.cloudflare.com/turnstile/troubleshooting/testing](https://developers.cloudflare.com/turnstile/troubleshooting/testing/))
and SMTP at `localhost:1025` with no authentication, `Security: "None"`. Nothing sits there by
default — run a throwaway SMTP catcher to actually see the mail, e.g.
[Mailpit](https://github.com/axllent/mailpit):

```
docker run -d --name emotepurge-mailpit -p 127.0.0.1:1025:1025 -p 127.0.0.1:8025:8025 axllent/mailpit
```

Then open `http://localhost:8025` to watch submissions arrive while running the Api locally
(`dotnet run --project src/EmotePurge.Api`) or via `docker compose up -d --build`. Remove the
container (`docker rm -f emotepurge-mailpit`) when done — it holds no state worth keeping.

## Global admins

The admin area (`/admin/*`) and the rights that go with it (purging a channel, deleting an account,
and lifting a broadcaster's re-add lock) are reserved to an allowlist, configured by **numeric
Twitch user id**, not by login: a login can be released after a rename and registered by someone
else, an id cannot.

| Setting | Env variable | Notes |
|---|---|---|
| `Auth:AdminTwitchUserIds` | `ADMIN_TWITCH_USER_IDS` | Comma-separated ids (`1234,5678`). Compared exactly, as text. A JSON array in `appsettings.json` works too; the comma-separated env variable wins over it. |
| `Auth:AdminTwitchLogins` | `ADMIN_TWITCH_LOGINS` | Transitional fallback, case-insensitive logins. Used **only** while the id list is empty. |

**Transition.** As soon as the id list is non-empty it decides alone and the login list is ignored.
The Api logs exactly one of these warnings at startup, with counts only, never the values:

- `Auth:AdminTwitchLogins is ignored because Auth:AdminTwitchUserIds is configured (N id(s), M login(s))`
  — expected after migrating while the old login variable is still set; remove `ADMIN_TWITCH_LOGINS`
  when convenient. Until then the warning repeats on every start.
- `The global admin allowlist is login-based (M login(s)); migrate to Auth:AdminTwitchUserIds`
  — only logins are configured; set `ADMIN_TWITCH_USER_IDS`.

With neither list set nobody is an admin (the area answers a blank 403).

**Lifting a broadcaster's lock needs the id list.** An admin recognised only through the login
fallback keeps every other admin right, but a join against a locked channel is refused for them like
for a moderator (`403 channel_locked_by_broadcaster`, no confirmation dialog): overriding a streamer's
own decision must not hang on a reassignable login. Set `ADMIN_TWITCH_USER_IDS` before an admin needs
to lift a lock.

**Finding your id.** `GET https://api.twitch.tv/helix/users?login=<login>` with an App Access Token
(the same credentials the worker's Helix calls use) returns it in `data[0].id`; a third-party lookup
tool works as well.

**Local development.** `appsettings.json` ships an empty id list and the login `sensitron`, so a
plain `dotnet run` shows the login-based warning. To use an id locally, set it as a user secret in
the Api project: `dotnet user-secrets set "Auth:AdminTwitchUserIds" "<your-id>" --project
src/EmotePurge.Api`.

**Deploying.** Set `ADMIN_TWITCH_USER_IDS` in the stack's environment (Portainer) **before** updating
the stack with a build that contains the broadcaster self-purge (#245). The variable is read at
startup; recreate the `api` container after changing it.

## Admin dashboard

`/admin/monitoring` (global admins only, see below) has three sections besides the health and
capacity cards.

- **Activity:** how many channels were observed live per UTC day, for the last 30 days, 90 days or
  13 months. The running day is partial; a day without any observation is a gap, not a zero.
- **Rate-limit exceptions:** which policies rejected requests and which channels or callers caused
  it, with a 24-hour trend and a details dialog.
- **Load and work:** eleven small charts on one shared time axis for host CPU, host memory, host
  load average, process and container CPU and container memory of Api and Worker, active and live
  channels, and the Worker's chat lines and emote matches. Ranges are 1 hour, 24 hours (default),
  7 days, 30 days, 90 days and 13 months.

### Where the load ranges read from

| Range | Source | Bucket width |
|---|---|---|
| 1 hour, 24 hours | `SystemLoadSamples` (raw samples, kept 7 days) | 1 minute, 5 minutes |
| 7 days, 30 days, 90 days, 13 months | `SystemLoadHourly` (hourly rollups, kept 13 months) | 1 hour, 2 hours, 6 hours, 1 day |

The server buckets the whole range and answers with one compact response; the browser never merges
partial data. Raw ranges show the P95 and maximum of the valid observations per bucket. Rollup
ranges can only show what the hourly rows keep, so they show the highest stored hourly P95 and
maximum per bucket (the axis titles say so), the sum of the stored interval counters for chat lines
and emote matches, and no percentage against a CPU or memory limit (the rollup keeps only the last
limit of each hour). Swap is not rolled up and has no long-range chart. A bucket without data is
drawn as a gap, never as zero. The counting start on production is 2026-10-11 18:47 CEST; earlier
time is empty by construction.

### Caching, polling and the busy answer

- Each Api instance caches the load response per range: 30 seconds for 1 hour and 24 hours, 60
  seconds for the longer ranges. The activity series is cached for 60 seconds, the rate-limit
  snapshot and its trend for 30 seconds.
- Concurrent requests for the same range share one rebuild. Across all ranges at most one load
  rebuild runs per Api instance at a time; a request that has waited 5 seconds for its turn gets
  `503` with `Retry-After: 5` and no body. That is expected under bursts, not a fault, and the page
  keeps the last complete chart and marks it stale.
- An open page re-reads every 60 seconds for the 1-hour and 24-hour ranges and every 5 minutes for
  the longer ones, and pauses while the tab is in the background (it reloads when the tab returns).
- There is no new migration and no new setting for the dashboard.

### What `SystemLoad:IntervalSeconds` does to the charts

Rates are derived from pairs of consecutive samples of the same source and process instance. A pair
further apart than 2.5 times the **currently configured** `SystemLoad:IntervalSeconds` is dropped
(a restart or an outage leaves a gap instead of a bogus rate), exactly as in the rollup.

- Changing the interval therefore changes the gap rule for history too. After a change, the raw
  ranges (1 hour, 24 hours) can show fewer CPU pairs, or none, for samples taken under the old
  cadence for up to 24 hours; for example, going from 30 s to 1 s drops 30-second pairs because
  they now exceed 2.5 s. Going from 1 s to 30 s drops nothing, because 1-second pairs stay below
  75 s. The Worker's rollup no longer recomputes hours that were already rolled up: it recomputes
  a recent hour only when its raw sample count differs from the stored one (and the next hour with
  samples), and it never replaces stored CPU figures with `null`. Hours already rolled up normally keep
  the values computed under the old interval, and lowering the interval no longer erases them.
  One partial-loss case remains: a late sample arriving after an interval decrease makes that hour
  dirty, so it and the next hour with samples are recomputed under the new interval. The guard keeps a
  CPU figure group only if its new result is entirely null; a group that still has some valid pairs is
  overwritten with the reduced result.
- The remaining limit: hours rolled up for the first time after a change are computed under the new
  interval. This covers hours that closed after the old Worker's last hourly run and before the
  restart, the hour that contains the restart, and hours after a long Worker outage. After a
  decrease (for example 30 s to 1 s) their 30-second pairs are dropped, so those hours show no
  process or host CPU. The interval used is not stored with the rows.
- A cadence of 1 second is a stress setting: it multiplies the raw rows read for a 24-hour chart
  (86,400 instead of 2,880 rows per source over 24 hours at the default; 172,800 instead of 5,760 across both sources), so keep it for short experiments.
- Memory, channel and workload series do not depend on pairs and are unaffected.
- The two paths read different containers' settings: the raw ranges apply the **Api's** configured
  `SystemLoad:IntervalSeconds`, the hourly rollup the **Worker's**. After changing it, recreate both
  containers; otherwise the raw and the hourly ranges apply different gap rules and diverge.

## Channel join health

`GET /api/health/channels` answers one question: does the worker hold a confirmed IRC join for every channel that is supposed to be
counted? It evaluates the worker's roster (each wished join carries a clock that only runs while the connection is up) and
cross-checks it against the channels the database lists as active but the worker holds no wish for.

- **Answer:** `200` when healthy (or while the Api process is still within its start-up window and waits for the first roster),
  `503` when at least one counted channel is overdue, or when the verdict cannot be computed (no fresh roster, a legacy roster
  without `schemaVersion`, the database query failed). The body is payload-free: no channel names, no counts. It is anonymous and
  has its own rate-limit bucket (10 per minute per IP). It is **never** a container `HEALTHCHECK`: a failing join must not restart
  anything.
- **Uptime Kuma, second monitor.** Add it next to the existing `/api/health` monitor: type HTTP(s), URL
  `https://<host>/api/health/channels`, accepted status `200-299` (a pure status check, no keyword), interval 60 s, retries 2,
  notification Telegram, and **Resend Notification if Down Every 60 Checks** (about hourly). Retries 2 add roughly two minutes before
  the first message.
- **Order matters.** Create the monitor only once **both** the Api and the Worker image with #516 run. A Worker without it publishes
  a roster without `schemaVersion`, and an Api without it has no such route (404): both turn the monitor red by design. The same
  applies to a rollback of the Worker alone.
- **A duplicate alert during a full outage is expected.** If the Api, the worker or Postgres is down, `/api/health` and this monitor
  both go red. That is intended; do not suppress either.
- **Reading the admin card.** `/admin/monitoring`, card "Roster": the status badge (`Vollständig`, `Fehlerhaft`, `Nicht verfügbar`,
  ...), the "Join status" list (each unconfirmed channel with the reason Twitch gave, the connected time accrued and whether it is
  overdue, waiting, or rejected in a way that does not count for the alarm) and "Not in the worker" (active channels without a
  wish). The capacity bar grades the active channels against our own cap (`ceilings.maxActiveChannels`): orange from 90 %, red at 100 %.
- **Grace.** `Channels:JoinHealth:GraceSeconds`, default 420 s: the connected seconds a wished join may stay unconfirmed. Measured on
  2026-11-25: 0.66 to 0.71 s per channel, a full rejoin round 84 s at 120 channels (90 s with five silent ones), 104.5 s at 150,
  132.3 s at 200, 170.4 s at 240. The worst case (a once-lost join caught by the convergence net, `P + 60 s + 0.85 s x N`) is about
  246 s at 120, 292 s at 150, 362 s at 200: 420 s covers roughly 200 channels. Rule of thumb:
  `Grace >= max(2P, P + SevenTv:ResyncIntervalSeconds + 0.85 s x N) + reserve`. **Whoever changes `SevenTv:ResyncIntervalSeconds`
  re-checks the grace.** Above about 200 channels re-derive it.
- **A dead, banned or deleted channel.** Twitch answers nothing for a channel that no longer exists, so the join stays
  unconfirmed (`noConfirmation`) and the alarm fires. Remedy: leave the channel through the audited "Verlassen" action in
  `/admin/channels`. A suspended or banned channel (`channelSuspended`, `banned`) is listed but does not count for the alarm.
- **Log events** (log viewer, `event:<name>`): `TwitchJoinRejected` (51601, Twitch refused a join with a reason),
  `TwitchJoinUnconfirmed` (51602, a join stayed unconfirmed past the grace), `ChannelCapacityReached` (51603, our own cap turned a
  non-admin activation away).

### Raising the active-channel cap

The cap is `Channels:MaxActiveChannels` (Api only), default 80, set through the stack variable `CHANNELS_MAX_ACTIVE_CHANNELS`
(mapped into the Api service of both compose files).

1. **Gate (operator decision):** part A (the detection above) has run on production for at least 7 days, including at least one
   deploy and at least one real Twitch reconnect, without a false alarm. Until then an interim cap of about 90 is allowed.
   Measured on 2026-11-25 (throwaway stack, anonymous connection): 240 channels held and rejoined without a single rejection by
   Twitch; that is a measurement of that day, not a guarantee. Also watch the 7TV EventAPI limit (500 subscriptions per connection,
   two per channel, so about 250 channels), and above about 200 channels re-check the grace.
2. Set `CHANNELS_MAX_ACTIVE_CHANNELS` in the stack and **recreate** the Api container (a restart does not apply new environment
   values).
3. Verify `ceilings.maxActiveChannels` on `/api/admin/roster` shows the new value.
4. Confirm coverage by channel name, not by count: each wished channel appears confirmed in the join status, and the monitor stays green.

**Rolling back (for example 120 to 80)** has two parts. First stop new joins: lower the variable and recreate the Api container
(channels already active stay active). Then restore capture: remove the surplus channels through the audited leaves in
`/admin/channels`, and afterwards verify desired against confirmed again, by channel name.

## Log viewer

`/admin/logs` (global admins only) reads log lines that the Api and the Worker write into Postgres
themselves. It supplements `docker logs`, it does not replace it. Capture is a logger provider
(`LogCaptureProvider`, registered by `AddLogCapture` in the Api and in the long-running Worker only)
plus a batch writer (`LogCaptureWriter`) that is the first
hosted service of its process, so it stops last and drains the buffer.

### What is captured, and what is not

- **Captured:** every `ILogger` entry of level Information and above, from every category, with
  category, event id/name, the scrubbed message, a bounded rendering of structured properties and of
  the exception, the request path and trace id from the logging scopes, and the process instance.
  The floor is fixed in code: Debug and Trace are never stored, and `Logging:LogCapture:LogLevel:*`
  can raise a category but never lower it below these rules.
- **Not captured:** `Microsoft.EntityFrameworkCore.Database.Command` and `Npgsql` / `Npgsql.*` below
  Warning; the capture's own categories (`EmotePurge.Infrastructure.Logging.*`) at any level; the
  viewer's own query path (it runs in a suppression scope, so reading the logs cannot write new
  ones); and anything that never goes through `ILogger`.
- **No `Npgsql.*` lines from the EF Core path.** `AppDbContext` is registered with
  `UseNpgsql(<connection string>)` and no logger factory is handed to Npgsql's data source, so
  Npgsql's own diagnostics for EF traffic reach neither the console nor the capture. EF Core's own
  categories (`Microsoft.EntityFrameworkCore.*`) are unaffected.
- **No chat messages by design.** The application does not log chat text, and for the TwitchLib events
  `LogParsingError`, `LogUnaccountedFor` and `LogLeavingChannel` the stored exception keeps only types and
  stack traces, not the raw message.
- Secret-looking tokens are scrubbed from messages, properties and exceptions before they are stored.

### Retention

Entries live for seven days (`RetentionPolicy.LogEntry`). The hourly `DataRetentionWorker` pass
described under "Log expiry (hourly, isolated)" in "Data retention" removes them, so an entry exists
for up to about one hour longer, and only with `RETENTION_ENFORCE=true` (the default `false` only
counts). The effective lifetime is therefore 7 days plus roughly 1 hour. If the oldest entry is older
than 7 days plus 2 hours, `GET /api/admin/logs/status` reports `retention.overdue = true`, and
`/admin/logs` and the monitoring page show a warning (failed pass, dry run, or a stopped worker).

### Configuration

| Key | Environment | Default | Meaning |
|---|---|---|---|
| `LogCapture:Enabled` | `LOG_CAPTURE_ENABLED` (compose maps it to `LogCapture__Enabled`) | `true` in code, in `docker-compose*.yml` and in `.env.example` | `false` registers only the status heartbeat: no provider, no buffer, nothing is captured |
| `LogCapture:DailyEntryBudget` | none (set `LogCapture__DailyEntryBudget` directly) | `20000` | Entries admitted per process and UTC day |

The budget is per process and starts over at UTC midnight and after a restart. Information entries are
admitted until 80 % of the budget (16,000 by default) is used; Warning and above until 100 %. Once
the day's budget is spent, further entries are dropped and counted.

The in-memory queue holds at most 5,000 entries and about 8 MiB (estimated as characters times two).
The writer sends batches of up to 500 entries or one second in a single statement over its own
connection pool (at most 2 connections, `Application Name=emotepurge-logcapture`), retries once
after 2 seconds, and backs off from 1 s up to 30 s while Postgres is unreachable. It writes a heartbeat
at least every 60 seconds and drains for at most 3 seconds on shutdown.

### Drops

Nothing blocks the application: a log call never waits for the database. What cannot be stored is
counted by reason (`queue_full`, `budget`, `capture_failed`, `reentrant`, `rejected`,
`write_unconfirmed`) and written as a synthetic drop entry at most once per 60 seconds; the viewer shows
the counts independently of the filter. A dropped entry of level Error or above also marks the last 24
hours as incomplete (`coverage24h.complete = false`), and the monitoring page then says "at least n"
instead of "none".

### Capture states

`GET /api/admin/logs/status` (cached for 30 seconds) always reports exactly the sources `api` and
`worker`, each with one of four states:

| State | Meaning |
|---|---|
| `healthy` | The newest instance of the source has `LastFlushUtc` within the last 5 minutes and capture is on |
| `stale` | The newest instance's `LastFlushUtc` is older than 5 minutes (checked first, so it wins over `disabled`): newer entries are missing from the viewer, **`docker logs` remains the source** until the writer is back |
| `disabled` | The newest instance heartbeats fresh and reports `LogCapture:Enabled=false` |
| `missing` | No status row exists for the source: cold start before the first heartbeat, a restore (status data is not backed up), or the last row expired after seven days |

Neither `stale`, `disabled` nor `missing` is ever shown as "no errors". `/admin/logs` raises a banner per
affected source and the monitoring row reports an incomplete count.

### Deploys and the clean handover

A container stop ends with the log capture writer's drain: it stores what is still buffered for at
most 3.2 seconds, then writes a last heartbeat with `CleanShutdownAtUtc`. The next instance of the
same source takes over the coverage of a clean predecessor that stopped at most 5 minutes before it
started; without that heartbeat it starts its own coverage at its process start, and the monitoring
row reads "at least n" or "incomplete" for the next 24 hours.

Two things make sure an ordinary deploy gets there:

- Open SSE streams (channel pages, the overview, the admin area) end as soon as the Api begins to stop,
  instead of holding the server until the host's 30-second shutdown budget runs out. Browsers reconnect
  as after any other close.
- `api` has `stop_grace_period: 45s` and `worker` keeps `60s` in both compose files, so Docker waits
  for the host's 30 seconds plus the writer's drain before it sends SIGKILL. **The stack definition in
  Portainer must carry this line**; with Docker's default of 10 seconds a slow request can still cost
  the clean heartbeat.

### Live updates

New entries are announced by the admin SSE stream (`GET /api/admin/live`) as `logs.appended`: a hint
without payload, at most one per 2 seconds and process. The page reconciles the loaded interval over
REST every 30 seconds (at least 5 seconds apart), so a lost hint costs latency, not correctness.

### Endpoints

All under the global-admin group (`/api/admin`), none of them rate limited:

- `GET /api/admin/logs` (filter `q`, `range` = `1h|6h|24h|7d` or `from`+`to` with a span of at most
  8 days, `before` cursor, `limit`; `keysOnly` and `ids` serve the reconcile), `GET /api/admin/logs/summary`
  (histogram, facets, drop counts, process starts), `GET /api/admin/logs/{id}` (detail with exception).
  A query is cut off after 5 seconds (`503 log_query_timeout`). The limit is `LogViewer:QueryTimeoutMilliseconds`
  (default `5000`; the only `LogViewer:*` key, deliberately not in the compose files, meant for forcing
  timeouts in a test run). These three routes (list, summary, detail) share a concurrency gate: at most 2
  run in parallel per Api instance, a third waits up to 5 seconds and then gets `503` with
  `Retry-After: 5` and no body. `logs/status` is not gated; it is cached for 30 seconds with single-flight.
- `GET /api/admin/logs/status` (above).
- `GET/POST /api/admin/log-filters`, `PUT/DELETE /api/admin/log-filters/{id}`: global saved filters
  (name up to 60 characters, filter up to 512, at most 30). Saved filters are user data and stay in
  backups.

### Rollout

Each stage is a precondition of the next:

1. Apply the migration `AddLogCapture` by hand **before** the images (see "Prod-Migration" in
   `CLAUDE.md`). It is additive; old images ignore the tables.
2. **Set `LOG_CAPTURE_ENABLED=false` in the production `.env` before the image deploy.** The compose
   default is `true`, so without this line the new images start capturing immediately. With `false`
   both processes only write a `disabled` heartbeat and capture nothing.
3. Install and verify the current `scripts/backup-postgres.sh` on the host (see "Database backup and
   restore").
4. Make the privacy policy name the log capture (see "Legal pages").
5. Only then set `LOG_CAPTURE_ENABLED=true` and recreate the `api` and `worker` containers. Update
   the stack from the current `docker-compose.prod.yml` first, so `api` carries its
   `stop_grace_period` (see "Deploys and the clean handover").

If stage 3 or 4 is missing, capture stays off.

### Rolling back

1. **Switch capture off first:** set `LOG_CAPTURE_ENABLED=false` and recreate `api` and `worker`.
   `/admin/logs` then shows the sources as `disabled` and keeps the existing entries until they expire.
   This alone is a complete rollback of the feature while the new images stay.
2. **To go back to old images, empty the tables before deploying them.** Old images have no log expiry;
   next to filled tables, personal data in log lines would stay forever. Over the SSH tunnel from
   "Prod-Migration" in `CLAUDE.md` (the session prepares the command, the operator runs it), connect
   with the production database user and password `<PROD-PW>` and run:

   ```sql
   TRUNCATE "LogEntries", "LogCaptureStatus";
   ```

   `LogFilters` may stay. If the tables should disappear entirely, run `dotnet ef database update
   <migration before AddLogCapture>` instead.
3. Only then deploy the old images. A rollback without step 2 is not permitted.

## Excluding a chatter (GDPR objection)

The worker processes public chat on a legitimate-interest basis (GDPR Art. 6(1)(f)) to count emote
usage; it stores no message text and no chatter identity, but every message is briefly held in
memory with the sender's Twitch user ID for bot detection. Anyone relying on that basis must honour
an objection under Art. 21. Objections are expected to arrive by e-mail and to be rare — there is no
self-service opt-out (chat command or web form) and none is planned.

1. From the objection, find the chatter's **numeric Twitch user ID** — never the login, which can
   change. The Twitch API (`GET https://api.twitch.tv/helix/users?login=<login>`, an App Access
   Token, the same credentials the worker's own Helix calls already use) or a third-party lookup
   tool both return it.
2. Add the ID to `TWITCH_EXCLUDED_CHATTER_IDS` in the `.env` next to `docker-compose.prod.yml` on
   the VPS — comma-separated if the variable already holds other IDs, same shape as
   `TWITCH_ADDITIONAL_BOT_ACCOUNT_IDS` above it.
3. Recreate the worker so it picks up the new environment (`docker compose -f
   docker-compose.prod.yml up -d --no-deps worker` in Portainer's stack directory, or the
   equivalent redeploy through Portainer's UI). The change takes effect only after this restart —
   `Twitch:ExcludedChatterIds` is read once, at startup, not polled.
4. The worker logs how many IDs are configured (`Configured N excluded chatter id(s).`) on the next
   start — never the IDs themselves, and never a login — so the restart can be confirmed from the
   container logs without looking at the `.env` again.

From the moment the worker restarts, a message from an excluded ID is dropped before it reaches
either the emote counters or the bot detector — the sender is no longer processed at all, in any
category. There is nothing to do retroactively: already aggregated usage counts contain no
identity, so no per-person removal is possible or necessary against them.

**The chat-log backfill honours the same list.** `ChatLogBackfillWorker` reads
`Twitch:ExcludedChatterIds` through the same `IExcludedChatterFilter` as the live path and drops an
excluded chatter's archived messages before they reach the counter, so an import can not resurface
what the live path no longer counts. It needs no separate step beyond the worker restart in step 3.

## Blocking a channel from being rejoined (GDPR objection)

The chatter exclusion above stops processing a single person's messages; it does not stop a
broadcaster's own channel from being tracked again. `DELETE /{channelName}/purge` (admin area)
deletes a channel's row and its whole history, but without a block list any moderator or
broadcaster could immediately join it again through the ordinary join route — the objection would
have no lasting effect. `Channels:ExcludedChannelIds` (env `EXCLUDED_CHANNEL_IDS`) closes that gap:
every path that could create or reactivate a `Channel` row for chat observation refuses a blocked
id, and **no caller is exempt, including a global admin** — the only way to undo a block is to
remove the id from the list.

For a streamer's own objection to their channel being tracked at all, in this order:

1. From the objection, find the channel's **numeric Twitch broadcaster ID** — never the login,
   which can change — the same way as for a chatter ID above (`GET
   https://api.twitch.tv/helix/users?login=<login>`).
2. Add the ID to `EXCLUDED_CHANNEL_IDS` in the `.env` next to `docker-compose.prod.yml` on the VPS
   — comma-separated if the variable already holds other IDs, same shape as
   `TWITCH_EXCLUDED_CHATTER_IDS` above.
3. Recreate **both** `api` and `worker` (`docker compose -f docker-compose.prod.yml up -d --no-deps
   api worker` in Portainer's stack directory, or the equivalent redeploy through Portainer's UI) so
   both pick up the new environment — the join endpoint lives in the Api, the identity reconcile in
   the Worker, and `Channels:ExcludedChannelIds` is read once, at startup, not polled.
4. Only **then** purge the channel in the admin area (`DELETE /{channelName}/purge`). Doing this
   last, after the block already takes effect, closes the exact gap this list exists for: without
   this order, the channel could be rejoined in the moments between the purge and the block actually
   being active.

The join endpoint answers `403` with `{ errorCode: "channel_excluded" }` for a blocked channel —
a short, neutral frontend message ("This channel cannot be added.") that names neither a legal
objection nor a reason. Like the chatter list, only a count is ever logged, never an id.

**What step 3 does by itself.** Once `worker` restarts with the new `EXCLUDED_CHANNEL_IDS`, a
channel row that already carries the blocked Twitch id is no longer on the worker's active roster:
boot recovery does not join it or sync its 7TV set, the periodic 7TV resync and the live poll skip
it, a JOIN or RESYNC command for it is ignored, and should the worker still be in that chat anyway
(a LEAVE that got lost), the periodic resync's roster prune parts it within two resync ticks
(`SevenTv:ResyncIntervalSeconds`, default 60 — so one to two minutes). The row itself stays active
in the database until the identity reconcile below deactivates it, which happens in the reconcile's
first pass right after boot recovery. A row that has **no** Twitch id yet (created while Twitch
could not be asked) cannot be matched against the list without asking Twitch, so for such a row
the reconcile's first pass is what stops observation. Purging in step 4 is still recommended — it
is what actually deletes the channel's data.

**Since 2026-09-24, the identity reconcile enforces the block list on its own, without waiting for
step 4.** Once `worker` has picked up the new `EXCLUDED_CHANNEL_IDS` (step 3), its hourly identity
reconcile (`Twitch:IdentityReconcileIntervalMinutes`, default 60) deactivates — same write as an
ordinary leave: `IsBotActive` off, the retention clock stamped, a LEAVE published — any channel row
that is still active and whose Twitch id turns out to be on the list, whether the row already knew
that id or only just resolved it through its current login. That closes the gap step 4 used to guard
against by itself: even if the channel is never purged, it stops being observed within one reconcile
interval of the block taking effect. Purging in step 4 is still the right thing to do and still
recommended — it is what actually deletes the channel's data — but it is no longer what keeps the
objection enforced.

## A broadcaster removes their own channel

Besides the e-mail route above, a broadcaster can erase their channel's data themselves. In the
channel workspace the broadcaster (only them: no moderator, no 7TV editor, no admin) sees the quiet
danger button **Delete channel data**. It opens a dialog that states what will be deleted — emote
count, vote sessions, live days and the mod team's tags — and unlocks after the channel name is typed
out. The data summary behind that dialog is `GET /api/channels/{name}/data-summary`; the deletion is
`DELETE /api/channels/{name}/data`. Both answer only to the account that owns the channel, proven by
the stored Twitch id. For a row without one, the deletion asks Helix whether the login belongs to the
caller; the summary does not call Twitch and answers only when the row's name is the caller's current
login. If the broadcaster renamed and an old row under the previous login still holds their Twitch id,
the deletion removes that row too, and the summary counts both.

**What is deleted.** The channel row and everything bound to it: emotes, usage statistics, live
days, vote sessions with their ballots and votes, set observations and leave observations, and the
**mod team's emote tags** with their entries, placements, activations and operations. Each deleted
row writes a `channel.purge` audit entry with `{ "reason": "broadcasterRequest" }`.

**What stays.**

- Audit-log entries, for 12 months, like every audit entry.
- Backups, for as long as your backup chain keeps them (`RETENTION_DAYS` locally; the reference
  deployment's chain holds them for at most 90 days (14 on the VPS, 30 on the NAS, 60 on OneDrive, plus up to 30 more in the OneDrive recycle bin, which Microsoft empties on its own schedule), which is also what the dialog tells the
  broadcaster; see [Database backup and restore](#database-backup-and-restore)).
- Redis keys, until their TTL runs out: role caches, the resync cooldown, the foreign-channel and
  emote-set caches. None of them outlives its TTL.
- Log lines, until log rotation. Logs carry counts, never ids.
- `emotes.syncImported` audit entries of **other** channels that name the deleted channel as the
  source of an import. They are other channels' history; the privacy policy covers them.
- A lock row (next paragraph): the numeric Twitch id and a timestamp, nothing else.

**The lock.** The purge also writes a row to `BroadcasterChannelLocks` (primary key: the numeric
Twitch id; no foreign key, because the channel row it belongs to is exactly what was deleted). A
locked channel looks untracked everywhere the excluded-channel list is read — **seven read points**:
the join, the 7TV sync (including the boot-recovery warm-up), the worker's active roster, the
identity reconcile, the tracked-channel lookup behind the target picker and the editability
pre-check, and the two membership steps of the emote-set report. The live poll additionally stops
writing live minutes for locked and excluded channels, decided on Helix's user id.

The lock does not expire and the retention job does not know it. It is not secret: the join answers
`403 channel_locked_by_broadcaster`, with the date of the lock for an admin. How it relates to
`EXCLUDED_CHANNEL_IDS`: the two are independent and the env list wins where both apply; the env list
is immutable at runtime and the operator's tool for an objection received by e-mail, the lock is the
broadcaster's own and changes at runtime.

**Lifting the lock.** Only a join lifts it, never a timer:

- The broadcaster adds their own channel again (the prompt in the overview asks for the join); the
  `channel.join` audit entry carries `broadcasterLockLifted`.
- A global admin on the id list (not via the login fallback, see [Global admins](#global-admins))
  joins with `liftBroadcasterLock=true&confirmedLockedAtUtc=<lockedAtUtc>`. The first join without
  the flag is a pure read (`409 channel_locked_by_broadcaster` with `lockedAtUtc`); the admin channel
  list asks for confirmation, naming that date, and repeats the join with the flag and the date
  exactly as the `409` sent it. The lock is lifted only while its date is still that one; if the
  broadcaster has locked again since, the answer is another `409` with the new date and a new
  confirmation. The audit entry carries `liftedByAdmin: true` and the original lock date, so
  overriding a broadcaster's decision stays recognisable.

Nobody else can: a moderator or editor gets the `403`, and so does every admin in the rare case where
one join meets two different broadcasters' locks (Twitch gives the login to one locked account while
the row under it still stores another locked id) — one confirmation overrides one decision, not two.
That state settles once the identity reconcile has deactivated the stale row; if an admin really has to
override both, the lock rows are removed by hand in `BroadcasterChannelLocks`.

**Limits.**

- *Legacy rows.* A channel row without a stored Twitch id, created under an old login (a rename
  leftover), can be proven by nobody once that login no longer resolves to the caller. The purge
  leaves it; the identity reconcile deactivates an unresolvable row after seven days, and the
  180-day retention then deletes it. The dialog says so.
- *Helix outage at join time.* A join while Helix is unreachable creates an id-less row. If that
  channel is locked, the next reconcile deactivates the row and the owner's next join lifts the
  lock. Fail-closed and self-healing.
- *Uncounted time for an id-less row.* Such a row is counted only after 7TV has resolved its id.
  The retry spacing can be up to about an hour (`SevenTv:SearchBudget:ResolutionBackoffMaxSeconds`,
  default 3600, plus the shared search lockout). That is the spacing between two attempts, not a
  promised recovery time.
- *Tag-blocked duplicate.* A rename duplicate (id-less, old login) whose original row still holds
  the Twitch id is refused by the sync; once the mod team has given it a tag, even an empty one, the
  reconcile refuses the merge as well, and the row stays uncounted until a person removes the tag or
  the duplicate. This limit predates the self-purge and is independent of it.
- *Audit-log generation.* A channel created again under the same name sees only the audit entries
  from its own creation onward; its predecessor's entries stay hidden from the channel's log. The
  admin audit view is unbounded.

**Restore.** A restored backup brings back what was deleted after the backup was taken, the lock
table included: a channel purged after the backup date can be observed again until the purge is
repeated. Before a restore, read the **running** database: note the `channel.purge` entries with
`broadcasterRequest` since the backup date (or the lock table), and after the restore purge those
channels again and enter their ids in `EXCLUDED_CHANNEL_IDS` before `api` and `worker` start. If the
running database is no longer readable, those purges are lost; the operator repeats the deletion as
soon as it becomes known. The step-by-step version lives in the private backup runbook.

**Rolling back.** Only images that contain migration `AddBroadcasterChannelLocks` and the self-purge
code check the table. Rolling back to an older image does not: the purged channels stay purged, but a
locked channel could be added again until a newer image runs once more.

### Deploying this feature

1. **Migration first, by hand.** `AddBroadcasterChannelLocks` is additive (one new table), so the
   image still running ignores it. Apply it before the images, as with every migration here: tunnel
   to the VPS, `dotnet ef migrations list` (expect exactly this one as `(Pending)`; the one before it
   is `AddEmoteTagPlacements`), `dotnet ef database update`, `list` again. See "Prod-Migration" in
   `CLAUDE.md`.
2. **Set `ADMIN_TWITCH_USER_IDS`** in the stack environment (see [Global admins](#global-admins)).
   `ADMIN_TWITCH_LOGINS` can stay; it is ignored once the id list is set, and the startup warning
   saying so is the proof that the ids are in effect.
3. **Worker before Api.** Update `worker` first and wait until its identity-reconcile summary line
   names `LockedDeactivated` (printed on every summary line, zero included; at the latest after
   `Twitch:IdentityReconcileIntervalMinutes`). Only then update `api` — until the Api runs there is no
   purge endpoint, hence no lock a stale worker could miss. Roster, sync gate, reconcile and live
   coverage live in the Worker image, not only in the Api.
4. **Check.** Both running containers carry the same image revision (`docker inspect --format
   '{{index .Config.Labels "org.opencontainers.image.revision"}}' <api> <worker>`) and it is the
   merge commit; `/api/health` answers 200; the admin area opens with the id-based allowlist.

The deploy follows the merge on its own schedule; it does not wait for any other open decision.

## Data retention

Not to be confused with the backup rotation's `RETENTION_DAYS` above — this is a separate,
in-database mechanism that deletes or clears user and channel data on a schedule, independent of
whether any backup exists. `DataRetentionWorker` in `EmotePurge.Worker` enforces it once a day by
default.

### The periods

Fixed in `src/EmotePurge.Core/Services/RetentionPolicy.cs`, the one place in the code the numbers
stand:

| Data | Period | Measured from |
|---|---|---|
| Encrypted Twitch tokens | cleared 30 days after last activity | `max(LastLogin, LastSeenAtUtc)` |
| User account | deleted 365 days after last activity | `max(LastLogin, LastSeenAtUtc)` |
| Ended vote session, with its votes | deleted 365 days after it ended | `EndedAt` (falls back to `StartedAt`) |
| Audit log entry | deleted 365 days after it occurred | `OccurredAtUtc` |
| Channel after "leave" | deleted with its whole history 180 days after it was deactivated | `DeactivatedAtUtc` |
| Chat-log backfill run (the run row; its snapshot goes with it) | deleted 365 days after it finished | `FinishedAtUtc` |
| Wish requester data (the requester's login and id on a wish, and the captured request text, requested name and IRC message id) | cleared 30 days after the wish ended; a wish that was never active at the latest 120 days after creation (E14 rules); like every row here only with `Retention:Enforce=true` | `EndedAtUtc` (`RetentionPolicy.WishRequester`, `WishNeverActiveRequesterCap`) |
| Wish capture gap (a stretch in which the chat capture was not listening) | deleted 30 days after it ended; only with `Retention:Enforce=true`; the capture receipts (7 days) and learning candidates (10 minutes) expire in the capture housekeeping, not here | `ToUtc` (`RetentionPolicy.WishCaptureGap`) |
| Ended wish (the row itself) | deleted 365 days after it ended; only with `Retention:Enforce=true` | `EndedAtUtc` (`RetentionPolicy.EndedWish`) |
| Raw system-load sample | deleted after 7 days, only after its own and its immediate successor's hourly rollups exist | sample hour and source match `SystemLoadHourly`; when a later sample exists for the same process identity and source, its hour must also match |
| Hourly system-load row | deleted after 13 calendar months | `HourUtc` |
| Log entry (admin log viewer) | deleted after 7 days | `LogEntries.TimestampUtc` |
| Log capture heartbeat row | deleted after 7 days | `LogCaptureStatus.LastFlushUtc` |
| Saved log filter | never | configuration, not captured data |

"Last activity" is the later of a login and the daily "last seen" stamp `OnValidatePrincipal`
writes at most once per 24 hours — without it, a user who never logs out again (the session
cookie slides for 14 days) but never re-authenticates either would look inactive by `LastLogin`
alone. Active channels and their statistics are never touched. A channel's emote tags (#201)
have no period of their own: the six tables behind them (tags, entries, placements, activations,
operations and the sync's leave observations) go with the channel's purge, through the
foreign-key cascades. The personal-data periods are deliberately **not configurable** — the privacy
policy quotes them (issue #247), and an environment variable that could silently change one would
turn that text into a lie. System-load telemetry has separate operational periods and no personal
data retention statement. All periods remain code constants; what is configurable is only whether
the job writes and how often it runs (below).

**Migration backfill.** The migration that introduced `LastSeenAtUtc` and `DeactivatedAtUtc`
(`AddRetentionTimestamps`) backfills both columns to the migration's own timestamp for existing
rows — every existing user's `LastSeenAtUtc` becomes "now", and every already-inactive channel's
`DeactivatedAtUtc` becomes "now". Without that, an existing user who logged in weeks ago but has
kept a valid session since would look overdue for token clearing on the very first enforced pass,
and a dry run could not tell them apart from someone genuinely gone. The cost is the mirror image:
a genuinely stale account or channel from before the migration gets up to one extra period of
grace, measured from the migration instant rather than from whenever it actually went quiet.

### Dry run by default

`Retention:Enforce` defaults to `false`. In that mode the job counts what it *would* delete but
writes nothing except one thing: it stamps `DeactivatedAtUtc` on inactive channels that do not yet
carry it (rows deactivated by an older image before this feature existed, or in the gap between
applying the migration and deploying the image that stamps on leave) — without that stamp the
180-day period for those channels would never start. Every pass, dry run or enforced, logs
exactly one line per tick, even when every count is zero — the log line is deliberately the job's
only proof of being alive, so a Warning is the safety net against a `Retention:Enforce=false` that
gets deployed once and then forgotten for a year:

```
Retention dry run: nothing was deleted, Retention:Enforce is false. tokens cleared: 3; accounts deleted: 0, still active: 0, not found: 0, failed: 0, cap reached: False, votes deleted: 12 (4 in open sessions), audit entries pseudonymised: 5; vote sessions deleted: 2, votes deleted: 34, ballot entries deleted: 2; audit log entries deleted: 118; backfill runs deleted: 0; channels restamped: 1, purged: 0, still active: 0, not found: 0, failed: 0, emotes deleted: 0, usage rows deleted: 0, live days deleted: 0, vote sessions deleted: 0, votes deleted: 0, observation intervals deleted: 0; system-load raw samples deleted: 0, retained pending hourly rollup: 0, hourly rows deleted: 0
```

An enforced pass logs the identical set of fields at `Information` instead, prefixed
`Retention pass enforced.` — the counts then describe what was actually deleted, not a
projection. Every count is a plain number, never a login, a user id or a channel name (the same
rule the rest of the worker's logging follows). Reading the fields: the first clause of each
category is the "parent" row count (tokens cleared, accounts deleted, vote sessions deleted,
audit log entries deleted, channels purged); everything after it in that category is a cascade —
rows that go with the parent (votes with an account or a session, emotes/usage rows/live
days/vote sessions/votes with a channel). `still active`/`not found`/`failed` count per-item
outcomes that do not stop the rest of the category (a login won a race against an inactivity
deletion, a row already gone, or a transient failure — the item is retried on the next day's
pass). `cap reached: True` on the accounts category means `Retention:MaxAccountsPerRun` was hit
for this tick; the remaining overdue accounts are not lost, they are simply the first ones picked
up on the next pass. The raw-sample count `retained pending hourly rollup` reports samples over seven
days old that cannot yet be deleted because their own hour, or the immediate successor hour for the
same source and process identity, has no rollup. Retention leaves them intact so the Worker can catch
up later; this applies in dry-run and enforced mode.

The pass completes the personal-data categories, including channel restamping and purge, before it
starts system-load retention. Raw-sample and hourly-row retention are isolated from each other. If one
fails, the pass logs the exception, marks that category's counts unknown in the summary, and continues
with the other telemetry category.

**Recommended procedure:** deploy with the default (`RETENTION_ENFORCE` unset or `false`), watch
a handful of daily dry-run lines, and sanity-check the numbers against what you expect for your
instance's size and age (a large `accounts deleted` count on day one against a young instance is
worth investigating before switching on deletion, not after). Once the numbers look right, set
`RETENTION_ENFORCE=true` in the `.env` file next to your production compose file and recreate the
worker container (`docker compose up -d --build worker`, or the equivalent recreate in whatever
orchestrates your deployment) — no image rebuild is needed, only the environment variable and a
container recreate. To switch back to counting only, set `RETENTION_ENFORCE=false` (or unset it)
and recreate the worker container again; nothing already deleted comes back, but no further
deletions happen until it is set to `true` again.

### Log expiry (hourly, isolated)

Log entries do not wait for the daily pass: `DataRetentionWorker` runs a second loop that starts
one minute after the worker starts (it does **not** wait for boot recovery) and then runs every
hour. It calls `IDataRetentionService.ExpireLogsAsync`, not `RunAsync`, so a failure in either
cannot skip the other; each pass has its own `try/catch` and logs only the exception type and
SQLSTATE. The boundary is exclusive (a row exactly seven days old stays) and rows go in batches of
5,000. With `Retention:Enforce=false` it only counts and logs at most one Warning per UTC day
(`Log expiry dry run: ...`); enforced, it logs an Information line only when something was deleted
(`Log expiry deleted N log entries and M capture status rows.`).

### The other `Retention:*` keys

Only `Enforce` is meant to be flipped in production. The remaining three live in the worker's
`appsettings.json` and are not exposed as `.env`/compose variables — they pace the job rather than
change what it does, and changing them needs a rebuilt image:

| Key | Default | Meaning |
|---|---|---|
| `Retention:IntervalHours` | `24` | Hours between two passes. |
| `Retention:StartupDelayMinutes` | `10` | Minutes the job waits after the worker's boot recovery before its first pass, so a restart loop does not begin every start with a pass. |
| `Retention:MaxAccountsPerRun` | `100` | Ceiling on account deletions per pass; bounds how long the first enforced pass can run against an existing database. The rest follow on later passes, see `cap reached` above. |

### System-load sampling

Both Api and Worker collect a source-tagged sample every 30 seconds by default. The Worker
recomputes hourly summaries at startup and hourly, independently of `Retention:Enforce`; a five
minute grace allows late samples to arrive before an hour closes. It also fills older missing
hours that still have raw rows. Configure these values in the `.env` file; Compose passes them to
both services:

| Environment variable | Configuration key | Default | Meaning |
|---|---|---:|---|
| `SYSTEM_LOAD_ENABLED` | `SystemLoad:Enabled` | `true` | Enables or disables sampling in both hosts. |
| `SYSTEM_LOAD_INTERVAL_SECONDS` | `SystemLoad:IntervalSeconds` | `30` | Sampling cadence, from 1 through 3600 seconds. |
| `SYSTEM_LOAD_ROLLUP_GRACE_MINUTES` | `SystemLoad:RollupGraceMinutes` | `5` | Lateness allowance before an hour is closed. |

Before deploying images containing this feature, apply the additive schema migration against the
production database. It must run once before either the Api or Worker image starts, because both
write samples and the Worker also reads and writes hourly rows:

```sh
dotnet ef database update --project src/EmotePurge.Infrastructure --startup-project src/EmotePurge.Api
```

Run the command from the checked-out release containing the migration, with the production
connection string set. Do not start the new images before it succeeds. The migration was created
with `dotnet ef migrations add AddSystemLoadSampling --project src/EmotePurge.Infrastructure
--startup-project src/EmotePurge.Api`. The samples are shown in the load and work section of the
admin dashboard (see [Admin dashboard](#admin-dashboard)); the Worker rollup and retention count
logs remain the way to inspect the rollup itself.

Sampling contains no personal identifiers. It records process and host resource measurements and
aggregate worker activity counts, so these periods do not change the personal-data retention list
or require an addition to the privacy statement.
The Worker's live-channel count is unknown until its first successful poll after each process start;
Redis snapshots left by the previous process are ignored.

### Account deletion on request

For anyone who asks you to delete their account by email (or however you take such requests): an
admin (one of `Auth:AdminTwitchUserIds`, see [Global admins](#global-admins)) can delete a single account immediately from the admin
user list, independent of the retention job's schedule and independent of whether the account is
inactive. The row's delete action asks for the account's Twitch login typed out before it
unlocks, the same typed-confirmation dialog the channel list's purge action uses — an accidental
click cannot trigger it.

Deletion goes through the same path the retention job uses (`IAccountDeletionService`):

- All of the account's votes are removed, in both open and already-ended vote sessions — a vote
  is an opinion with an author, so it does not survive the account, and no aggregate total is
  kept in its place.
- The account row itself, and with it the encrypted Twitch tokens stored on it, is removed.
- Audit log entries are **not** removed but pseudonymised: any entry where the account was the
  actor, or was the named target (`user.revokeSessions`, `user.invalidateRoleCache`), has its
  identifying fields replaced by the fixed marker `deleted-user`. Every other column and detail
  key is left as is — in particular, a channel's own history (a rename, say) that happens to share
  a name with the deleted account's login is untouched, since that is channel data, not account
  data. The deletion's own audit entry (`user.delete`) carries no identity at all, only the reason
  and the counts (votes removed, entries pseudonymised); if the deleted account is itself the
  actor of that entry (an admin deleting their own account), the marker is recorded as the actor
  too, so that entry cannot re-identify what the rest of the transaction just removed.
- Two pieces of Redis state tied to the account's id are cleared after the deletion commits: the
  role-cache keys (`modlist:`, `7tveditor:`, `subcheck:`) and the rate-limit telemetry's
  last-rejection slot. Each is idempotent and gets one retry if the first attempt fails; if both
  fail, the leftover keys still expire on their own — at most 10 minutes for the role-cache keys,
  at most 25 hours for the telemetry slot (which the very next rejected request from anyone
  overwrites anyway).

None of this reaches your backups: a dump taken before the deletion still contains the account,
and it stays recoverable from that dump for as long as your backups retain it. If a request needs
that closed off too, the affected backup generations need deleting by hand.

### Deploying this feature

The migration behind it (`AddRetentionTimestamps`) is additive — two new nullable columns plus
their backfill — so it does no harm against the *old* image still running while you apply it.
The reverse is not true: a *new* image expects those columns to exist. Apply the migration before
you deploy the new images, not after, the same rule this project follows for every migration
(`dotnet ef database update`, run by hand — migrations do not run automatically at app start).

## Emote tags: enabling play-in and removal runs

The tag play-in and removal runs (#201 T-C) are switched by `TAGS_RUNS_ENABLED` (`.env`, reaches the
Api as `Tags:RunsEnabled`, default `false`). The flag rides on `GET /api/channels/{c}/permissions` as
`tagRunsEnabled` and only decides whether the frontend offers the buttons; the routes exist either
way. Order:

1. Apply the migrations by hand (`AddEmoteTags`, `AddEmoteTagPlacements`, plus any epic migration
   prod does not have yet), as in `CLAUDE.md` "Prod-Migration". They are purely additive.
2. Update the **Api and the Worker image together.** The worker's behaviour changes without a worker
   source change: the sync now writes leave observations and entry stamps (`DECISIONS.md`, #201 T-C).
3. Run the readiness check below; leave the flag off until list A is empty.
4. Set `TAGS_RUNS_ENABLED=true` and update the stack once more.

**Why a check and not a log line:** the sync logs no per-channel resync summary, and the boot
recovery releases its gate even after errors, so "the worker started" proves nothing. A channel
whose last completed sync still comes from the old worker has no observations for rows archived since
the deploy, so a removal could propose placements the new rules would have expired. Only a completed
sync by the new worker counts.

Read the new worker container's start time (Portainer, or `docker inspect <worker> --format
'{{.State.StartedAt}}'`) and put it into both queries as `<WORKER_STARTED_AT>`. You run them through the
SSH tunnel, as for the migration (psql prompts for the password, so it stays out of shell history and the repository):

```
psql 'host=localhost port=15432 dbname=emotepurge user=emotepurge'
```

```sql
-- List A: must be EMPTY. Active, syncable channels whose last completed sync predates the new worker.
SELECT "ChannelName", "ActiveEmoteSetId", "LastSyncedAtUtc", "LastSyncAttemptAtUtc", "LastSyncFailureReason"
FROM "Channels"
WHERE "IsBotActive"
  AND "TwitchChannelId" IS NOT NULL
  AND "ActiveEmoteSetId" <> ''
  AND ("LastSyncFailureReason" IS NULL
       OR "LastSyncFailureReason" IN ('seventv_unavailable', 'seventv_response_unusable'))
  AND ("LastSyncedAtUtc" IS NULL OR "LastSyncedAtUtc" < '<WORKER_STARTED_AT>'::timestamptz)
ORDER BY "ChannelName";

-- List B: for information only. Active channels that cannot sync at all.
SELECT "ChannelName", "TwitchChannelId", "ActiveEmoteSetId", "LastSyncFailureReason"
FROM "Channels"
WHERE "IsBotActive"
  AND ("TwitchChannelId" IS NULL
       OR "ActiveEmoteSetId" = ''
       OR "LastSyncFailureReason" IN ('no_seventv_account', 'no_active_emote_set'))
ORDER BY "ChannelName";
```

- **List A** is empty one tick after the start (`SevenTv:ResyncIntervalSeconds`, default 60) on a healthy
  system. A channel with a transient failure (`seventv_unavailable`, `seventv_response_unusable`) or
  one held back by the wipe guard (no save, old `LastSyncedAtUtc`) stays listed: wait for the next tick
  or read that channel's worker log. A channel just added to `Channels:ExcludedChannelIds` stays listed too (the sync refuses it, so its `LastSyncedAtUtc` never advances) until the identity reconcile deactivates it. While A is not empty, the flag stays off.
- **List B** does not block the release. Those channels cannot carry tag runs (no active set, no
  Twitch id, or a permanent 7TV reason); check only that it
  matches the permanent cases you expect.

**Two assumptions.** Clock: Api and Worker stamp with `DateTime.UtcNow` and run on the same host; if
they ever move apart, keep both on NTP (an offset acts like a shifted credibility window). The window
itself, 30 minutes, is a constant in `SevenTvSyncService`, not a setting. **Measure once after the
deploy:** the sync's post-check reads once per channel per tick (one primary-key-indexed read) and the
first tick writes one observation per archived row. Time that read on the largest channel and watch
the first tick; the figures go into the PR.

Known follow-up: the loader for tracked sets in the tag flows is not yet on the #220 route, so a
tag run against a tracked set pays the foreign-permit cost the earlier route has.

## Emote placeholder marker

Migration `AddEmotePlaceholderMarker` adds `Emotes.IsPlaceholder` (`boolean NOT NULL DEFAULT false`).
It marks emote rows created for an emote the channel has never been observed to have in its active
set. Set-session ballots create such rows, and so does the chat-log backfill (see "Chat-log backfill"). The
7TV sync skips marked rows that never got an archive date when it looks for emotes that left the
active set. The marker is cleared once the emote really enters the active set, and also when an active
row is archived. The reasoning is in `docs/DECISIONS.md` (2026-10-09,
"Emotes.IsPlaceholder").

**This migration is never reverted in production.** An image without the marker treats every marked
row as an emote that just left the active set. It writes a false leave observation for each one and
discards tag placements because of it. The api/worker image pair that first shipped this migration is
the oldest image you may roll back to.

### Deploying it

1. **Migration first, by hand**, as described under "Prod-Migration" in `CLAUDE.md`: tunnel,
   `dotnet ef migrations list` (expect `AddEmotePlaceholderMarker` as `(Pending)`; the one before it
   is `AddBroadcasterChannelLocks`), `dotnet ef database update`, then `list` again. The migration
   adds the column and, in the same step, marks the ballot rows that carry an entry stamp. Those are
   rows created since 2026-10-05. Ballot rows created between 2026-09-22 and 2026-10-05 have no stamp,
   so they look like legacy rows and stay unmarked on purpose. Query 6 below counts them; the reason is
   in `docs/DECISIONS.md`.
2. **Update api and worker together.** Both images change: the Api creates ballot rows with the
   marker, and the Worker skips and clears it. Check that the running revision is the merge commit.
3. **Re-run the marking once, after step 2.** Between steps 1 and 2 the old Api keeps running and keeps
   creating ballot rows. It does not know the column, so those rows get the default `false`. Run the
   statements below once the new revision is confirmed. Then no old writer is left. In the same window,
   the old worker's sync and the old Api's restore report can un-archive a marked row without clearing
   the marker. Queries 4 and 5 show what that left behind.

The marking is safe to run any number of times. It only ever sets `true`, and only on rows that are
archived, have no archive date and have an entry stamp. Only the ballot insert produces that
combination. Every archive the sync or the set-centric delete report performs stamps `ArchivedAt`,
and rows from before the `LastEnteredSetAtUtc` column have no entry stamp. A row the new sync has
already un-archived is not archived, so it is correctly left alone. Run the statements through the
SSH tunnel, as for the migration. psql prompts for the password, so it stays out of your shell
history and out of the repository:

```
psql 'host=localhost port=15432 dbname=emotepurge user=emotepurge'
```

```sql
-- 1. Before: "unmarked" is the number of ballot rows the old Api created after the migration
--    (often 0). "ballot_shaped" is every row with the ballot combination, marked or not.
SELECT count(*) FILTER (WHERE NOT "IsPlaceholder") AS unmarked,
       count(*) AS ballot_shaped
FROM "Emotes"
WHERE "IsArchived" AND "ArchivedAt" IS NULL AND "LastEnteredSetAtUtc" IS NOT NULL;

-- 2. The marking itself (identical to the migration's statement). psql reports UPDATE <n>;
--    <n> must equal "unmarked" from step 1.
UPDATE "Emotes" SET "IsPlaceholder" = true
WHERE "IsArchived" AND "ArchivedAt" IS NULL AND "LastEnteredSetAtUtc" IS NOT NULL
  AND NOT "IsPlaceholder";

-- 3. After: "unmarked" must be 0. "ballot_shaped" normally stays the same; it only drops
--    if the sync un-archived one of those rows in between.
SELECT count(*) FILTER (WHERE NOT "IsPlaceholder") AS unmarked,
       count(*) AS ballot_shaped
FROM "Emotes"
WHERE "IsArchived" AND "ArchivedAt" IS NULL AND "LastEnteredSetAtUtc" IS NOT NULL;

-- 4. Active rows still marked: an old image un-archived them during the window without clearing
--    the marker. Normally 0 one resync tick after the redeploy (SevenTv:ResyncIntervalSeconds,
--    default 60): the new sync clears the marker on every active row the REST answer lists, and
--    archiving an active row clears it too. Exceptions that are harmless: rows in a channel the
--    sync refuses (excluded, or locked by its broadcaster) or cannot reach (a sync failure reason
--    is set), and rows 7TV's lagging REST cache does not list yet. They keep the marker until their
--    channel syncs; their leave is observed all the same.
SELECT count(*) AS active_marked FROM "Emotes" WHERE "IsPlaceholder" AND NOT "IsArchived";

-- 5. Marked rows with an archive date: an old image un-archived them and archived them again in the
--    window. The new code never produces this (it clears the marker whenever it archives an active
--    row). Usually 0. A non-zero count is harmless: the sync only skips marked rows WITHOUT an
--    archive date, so these rows' leaves are observed normally. No action needed.
SELECT count(*) AS marked_with_archive_date FROM "Emotes" WHERE "IsPlaceholder" AND "ArchivedAt" IS NOT NULL;

-- 6. Read-only, for information: ballot rows from 2026-09-22 to 2026-10-05, which carry no entry
--    stamp and stay unmarked on purpose. Legacy archived rows share the null stamps, but only a
--    ballot row has a null FirstSeenAt AND a LastSyncedAt from that period: nothing writes
--    LastSyncedAt on a row that stays archived. "still_on_a_ballot" narrows it further to rows a
--    vote session still references (deleting a session removes its ballot rows).
SELECT count(*) AS unstamped_ballot_rows,
       count(*) FILTER (WHERE EXISTS (SELECT 1 FROM "VoteSessionEmotes" s WHERE s."EmoteId" = e."Id")) AS still_on_a_ballot
FROM "Emotes" e
WHERE e."IsArchived" AND e."ArchivedAt" IS NULL AND e."LastEnteredSetAtUtc" IS NULL
  AND e."FirstSeenAt" IS NULL AND e."LastSyncedAt" >= '2026-09-22';
```

## Chat-log backfill

**Before you switch it on, update the privacy statement.** The backfill reads chat messages of third
parties from an archive the operator does not run. Add the archive as a data source to the
operator-owned `privacy.de.md` / `privacy.en.md` first (see "Legal pages"); no repository commit is
needed. The flag stays `false` on production until that text is live.

A channel manager (global admin, broadcaster or live moderator) can fill the days **before** a channel's
counting start from a public chat archive (`https://logs.cyex.app/` by default). A run covers 1, 3 or
6 months, matches the names of one chosen 7TV set, and writes the counts as `UsageStats` rows with
`Source = 1`. It never touches a live-counted day, and the usage page names the imported range and links
the archive wherever the numbers are shown. The feature is off by default.

### Configuration

Section `ChatLogBackfill` (and `ChatLogArchive`). Only three keys have a compose variable (`Enabled`,
`RequestDelaySeconds` and `ChatLogArchive:BaseUrl`); the others are tuning knobs you set as `ChatLogBackfill__<Key>` / `ChatLogArchive__<Key>` environment
variables on the service if you ever need them. Every value is validated at startup; a typo stops the
container with a readable message.

| Key | Default | Compose variable | Meaning |
|---|---|---|---|
| `ChatLogBackfill:Enabled` | `false` | `CHAT_LOG_BACKFILL_ENABLED` | The feature flag. Read by **api and worker**. Off: the backfill routes answer 404 `backfill_disabled`, the Settings tab is hidden, the worker loop logs one line and exits. |
| `ChatLogBackfill:RequestDelaySeconds` | `10` | `CHAT_LOG_BACKFILL_REQUEST_DELAY_SECONDS` | Worker-side spacing between archive requests, minimum 1. The effective spacing is the larger of this and `ChatLogArchive:RequestDelay`. Keep it at 10 or above. |
| `ChatLogBackfill:MaxBlockMegabytes` | `256` | — | Byte cap per weekly block (decompressed). Exceeding it fails the run with `block_too_large`. Bounds transfer, not memory. |
| `ChatLogBackfill:MaxRetryAfterSeconds` | `900` | — | Cap on one pause after an HTTP 429. |
| `ChatLogBackfill:TransportRetries` | `3` | — | Attempts per block on transport errors before the run fails. |
| `ChatLogBackfill:MaxConsecutivePauses` | `10` | — | 429 pauses on one block before the run fails with `rate_limited`. |
| `ChatLogBackfill:IdlePollSeconds` | `60` | — | How often an idle worker looks for queued runs when no signal arrives. |
| `ChatLogBackfill:CancelPollSeconds` | `2` | — | How often the worker checks whether the running run was cancelled. |
| `ChatLogArchive:BaseUrl` | `https://logs.cyex.app/` | `CHAT_LOG_ARCHIVE_BASE_URL` | The archive. Needed on **api** (stored per run, shown as the next run's source), **worker** (must equal the run's stored value, otherwise the run fails with `archive_mismatch`). Set it once in `.env`; compose passes it to both. Changing it does not relabel old imports: the attribution follows the host stored with each imported day. |
| `ChatLogArchive:RangeBodyTimeout` | `00:05:00` | — | Body deadline for one weekly block. |
| `ChatLogArchive:MaxLineBytes` | `16384` | — | Longest decoded line the reader accepts; a longer one fails the run with `malformed_response`. |

Block length is a constant 7 days. In production set the three compose variables as Portainer stack
environment variables, not by editing `stack.env` by hand.

### The archive operator's condition

The archive's operator agreed to the use on 2026-10-08, asked for no API key, and asked for **a link to
the archive wherever imported numbers are shown**. The usage-page caption and the Settings tab carry
it. Vote-session ballots include imported days without a source line; that is an operator decision.
If the link is ever removed from a place that shows imported numbers, the agreement no longer holds.

### Enabling it

1. Privacy statement updated and live (above).
2. The running api image already contains the caption and the live-day fix: its `/i18n/de.json` has
   the key `usageStats.liveDaysInRangeFromStart` (which implies `usageStats.trackedSinceWithImport`).
   The second key proves that live-day statements no longer cover imported months, which have no live
   information. Never switch the flag on while an older image is running. The slot behaviour must be on as well:
   from #379 part B it always is; with an image before part B, keep the backfill off while the slot flag is off (see
   "Upgrade and rollback (#379, part B)").
3. Set `CHAT_LOG_BACKFILL_ENABLED=true` and **recreate api and worker** (Portainer: update the stack
   with "Re-pull image and redeploy"). Both read the flag at startup; one without the other leaves the
   tab visible and the queue unprocessed, or the other way round.
4. Smoke test on your own channel with a 1-month window. Check the progress, the result and the
   caption with its link on the usage page.

Exactly **one worker replica** is the supported deployment (compose pins it with `container_name`).
The loop holds a Postgres advisory lock, so a second replica would be harmless but useless.

### Monitoring

- Worker log lines starting `Chat-log backfill`: `run … running: <from>..<to>, week n of m`, then one
  `block i/n …` line per committed block (with lines and bytes), `completed`, `stopped`, `waiting …
  for the archive's cooldown`, and warnings for retries and failures. A 429 is a normal pause, not an
  error; a run that keeps being rate-limited fails with `rate_limited`.
- The `backfill.progress` event on the channel's live stream tells open pages to refetch. It carries no
  state; the Settings tab and the usage page read their numbers from the API.
- The run rows are the record. Completion and failure are not audited (only the request and the cancel
  are). Read them with psql:

```sql
SELECT "Id", "ChannelId", "Status", "WeeksDone", "WeeksTotal", "ErrorCode", "PausedUntilUtc",
       "RequestedAtUtc", "FinishedAtUtc"
FROM "ChatLogBackfillRuns" ORDER BY "Id" DESC LIMIT 20;
```

### Removing imported data (channel managers)

A channel manager (admin, broadcaster or live moderator; not a 7TV editor) can remove everything the
backfill imported for **one channel** in the Settings tab, section "Imported data". The section shows
one line per covered range and set, and the button asks for confirmation with exactly those ranges.
It exists only while the flag is on (the tab is hidden and the route answers 404 `backfill_disabled`
otherwise).

- **Route:** `POST /api/channels/{channelName}/backfill/imported/remove`. The body carries the ranges
  the dialog showed (`expectedCoverage`); the server compares them day by day with the current
  coverage under the channel lock. A mismatch answers 409 `backfill_remove_scope_changed` and removes
  nothing, so a run that finished behind the dialog is never deleted unseen.
- **Blocked while a run is queued, running or paused:** 409 `backfill_remove_run_active`. Cancel the
  run first, then remove.
- **Removed:** the channel's `UsageStats` rows with `Source = 1`, the `ChatLogBackfillCoverage` rows,
  and every `EmoteSlots` seed that is still unsettled and lost its last row to this removal. That
  includes `CreatedSlot` seeds left by imports from the time the slot flag was off.
- **Kept:** live rows (`Source = 0`), the run history (the "Last run" line still reads as before),
  snapshots, emotes including placeholders, settled slots, votes, ballots and tags. The usage page
  loses the "from the chat archive" caption because the coverage is gone.
- **Nothing to remove** is a plain 200 with zeros and writes no audit entry.
- **Audit:** action `backfill.removeImported` with the number of removed days; the activity tab shows
  it as "Imported data removed".
- **No migration.** A new backfill for the same window reads the archive again; its numbers may
  differ from the removed ones.

This is the per-channel path for managers. The operator procedure below stays the global rollback and
the only way to do steps 3, 3b and 5, with the flag off, or for several channels at once.

### Rolling back

For a single channel, a manager can remove the imported rows and the coverage from the Settings tab
(#384, see "Removing imported data (channel managers)"); that replaces the per-channel variant of
step 4 but not steps 3, 3b and 5.

**Switching it off is cheap, but cancel first.** `ChatLogBackfill:Enabled=false` on api **and** worker,
recreate both: the routes answer 404 `backfill_disabled` (including the cancel route), the tab
disappears, the worker loop logs `Chat-log backfill disabled.` and exits. Queued and paused rows stay
as they are, and a run stopped mid-block keeps its row on `running` on purpose: the worker only resets
interrupted runs while the flag is on. So cancel in the UI **before** you flip the flag; afterwards
there is no route left to do it. Imported data stays and is still shown with its disclosure, because
the usage caption does not depend on the flag.

**Going back to an image without caption support needs the cleanup below first**, even though the
schema stays: such an image would show imported numbers with no indication where they came from. The
same cleanup is required before reverting the migration `AddChatLogBackfill`; its `Down` refuses
(`RAISE EXCEPTION`) while any `UsageStats.Source = 1` row or any `ChatLogBackfillCoverage` row exists.

**The oldest image you may ever roll back to is the pair that first shipped
`AddEmotePlaceholderMarker`** (see "Emote placeholder marker"). That migration is never reverted. A
worker from before it treats the retained placeholder rows as credible leaves again, and ballot-created
placeholders carry votes and cannot be removed. Every rollback stops there.

Run these through the SSH tunnel, as for the migration; psql prompts for the password. The order
matters:

1. **Cancel active runs in the UI, while the flag is still on.** Wait until the Settings tab shows
   them cancelled (the worker notices within `CancelPollSeconds`). With the flag off the cancel route
   answers 404 `backfill_disabled` and the worker no longer resets interrupted runs, so this step
   cannot be done afterwards.
2. **Flag off on api and worker, and recreate both.** The proof that no writer is left is the new
   worker's log line `Chat-log backfill disabled.`, optionally together with this query returning 0
   (it looks for the session advisory lock the backfill loop holds):

   ```sql
   SELECT count(*) AS lock_holders FROM pg_locks
   WHERE locktype = 'advisory' AND objsubid = 1 AND granted
     AND database = (SELECT oid FROM pg_database WHERE datname = current_database())
     AND classid::bigint = (hashtext('emotepurge:chatlog-backfill')::bigint >> 32) & 4294967295
     AND objid::bigint = hashtext('emotepurge:chatlog-backfill')::bigint & 4294967295;
   ```

   The `database` filter matters on a shared cluster: advisory locks are listed for every database, and without
   the filter a session of another database is counted (1 instead of 0 in the acceptance run).

   A row left on `running` is expected after this and is harmless: step 5 closes it.
3. **Remove the placeholder rows the backfill created (optional, restricted).** This runs **before**
   the run rows are cancelled or deleted, because the run's snapshot is the only proof which rows the
   backfill created (`CreatedRow`). It deletes exactly the rows that are placeholders, were created by
   a run, are not on any vote or ballot, and carry no live usage. A legacy archived row with votes, and
   a ballot placeholder that a backfill merely snapshotted, are never touched. Rows whose run was
   already removed by retention are no longer identifiable and stay. It is never run automatically.

   ```sql
   DELETE FROM "Emotes" e
   WHERE e."IsPlaceholder"
     AND EXISTS (SELECT 1 FROM "ChatLogBackfillRunEmotes" r WHERE r."EmoteId" = e."Id" AND r."CreatedRow")
     AND NOT EXISTS (SELECT 1 FROM "Votes" v WHERE v."EmoteId" = e."Id")
     AND NOT EXISTS (SELECT 1 FROM "VoteSessionEmotes" s WHERE s."EmoteId" = e."Id")
     AND NOT EXISTS (SELECT 1 FROM "UsageStats" u WHERE u."EmoteId" = e."Id" AND u."Source" = 0);
   ```

   The vote predicates are what keep a ballot's history intact: `Vote.Emote` cascades. **This step is global**:
   it covers every channel, and deleting a placeholder row takes its slots along by cascade (5 old placeholders
   of other runs and their slots in the acceptance run). There is no per-channel variant; to leave a channel
   alone, add `AND e."ChannelId" <> '<channel-id>'` to the statement.
3b. **Remove the slots the backfill created (optional, restricted; slot-aware images only).** Run it right
   after step 3 and before step 4, for the same reason as step 3: the run's snapshot is the only proof
   which slots the backfill created (`CreatedSlot`). It deletes exactly the slots that are archived with
   no archive time ("was never in"), were created by a run, and carry no live usage (`Source = 0`); a
   slot that live counting has used stays, and so does a seed that the enqueue merely settled — that one
   is not `CreatedSlot`. A placeholder removed in step 3 took its slots along already. Deleting a slot
   removes its imported rows with it, which step 4 would delete anyway. Skip it on a database without the
   `EmoteSlots` table. Seeds that a flag-off enqueue (an image from before #379 part B) created for active emotes
   are not archived and are not removed here: they remain as unsettled seeds without rows, inert (no numbers,
   no cards, no permanent 409), and are removed by "Sweeping row-less unsettled seeds (#379, part B)" below.
   A seed that the "Removing imported data (channel managers)" action removed because the removal left it
   without rows (a `CreatedSlot` seed of a flag-off enqueue) is gone already and does not appear in this
   statement's set; if a manager has removed a channel's data, expect fewer `CreatedSlot` slots there.

   ```sql
   DELETE FROM "EmoteSlots" s
   WHERE s."IsArchived" AND s."ArchivedAt" IS NULL
     AND EXISTS (SELECT 1 FROM "ChatLogBackfillRunEmotes" r WHERE r."SlotId" = s."Id" AND r."CreatedSlot")
     AND NOT EXISTS (SELECT 1 FROM "UsageStats" u WHERE u."SlotId" = s."Id" AND u."Source" = 0);
   ```

   The statement is `EmoteSlotRollbackSql.DeleteBackfillCreatedSlotsSql`; keep both texts identical.
4. **Delete the imported rows and the coverage.** Globally, or per channel by adding the channel id:

   ```sql
   -- Globally:
   DELETE FROM "UsageStats" WHERE "Source" = 1;
   DELETE FROM "ChatLogBackfillCoverage";

   -- One channel instead:
   DELETE FROM "UsageStats" u USING "Emotes" e
   WHERE u."EmoteId" = e."Id" AND e."ChannelId" = '<channel-id>' AND u."Source" = 1;
   DELETE FROM "ChatLogBackfillCoverage" WHERE "ChannelId" = '<channel-id>';
   ```

   The caption disappears with the coverage rows. The global variant removes **all** `Source = 1` rows and the
   coverage of **all** channels, including those of runs that have nothing to do with the rollback (104,000
   older imported rows on the acceptance copy). For a single channel use the per-channel variant, which removes
   all imported rows and the coverage of that channel from every run and every set; steps 3, 3b and 5 are
   global and are not scoped to the channel.

   Prefer the "Remove imported data" action in the Settings tab (see "Removing imported data (channel
   managers)") over the per-channel statements: it also deletes the unsettled seeds that the removal leaves
   without rows. **Running the per-channel statements by hand does not**, and the one-off sweep of #379 part B
   ran only once per database, so such seeds stay behind as inert rows (no numbers, no cards, no 409). Find
   them with `EmoteSlotRollbackSql.CountRowlessUnsettledSeedsSql` and remove them with
   `EmoteSlotRollbackSql.SweepRowlessUnsettledSeedsSql`, both quoted in "Sweeping row-less unsettled seeds
   (#379, part B)". The sweep may be re-run on a database that runs an image from #379 part B on, because
   no runtime path creates unsettled seeds any more and a row-less one is always a leftover. The worker may
   stay up; stopping it first removes any doubt. Use the statements verbatim (count, delete, count in one
   transaction) as in that section, and never run them against an image from before part B. They are not
   scoped to a channel and match every row-less unsettled seed in every set.
5. **Close the runs that are still open:**

   ```sql
   UPDATE "ChatLogBackfillRuns"
   SET "Status" = 'cancelled', "FinishedAtUtc" = now(), "ErrorCode" = 'worker_error'
   WHERE "Status" IN ('queued', 'running', 'paused');
   ```
6. Only now deploy the older image, or run `dotnet ef database update <previous migration>`. The
   revert drops `Source` and the four backfill tables and leaves `Emotes.IsPlaceholder` in place.

After the cleanup, verify: `SELECT count(*) FROM "UsageStats" WHERE "Source" = 1;` is 0, the usage page
shows the plain "counting since" sentence, and the vote rows you care about are still there.

## Slot-aware 7TV reconcile

Epic #365 tracks every set entry of an emote as its own slot (one emote under two aliases is two slots). **From #379
part B on the slot behaviour is always on** and there is no switch: the slot reconcile, the EventAPI deltas that add,
rename and archive single slots (an ambiguous dispatch writes no inventory and triggers a REST resync), the match map
that counts per slot, the v4 date overlay, the slot readers, and a backfill enqueue that binds every entry of the
previewed set to its own slot. An emote whose seed of the active set is still unsettled is not counted, and its card
falls back to emote mode, until the reconcile settles it (the first tick per channel after an update). An enqueue
answers 409 `backfill_slots_unsettled` without writing anything while an emote of the active set still has an unsettled
seed or an entry lacks the 7TV date it needs.

Images from before part B read `SevenTv:SlotReconcile:Enabled` (compose variable `SEVENTV_SLOT_RECONCILE_ENABLED`,
default `false`, read by api and worker at startup). With it off they ran the emote-wide reconcile and readers and
counted onto the slot of the (emote, active set) pair; their EventAPI deltas stayed emote-wide. That behaviour is gone
from the code; the next section says what it means for an update and a rollback.

### Upgrade and rollback (#379, part B)

**1. The variable is ignored.** `SEVENTV_SLOT_RECONCILE_ENABLED` and the key `SevenTv:SlotReconcile:Enabled` are read
by no image from part B on. Leaving them set does nothing and does not stop the startup (no unknown-key check exists),
so an old stack file or Portainer variable is harmless. The compose files still map the variable (default `true`),
only for the rollback window in point 4.

**2. Updating.** Sweep afterwards, always: "Sweeping row-less unsettled seeds (#379, part B)" below.

*a. Operators who switched the flag on* (production did, in phase 1 of #379): an ordinary update of api and worker
together, no migration (check `migrations list`: nothing pending). If the chat-log backfill is on, apply the admission
order below first, so that no run is active when the images change.

*b. Operators who never switched the flag on:* the update switches the slot behaviour on, from any flag-off state (the
first tick settles the seeds of the active set). Do the admission order before you update, because a run enqueued by
a flag-off image binds an unsettled seed, which part B can no longer follow:

1. **Close the enqueue:** stop the api.
2. **Drain:** let the worker finish its run or stop it; close runs that are still open with the statement of
   "Rolling back" under "Chat-log backfill", step 5.
3. **Count**, with api and worker both stopped:
   `SELECT count(*) FROM "ChatLogBackfillRuns" WHERE "Status" IN ('queued', 'running', 'paused');` must be 0.
4. **Update:** start the new images of api **and** worker together (never one of them against the old image of the
   other), then run the sweep.

*Fail-closed for an overlooked run.* A run that was enqueued by a flag-off image and is still open when the new
worker picks it up cannot be followed any more. Its first block whose aggregates name a slot the snapshot does not
hold under that emote any more (the reconcile settled the seed the run was bound to) fails the pair check in
`ReplaceBlockAsync` with an `ArgumentException`, and the run ends `Failed` with `ErrorCode` `worker_error`. The
sweep spares the seeds of such an active run, so this stays the outcome. Nothing is miscounted, but the run is
lost; enqueue it again after the sweep. You recognise it by the worker log line
`Chat-log backfill run <id> (<channel>) failed with an unexpected error.` followed by the exception
`System.ArgumentException: <n> aggregates name a slot and an emote that are not one snapshot row of run <id>.`
`(Parameter 'rows')`, and by a run row with status `failed`, `worker_error`, created before the update. A run with
that signature that was created after the update is a different problem.

**3. Rolling back to an image from before part B** (the code of `3720f7cf`, or the later build `30759199` with the same
application code; pick it by its sha tag, not `:latest`). No migration is involved and there is no `Down`; seeds the
sweep has deleted do not matter to the old image. Apply the admission order above here too, then:

1. Use a compose file that still carries the mapping `SEVENTV_SLOT_RECONCILE_ENABLED` (the one of `3720f7cf`, or the
   current one with its default `true`) and set the variable to `true` in the stack environment.
2. **Before you release the stack**, in both containers: `printenv SevenTv__SlotReconcile__Enabled` must print `true`.
   `false`, or nothing at all, means: stop and fix it. Otherwise the old image silently runs with the flag off:
   emote-wide counting and readers, and its api ignores `entries` in delete and restore reports.
3. Stop api and worker, start both together, check `printenv` again, and check that `GET /api/health` answers 200.

A rollback from a database in which two slots of one emote have counted on the same day also needs the collapse
statements before any `Down` of M2 or M3 (see below); the plain image rollback above needs none.

**4. When the mapping goes.** The compose mapping and the stack variable stay until the rollback window ends: the
first deploy after #379 that brings a migration, and at least 14 days. After that a small follow-up commit removes the
mapping from the compose files and this section's points 1 and 3, and the variable can be deleted from the stack.

### Switching the slot flag on (#379, phase 1)

> Applies only to images from before part B, which still read the flag. It is kept as the record of how production
> switched. With part B the switch-on happens by updating the images; see "Upgrade and rollback (#379, part B)".

The images that contain the slot code already run with the flag off; this window only flips the flag, there is no
migration and no new image. Plan one short window with api and worker stopped together, outside big streams. The SQL
below is read-only unless it says otherwise; table and column names are those of the schema. The statements of
"Populations" and the WAL check were run on copies of the development database in the flag-off state (the acceptance
run and a separate runbook test, both 2026-10-13). Run them against the production database through the tunnel described under
"Prod-Migration" in `CLAUDE.md` (bash; passwords as placeholders, never in a file). The commands below that read
`psql "$C"` expect the connection string in a shell variable of the same shell, set once before the window, for
example `C='host=localhost port=15432 dbname=emotepurge user=emotepurge'` (psql then prompts for the password).

**Admission order for backfill runs.** A run enqueued while the flag is off binds an unsettled seed, which nothing
after the switch can follow reliably. So: **close the enqueue first, then drain, then count, then switch**, and keep
the backfill off for as long as the slot flag is off, also after a rollback below. (`ChatLogBackfill:Enabled=false`
closes the enqueue too, but takes the cancel route away; stopping the api closes only the enqueue.)

1. **Close:** stop the api.
2. **Drain:** let the worker finish its run or stop it; close runs that are still open with the statement of
   "Rolling back" under "Chat-log backfill", step 5.
3. **Count runs**, with api and worker both stopped:
   `SELECT count(*) FROM "ChatLogBackfillRuns" WHERE "Status" IN ('queued', 'running', 'paused');` must be 0.
4. **Count seeds without rows**, also with both stopped: unsettled seeds that carry no usage row (an enqueue with the
   flag off can leave them) are expected to be 0; otherwise name them and decide before switching:
   `SELECT count(*) FROM "EmoteSlots" s WHERE s."SeedUnsettled" AND NOT EXISTS (SELECT 1 FROM "UsageStats" u WHERE u."SlotId" = s."Id");`
5. **Switch:** start the new configuration of api and worker together.

A run that slips through anyway is not counted wrongly. In phase 1 the worker follows a settle that moved its
snapshot rows: `SnapshotChanged` makes it re-read the snapshot, move the aggregates of the block to their rows' new
slots and hand the block in once more (log line "the snapshot changed under block"). Only a block it cannot follow
fails the run with `worker_error`. Images from part B no longer have `SnapshotChanged`: there a block that cannot be
followed fails the run at once, and that is the whole safety net (see "Upgrade and rollback").

**Preconditions** for the switch-on: the running images contain the slot code (`migrations list` shows nothing
pending, see M2 and M3 below; that proves the database state, not the running images, so check the image version
separately: inspect the running api and worker containers' image tag or revision label), `ChatLogBackfill__Enabled` is `false` in the stack, and the write-ahead-log cost has been
accepted: the WAL check below passes (under the threshold of roughly 2 MiB/min for your row count; all WAL figures here are MiB, 1 MiB = 1,048,576 bytes).

**WAL check before the switch (read-only).** With the flag on, every 60-second tick locks every reconcile target
row of every active channel `FOR NO KEY UPDATE`, also when nothing changes. The rows that tick locks are the
emote rows of channels with `IsBotActive` that are live, not archived, or own an active settled slot; before the
switch no slot is settled, and a placeholder row is archived by definition, so the count is the not-archived
emote rows (live entries that are not yet in the table are created by the first tick and are a small addition):

```sql
SELECT count(*) AS locked_rows FROM "Emotes" e JOIN "Channels" c ON c."Id" = e."ChannelId"
WHERE c."IsBotActive" AND NOT e."IsArchived";   -- predicate of RowLocks.LockEmotesForReconcileAsync, before the switch
SELECT setting::int AS c_seconds FROM pg_settings WHERE name = 'checkpoint_timeout';   -- C, in seconds
```

Measured on a copy with `pg_walinspect` (acceptance run of #379): 54 bytes per locked row and tick without
full-page images, 539 bytes per row on the first tick after a checkpoint (full-page images, once per checkpoint
cycle). So, per row and minute, with tick interval `I` = `SevenTv:ResyncIntervalSeconds` (60) and checkpoint
interval `C` in seconds:

`B/row/min = 54 * (60/I) + 486 * (60/C)`

At `I = 60` and `C = 300` that is 151 bytes per row and minute; 2 MiB/min (2,097,152 bytes) is reached at about
**13,900 locked rows** (about 38,800 if full-page images are left out). Put the production `C` into the formula; `wal_compression` was off
on the copy, and the figures rest on five ticks without and one tick with full-page images. **Below the threshold:
go on. Above it: do not switch the flag on;** either bring forward the follow-up "Slot reconcile: plan before
locking rows (dry run)" (#411) or raise `SevenTv:ResyncIntervalSeconds` (a raise helps only the 54-byte part).


1. **Check the #406 precondition (read-only).** The UTF-8 name order of #403/#406 must be deployed, and no settled
   slot may exist yet while the flag is off:

   ```sh
   psql 'host=localhost port=15432 dbname=emotepurge user=emotepurge password=<PROD-PW>' -c 'BEGIN READ ONLY' \
    -c 'SELECT count(*) FILTER (WHERE NOT "SeedUnsettled") AS own, count(*) FILTER (WHERE NOT "SeedUnsettled" AND NOT "IsArchived") AS own_active FROM "EmoteSlots"' \
    -c 'ROLLBACK'
   ```

   `own = 0` is what counts. (PR #406 adds a second query for active own slots whose names straddle the UTF-16/UTF-8
   boundary; it filters on own active slots and therefore returns no row when `own = 0`.) Anything else: stop and
   compare the names by hand under both orders.
2. **Measure before (read-only).** Fix a date `D0` (the UTC date of the measurement; do not measure between 23:55 and
   00:05 UTC) and write the result of each population below to a file, **as id lists** (settle ids; unchanged ids with
   `md5(s::text)`; all slots with `md5(s::text)`), plus `pg_current_wal_lsn()` with the time and the
   number of reconcile targets (the emote rows of the active sets of active channels, which one tick locks).
3. **Back up** with `scripts/backup-postgres.sh`.
4. **Stop worker and api** (both, before either starts with the flag on); `SELECT count(*) FROM pg_stat_activity WHERE datname = 'emotepurge' AND pid <> pg_backend_pid();` returns 0 (Npgsql leaves `application_name` empty, so a filter on `EmotePurge%` matches nothing; count by database and leave out your own psql session).
5. **Set** `SEVENTV_SLOT_RECONCILE_ENABLED=true` in your stack's environment and bring both up together. Note the time.
6. **Check the effective configuration in both containers**, not the stack setting: `printenv SevenTv__SlotReconcile__Enabled`
   in the api container and in the worker container must print `true`. Anything else: stop and correct before going on.
7. **Verify within five minutes**, against the populations below:
   - the **settle population** has no unsettled seed left, except channels whose worker log says
     `settle deferred: v4 dates missing for N emotes` (not a lasting state; if it has not cleared after three ticks, investigate that channel before going on);
   - the **unchanged population**, bound to the seed ids of the measurement before (see "Populations"): every id is
     byte-equal, except seeds whose classification turned, which are listed with the reason;
   - the **preservation population** is exact;
   - an emote under two aliases now shows two cards on the usage page, the old total on the original alias and a small
     number on the new one. Every query for "active slots" or for emotes with more than one slot filters
     `NOT "SeedUnsettled"` as well, because unsettled seeds of other sets are not archived. Count:
     `SELECT count(*) FROM (SELECT "EmoteId" FROM "EmoteSlots" WHERE NOT "IsArchived" AND NOT "SeedUnsettled" GROUP BY 1 HAVING count(*) > 1) t;`
     (3 for `handofblood` in the acceptance run);
   - the log line "<channel>: N active emotes are not counted until their unsettled seed of the active set is settled."
     is gone: at 0 the worker logs instead "<channel>: every active emote with a slot is counted again — no unsettled
     seed of the active set is left." (except deferred channels);
   - today's counts are growing: count the rows of today before and after a few minutes
     (`SELECT count(*), sum("UseCount") FROM "UsageStats" WHERE "Date" = '<D0>';`, with `D0` the current UTC date), and
     the worker log has no line "Usage flush failed" and no line "Usage flush has failed" (a successful flush logs
     nothing; `usage.flushed` is a Redis live event, not a log line).
8. **Day 1 (logs, read-only):** `AmbiguousDelta` reasons per kind (only with the EventAPI on; `seed-of-active-set`
   only at the start, `rename-with-siblings` is the common lasting one); WAL over ten ticks against the value before;
   `/totals` latency on the largest channel; the first real delete run of a slot card sends `alias` and `entries`, and
   `sync-deleted` answers 200; the leave observation of an emote removed after the 30-minute window.

**Populations.** Every comparison names its population; do not widen one:

- **Settle population:** unsettled seeds with usage rows of the active set of an active channel whose first sync after
  the switch **succeeded** (`LastSyncFailureReason` empty, `LastSyncedAtUtc` after the switch) and whose emote is
  active afterwards, i.e. present in the live set. Only here "unsettled → 0" is required. The count (this is the
  tested form; the acceptance run read 788 before and 0 after):

  ```sql
  SELECT count(*) FROM "EmoteSlots" s
  JOIN "Emotes" e ON e."Id" = s."EmoteId" JOIN "Channels" c ON c."Id" = e."ChannelId"
  WHERE s."SeedUnsettled" AND c."IsBotActive" AND NOT e."IsArchived"
    AND EXISTS (SELECT 1 FROM "UsageStats" u WHERE u."SlotId" = s."Id" AND u."EmoteSetId" = c."ActiveEmoteSetId");
  ```

  Right after the switch, add the channel condition for the "after" reading: `AND c."LastSyncFailureReason" IS NULL
  AND c."LastSyncedAtUtc" > '<UTC time from step 5>+00'` (the column is `timestamptz`; without the `+00` the literal is
  read in the session's time zone). Channels that fail it are not in the population; name them
  and look at their worker log. Take the "before" reading just before stopping the processes (it can drift by a
  few seeds: 788 became 790 in the acceptance run because two emotes were counted for the first time).
- **Unchanged population:** unsettled seeds that are **not** in the settle population: seeds of emotes that are absent
  (archived, with historical rows in the active set; they stay unsettled on purpose and leave no deferral line),
  seeds of other sets, seeds of channels without `IsBotActive`. **The population is the list of ids from the
  measurement before, not the predicate evaluated again afterwards:** the predicate reads mutable parent state
  (`Emotes.IsArchived`, `Channels.IsBotActive`, `Channels.ActiveEmoteSetId`), and the first sync can flip it. An emote
  that left the live set between the two readings is archived by the sync (`ArchivedAt` set) and its unsettled seed is
  left standing, so it moves from the settle to the unchanged side of the predicate; an archived emote that came back
  is un-archived (`ArchivedAt` null, `LastEnteredSetAtUtc` set) and moves the other way. Count and checksum of the
  predicate would then differ without any defect. The rules, per id:
  - an id that was **unchanged before** is byte-equal now (`md5(s::text)` per id); the only exception is a seed whose
    parent is settle-classified now (live emote, active channel, rows of the active set): it moved inward and may be
    settled;
  - an id that was in the **settle population before** and is still byte-equal (not settled) must have left the settle
    classification (emote no longer live or channel inactive: moved outward, nothing to settle) or belong to a
    deferred channel; a seed that is byte-equal, still settle-classified and not deferred is a failed settle.

  Before (in the stopped window, with the settle ids and the all-slots file of step 2):

  ```sh
  psql "$C" -X -q -v ON_ERROR_STOP=1 -At -F ' ' > unchanged_vorher.txt <<'SQL'
  BEGIN READ ONLY;
  SELECT s."Id", md5(s::text) FROM "EmoteSlots" s
  JOIN "Emotes" e ON e."Id" = s."EmoteId" JOIN "Channels" c ON c."Id" = e."ChannelId"
  WHERE s."SeedUnsettled"
    AND NOT (c."IsBotActive" AND NOT e."IsArchived"
             AND EXISTS (SELECT 1 FROM "UsageStats" u WHERE u."SlotId" = s."Id" AND u."EmoteSetId" = c."ActiveEmoteSetId"))
  ORDER BY s."Id" COLLATE "C";
  ROLLBACK;
  SQL
  ```

  After, take `slots_nachher.txt` with the same statement as the all-slots file (`SELECT s."Id", md5(s::text) FROM
  "EmoteSlots" s`), then compare on the workstation and let the database explain each id that differs; nothing is
  written on production (the ids go in as an array literal):

  ```sh
  LC_ALL=C sort slots_nachher.txt > n.txt
  LC_ALL=C comm -23 unchanged_vorher.txt n.txt | cut -d' ' -f1 > a_ids.txt     # unchanged before, differs or gone now
  LC_ALL=C sort slots_vorher.txt | grep -F -f settle_ids_vorher.txt | LC_ALL=C comm -12 - n.txt | cut -d' ' -f1 > b_ids.txt   # settle before, still byte-equal
  for g in A B; do
  psql "$C" -X -v ON_ERROR_STOP=1 -v grp=$g -v ids="{$(paste -sd, ${g,,}_ids.txt)}" <<'SQL'
  BEGIN READ ONLY;
  SELECT CASE WHEN s."Id" IS NULL THEN 'DEFECT: slot gone'
              WHEN :'grp' = 'A' AND t.settle_class_now THEN 'explained: moved inward (parent live again)'
              WHEN :'grp' = 'A' THEN 'DEFECT: changed without a settle classification'
              WHEN t.settle_class_now THEN 'NOT SETTLED: fine only for a deferred channel'
              ELSE 'explained: moved outward (parent archived or channel inactive)' END AS verdict,
         :'grp' AS grp, i.id, ch."ChannelName", e."Name" AS emote, s."SeedUnsettled" AS unsettled_now,
         e."IsArchived", e."ArchivedAt", e."LastEnteredSetAtUtc", ch."IsBotActive", ch."ActiveEmoteSetId", t.settle_class_now
  FROM unnest(:'ids'::text[]) AS i(id)
  LEFT JOIN "EmoteSlots" s ON s."Id" = i.id
  LEFT JOIN "Emotes" e ON e."Id" = s."EmoteId"
  LEFT JOIN "Channels" ch ON ch."Id" = e."ChannelId"
  LEFT JOIN LATERAL (SELECT ch."IsBotActive" AND NOT e."IsArchived"
                            AND EXISTS (SELECT 1 FROM "UsageStats" u WHERE u."SlotId" = s."Id" AND u."EmoteSetId" = ch."ActiveEmoteSetId") AS settle_class_now) t ON true
  ORDER BY 1, i.id;
  ROLLBACK;
  SQL
  done
  ```

  Required: no row whose verdict starts with `DEFECT`; `NOT SETTLED` only for channels with a deferral line in the
  worker log (same count); the `explained` rows are listed in the report with their channel (they are the emotes that
  entered or left the live set between the two readings). Tested on a copy of the development database with a vanished
  emote (outward), a returning emote (inward) and a changed seed outside the settle population (reported as `DEFECT`).
  The old count and checksum of the predicate may stay as a summary but are no longer the check: they differ whenever a
  seed moves between the sides. For a stricter check, diff the whole table: only settle-population seeds and newly
  created slots may differ (791 changed rows and 172 new ones in the acceptance run, nothing else).

- **Preservation population:** `UsageStats` rows with `"Date" < D0`. Per `("EmoteId", "EmoteSetId")` the row count and
  the sums of `UseCount`, `BotUseCount` and `SharedChatUseCount`, before and after, must be equal (three counters per
  pair). The contract is per `(EmoteId, EmoteSetId)`. The per-slot form is the stricter second check: seeds keep
  their slot id when settled in place, so it was equal in the acceptance run as well; a difference there that
  the per-pair form does not show is a seed that moved its rows onto an existing target and needs a look:

  ```sql
  SELECT "EmoteId", "EmoteSetId", count(*), sum("UseCount"), sum("BotUseCount"), sum("SharedChatUseCount")
  FROM "UsageStats" WHERE "Date" < '<D0>' GROUP BY 1, 2 ORDER BY 1, 2;

  SELECT "SlotId", "EmoteSetId", count(*), sum("UseCount"), sum("BotUseCount"), sum("SharedChatUseCount")
  FROM "UsageStats" WHERE "Date" < '<D0>' GROUP BY 1, 2 ORDER BY 1, 2;
  ```

  The flush only writes today's row, the backfill is off, and retention deletes `UsageStats` rows only through a channel
  cascade (a channel removed during the check is dropped from the comparison and named). Today's growth (`"Date" = D0`)
  is watched separately and not compared.

**Rollback (phase 1).** If the backfill was switched on after phase 1, take it down **first**, in the order of
admission: stop the api (a temporary lock only, it closes the enqueue while you drain), empty the open runs (cancel them
or close them with the statement of "Rolling back" under "Chat-log backfill", step 5), and with both processes stopped
count the open runs and the seeds without rows (steps 3 and 4 above): both must be 0. Then, **before any process
starts with the slot flag off**, set `CHAT_LOG_BACKFILL_ENABLED=false` in the stack environment (it reaches api and
worker; stopping the api is not enough, because the enqueue endpoint checks only `ChatLogBackfill:Enabled`, so an api
restarted with the backfill flag still true would accept runs again while the slot flag is off). Only then switch the
slot flag off: stop worker and api; set `SEVENTV_SLOT_RECONCILE_ENABLED=false`; bring both up; check with `printenv` in
both containers that `SevenTv__SlotReconcile__Enabled` is `false` **and** `ChatLogBackfill__Enabled` is `false`. The backfill stays off as long as
the slot flag is off (admission order above), so nothing is enqueued while the flag is off. The numbers
stay right: slots stay settled, the flag-off counting writes to the oldest slot with rows of the (emote, set) pair and
the readers sum per emote. The slot inventory goes stale while off and heals on the next run with the flag on, by the
add date. One consequence: with the flag on, two slots of one emote can have a row on the same day, so the `Down` of
the usage-key migration (M2) and of the snapshot-key migration (M3) need their collapse statements first, as described
below; do not expect a lossless `Down` after a phase with the flag on. This rollback exists only while the running
image still reads the flag; a rollback to such an image after part B is "Upgrade and rollback" point 3.

**Known limits** (accepted for the switch-on; documented so they are not rediscovered as bugs):

- Re-adding an entry whose slot is still active on our side (a delete report that never succeeded and a restore after
  it, a lagging 7TV REST, a fan-out entry without a slot id in a channel where the set is active) yields a new slot at
  0; the old slot is archived and keeps its history, but the card does not continue it.
- `/totals` and `/series` read the slot snapshot and the aggregates in separate read-committed statements: a settle or
  rebind that commits in between can show one emote with 0 uses in a single response; the next response is right. Follow-up: #412.
- A report that fans out into a channel holding only a seed of the emote, or only archived slots, loses its leave inside
  the credibility window.
- The write-ahead-log cost of the 60-second tick (a row lock on every reconcile target, also when nothing changes) is
  carried while the locked-row count stays below the threshold of the WAL check above; compare the measured WAL with
  the figure before the switch. The follow-up #411 (plan before locking) removes it.

### Sweeping row-less unsettled seeds (#379, part B)

Run this once, after an image from part B runs (admission order above done). On production that is after
phase 2, on any other database after its update. The flag-off path of the images before part B created unsettled seeds
(`"SeedUnsettled"`) for active emotes; some of them never received a usage row and are inert now (no numbers, no cards, no 409). The sweep
deletes exactly those, in every set and for every `Source`. Unsettled seeds that carry rows and settled empty seeds
stay, and so does a seed that the snapshot of a queued, running or paused backfill run points at: an overlooked run
(see "Fail-closed for an overlooked run" above) must keep failing closed instead of losing counts silently when its
seed is gone. The admission order still comes first and leaves no active run, so on a correctly prepared database
that conjunct changes nothing; if the sweep spared a seed, run it again after the run has ended. The only foreign key on `"EmoteSlots"` is `"UsageStats"."SlotId"`, so nothing cascades; a snapshot row of a
finished backfill run may keep pointing at a deleted slot, which is harmless. The expected count on production is 0.
Run it in one transaction, note the first number, and check that the second is 0 (`psql "$C"` as above):

```sql
BEGIN;
SELECT count(*) FROM "EmoteSlots" s
WHERE s."SeedUnsettled" AND NOT EXISTS (SELECT 1 FROM "UsageStats" u WHERE u."SlotId" = s."Id")
  AND NOT EXISTS (
      SELECT 1 FROM "ChatLogBackfillRunEmotes" re JOIN "ChatLogBackfillRuns" r ON r."Id" = re."RunId"
      WHERE re."SlotId" = s."Id" AND r."Status" IN ('queued', 'running', 'paused'));
DELETE FROM "EmoteSlots" s
WHERE s."SeedUnsettled" AND NOT EXISTS (SELECT 1 FROM "UsageStats" u WHERE u."SlotId" = s."Id")
  AND NOT EXISTS (
      SELECT 1 FROM "ChatLogBackfillRunEmotes" re JOIN "ChatLogBackfillRuns" r ON r."Id" = re."RunId"
      WHERE re."SlotId" = s."Id" AND r."Status" IN ('queued', 'running', 'paused'));
SELECT count(*) FROM "EmoteSlots" s
WHERE s."SeedUnsettled" AND NOT EXISTS (SELECT 1 FROM "UsageStats" u WHERE u."SlotId" = s."Id")
  AND NOT EXISTS (
      SELECT 1 FROM "ChatLogBackfillRunEmotes" re JOIN "ChatLogBackfillRuns" r ON r."Id" = re."RunId"
      WHERE re."SlotId" = s."Id" AND r."Status" IN ('queued', 'running', 'paused'));
COMMIT;
```

The statements are `EmoteSlotRollbackSql.CountRowlessUnsettledSeedsSql` and
`EmoteSlotRollbackSql.SweepRowlessUnsettledSeedsSql`; keep both texts identical.

### Usage key switch (M2, #373)

From #373 on, usage is counted per slot: the flush writes `UsageStats.SlotId` and upserts on
`(SlotId, EmoteSetId, Date)`; it never writes a row without a slot. The migration
`SwitchUsageStatsToSlotKey` (M2) first gives every row still without a slot the slot of its
(emote, set) pair — rows that images from before #373 wrote after `AddEmoteSlots` — then makes
`UsageStats.SlotId` NOT NULL and swaps the unique key from `(EmoteId, EmoteSetId, Date)` to
`(SlotId, EmoteSetId, Date)`; the emote index stays as a non-unique index. It refuses to run, and
changes nothing, if a check fails: a row without a slot after the attach step, a row on a slot of
another emote, two unsettled seeds carrying rows of the same (emote, set), an unsettled seed carrying
rows of two sets, or a queued, running or paused backfill run with a snapshot row without a slot.

Every image from #373 on needs M2 (api and worker refuse to start with a pending migration). **Never
run an image from before #373 against a database with M2**: its flush targets the old unique key, which
no longer exists, so every flush fails. The slot flag of the images before part B is independent of M2; from part B on
there is no flag.

**Window**, short, with the first deploy that contains #373:

1. Announce it outside big streams. Stop **worker and api**; `SELECT count(*) FROM pg_stat_activity WHERE datname = 'emotepurge' AND pid <> pg_backend_pid();` returns 0 (Npgsql leaves `application_name` empty, so a filter on `EmotePurge%` matches nothing; count by database and leave out your own psql session).
2. Back up with `scripts/backup-postgres.sh`.
3. Precondition: `SELECT count(*) FROM "ChatLogBackfillRuns" WHERE "Status" IN ('queued', 'running', 'paused');`
   returns 0. Otherwise cancel those runs first (see "Chat-log backfill"); M2 would abort on them.
4. Measure the window: `SELECT count(*) FROM "UsageStats";` and
   `SELECT count(*) FROM "UsageStats" WHERE "SlotId" IS NULL;` (the rows the attach step has to place).
5. Tunnel to the database as described under "Prod-Migration" in `CLAUDE.md`, then list:

   ```sh
   dotnet ef migrations list --project src/EmotePurge.Infrastructure --startup-project src/EmotePurge.Api \
     --connection 'Host=localhost;Port=15432;Database=emotepurge;Username=emotepurge;Password=<DB-PASSWORD>;Command Timeout=600'
   ```

   Expect exactly `20261012111509_SwitchUsageStatsToSlotKey` as `(Pending)`. More than that means the database is
   behind by more than this release: review those migrations first.
6. Apply it, naming the target:

   ```sh
   dotnet ef database update 20261012111509_SwitchUsageStatsToSlotKey --project src/EmotePurge.Infrastructure \
     --startup-project src/EmotePurge.Api \
     --connection 'Host=localhost;Port=15432;Database=emotepurge;Username=emotepurge;Password=<DB-PASSWORD>;Command Timeout=600'
   ```

   `Command Timeout=600` because the attach and the index rebuild run as single statements over the
   whole table. The migration takes `ACCESS EXCLUSIVE` on `UsageStats` with a 5-second
   `lock_timeout`; a lock timeout means a session is still open (step 1).
7. `migrations list` again: nothing pending. Note the time (`SELECT now();`), then bring **both new
   images up together**.
8. Check within five minutes: no flush errors in the worker log, `usage.flushed` events, today's row
   count grows (`SELECT count(*) FROM "UsageStats" WHERE "Date" = current_date;`), and only a few new
   seeds (`SELECT count(*) FROM "EmoteSlots" WHERE "SeedUnsettled" AND "LastSyncedAt" > '<time from step 7>';`
   — one per (emote, set) counted for the first time). Take the time after `database update`, not
   the window start: M2's attach step also creates seeds, stamped with the migration's time, for the
   pairs first counted between `AddEmoteSlots` and M2 (the rows without a slot from step 4), and those
   are expected however many there are.

**Rollback.** M2's `Down` is lossless only while at most one slot per (emote, set) carries rows, which holds on a
database that never ran the slot behaviour. After a phase with the slot behaviour on (every database that runs an image
from part B, and production since 2026-10-13) it is the normal case, not an edge case, that two slots of one emote
counted on the same day: **run the collapse statement below before `Down`.** Stop worker and api, back up, then

```sh
dotnet ef database update 20261011184206_AddEmoteSlots --project src/EmotePurge.Infrastructure \
  --startup-project src/EmotePurge.Api \
  --connection 'Host=localhost;Port=15432;Database=emotepurge;Username=emotepurge;Password=<DB-PASSWORD>;Command Timeout=600'
```

and bring up the images from before #373. Slot ids and the seeds created since stay; the rows the old
images write without a slot are attached again by a later M2. `Down` refuses while an
(emote, set, day) has more than one row — two slots of one emote counted on the same day, which the slot behaviour
produces. Then run the collapse statement first, in one transaction, and repeat
`Down`; it keeps the row of the oldest slot (earliest `AddedAt`, then name, ordinal) and sums the three
counters onto it:

```sql
WITH ranked AS (
    SELECT u."Id",
           ROW_NUMBER() OVER w AS rn,
           COUNT(*) OVER g AS cnt,
           SUM(u."UseCount") OVER g AS use_sum,
           SUM(u."BotUseCount") OVER g AS bot_sum,
           SUM(u."SharedChatUseCount") OVER g AS shared_sum,
           MIN(u."Source") OVER g AS min_source
    FROM "UsageStats" u
    LEFT JOIN "EmoteSlots" s ON s."Id" = u."SlotId"
    WINDOW g AS (PARTITION BY u."EmoteId", u."EmoteSetId", u."Date"),
           w AS (g ORDER BY s."AddedAt" ASC NULLS LAST, s."Name" COLLATE "C" ASC NULLS LAST,
                            u."SlotId" ASC NULLS LAST, u."Id")
),
updated AS (
    UPDATE "UsageStats" t
    SET "UseCount" = r.use_sum,
        "BotUseCount" = r.bot_sum,
        "SharedChatUseCount" = r.shared_sum,
        "Source" = r.min_source
    FROM ranked r
    WHERE t."Id" = r."Id" AND r.rn = 1 AND r.cnt > 1
    RETURNING t."Id"
)
DELETE FROM "UsageStats" t
USING ranked r
WHERE t."Id" = r."Id" AND r.rn > 1;
```

The statement is `EmoteSlotRollbackSql.CollapseUsageStatsSql`; keep both texts identical.

### Backfill snapshot key (M3, #375)

From #375 on, the snapshot of a backfill run is keyed per slot: the migration
`SwitchBackfillSnapshotToSlotKey` (M3) makes `ChatLogBackfillRunEmotes.SlotId` NOT NULL and swaps the
primary key from `(RunId, EmoteId)` to `(RunId, SlotId)`, so a run can hold one snapshot row per set
entry (two aliases of one emote are two rows). The index on `(RunId, SevenTvEmoteId)` stays. It runs in
one transaction and takes `ACCESS EXCLUSIVE` on the snapshot table with a 5-second `lock_timeout`; an
abort changes nothing.

Rows without a slot only exist in runs enqueued before #373. M3 **refuses** while a queued, running or
paused run has one (cancel those runs, then repeat). A finished run's row without a slot is attached to
the slot of its emote that carries usage rows of the run's set — the oldest one (earliest `AddedAt`,
then name, ordinal), which is where the run's imported rows are — and keeps `CreatedSlot` false. If no
slot of the emote carries rows of that set, the run never wrote anything for the emote and the row is
deleted; no seed is created for it. A deleted row's `CreatedRow` is lost with it, so a placeholder it
marked stays behind in step 3 of "Rolling back" under "Chat-log backfill", like the placeholders of a
run that retention already removed. The migration reports both counts as a notice.

Images from before #375 keep working against a database with M3: they write one snapshot row per emote,
always with a slot, which fits the new key. Every image from #375 on needs M3 (api and worker refuse to
start with a pending migration).

**Window**, short and of its own, with the first deploy that contains #375:

1. Announce it. Stop **worker and api**; `SELECT count(*) FROM pg_stat_activity WHERE datname = 'emotepurge' AND pid <> pg_backend_pid();` returns 0 (Npgsql leaves `application_name` empty, so a filter on `EmotePurge%` matches nothing; count by database and leave out your own psql session).
2. Back up with `scripts/backup-postgres.sh`.
3. Precondition: `SELECT count(*) FROM "ChatLogBackfillRuns";` and
   `SELECT count(*) FROM "ChatLogBackfillRunEmotes";` both return 0 on production (the backfill has never
   been switched on there). If not, stop and look first: the rule above is meant for development
   databases.
4. Tunnel to the database as described under "Prod-Migration" in `CLAUDE.md`, then list:

   ```sh
   dotnet ef migrations list --project src/EmotePurge.Infrastructure --startup-project src/EmotePurge.Api \
     --connection 'Host=localhost;Port=15432;Database=emotepurge;Username=emotepurge;Password=<DB-PASSWORD>;Command Timeout=600'
   ```

   Expect exactly `20261013092051_SwitchBackfillSnapshotToSlotKey` as `(Pending)`. More than that means the database
   is behind by more than this release: review those migrations first.
5. Apply it, naming the target:

   ```sh
   dotnet ef database update 20261013092051_SwitchBackfillSnapshotToSlotKey --project src/EmotePurge.Infrastructure \
     --startup-project src/EmotePurge.Api \
     --connection 'Host=localhost;Port=15432;Database=emotepurge;Username=emotepurge;Password=<DB-PASSWORD>;Command Timeout=600'
   ```

   A lock timeout means a session is still open (step 1).
6. `migrations list` again: nothing pending. Bring **both new images up together**; the slot flag and
   the backfill stay as they were.
7. Check: `GET /api/health` answers 200, the worker logs `Chat-log backfill disabled.` (with the backfill
   off) and flushes as before.

**Rollback.** Going back to the images from before #375 needs no `Down` (see above) as long as every
run has one snapshot row per emote, which holds for runs that an image before part B enqueued with the flag off. To revert
the migration itself, stop worker and api, back up, then

```sh
dotnet ef database update 20261012111509_SwitchUsageStatsToSlotKey --project src/EmotePurge.Infrastructure \
  --startup-project src/EmotePurge.Api \
  --connection 'Host=localhost;Port=15432;Database=emotepurge;Username=emotepurge;Password=<DB-PASSWORD>;Command Timeout=600'
```

Rows that `Up` deleted do not come back. `Down` refuses while a run holds more than one row of an emote
— one per slot, which every enqueue since the slot behaviour is on produces (all of them from part B). Then run the collapse statement
first, in one transaction, and repeat `Down`; per run and emote it keeps the row of the oldest slot
(earliest `AddedAt`, then name, ordinal) and sets `CreatedRow` on it if any row of the emote had it, so
step 3 of the backfill rollback still finds the placeholders the run created:

```sql
WITH ranked AS (
    SELECT e.ctid AS row_id,
           ROW_NUMBER() OVER w AS rn,
           BOOL_OR(e."CreatedRow") OVER g AS any_created_row
    FROM "ChatLogBackfillRunEmotes" e
    LEFT JOIN "EmoteSlots" s ON s."Id" = e."SlotId"
    WINDOW g AS (PARTITION BY e."RunId", e."EmoteId"),
           w AS (g ORDER BY s."AddedAt" ASC NULLS LAST, s."Name" COLLATE "C" ASC NULLS LAST,
                            e."SlotId" ASC NULLS LAST)
),
updated AS (
    UPDATE "ChatLogBackfillRunEmotes" t
    SET "CreatedRow" = true
    FROM ranked r
    WHERE t.ctid = r.row_id AND r.rn = 1 AND r.any_created_row AND NOT t."CreatedRow"
    RETURNING t."RunId"
)
DELETE FROM "ChatLogBackfillRunEmotes" t
USING ranked r
WHERE t.ctid = r.row_id AND r.rn > 1;
```

The statement is `EmoteSlotRollbackSql.CollapseBackfillSnapshotSql`; keep both texts identical.

## Wish emotes

Wishes (a channel asks for a 7TV emote to stay in its set for a limited time) are the backend core of
epic #481. Child 1 ships the data model, the reconcile against the channel's slots, the retention periods
and the `/api/channels/{channelName}/wishes` routes, child 2 the expiry run, child 3 the manager UI and child 6
the chat capture (see "Chat capture" below). The bot mode (child 4, backend) is described under "Bot account"
below; its manager UI (child 5) is not built yet.

- **Switch:** `Wishes:Enabled` (environment variable `WISHES_ENABLED`, default `false`). Set it on **both**
  the api and the worker: the api answers the wish routes with 404 `wishes_disabled` while it is off, and
  the worker's sync runs the wish reconcile only when it is on. Keep it off on production until the whole
  epic is released.
- **Migration:** `AddWishes` is additive (two new tables, no change to an existing one). Apply it by hand
  **before** the images, like every migration (see the tunnel recipe in the repository `CLAUDE.md`): run
  `dotnet ef migrations list` first, which must show exactly `AddWishes` as pending (with child 6 on top
  see "Chat capture": two pending migrations), then `dotnet ef database update`, then `list` again. The
  migration guard at startup fails fast if it is missing.
- **Rollback:** switch it off. The tables stay and do not disturb an older image. Once a channel has switched the bot
  mode on this is no longer enough for an image downgrade: see "Rollback" under "Bot account".
- **Expiry run (child 2, #484):** `WishExpiryWorker` waits one minute after start and then, once per
  `Wishes:ExpiryIntervalMinutes` (environment variable `WISHES_EXPIRY_INTERVAL_MINUTES`, default 15, valid
  1 to 1440, worker only), decides every `active` wish whose expiry has passed: it presents the wish to the
  channel's managers (state `presented`, with a reason such as `expired`, `protected` or `coverage_gap`) and
  writes exactly one `wish.due` audit entry per expiry (actor "system"; details `wishId`, `outcome`,
  `expiresAtUtc`). With `Wishes:Enabled=false` it logs one line and ends. It does not wait for the boot
  recovery, and two worker containers at once are safe (the second skips what the first holds).
- **The run never writes to 7TV.** Presenting only changes the wish row and announces `wish.changed`; no
  emote is removed and no set is touched. Removal by the bot is a separate pass of `BotAccountWorker` (see "Bot
  account"); with the bot account off the availability is "never available" and every due wish is presented.
- **Provisional starts are held back, then only presented.** A wish whose start is only the provisional
  EventAPI date is not decided while the channel's last full sync is younger than 24 hours and the expiry
  lies less than 24 hours back. After that it is presented with the reason `unconfirmed_start` and never
  queued for removal ("presented, never queued"), because the date could be wrong.
- **Known limit (RR1):** a worker outage inside the usage window goes unnoticed: the run has no gap table for
  it, so a popular emote can be judged unprotected. This matters for bot-mode channels, where an
  unprotected verdict can lead to a queued removal; in a manual channel the outcome is a presented wish, a reminder.
- **A threshold change drops queued removals.** Changing a channel's protection threshold counts as a
  decision: it raises the `DecisionVersion` of the channel's `active` wishes and discards a queued removal
  (only a bot-mode channel has any), so a removal queued under the old rule is never executed under the new one.
  Changing only duration or lead does not.
- **Late decisions keep the missed deadline.** `extend`, `keep`, `close` and `complete-removal` on an overdue
  wish add `previousExpiresAtUtc` to their own audit entry (`wish.extend`, `wish.keep`, `wish.close`,
  `wish.remove`), so a deadline the run never saw still counts in the pilot measurement.
- **Retention:** the wish periods are listed under "Data retention" below; they apply only with
  `Retention:Enforce=true`.

### Chat capture (child 6, #486)

Channel-point redemptions that ask the viewer for a text are read from the anonymous chat connection (the
IRC tag `custom-reward-id`). A manager teaches the channel a reward in the settings tab ("learn": the next
redemption within ten minutes becomes the candidate), and from then on every redemption of that reward
becomes an open wish (`pending`) that the reconcile links to a set entry by emote id or alias, or that the
manager approves, rejects or unlinks. Nothing here writes to 7TV.

- **Switch:** `Wishes:Capture:Enabled` (environment variable `WISHES_CAPTURE_ENABLED`, default `false`,
  mapped on **api and worker** in both compose files). It has an effect only together with `WISHES_ENABLED`,
  and it needs the **same value on api and worker**: each process reads its own environment.
  - **The worker decides the capture.** With the worker on and the api off, redemptions of known rewards are
    still captured and the open wishes show in the work list, but the reward block of the settings tab and
    its routes (404 `wish_capture_disabled`) are gone. With the api on and the worker off, the block is
    there and nothing is captured; it warns "capture looks stopped" when the worker's life stamp is older
    than three minutes or missing.
  - **Where to see the state:** the worker logs one line at start, `Wish capture is enabled.` or `Wish capture
    is disabled (Wishes:Enabled=..., Wishes:Capture:Enabled=...); housekeeping keeps running.`, and
    `/admin/monitoring` has a section "Wunsch-Erfassung" fed by the worker's health snapshot and the api's
    own value. It shows a warning when the two disagree, an "unknown" marker when the worker sends no value
    (an older worker) while the api is on, and **no row at all while neither side is on**.
  - **Switching on:** migration first (below), then the images, then set the variable and recreate the
    worker, then the api, so the settings block never appears before something is listening.
  - **Switching off or rolling back the switch:** set the variable to `false` on the **worker first, then on
    the api**, and recreate each. After a partial change (one service recreated, the other not) recreate
    **both** and check the worker's start line and `/admin/monitoring` again; the worker is authoritative.
- **Migration:** `AddWishCapture` is additive (new columns that are nullable or have a default, six new
  tables; no existing column changes) and, like `AddWishes`, is applied by hand **before** the images: tunnel
  as in the repository `CLAUDE.md`, `dotnet ef migrations list`, `dotnet ef database update`, `list` again.
  The image from before child 6 keeps running against the new schema. **On production `AddWishes` is
  probably still pending, so `list` shows two pending migrations (`AddWishes`, `AddWishCapture`); both are
  additive and one `update` applies them in order.**
- **The housekeeping tick runs even with everything off.** The last hosted service, `WishCaptureWorker`,
  runs a tick every minute whatever the switches say: it deletes expired learning rows and capture receipts
  older than seven days and, on its first tick and every fifteenth minute, expires open wishes that waited
  longer than the channel's `PendingExpiryDays` (default 14, 1 to 90). It needs the migration; without it the
  worker warns at most once an hour per step. Only the draining of observations, the gap tracking and the
  life stamp depend on the switches. While the capture is on, the worker logs a line with counters only (never
  a login or a text) in each minute in which something happened.
- **Rolling back to an image from before child 6** is compatible with existing child-6 rows: an open wish
  carries the empty string, never NULL, in its three emote columns, so the old image reads it without
  failing. It is an interim state: the old image does not expire open wishes, does not clear the captured
  request text, and on a channel merge does not carry the loser's rewards, learning row, gaps and receipts over
  (they go with the loser's row).
- **Who sees capture data:** the reward routes and the redeemer fields (request text, requested name, reward
  label, login) are given out only while Twitch confirms the caller **by the channel's Twitch id** (the
  channel's owner, a global admin by id, or a moderator whose moderated-channel list holds that id). A
  channel row without a Twitch id shows none of it. An operator listed only in `Auth:AdminTwitchLogins` sees
  no capture data; list the operator in `Auth:AdminTwitchUserIds`.
- **Retention of the capture data:** the request text, the requested name, the IRC message id, the
  requester's login and id on a wish are cleared 30 days after the wish ended (a wish that was never active
  at the latest 120 days after creation; only with `Retention:Enforce=true`, see the table under "Data
  retention") and, at once and without that switch, by the account deletion, which also clears a learning
  candidate whose login equals the account's (matched by login because a candidate has no id). Handled by the
  housekeeping tick, independent of `Retention:Enforce`: the capture receipts (channel, IRC message id and
  time, no content) are deleted after seven days, the learning row and its candidate after ten minutes, and
  an open wish is set to `expired` after `PendingExpiryDays` (its personal fields then follow the 30-day rule
  above). Capture gaps are deleted 30 days after they ended (with `Retention:Enforce=true`). All of it goes with the channel's
  purge.
- **The gaps are an approximation, not a measurement.** A stretch in which the worker was not listening (a
  chat disconnect, a worker restart, a channel not yet joined) is recorded with an accuracy of about one
  tick or one rejoin round; after a silently stalled connection the gap can come out up to about two minutes too
  short, and one shorter than a minute is dropped. The settings tab lists those of the last 14 days as an
  indication of where a redemption may have gone unseen, not as proof of completeness.
- **Only rewards with a required text input are recognized.** A reward without a text produces no chat line,
  so it cannot be captured. Deleting a reward on Twitch and creating it again gives it a new id, and
  switching the text input off ends the chat lines: both stop the capture without any error, visible only
  as "last recognized" in the reward list. Teach the new reward again.
- **Per-viewer and per-channel limits:** at most `Wishes:Capture:MaxPendingPerRequester` open wishes per
  viewer (default 3, 1 to 50, no compose mapping; set it as `Wishes__Capture__MaxPendingPerRequester`) and
  200 per channel; a redemption refused at a limit is decided again if it comes back.
- **Before switching on in production:** the privacy notice is the operator's own Markdown outside the
  repository (`Legal:ContentPath`); checking that it covers the captured text, the redeemer's login and
  the retention periods above is the operator's step.

### Pilot measurement (a): overdue wishes decided in time

The pilot asks whether managers decide an expired wish within 24 hours. The figure is read from the audit
log only, after the fact; it needs no extra column. Definitions:

- **Due** is a pair (`wishId`, expiry). Sources are `expiresAtUtc` of `wish.due` and `previousExpiresAtUtc` of
  `wish.extend`, `wish.keep`, `wish.close` and `wish.remove`. The same pair from several entries counts once;
  two expiries of one wish (extended, expired again) are two pairs.
- **Cohort:** due pairs whose expiry lies in the observation window (the expiry, not the time of an entry).
- **Mature:** expiry plus 24 hours is not after the evaluation time. Immature pairs are in neither count.
- **Done:** the wish has a `wish.extend`, `wish.keep`, `wish.remove`, `wish.close`, `wish.botRemove` or `wish.botRemoveRequest` entry after the expiry
  and at most 24 hours after it (exactly 24 hours counts). The clock starts at the expiry, never at `wish.due`.
  Since child 4 the list also holds `wish.botRemove` (the bot's removal, with `previousExpiresAtUtc` when overdue) and
  `wish.botRemoveRequest` (a manager's "have the bot remove it").
- **Late:** mature, not done, and either the earliest `wish.due` is more than 24 hours after the expiry or
  there is none (known only through a decision with `previousExpiresAtUtc`). Late pairs stay in the
  denominator and are reported separately, so a worker outage can be told from slow managers.
- **Known limit:** an overdue wish the run never saw that is removed **outside** Emote Purge (reconcile to
  `removed_externally`) or ended by a channel merge (`merged`) leaves neither `wish.due` nor a decision and is
  missing from the denominator. Count those by hand from the wish table.

Run it with `psql`, filling the three timestamps (observation window start and end, evaluation time). The
first query returns denominator, numerator, quote and the late count; the second returns the misses
(`wishId`, expiry, late flag) for the manual count and shares the `WITH` chain of the first (everything up to
`judged`).

```sql
WITH params AS (
  SELECT :'obs_from'::timestamptz AS obs_from,
         :'obs_to'::timestamptz   AS obs_to,
         :'eval_at'::timestamptz  AS eval_at
),
sources AS (
  SELECT (a."DetailsJson"->>'wishId')::bigint AS wish_id,
         (a."DetailsJson"->>'expiresAtUtc')::timestamptz AS expiry,
         a."OccurredAtUtc" AS due_at
  FROM "AuditLogEntries" a
  WHERE a."Action" = 'wish.due'
  UNION ALL
  SELECT (a."DetailsJson"->>'wishId')::bigint,
         (a."DetailsJson"->>'previousExpiresAtUtc')::timestamptz,
         NULL
  FROM "AuditLogEntries" a
  WHERE a."Action" IN ('wish.extend', 'wish.keep', 'wish.close', 'wish.remove', 'wish.botRemove', 'wish.botRemoveRequest')
    AND a."DetailsJson" ? 'previousExpiresAtUtc'
),
dues AS (
  SELECT wish_id, expiry, min(due_at) AS first_due
  FROM sources
  GROUP BY wish_id, expiry
),
cohort AS (
  SELECT d.*
  FROM dues d, params p
  WHERE d.expiry >= p.obs_from AND d.expiry < p.obs_to
    AND d.expiry + interval '24 hours' <= p.eval_at
),
judged AS (
  SELECT c.wish_id, c.expiry,
         EXISTS (
           SELECT 1 FROM "AuditLogEntries" a
           WHERE a."Action" IN ('wish.extend', 'wish.keep', 'wish.remove', 'wish.close', 'wish.botRemove', 'wish.botRemoveRequest')
             AND (a."DetailsJson"->>'wishId')::bigint = c.wish_id
             AND a."OccurredAtUtc" > c.expiry
             AND a."OccurredAtUtc" <= c.expiry + interval '24 hours'
         ) AS done,
         (c.first_due IS NULL OR c.first_due > c.expiry + interval '24 hours') AS seen_late
  FROM cohort c
)
SELECT count(*) AS denominator,
       count(*) FILTER (WHERE done) AS numerator,
       round(100.0 * count(*) FILTER (WHERE done) / nullif(count(*), 0), 1) AS quote_percent,
       count(*) FILTER (WHERE NOT done AND seen_late) AS late
FROM judged;
```

```sql
-- same WITH chain as above up to and including "judged", then:
SELECT wish_id, expiry, seen_late AS late
FROM judged WHERE NOT done ORDER BY wish_id, expiry;
```

Invoke with `psql -v obs_from=2026-11-01T00:00Z -v obs_to=2026-11-10T00:00Z -v eval_at=2026-11-10T12:00Z`.
Checked on 2026-11-18 against a scratch database with eleven hand-seeded cases (on time; late seen; exactly
24 h and plus a minute; immature; duplicate entries; two expiries of one wish; a decision before the expiry;
an expiry outside the window; late and early decisions known only through `previousExpiresAtUtc`; the same
pair from both sources): 11 of 11 gave the expected counts (denominator 11, numerator 6, late 2).

## Bot account

The bot account (#487, wish emotes child 4) is the project's own 7TV account. In bot mode it adds and removes wish
emotes in channels that turned the bot mode on and made the account a 7TV editor. Its 7TV token is the **only** 7TV
token the server stores; users' write tokens never leave their browser. This write path is **unofficial and not
confirmed by 7TV**: it may stop working or be refused without notice, and every wish then falls back to the manual
flow. The sections below are the runbook: keys and startup, the token, the pilot list, turning the mode on, what
managers see, the kill switch, rollback and restore.

- **Switch:** `BotAccount:Enabled` (environment variable `BOT_ACCOUNT_ENABLED`, default `false`). Set the **same value
  on api and worker**.
- **Trust boundary.** The token is sealed before it is stored: a fresh AES-256-GCM key encrypts it, and an RSA-3072 key
  pair (OAEP with SHA-256) wraps that AES key. The api holds only the **public** key and can seal, never open; only the
  worker holds the **private** key. Neither key is related to `Auth:Twitch:TokenEncryptionKey`.

### Generating the key pair

Generate the pair once, on a trusted machine (not in the repository, not on a shared drive), and put each half into
the stack variables as **one line of base64 DER** (multi-line PEM breaks in compose variables):

```bash
umask 077
openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:3072 -out bot-account-token.pem
# Private half, PKCS#8 DER -> BOT_ACCOUNT_TOKEN_PRIVATE_KEY (worker only)
openssl pkcs8 -topk8 -nocrypt -in bot-account-token.pem -outform DER | base64 -w0; echo
# Public half, SubjectPublicKeyInfo DER -> BOT_ACCOUNT_TOKEN_PUBLIC_KEY (api only)
openssl pkey -in bot-account-token.pem -pubout -outform DER | base64 -w0; echo
# Fingerprint of the public half, to compare with what the api reports
openssl pkey -in bot-account-token.pem -pubout -outform DER | openssl dgst -sha256
```

(`base64 -w0` is GNU coreutils; on macOS use `base64 | tr -d '\n'`.) Keep the PEM file offline as the backup of the
private key, or delete it: without the private key a stored seal can no longer be opened, and the token has to be set
again after a new pair is generated.

| Variable | Service | Content |
|---|---|---|
| `BOT_ACCOUNT_TOKEN_PUBLIC_KEY` (`BotAccount__TokenPublicKey`) | **api only** | SubjectPublicKeyInfo, base64 DER, one line |
| `BOT_ACCOUNT_TOKEN_PRIVATE_KEY` (`BotAccount__TokenPrivateKey`) | **worker only** | PKCS#8 private key, base64 DER, one line |

Never give the private key to the api: it is the internet-facing process, and the whole point of the split is that it
cannot read the token back. The compose files map each variable to its one service only.

### Fail-fast at startup

With `BotAccount:Enabled=true`, each process checks its own key while the service graph is built and stops the start
if it is missing, not base64, not an RSA key of the expected form (a public key where the private one belongs, or the
other way round) or not exactly 3072 bits. The message names the configuration key (`BotAccount:TokenPublicKey` or
`BotAccount:TokenPrivateKey`) and the reason, never the value; the container then restarts in a loop until the
variable is fixed. With the switch off no key is read: the api registers a sealer that refuses everything (the token
route answers 404 anyway) and the worker registers no opener.

### Never log out the Twitch session of the bot account

A normal logout at 7TV does **not** invalidate the stored token: the JWT stays valid after a normal logout in another
session (measured on 2026-11-24). Only "Sign Out Everywhere" at 7TV ends it (the next call answers a real HTTP 401, the
bot goes to `invalid` and every channel falls back). Use a separate browser profile for the bot account and **close**
the window instead of logging out of Twitch there. With the automatic renewal the same holds for the **Twitch**
session: the browser profile used to capture the renewer's session is thrown away after the export and never used
again (see "Automatic token renewal").

### Configuration

| Setting | Service | Meaning |
|---|---|---|
| `BotAccount:Enabled` (`BOT_ACCOUNT_ENABLED`) | api **and** worker | Switch of everything below; default off. Same value on both |
| `Wishes:Enabled` (`WISHES_ENABLED`) | api and worker | The bot worker also needs it: with either switch off it logs one line, ends, and never opens the token |
| `Wishes:PilotChannelIds` (`WISHES_PILOT_CHANNEL_IDS`) | api and worker | The pilot list, see below |
| `Auth:AdminTwitchUserIds` (`ADMIN_TWITCH_USER_IDS`) | api and **worker** | The worker needs the same value as the api: a channel activated by a global admin is written by the worker |
| `BotAccount:WriteDelaySeconds` | both, no compose variable | Minimum gap between two 7TV writes, 0 to 60, default 2 (`BotAccount__WriteDelaySeconds`) |
| `BotAccount:EditorVisibilitySeconds` | worker, no compose variable | How long a fresh editor invitation may stay invisible in 7TV's editor read before it counts as "not an editor", 60 to 1800, default 300 |
| `BotAccount:Renewal:Enabled` (`BOT_ACCOUNT_RENEWAL_ENABLED`) | api | Machine route, renewal alarms and "renew now"; default off. Needs `BotAccount:Enabled` and `Wishes:Enabled` as well |
| `BotAccount:Renewal:LeadDays` | api, no compose variable | Days before expiry at which a renewal is due, 7 to 28, default 21 |
| `BotAccount:Renewal:SilenceAlertHours` | api, no compose variable | Hours without a sign of life before the renewer counts as silent, 1 to 168, default 26 |

### Setting, replacing and deleting the token

On `/admin/bot-account` (global admins only; the page reads `/api/admin/bot-account`):

- **Set** the 7TV token (a JWT valid for 30 days, taken from the 7TV website in the separate profile of the bot
  account). The api checks the form and that `exp` lies in the future, seals it, and stores it as `unverified`; the
  worker verifies it in its next pass (within about 30 s, or at once after the nudge) and the status becomes `valid`
  with the account's 7TV id, or `invalid` with a code.
- **Replace** it the same way, **well before** `exp` (from seven days before, the worker logs one warning per day).
  Without the automatic renewal (see below) this is a manual step every 30 days. An expired or invalid token puts every bot
  channel into the fallback (see below); nothing is lost.
- **Replacing with another 7TV account** is allowed but suspends every activated channel with `bot_account_changed`:
  the managers consented to one specific account. A manager has to switch the bot mode off and on again, and the old
  account's wish ownership ends with that.
- **Delete** the token (`DELETE /api/admin/bot-account/token`, idempotent). The route, the read and the kill switch
  stay reachable with `BOT_ACCOUNT_ENABLED` off, so an emergency never needs a deploy; only setting a token answers 404
  then.
- The status page shows token status, days left, the bot's 7TV id, last verification, last error code, kill switch,
  pause and the queue counters. No route returns the token, the seal or the key fingerprint.

### Pilot list

`WISHES_PILOT_CHANNEL_IDS` releases the bot mode, for wishes only: numeric **Twitch channel ids**, comma-separated, or
`*` for every channel. Empty entries are ignored, `*` wins over ids beside it, any other non-numeric entry stops the
start with a message naming the key. **Empty means no channel** except those activated by a global admin (by Twitch
id, never by login). The list is checked when a channel activates **and before every write of the bot**: a channel
that leaves the list is suspended with `not_listed` at the next pass and falls back to the manual flow. The list is a
release gate, not a permanent allowlist: the reference deployment has run with `*` (every channel) since 2026-12-05.
One exception to the suspension: a channel whose activator is a global admin **by Twitch id** stays covered when it
leaves the list, so narrowing the list does not stop the bot there; switch such a channel off explicitly
(`DELETE …/wishes/bot`).

Two records hold the activator's identity, with different lifetimes. The settings snapshot
(`ChannelWishSettings.BotModeActivatedByTwitchUserId` and `BotModeActivatedByLogin`) is cleared when the mode is
switched off; account deletion replaces it with a placeholder. Separately, the `wish.botActivate` audit entry stores
the activator's Twitch id and login and **survives deactivation**: it follows the normal audit retention (365 days, see
the retention table) and, on account deletion, is pseudonymised to the `deleted-user` marker like every audit entry of
that actor. An operator's privacy policy has to name both.

### Turning the bot mode on

Order for a first release: migration `AddBotAccount` by hand before the images (additive; `migrations list` must show
it as pending, then `update`, then `list` again); key pair into the variables as above; images with
`BOT_ACCOUNT_ENABLED` still off (no key is needed then); then the key variables, `BOT_ACCOUNT_ENABLED=true` and
`WISHES_PILOT_CHANNEL_IDS` on the stack, recreate the **worker first, then the api**; set the token on the admin page
and wait for `valid`.

Per channel, the manager normally uses the dialog in the Wishes section of the channel settings tab (child 5). By hand,
the owner of the channel does two things:

1. In 7TV, invite the bot account as an editor of the channel with the permission to manage emote sets. The bot
   **accepts an invitation only for a channel that asked for the bot mode** (or has it on); any other invitation stays
   open and untouched.
2. As the broadcaster, a 7TV editor of the channel or a global admin, call `POST /api/channels/<name>/wishes/bot/activation`
   with the body `{ "expectedBotSevenTvUserId": "<bot 7TV id>", "expectedTwitchChannelId": "<channel Twitch id>" }`
   (both from `GET …/wishes/bot`; answers 202 with `activationPending: true`). The older `…/wishes/bot/activate` stays
   reachable but binds no identities; use it only on an image from before child 5 (see "Not recommended" under "Upgrade and rollback (#488)" for the race on the child-5 image). The worker accepts the invitation, reads the editor state and
   confirms the activation, normally within a minute. The call needs the caller to be covered by the pilot list (a
   global admin by id is always covered), else 403 `wish_bot_channel_not_listed`.

`DELETE /api/channels/<name>/wishes/bot` switches it off again (also cancels a pending request); it stays reachable with
the bot switch off.

### What managers see

`GET /api/channels/<name>/wishes/bot` answers with `available` (the account as a whole), `listed` (pilot list),
`enabled` (stored activation), `activationPending`, `activationError`, `suspendedReason`, `canActivate`,
`canDeactivate` and the bot's public 7TV id. These are **field values, not error codes**:

| Value | Where | Meaning |
|---|---|---|
| `invitation_pending` | `suspendedReason` | An invitation of the bot is open and not yet accepted (also: it waits out a pause or a refusal). Same effect as `not_editor` |
| `not_editor` | both | The bot is not an editor with "manage emote sets" in the channel (7TV refused, or the editor read says so). For a request: only after the visibility window |
| `not_listed` | `suspendedReason` | The channel left the pilot list |
| `bot_account_changed` | both | The bot account is another one than consented to; switch off and activate again |
| `invitation_not_accepted` | `activationError` | 7TV did not let the bot accept; check the invitation in 7TV |
| `invitation_accept_unresolved` | `activationError` | The request was cancelled while an acceptance may still have been executed by 7TV; resolved by the next editor read |
| `invitation_accepted_after_abort` | `activationError` | The acceptance took effect after the cancellation: **the bot is an editor without consent**; see the runbook below |

A channel is in the **bot** state only while it is activated, not suspended, covered, the account is usable, the consent
matches the current account and an editor read less than 15 minutes old agrees; otherwise it is in the **fallback**
(`mode` is then not `bot`). In the fallback an `approved` wish counts as needing action again (the manual flow), a
wish with an unknown add outcome is presented as `unconfirmed`, and a due removal that could not be carried out is
presented as `bot_unavailable`; the manager can press "have the bot remove it" again once the channel is back. Other
presented reasons from the bot: `ownership_lost` (the entry changed under another alias or editor), `not_bot_owned`,
`already_in_set`, `repair_review`. While the bot has a write open on a wish, decisions on it answer 409
`wish_state_conflict` (the web client reloads); a wish whose start is only provisional answers `bot-remove` with 409
`wish_start_unconfirmed`; deleting an ended wish answers 409 `wish_repair_check_open` while a repair check is open.

**The protection threshold errs on the high side.** The usage window counts the broken first day in full and divides
by seven, so the mean per day can come out slightly too high; the error points towards **protection** (the wish is
presented instead of removed), never towards a wrong removal.

### Kill switch, fallback and what the bot never does

`PUT /api/admin/bot-account/kill-switch` (the toggle on the admin page) takes effect before the next 7TV write: the
write transaction reads the switch from the locked row, a call already running finishes first. The account is then
unavailable, every bot channel falls back, and the expiry run (its step 0, which also runs with the bot account
switched off) presents what hangs: an add of unknown outcome becomes `presented` (`unconfirmed`), a queued removal is
cleared and its wish presented (`bot_unavailable`). Nothing is lost; everything open appears as needing action.

The switch is stored in the database, so it **stays on across restarts and redeploys** until it is turned off on the
admin page; turning it off is always an explicit step. With the bot account switched on, the switch also nudges the
worker, and its bot pass runs the same fallback at once (measured about 50 to 130 ms after the `PUT`), so a queued
removal is presented right away rather than at the next expiry run. While the switch is on, the worker makes no 7TV
call with the token, not even the token check at startup: the first check runs in the first pass after the switch is
turned off.

The bot **removes only entries it added itself** and can prove it (its own 7TV id as `addedById`, the same alias and
`addedAt`, and an acknowledged add). It adds at most one repair after a removal that took other aliases of the same
emote along, and never sends a write twice for an answer it could not read: it resolves by reading the set.

Incident order without the automatic renewal: (1) kill switch on; (2) "Sign Out Everywhere" at 7TV invalidates every bot
JWT; (3) delete the token. Re-issuing starts with a new token and ends with the kill switch off, after the worker has
verified it (see the order under "Restoring a database dump with the bot account"). **With the automatic
renewal the order is different and mandatory**, see "Emergency stop with the renewer" below.

### Runbook: invitations, repair checks, measurements

- **A bot that became an editor without consent** (`invitation_accepted_after_abort`, or an audit entry
  `wish.botInvitationUnresolved`): 7TV can execute an acceptance after the bot gave up waiting. The bot writes nothing
  there, but the owner sees it in the 7TV editor list. Ask the owner to remove the bot there, or to activate again
  (the runner then confirms without a new acceptance). `wish.botInvitationAbandoned` carries `abandonedBotSevenTvUserId`,
  the account an owner may have to remove. List the cases:

  ```sql
  SELECT "OccurredAtUtc", "Action", "ChannelName", "DetailsJson"
  FROM "AuditLogEntries"
  WHERE "Action" IN ('wish.botInvitationUnresolved', 'wish.botInvitationAbandoned')
  ORDER BY "OccurredAtUtc" DESC;
  ```

- **Repair phases and `needs_review`.** When a removal took other entries of the same emote along, the wish is presented
  as `repair_review` and the bot sends **one** repair add. An unclear phase is resolved by reading only. A missing
  entry that could not be restored is recorded as audit `wish.botRepair` with `outcome` `needs_review` (wish id, emote
  id, `setId` and the missing entry's `missingAddedAtUtc`, no alias) and the evidence is cleared. Look at the evidence
  **while the phase is open**; afterwards the set and `addedAt` of the audit name the entry in the set's history. They
  name it alone only where 7TV reported an `addedAt` that no other entry of the emote shares (a 7TV entry has no key of
  its own besides the alias); otherwise the audit carries `missingEntryAmbiguous: true` and only the evidence, read
  while the phase is open, tells which entry went. Restore by hand in 7TV:

  ```sql
  SELECT w."Id", c."ChannelName", w."Status", w."StatusReason", w."BotRepairAtUtc", w."BotRemoveEvidence"
  FROM "Wishes" w JOIN "Channels" c ON c."Id" = w."ChannelId"
  WHERE w."BotRepairAtUtc" IS NOT NULL;
  ```

  `BotRemoveEvidence` holds `setId` (the set to read and to repair in), the bot's entry and the other entries of the
  emote with alias and `addedAt`. A phase is never expired by time; kill switch, a bad token and the bot switch
  off leave it untouched until a read is possible again. List past `needs_review` results with
  `WHERE "Action" = 'wish.botRepair' AND "DetailsJson"->>'outcome' = 'needs_review'`.
- **"Removed outside Emote Purge"** (`removed_externally`). While a removal attempt is open, the reconcile never books
  it (a slot archived under an open attempt is not an external removal). The bot books it itself when its read before a
  removal finds no entry of its own generation at all. After a resolution **without** an answer from 7TV (fallback run,
  `DELETE …/wishes/bot`, the 15-minute deadline step) an entry that was really removed ends through the reconcile as
  `removed_externally`, and the evidence stays as a repair phase. A rename under another alias is `ownership_lost`,
  not a removal.
- **Detection limit.** If a person removes the bot's entry and adds the same emote under the same alias, 7TV shows
  a new `addedAt` and the bot's `removeEmote` by id and alias would remove the person's entry. The bot reads again
  right before `removeEmote` and compares; the window between that read and the arrival of the call stays open (7TV has
  no conditional mutation). `wish.botSuspectRemoval` marks a suspected foreign removal of a bot entry.
- **Residual window.** An HTTP call that was already sent by a runner whose lock then broke cannot be recalled.
  Intent and evidence are committed before sending and the next runner resolves by reading; ownership is never
  assumed without a recorded successful add.
- **Tracing the bot.** The bot's 7TV client logs failures only; successful calls show up only as counts under the
  call source `seventv-bot` in the rate-limit telemetry (`GET /api/admin/rate-limits`). The 15-minute deadline step
  writes no audit entry of its own; its trace is the worker log line `Wish bot: the open attempt of wish <id> passed
  its deadline and goes to the managers.`
- **Measuring the pilot.** Count the bot's work with the audit actions `wish.botAdd`, `wish.botRemove` (carries
  `previousExpiresAtUtc` for an overdue wish and `outcome: resumed` after a resumption), `wish.botRemoveRequest`,
  `wish.botRepair`, `wish.botSuspend` and `wish.botSuspectRemoval`. The pilot query above counts `wish.botRemove`
  and `wish.botRemoveRequest` as decisions.

### Rollback

**(a) Switch rollback, the new images stay.** Kill switch on, then `BOT_ACCOUNT_ENABLED=false` on the worker **and** the
api, recreate both. The expiry run resolves open attempts and presents queued removals; the api treats every activated
channel as `fallback`, and `approved` is needing action again. The stored activation stays, so switching back on
resumes. This is enough for any fault in the bot path.

**(b) Image downgrade to an image from before child 4.** The old image derives `mode = bot` from the stored activation
and its expiry run skips queued wishes, and states written after an activation do not agree with it. So: (1) do (a)
and wait one expiry run (default 15 minutes); (2) per activated channel `DELETE …/wishes/bot` (it only ends the bot
mode, and stays reachable with the bot switch off while `Wishes:Enabled` is on); (3) run the check below and expect
**0 in every row**; (4) only then swap the api and worker images. Table and columns stay.

```sql
SELECT 'channels with bot mode, request or open acceptance' AS what, count(*)
FROM "ChannelWishSettings"
WHERE "BotModeEnabled" OR "BotActivationRequestedAtUtc" IS NOT NULL OR "BotInvitationAttemptAtUtc" IS NOT NULL
UNION ALL
SELECT 'wishes with bot state', count(*)
FROM "Wishes"
WHERE "Status" = 'unconfirmed'
   OR ("Status" = 'approved' AND "BotWriteAtUtc" IS NOT NULL)
   OR "RemovalQueuedAtUtc" IS NOT NULL OR "BotRemoveAtUtc" IS NOT NULL OR "BotRepairAtUtc" IS NOT NULL
   OR "BotOwned"
   OR ("Status" = 'kept' AND "LinkOrigin" = 'bot' AND "SlotId" IS NULL);
```

A `kept` hit means the reconcile has not linked the slot yet: resync the channel on the admin page and repeat; if it
stays, check the set by hand. An open repair phase is cleared with the evidence query above, then by SQL. A channel
with `BotInvitationAttemptAtUtc` is only resolved by a read of the new images with the bot account on; otherwise check
in 7TV whether the bot became an editor and ask the owner to remove it if needed.

### Automatic token renewal

The renewer is a separate service, `EmotePurge.BotAccountRenewer` (image `ghcr.io/emotepurge/emotepurge-bot-account-renewer`,
never part of `docker-compose.prod.yml`). Every few minutes it asks the api whether a renewal is due; if so it logs in to
7TV headlessly with the bot account's **Twitch session** (a cookie file), reads the fresh 7TV JWT and reports it to the api,
which checks and swaps it in. It has no database, no Redis and no key that opens the token. The write path is as
unofficial as the rest of the bot: it may stop working without notice, and then the token is replaced by hand as before.

**Trust boundary, stated plainly.** The renewer host holds the Twitch session of the bot account and the machine secret.
Whoever holds the session acts on Twitch as the bot account and can have 7TV issue any number of bot JWTs until that
session is ended; a notice at 7TV alone does not end it. The server side (api, production database, backups) never holds
the session, only the SHA-256 hash of the machine secret. That is why the order of the emergency stop below matters.

**1. Choose the host.** A machine **outside** the internet-facing server: a home server, a NAS, a small VM. It needs
Docker, outbound internet and nothing else; the api is only called outbound over https. The host must not be the machine
that runs the stack, and not a CI runner. Do not publish the renewer's data volume or the container to the network. Keep the data directory and the secret file out of
any backup that leaves the host. The staging file (step 3, item 5) and the helper's export file must likewise live where no backup or sync picks them up: deleting a file afterwards does not remove a copy a backup already took.

**2. Isolation.** The shipped container settings are the minimum, and an example compose service (adjust paths and the
address) is:

```yaml
services:
  bot-account-renewer:
    image: ghcr.io/emotepurge/emotepurge-bot-account-renewer:latest
    restart: unless-stopped
    read_only: true
    tmpfs:
      - /tmp:rw,nosuid,nodev,size=512m   # Chromium's shared memory lives here; 128m is too small. Counts against mem_limit
    cap_drop: [ALL]
    security_opt:
      - no-new-privileges:true
      - seccomp=./seccomp-chromium.json   # copy of src/EmotePurge.BotAccountRenewer/seccomp-chromium.json
    pids_limit: 256
    mem_limit: 1g
    memswap_limit: 1g           # no swap on top of the memory limit
    environment:
      BotAccountRenewer__Enabled: "true"
      BotAccountRenewer__ApiBaseUrl: "https://your-emotepurge-address/"
      BotAccountRenewer__SecretFile: /run/secrets/renewer_secret
    secrets: [renewer_secret]
    volumes:
      - ./renewer-data:/data      # the only writable mount: session.json and incoming.json; owned by uid 999, see below
    networks: [renewer-net]       # an own network; block private address ranges for it at the host firewall

secrets:
  renewer_secret:
    file: ./renewer_secret.txt    # one line, owned by uid 999 with mode 400, see step 4

networks:
  renewer-net:
```

**The container runs as uid/gid 999**, and a bind mount or a file secret keeps the owner and mode of the host. Prepare the
host once, as root, before the first start: `install -d -o 999 -g 999 -m 700 renewer-data` (the data directory is
`renewer-data` next to the compose file), and for the secret file (step 4)
`chown 999:999 renewer_secret.txt && chmod 400 renewer_secret.txt`. A file that uid 999 cannot read stops the renewer at
start (secret) or is never adopted (cookie file).

The seccomp profile is Playwright's published profile plus `chroot`; it is what lets the Chromium sandbox start under
`cap_drop: ALL` (the sandbox is **on**, never `--no-sandbox`). The container runs as a non-root user with a read-only
root file system, an empty browser environment, WebRTC UDP closed and a 1 GB memory limit (a run peaks at roughly 500 to 700 MB). The
image rebuilds monthly; a Playwright upgrade is its own Dependabot pull request and needs a short live run (the
`self-check` mode of the image reports whether the sandbox, the user namespace and seccomp are active, and whether a
host off the browser's host list fails at the resolver). If the host firewall drops private destinations, the LAN resolver
is unreachable from the container: give it public DNS resolvers (`dns:` in the compose service).

**3. Win the cookie file with the helper.** The image never performs a password login. The helper only **attaches** to a
browser you started by hand, on a machine you are sitting at (not the renewer host):

1. Start Brave or Chromium with a **fresh** data directory and a debug port bound to loopback:
   `--user-data-dir=<new empty directory> --remote-debugging-port=9222 --remote-debugging-address=127.0.0.1`.
2. In that browser log in to **Twitch** (password, 2FA) as the bot account, then open 7tv.app and log in there too.
3. **After any sign-out or kill switch, reload twitch.tv in that browser and confirm it is logged in before exporting.**
   The helper checks only the 7TV login, not the Twitch session; an export from a session Twitch has already ended is
   accepted by the helper and then fails in the renewer with `twitch_login_required`.
   Run `dotnet run --project src/EmotePurge.BotAccountRenewer -- capture-session --out <file>` (optional
   `--port <1024-65535>`, default 9222; the helper only ever connects to `127.0.0.1`, it needs no Playwright browser
   download and starts no browser; when the helper runs on another machine than the browser, forward the port with
   `ssh -N -R 9222:127.0.0.1:9222 <renewer-or-dev-host>` run **on the machine with the browser**). It checks the 7TV login (a yes/no only, the value is never read), keeps **only
   the `persistent` cookie** of `twitch.tv` with its attributes and writes the file with mode 600 (on Windows readable by
   the current user only). If any check fails it writes nothing. It prints neither the 7TV token nor a cookie value.
4. Close the browser and **delete the data directory**. The exported session now belongs to the renewer alone: never
   open it in a browser again, and never log out of Twitch in any browser with it. A logout there ends the session on
   Twitch's side and the exported file is dead.
5. Place the file on the renewer host in two steps, because `renewer-data` belongs to uid 999 (mode 700) and an
   operator cannot write into it directly. First `scp` it to a private **staging file** in the operator's home on the
   host, created under `umask 077` (for example `(umask 077; scp <file> host:incoming-staging.json)`, never into
   `renewer-data` and never over `session.json`). Then, on the host:
   `sudo install -o 999 -g 999 -m 600 ~/incoming-staging.json renewer-data/incoming.json && shred -u ~/incoming-staging.json`.
   Finally **delete the original on the helper machine** (`shred -u <file>`). The renewer adopts a valid,
   unchanged-for-a-minute `incoming.json` at the start of a tick, never during a run; an invalid one is moved to
   `incoming.rejected` after ten minutes and a warning is logged. Fix the file and place it again the same way.

There is **no gliding**: Twitch ends the session at a fixed date, about 180 days after the login. The renewer reports
that date, and the api alarm `twitch_session_ending` (below) fires 30 days before it. Run the helper again before the
date; a new login produces a new file, an old file is never reused.

**4. Create and set the machine secret.** On any trusted machine: 32 random bytes as unpadded base64url, for example
`openssl rand 32 | basenc --base64url -w0 | tr -d '='`. Put the value in the renewer's secret file (`renewer_secret.txt`,
`chown 999:999`, `chmod 400`) and set it on the api side on `/admin/bot-account` (or `PUT /api/admin/bot-account/renewer-secret` with
`{"secret": "<value>"}`); only its hash is stored and no answer or log line carries it. Rotating means setting a new
value, which closes any open run; the old secret answers 401 from then on. **The renewer reads the secret file only at
start**: after setting or rotating the secret, restart the renewer container (`docker compose restart bot-account-renewer`, or
recreate it). Until then it keeps sending the old value, gets 401 and the "renewer silent" alarm fires. Setting needs all three switches on
(`BOT_ACCOUNT_ENABLED`, `WISHES_ENABLED`, `BOT_ACCOUNT_RENEWAL_ENABLED`).

**5. Order of switching on.** Images of api and worker with the renewal code (no migration beyond the K4 migration),
`BOT_ACCOUNT_RENEWAL_ENABLED=true` on the api, the secret on the page, the cookie file at the renewer, then the
container with `BotAccountRenewer__Enabled=true`. `BOT_ACCOUNT_ENABLED` needs both keys of the pair (public on the api, private
on the worker; see [Generating the key pair](#generating-the-key-pair)), or the start aborts. **The first token is set by hand** on
the admin page (`PUT /token`): "Renew now" stays disabled while no token is stored. The renewer adopts `incoming.json` only at the
start of a tick (every 5 minutes) after it has been unchanged for at least a minute; wait for the log line "Incoming session file
adopted as the active one." before pressing "Renew now", otherwise the run still uses the old session. Use "Renew now" on the admin page as the first trial run; the page
shows the run, the result code and the session state (`valid`, `malformed`, `lost`). **Do not trigger a second "Renew now"
right after a successful run** without need. `callback_without_token` is a transient outcome (the 7TV callback page
produced no token) and is retried with the usual back-off; a persistent one points at the renewer's browser environment, for
example a `/tmp` tmpfs below 512 MB. With the renewer's own switch off
it logs one line, makes no tick and starts no browser, and its heartbeat file still keeps the container healthy.

**6. Monitoring.** `GET /api/health/bot-account` is anonymous and payload-free: 200, or 503 while any alarm reason holds
(JWT expires in under 3 days or is invalid, token unverified for more than 15 minutes, renewal overdue for more than
24 hours, renewal failed definitively or three times transiently, Twitch session ending within 30 days or `malformed` or
`lost`, renewer silent). It answers **404 while `BOT_ACCOUNT_ENABLED` is off**: pause the monitor then, a 404 must not
count as healthy. No alarm for a deliberately deleted token or a set kill switch. The reasons are shown only on the admin
page. Add the endpoint to your uptime monitor with a repeating notification. **If the monitor runs on the same host as the
renewer, it needs its own independent heartbeat with its own delivery route** (an external dead-man's switch that emails
you): if the host or its uplink is down, neither the monitor nor its notifications reach you. Delivery counts as set up
only when a test message from the real monitor and the all-clear have arrived.

**Emergency stop with the renewer.** In this order; the server-side locks come first and do not depend on the renewer
host being reachable:

1. Kill switch **on** (admin page). The api issues no run and refuses any swap; the worker writes nothing.
2. **Revoke the machine secret** (admin page, `DELETE /api/admin/bot-account/renewer-secret`, reachable with every switch
   off, idempotent). An open run is closed; every later tick and result answers 401.
3. **Stop the renewer container** on its host. If the host is **not reachable**, go on with step 4 at once; stop the
   container and delete the cookie file as soon as the host is reachable, before the container is ever started again.
4. **End the Twitch sessions of the bot account**: change the password, "sign out of all devices", and check Connections
   for foreign app authorisations (7TV's stays). Twitch's "sign out of all devices" leaves the browser
   tab it was triggered from looking logged in although its session is dead server-side: reload it and sign out there too. It also revokes the
   account's app connections, so the 7TV connection may have to be granted again afterwards (log out of and into 7tv.app);
   until then the renewer reports `consent_required`.
5. "Sign Out Everywhere" at 7TV: invalidates every bot JWT. It keeps the session it was triggered from, so sign out in
   that browser as well.
6. **At least 15 minutes after step 4**, a second "Sign Out Everywhere" at 7TV, still within the incident. The gap closes
   the window of a Twitch code obtained before step 4 and redeemed only after step 5. The incident counts as contained
   only after this step; new access is issued only after it.
7. `DELETE /api/admin/bot-account/token` (also reachable with the switches off), and delete the cookie file on the host
   (after step 3 if it was unreachable). Then the switches may go off.

**Signing in again** (after the Twitch session ended, or after an incident, and only after step 6): a new session with the
helper, the file into `incoming.json` (staging file and `sudo install`, step 5 of "Win the cookie file"), a new machine secret (in the secret file **and** on the api side, then restart the renewer container, which reads the file only at start), a new token with `PUT /token`, then kill switch off and confirm
on the admin page that the worker verified the current credential version (see the order under "Restoring a database dump
with the bot account"); only then "Renew now" as the trial (and not a second one right after a successful run, see
step 5 of "Automatic token renewal").

**Rollback (c): take back only the renewer.** Stop the container on its host, revoke the machine secret (`DELETE
/api/admin/bot-account/renewer-secret`, reachable with the switches off); afterwards `BOT_ACCOUNT_RENEWAL_ENABLED` on
the api may go off. The bot keeps running until the JWT expires, then replace it by hand (or let the fallback take
over). An api image from before the renewal ignores the renewal columns, which stay in the table. Rollbacks (a) and (b)
above are unchanged.

### Upgrade and rollback (#488)

The bot frontend (child 5) is one image: the api image carries the web bundle, the worker does not change and needs no
new rollout. **No migration**, no new configuration, no new audit action. New: the route
`POST …/wishes/bot/activation` (protected by expected identities), `DELETE …/wishes/bot/request` (withdraws a pending
request only), four fields on `GET …/wishes/bot` (`mode`, `twitchChannelId`, `ownerSevenTvUserId`, `ownerLookup`) and the
error code `wish_bot_account_changed`. `…/wishes/bot/activate` and `DELETE …/wishes/bot` are unchanged. With the bot
switch off, nothing of this shows in the UI of a channel that is not listed in `WISHES_PILOT_CHANNEL_IDS`; for a listed
channel the section shows a sentence that bot mode is currently not available.

*Upgrade:* swap the api image. A tab opened before the swap has no bot UI; nothing to do. A tab opened before a
**rollback** shows "reload the page" and sends nothing to 7TV or to the K4 routes (the protected route does not exist in
the old image).

*Rollback to the image from before child 5*, in this order while the child-5 image still runs:

1. Turn the bot account's kill switch on (admin page). The worker then confirms no request and starts no acceptance; open
   requests stay pending. Two limits: an acceptance send that already passed the lock runs to its end, and an acceptance
   attempt already sent is resolved by a read even under the kill switch, so the bot can still become a 7TV editor.
   While the switch is on, the renewer gets no run and the api refuses any token swap ("Automatic token renewal",
   emergency stop step 1); keep the rollback window short so the token does not run close to its expiry.
2. Withdraw open requests per channel through the section in the settings tab (the pending-only route). Channels with an
   open request:

   ```sql
   SELECT c."ChannelName" FROM "ChannelWishSettings" s JOIN "Channels" c ON c."Id" = s."ChannelId"
   WHERE s."BotActivationRequestedAtUtc" IS NOT NULL AND NOT s."BotModeEnabled";
   ```

   Afterwards check `activationError` of each channel via `GET …/wishes/bot`: `invitation_accepted_after_abort` means the
   bot is an editor without the manager's consent; ask the owner to remove it in 7TV if that is not wanted.
3. Swap the image.
4. Turn the kill switch off again if the bot should keep running.

*Not recommended:* cleaning up an open request with the old `DELETE …/wishes/bot` after the swap while the worker can
still confirm; that is the race the new route removes (if the worker confirms in between, the `DELETE` switches the mode
off and ends every bot ownership). If it must be done: kill switch first, then check by read that the mode is not
active, then `DELETE`.

### Restoring a database dump with the bot account

A dump from before a kill switch or a token deletion would bring back an old token and a switched-off kill switch.
Therefore, in **both** restore paths below ("Restoring for real" and "After the volume is gone"), run this **before**
`docker start` of api and worker (before starting the stack):

```sh
docker exec -i emotepurge-postgres psql -U emotepurge -d emotepurge -c "UPDATE \"BotAccountCredentials\" SET \"KillSwitch\" = true, \"KillSwitchVersion\" = \"KillSwitchVersion\" + 1, \"RenewerSecretHash\" = NULL, \"RenewerSecretSetAtUtc\" = NULL, \"RenewalRunId\" = NULL, \"RenewalRunStartedAtUtc\" = NULL, \"RenewalRunRequestedAtUtc\" = NULL, \"RenewalRunCredentialVersion\" = NULL, \"RenewalRunKillSwitchVersion\" = NULL, \"RenewalRequestedAtUtc\" = NULL, \"TwitchSessionState\" = NULL WHERE \"Id\" = 1;"
```

The statement also clears the machine secret's hash and time, the open run, the renewal request and the reported
Twitch session state, so that a restored old secret cannot open the machine route: without a hash every `tick` answers
401 until you set a new secret (only where automatic renewal is configured, see step 2 below). The cookie file
lives only at the renewer host and is not part of any dump. (No row means no token and the statement changes nothing; a dump from before the migration `AddBotAccount` has no such table, then skip the step.) Check afterwards with `SELECT "KillSwitch" FROM
"BotAccountCredentials"`.

**While the kill switch is on, the worker never calls 7TV**, so it cannot verify a token before the kill switch goes off.
The order that works:

1. Start api and worker (the kill switch stays on).
2. **Only where automatic renewal is configured** (`BOT_ACCOUNT_RENEWAL_ENABLED=true`; with it off the api rejects secret
   setup, and a manually managed token needs neither the secret nor the renewer): set a new machine secret (secret file
   **and** api side) and restart the renewer container, which reads the file only at start.
3. Decide about the restored token. If a kill switch or a revocation (token deletion, "Sign Out Everywhere") happened
   **after** the dump, or you do not know: `DELETE /token` and put a **fresh** credential in its place, never the
   restored one. The restored JWT may still work at 7TV, and re-submitting it would put a credential back into use that
   the emergency stop was meant to retire (spec 18.8). A fresh credential is a JWT from a new sign-in after the incident
   was contained (18.8, step 6), set by hand with `PUT /token`; where renewal is configured, you may instead sign in
   again as described under "Signing in again" and let "Renew now" fetch it once the kill switch is off. Only if you are
   certain nothing of that kind lay after the dump, the restored token stays as it is; do not `PUT` it again.
4. Switch the kill switch **off**.
5. Within a minute, confirm on the admin page that the worker verified the current credential version (verified equals
   current, status `valid`).
6. If it does not verify, switch the kill switch **on** again and investigate.

## Database backup and restore

[`scripts/backup-postgres.sh`](../scripts/backup-postgres.sh) dumps the database and rotates
old dumps. It runs on the **host**, not in a container: it shells out to `docker exec` against
the running Postgres container, so `docker` must be on `PATH` and the invoking user allowed to
run `docker exec`/`docker inspect`. It writes `<prefix>-<date>_<time>.sql.gz` into
`BACKUP_DIR`, dumping into a `.tmp` file first and renaming it with an atomic `mv` only after
`pg_dump`'s exit code and a non-empty size check both pass. That is the point of the script: a
plain `pg_dump | gzip > file.gz` exits 0 even when `pg_dump` failed midway, leaving a
valid-looking but truncated archive. Rotation only ever deletes files matching the script's own
name pattern.

| Variable | Default | Note |
|---|---|---|
| `POSTGRES_CONTAINER` | `emotepurge-postgres` | `container_name` in `docker-compose.prod.yml` |
| `POSTGRES_USER` | `emotepurge` | `POSTGRES_USER` in `.env.example` |
| `POSTGRES_DB` | `emotepurge` | hardcoded as `POSTGRES_DB` in both compose files |
| `BACKUP_DIR` | `/var/backups/emotepurge` | operational choice, not defined elsewhere in the repo |
| `RETENTION_DAYS` | `14` | operational choice, not defined elsewhere in the repo |
| `BACKUP_FILE_PREFIX` | `emotepurge` | also the pattern rotation matches against |
| `OFFSITE_ENABLED` | `0` | optional `rclone` copy, off by default |
| `OFFSITE_RCLONE_REMOTE` | *(empty)* | e.g. `b2:my-bucket/emotepurge` |

The dump **excludes the data** of `LogEntries` and `LogCaptureStatus` (`--exclude-table-data`);
their `CREATE TABLE` statements stay, so a restore recreates the empty tables. Captured logs are
diagnostics with a seven-day retention and must not live on in the backup chain for up to
`RETENTION_DAYS` plus the off-site generations. After any restore the log viewer is therefore
empty until new lines arrive. Saved log filters (`LogFilters`) are user data and stay in the dump.

**Operator step before `LOG_CAPTURE_ENABLED=true`.** The script runs on the host from cron, so
deploying an image does not update it. Install the current `scripts/backup-postgres.sh` on the
host, compare `sha256sum` against the repository copy, run it once, and check the dump:
`zcat <dump>.sql.gz | grep -c '^COPY public."LogEntries"'` and the same for
`"LogCaptureStatus"` must both print `0`, while
`zcat <dump>.sql.gz | grep -c 'CREATE TABLE public."LogEntries"'` prints `1`. Only then set
`LOG_CAPTURE_ENABLED=true`; otherwise log lines would sit in backups far longer than the
retention stated in the privacy text. Every later change to the script needs the same install
and check.

A dump contains user records including stored Twitch tokens; restrict the target directory
(`chmod 700`). The optional off-site step copies the finished dump with
[`rclone`](https://rclone.org/) and only logs a warning if `rclone` is missing or the remote
unset, because a broken off-site leg must never mark a successful local backup as failed. A
dump on the same machine as the database it protects guards only against mistakes *inside* that
system — deletion, volume corruption, a failed upgrade — never against loss of the machine.

A single nightly cron entry is enough; backup and rotation happen in the same run. Two things
about `/etc/cron.d` files bite reliably, neither with an error message: those files do **not**
inherit `PATH` from `/etc/crontab` (cron gives them only `/usr/bin:/bin`, so the script aborts
nightly at its own `command -v docker` check if `docker` lives elsewhere), and cron silently
ignores files there that are group- or world-writable or not owned by root. Run the script by
hand once before scheduling it, and verify the schedule by moving it a couple of minutes into
the future instead of waiting for the real time — which is server time.

### Restore drill

Checking that the dumps are worth anything, without touching the live database and without
stopping API or worker: load one into a throwaway database on the same container, then drop it.

```sh
docker exec emotepurge-postgres psql -U emotepurge -d postgres \
  -c 'CREATE DATABASE emotepurge_restoretest OWNER emotepurge;'
gunzip -c <dump>.sql.gz \
  | docker exec -i emotepurge-postgres psql -U emotepurge -d emotepurge_restoretest -v ON_ERROR_STOP=1 -q
echo "exit code: $?"
docker exec emotepurge-postgres psql -U emotepurge -d postgres \
  -c 'DROP DATABASE emotepurge_restoretest;'
```

**Without `ON_ERROR_STOP=1` the drill is worthless:** `psql` otherwise skips past errors and
still exits 0, so a restore missing tables would look successful. Expect exit code 0 and no
output. Comparing row counts against the live database is a useful second step, but differences
are normal: `LogEntries` and `LogCaptureStatus` are empty after a restore by design,
`UsageStats` and `Votes` keep growing (the flush runs every 30 seconds), and
`__EFMigrationsHistory` is behind if a migration was added after the dump was taken.

### Restoring for real

Both real restore paths start by stopping the writers — API and worker write continuously
(chat-match flush, 7TV resync, join/leave), and leaving either running invites race conditions.
`pg_dump --format=plain`, which the script uses, contains no `DROP` statements, so replaying
into a non-empty database fails with `already exists`. Drop and recreate first, connected to
the `postgres` maintenance database because a database cannot drop itself:

```sh
docker stop emotepurge-api emotepurge-worker
docker exec -i emotepurge-postgres psql -U emotepurge -d postgres -c "DROP DATABASE emotepurge;"
docker exec -i emotepurge-postgres psql -U emotepurge -d postgres -c "CREATE DATABASE emotepurge OWNER emotepurge;"
gunzip -c <dump>.sql.gz | docker exec -i emotepurge-postgres psql -U emotepurge -d emotepurge
# Bot account: kill switch on BEFORE anything starts, see "Restoring a database dump with the bot account"
docker start emotepurge-api emotepurge-worker
```

A successful run is an unbroken series of `CREATE TABLE`/`COPY`/`ALTER TABLE` confirmations —
scroll the output for `ERROR:` lines.

**After the volume is gone** the sequence differs. With `postgres-data` missing, bringing the
stack up makes the Postgres image create a fresh empty volume and an empty `emotepurge`
database from the `POSTGRES_DB`/`POSTGRES_USER` variables — without schema, since the EF Core
migrations do not run at app start. Start Postgres alone, wait for its healthcheck to report
healthy, then replay the dump straight into that empty database: no drop/recreate is needed,
because a plain-format dump carries the full schema **and** the EF Core migration history. Then
run the bot-account step (see "Restoring a database dump with the bot account" under "Bot account") and
start API and worker. Only if migrations were added after the dump was taken does
`dotnet ef database update` (see `CLAUDE.md`, "EF Core Migrationen") have to follow.

`postgres-data` is not the only stateful volume: `dataprotection-keys` holds the ASP.NET Core
Data Protection keyring, and losing it signs every user out (see `docker-compose.prod.yml`).

## Testing on a device in your own network

To check the app on a real phone — touch behaviour, `pointer: coarse` layouts, sheet dialogs —
without deploying and without a cable. There is deliberately no staging stage: this *is* the
local development environment under a different name, with the same database, the same test
data, hot reload and a real Twitch login.

```
docker compose up -d postgres redis
dotnet run --project src/EmotePurge.Api --launch-profile lan
__VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS=your.host.example npm --prefix web run start:lan
```

**Two things carry your hostname, and neither of them is a tracked file.** The repository is
public, so it holds no hostname at all.

- **API:** the `lan` profile sets only the flag `EMOTEPURGE_LAN`. The hostname itself lives in
  `src/EmotePurge.Api/appsettings.Lan.json`, which is gitignored. Create it once with
  `cp src/EmotePurge.Api/appsettings.Lan.json.example src/EmotePurge.Api/appsettings.Lan.json`
  and put your hostname in both values. Without the file the profile still starts and falls
  back to the `localhost` redirect URI, so login fails visibly rather than silently doing
  something else. The file is excluded from `dotnet publish` and from the Docker build context,
  so it cannot be baked into an image.
- **Dev server:** pass your hostname in `__VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS`, as above.
  The `lan` configuration deliberately does **not** set `allowedHosts`, which leaves it as the
  empty array Vite needs before it will read that variable. Do not reach for
  `ng serve --allowed-hosts` instead: the Angular CLI exposes that option only as a boolean, so
  it turns host checking off altogether and disables Vite's protection against DNS rebinding —
  a page you open in any browser could then resolve its own name to your machine and talk to
  the dev server. The variable is Vite-internal (hence the two underscores) and could disappear
  on a major upgrade; if it does, the fallback is a local, uncommitted `allowedHosts` entry in
  `angular.json`.

Both `lan` variants are purely additive — plain `dotnet run` and `npm --prefix web start`
behave exactly as before, and `appsettings.Development.json` is untouched. They differ from the
everyday start in two ways: the Angular dev server listens on all network interfaces instead of
`localhost` only, and the API's Twitch redirect URI and post-login redirect point at the
hostname you reach the machine under instead of `localhost`. Reaching that from a phone takes
three things, whatever software you use for them:

1. A hostname inside your own network resolving to the development machine, and a proxy in
   front of it terminating TLS and forwarding to the dev server on `:4200`. HTTPS is not
   optional: the auth cookie is `Secure`-only, so the app does not work over plain `http://`.
2. That proxy passing `X-Forwarded-Proto: https` through, and supporting WebSockets. Without
   the header the OAuth state cookie loses its `Secure` flag and login fails with
   `InvalidOAuthState`; without WebSockets the Vite HMR socket cannot connect and the phone
   stops live-reloading (the environment stays usable — reload by hand).
3. The same redirect URI registered in the Twitch application you develop against, character
   for character: scheme, host and path, no trailing slash. A mismatch is answered by Twitch,
   not by this app, so the error can surface on a completely different machine.

Only `/` goes through that proxy. `/api` stays on the Angular dev proxy
(`web/proxy.conf.json` → `:5151`), which keeps the topology identical to working at the desk
and everything same-origin: no CORS, no `withCredentials`. The worker is not started by the
three commands above; run it separately if you need chat counting or 7TV sync.

Four failures worth recognising:

- **"Blocked request" from the dev server.** The Vite-based dev server rejects `Host` headers
  it was not told to accept, and by default only `localhost`/`.localhost`/IPs are allowed. The
  host check stays on for `start:lan` as well, so this means your hostname did not reach it:
  check that `__VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS` is set in the environment you started the
  command in, and that it matches the name the phone actually requests, character for
  character. Note that the variable is read only when it is exported for that process — setting
  it in another shell does nothing.
- **Assets served stale, or a lazy chunk failing with `504`.** If the proxy caches assets, a
  moment where the dev server was down puts those errors into the cache with an expiry, and the
  affected chunk stays dead while others keep working. Asset caching is wrong in front of a dev
  server whose chunk hashes change on every rebuild — turn it off.
- **The phone shows an old version even after a hard reload.** Same cause one layer out: those
  assets came with a `Cache-Control` max-age and now live in the *browser*, so turning the proxy
  option off does not recall them. Clear the site data on the device. When a change refuses to
  show up, put a visible probe in the page (a colour, a border) before measuring behaviour.
- **Test data missing.** Then `dotnet run` points at a different database than the compose
  stack: the password in `appsettings.json` has to match `POSTGRES_PASSWORD` in `.env`.
