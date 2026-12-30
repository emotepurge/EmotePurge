# ARCHITECTURE & SPECIFICATION: Emote Purge

> **Project name:** Emote Purge  
> **Repository:** `emote-purge`  
> **Backend API:** `EmotePurge.Api` (.NET 10)  
> **Worker Bot:** `EmotePurge.Worker` (.NET 10)  
> **Message Broker / Cache:** Redis 7.2  
> **Database:** PostgreSQL (EF Core)

---

## 1. System overview & guiding principles

**Emote Purge** is a cross-platform web application for analysing, community-rating and cleaning up 7TV emote sets on Twitch.

### Architecture principles:

1. **Single Source of Truth (PostgreSQL):** The PostgreSQL database permanently stores which channels are active (`IsBotActive = true`), which emotes exist and what the chat statistics look like.
2. **Decoupled real-time control (Redis Pub/Sub):** Web API and worker service are strictly separated. When a streamer has the bot join from the dashboard, the API writes this to PostgreSQL and publishes an event via Redis (`channel:bot:commands`). The worker receives that event in real time (< 5ms) and joins the chat.
3. **Automatic recovery on restarts:** On startup the worker service reads all active channels from PostgreSQL, automatically re-establishes the Twitch IRC chat connections and then runs one full 7TV sync for every channel. The order is fixed: **every channel is warmed and joined first** (channels that were live at shutdown lead, per the Redis live-status snapshot; roster order if it is missing), and only afterwards do the serial 7TV syncs run. The chat-join gap therefore never includes sync time, and each channel counts from its join because its match cache is warmed from Postgres just before it (`ISevenTvSyncService.WarmChannelAsync`). A never-synced fresh row has nothing to warm from and counts only from its sync, so the sync phase starts with the channels whose cache is still empty. After that the hybrid 7TV sync takes over ongoing operation (see A.3): EventAPI WebSocket for live deltas (behind a feature flag) plus the periodic `SevenTvPeriodicResyncWorker` as reconciliation.
4. **Zero-knowledge for user write tokens, one sealed bot token:** A user's 7TV access token with write permissions remains _exclusively_ in that user's browser (`sessionStorage`); the backend never stores or processes a user's 7TV token at any point. The one exception is the project's own bot account (wish emotes, #487): its 7TV token is stored in `BotAccountCredentials`, sealed with a hybrid scheme (RSA-3072-OAEP-SHA256 wraps a fresh AES-256-GCM key). The Api holds only the public key (`BotAccount:TokenPublicKey`) and can seal but never open; only the worker holds the private key (`BotAccount:TokenPrivateKey`) and opens it. The token serves one purpose: adding and removing wish emotes in channels that turned the bot mode on and made the bot account a 7TV editor. This write path is unofficial and not confirmed by 7TV; when it fails, every wish falls back to the manual flow. A stolen token can write in every channel where the bot account is editor until the kill switch is pulled (spec 2026-11-17, section 7; `docs/Operations.md` "Bot account").
5. **Dynamic role caching:** Roles (sub, VIP, mod) are not stored permanently in the database; they are queried live via the Twitch API and cached briefly in Redis / MemoryCache.
6. **High-performance analytics:** The chat bot processes high chat volumes economically through in-memory buffering (`ConcurrentDictionary`) and performs a batch flush into PostgreSQL every 30 seconds.

---

## 2. Tech stack & infrastructure

| Layer              | Technology             | Description & purpose                                                                          |
| :----------------- | :--------------------- | :-------------------------------------------------------------------------------------------- |
| **Backend API**    | .NET 10 (ASP.NET Core) | REST API for auth, dashboard, voting engine and the Redis publisher.                          |
| **Worker Service** | .NET 10 Worker Service | Background bot for the Twitch IRC chat listener & the hybrid 7TV sync: EventAPI WebSocket (live deltas, feature flag) + periodic REST resync as reconciliation (see A.3). |
| **Message Broker** | Redis 7.2 (Alpine)     | Decouples API & worker via Pub/Sub; caching for Twitch roles. Pinned to 7.2, the last BSD-licensed Redis version before the licence change to RSALv2/SSPL from 7.4 onwards. |
| **Database**       | PostgreSQL 16+         | Relational persistence for channels, emotes, stats and vote sessions via EF Core (Npgsql).    |
| **Frontend**       | Angular + Tailwind CSS | Single page application with virtual scrolling (`CdkVirtualScrollViewport`) for 1,000+ emotes. |
| **Deployment**     | Docker Compose         | Containerisation of API, worker service and Redis with persistent volumes.                    |

---

## 3. Inter-service communication (Pub/Sub + recovery)

[ Angular Dashboard ]
│
│ HTTP POST /api/channels/{name}/join
▼
[ ASP.NET Core API ] ───────── (1) Save Status ─────────► [ PostgreSQL ]
│ ▲
│ (2) PUBLISH "JOIN:montanablack" │
▼ │ (4) Recovery On Boot
[ Redis Pub/Sub Broker ] │
│ │
│ (3) Realtime Signal │
▼ │
[ .NET Worker Service ] ──────────────────────────────────────┘
│
├─► Twitch IRC: Join Channel
├─► 7TV EventAPI (WSS): live dispatches (feature flag, see A.3)
└─► 7TV REST: full sync (initial + periodic reconciliation, see A.3)

**Return channel (live updates, since 2026-07-31):** Worker and Api publish thin notification events (`{type, channel, sessionId?}` — never data) to the Redis channel `live:events` (contract: `Core/Messaging/LiveEvents.cs`). For this the Api is itself a Redis subscriber for the first time: `RedisLiveEventStream` (Infrastructure, singleton, lazy subscribe on the first client) fans the events out to open **Server-Sent Events** connections (`GET /api/channels/{name}/live`, `GET /api/admin/live` — native `TypedResults.ServerSentEvents`, no SignalR). The browser then refetches through the normal REST endpoints (notify-and-refetch). Because every Api replica subscribes itself, the mechanism works without a backplane and without sticky sessions even with several replicas. Rationale and operating contract (broker heartbeat 15 s, 10-minute connection cap, connection limits instead of a rate limit, proxy requirements) are in the DECISIONS entry of 2026-07-31; since 2026-09-11 the Api additionally writes its own keepalive at least every 5 s so proxies do not time out an idle connection. Prompt release of an abandoned stream's slot does **not** come from that keepalive — production measurement showed the proxy chain (Cloudflare → nginx) holds the slot for 15–25 s regardless of write frequency — but from the SPA explicitly calling `DELETE /api/live/connections/{id}` when it closes a stream on purpose (DECISIONS entry of 2026-09-11 correcting the same-day diagnosis, #128).

**Log capture (admin log viewer):** the Api and the long-running Worker each register `AddLogCapture`: a logger provider (`LogCaptureProvider`) admits Information-and-above entries without any I/O into a bounded in-memory buffer (5,000 entries / 8 MiB, daily budget per process), and a batch writer (`LogCaptureWriter`, the first hosted service so it drains last) inserts them idempotently into `LogEntries` over its own small Npgsql pool. The viewer's own read paths run inside an `AsyncLocal` suppression scope (`LogCaptureSuppression`), so reading logs cannot generate logs. After a write the writer publishes at most one `logs.appended` hint per 2 s and process on `live:events`; like every other event it travels over the admin SSE stream (`GET /api/admin/live`) without payload and the page refetches over REST. Each process also writes a heartbeat row (`LogCaptureStatus`, at least every 60 s, also when capture is disabled) from which `GET /api/admin/logs/status` derives `healthy`/`stale`/`disabled`/`missing` per source. `RetentionPolicy.LogEntry` (7 days) is enforced by an hourly pass of `DataRetentionWorker`. Operating details: `docs/Operations.md` "Log viewer".

Publishing sites per event type (as of 2026-08-01):

| Event | Publisher |
|---|---|
| `usage.flushed` | Worker: `UsageFlushWorker` after a successful flush |
| `vote.changed` | Api: `VoteSessionEndpoints` (success arms of the vote POST/DELETE) |
| `channel.synced` | Worker: `Worker` (JOIN/RESYNC command **unconditional**, boot recovery only on change), `SevenTvPeriodicResyncWorker` and `SevenTvEventClient` (delta plus follow-up/gap-fill resyncs) **only on change** · Api: `SevenTvEndpoints` `POST /api/seventv/emote-sets/{emoteSetId}/sync-deleted` and `.../sync-restored`, per hit channel with ≥1 emote newly archived or newly un-archived (restore-per-set spec 5.4). The channel-bound `EmoteEndpoints` routes of the same name are the legacy Guid form (spec 5.6): they change no row any more, so they publish no live event of their own — only the guarded resync they trigger does, from the worker |
| `worker.health` | Worker: `WorkerHealthPublisher` |
| `worker.roster` | Worker: `WorkerRosterPublisher` (60 s cadence, one third of the health frequency) |

"Only on change" means: `SevenTvSyncResult.HasChanges` or `SevenTvDeltaOutcome.Applied` — see the DECISIONS entry of 2026-08-01.

---

## 4. Module specifications

### Module A: Twitch chat bot & analytics engine (Worker Service)

> **Implementation status:** A.1 (basic flow + spam protection/emote matching), A.2 (in-memory aggregator + batch flush) and A.3 (7TV sync, hybrid: EventAPI WebSocket + REST reconciliation — see below) are fully implemented. `EmotePurge.Worker` connects anonymously/read-only via `TwitchLib.Client` (no bot account, no OAuth token), joins/leaves channels on demand via Redis (`channel:bot:commands`, messages `JOIN:<name>`/`LEAVE:<name>`) and on startup automatically joins all `IsBotActive=true` channels from Postgres (boot recovery, principle 3). Every chat message received is matched against the active 7TV emotes of the respective channel (`IEmoteMatchCache`, `channelName → {name → slot key}` — since #373 the value is an `EmoteSlots.Id`; an emote whose seed of the active set is still unsettled is left out until the reconcile settles it) and hits are counted at most once per message in `IEmoteUsageCounter` (spam protection against copypasta), separated into human and bot in the channel's own room plus a third category for everything from foreign rooms of a Twitch shared-chat session (`UseCount`/`BotUseCount`/`SharedChatUseCount`, see DECISIONS 2026-09-01 and 2026-09-06 respectively); a separate `UsageFlushWorker` hosted service drains this counter every 30 seconds and upserts the counts into `UsageStat` via `IUsageStatFlushService`. Controlled through Minimal API endpoints in `EmotePurge.Api`: `POST /api/channels/{channelName}/join` upserts the `Channel` in Postgres (principle 1) and publishes `JOIN:<name>`; `DELETE /api/channels/{channelName}` hard-deletes the row (not merely deactivating it — see the decision log in CLAUDE.md) and publishes `LEAVE:<name>`; `GET /api/channels/{channelName}/usage-stats` returns the current `UsageStat` rows for debugging; `GET /api/channels/{channelName}/usage-stats/totals?from=&to=` returns, per emote, the `UseCount` summed over a freely chosen time range (the basis for the usage-stats dashboard as well as for the manager context column in Module C's voting results — no longer part of the score since 2026-08-01, see docs/DECISIONS.md). On every join the active 7TV emote set is resolved and fully synchronised into Postgres (`ISevenTvSyncService`, which also refreshes `IEmoteMatchCache` — and, since 2026-09-08, pre-warms it from the active Postgres rows **before** the first 7TV call whenever it is empty for that channel, so that a channel counts from the join onwards even when 7TV happens not to answer; see the DECISIONS entry of 2026-09-08); after that the hybrid 7TV sync keeps the inventory current — live deltas over the EventAPI WebSocket (`SevenTvEventWorker`/`SevenTvEventClient`, feature flag `SevenTv:EventApi:Enabled`) plus a `SevenTvPeriodicResyncWorker` that periodically repeats the same full sync for all active channels as reconciliation (cadence `SevenTv:ResyncIntervalSeconds`, default 60 s — see A.3). Since 2026-08-03 a `TwitchLivePollWorker` additionally polls `GET /helix/streams` for all active channels (batches of 100 via `user_login`, app access token by client credentials through `ITwitchAppTokenProvider`, cadence `Twitch:LivePollIntervalSeconds`, default 300 s) and writes live coverage per channel/UTC day to `ChannelLiveDay` — the data basis for marking stream days in the emote drilldown and for A10 stage 2 (see the DECISIONS entry of 2026-08-03). Since 2026-09-02 a `TwitchIdentityReconcileWorker` keeps `Channel` rows in sync with Helix by the immutable Twitch ID, following renames and merging duplicates that would otherwise arise (cadence `Twitch:IdentityReconcileIntervalMinutes`, default 60 minutes — see the DECISIONS entry of that date). Since 2026-09-23 a `DataRetentionWorker` enforces the retention periods of #243/#244 (`RetentionPolicy`: Twitch tokens, inactive accounts, ended vote sessions, audit log entries, deactivated channels) once a day by default (`Retention:IntervalHours`), after the boot recovery plus a startup delay (`Retention:StartupDelayMinutes`); it only deletes when `Retention:Enforce` is `true` (default `false`), and every pass — dry run or enforced — logs one summary line of counts only, never a login, a user id or a channel name.

Since 2026-10-11, `SystemLoadSampler` runs in both Api and Worker every `SystemLoad:IntervalSeconds` (default 30) and writes source-tagged process/cgroup/host samples. The Worker also runs `SystemLoadRollupWorker` at startup and hourly; it recomputes recent hours and catches up missing closable hours after `SystemLoad:RollupGraceMinutes` (default 5). Rollup is independent of retention enforcement and loads only candidate hours with their samples and one predecessor per process. Raw samples are kept for seven days and can be deleted only after their `(Source, HourUtc)` hourly row exists and the immediate successor's hour exists when that same-source, same-process sample is available; the predecessor can supply the cross-hour rate for the successor. Hourly rows are kept for thirteen calendar months. The schema is `SystemLoadSamples` plus `SystemLoadHourly`, keyed by `(Source, HourUtc)` for hourly upserts.

The Worker currently registers seventeen hosted services: `LogCaptureWriter` (or `LogCaptureHeartbeat` when `LogCapture:Enabled` is false; always first, so it stops last), `Worker`, `UsageFlushWorker`, `SevenTvPeriodicResyncWorker`, `SevenTvEventWorker`, `TwitchConnectionWatchdog`, `WorkerHealthPublisher`, `WorkerRosterPublisher`, `TwitchLivePollWorker`, `TwitchIdentityReconcileWorker`, `DataRetentionWorker`, `SystemLoadSampler`, `SystemLoadRollupWorker`, `ChatLogBackfillWorker`, `WishExpiryWorker` (expiry run of the wish epic, behind `Wishes:Enabled`), `BotAccountWorker` (the bot account's only writer, behind `BotAccount:Enabled` and `Wishes:Enabled`; holds the advisory lock `emotepurge:bot-account` and the runner epoch, upkeeps the token) and `WishCaptureWorker` (chat capture of wish emotes, always last). The shared sampler is also registered in Api; hourly rollup is Worker-only.

Bot mode of wish emotes (child 4 of the wish epic, behind `BotAccount:Enabled` and `Wishes:Enabled`, unofficial and not confirmed by 7TV): `BotAccountWorker` runs a pass every 30 seconds (or at once after a `BOTACCOUNT:` command) and is the only writer of the project's own 7TV account. A pass first runs the deadline step without lock or token (an open add or removal whose deadline passed is presented to the managers), then takes the Postgres advisory lock `emotepurge:bot-account` on its own connection and raises `RunnerEpoch` on that connection; without the lock the pass ends there. With the lock it upkeeps the token (open, verify, expiry, re-verification every six hours and after every lock acquisition) and, only while the token is verified in this pass, runs the wish part (`IWishBotPass`): (2) accepts 7TV editor invitations for channels that asked for the bot mode, (3) reads the bot's editor state once through the public v4 endpoint and books each activated channel as `bot`, `fallback` or suspended (`not_listed`, `not_editor`, `invitation_pending`, `bot_account_changed`), (4) runs the fallback for channels not in `bot`, (5) works the queue: adds with a confirmation schedule (read after 0 s, 30 s, 2, 5 and 15 minutes), removals only for entries the bot added itself, and at most one repair add after a removal that took other aliases of the same emote along. Every 7TV write is an attempt: its intent is committed before it is sent, it is sent under the channel row `FOR SHARE` and a fence on the credential row (`RunnerEpoch`) within one lock deadline of 28 seconds, and an answer of unknown outcome is never repeated but resolved by a read (`WishBotAttemptResolution`). The same fallback also runs as step 0 of the expiry run, even with the bot account switched off, so switching it off leaves no wish hanging. The api never calls 7TV for the bot and never holds the key that opens the token; it only records requests (`POST …/wishes/bot/activate`, `DELETE …/wishes/bot`, `bot-remove`, `recheck`) that the worker acts on. Runbook, kill switch and rollback: [Operations.md](Operations.md) "Bot account"; contracts: [DECISIONS.md](DECISIONS.md) "Wish emotes, child 4".

Automatic renewal of the bot token (behind `BotAccount:Renewal:Enabled`, additionally needs `BotAccount:Enabled` and `Wishes:Enabled`): the 7TV JWT lives 30 days, and a separate service, `EmotePurge.BotAccountRenewer`, renews it. It is a fifth project that references **only** `EmotePurge.Core` (plus Microsoft.Playwright), has its own image, and runs **outside the stack and outside the internet-facing server** (never in `docker-compose.prod.yml`); it has no database, no Redis and no key that opens the token. Its only connection is outbound: every few minutes it calls the Api's **machine route** `/api/internal/bot-account/renewal` (`POST tick`, `POST runs/{runId}`) with a bearer secret. The route has no session, no CORS and no `RequireAuthorization`; `BotAccountRenewerAuthorizationFilter` answers 404 while a switch is off and 401 without the current secret (a SHA-256 hash is the only thing the server stores, compared in constant time), and a reserved rate-limit bucket keeps the renewer from starving. `tick` books a sign of life and, when a renewal is due (inside `LeadDays`, or requested with "Renew now"), claims one run under the credential row lock; the renewer then logs in to 7TV headlessly with the bot account's **Twitch session**, a cookie file that exists only at the renewer host, and reports the fresh JWT. The Api checks identity, lifetime and key, seals the token and swaps it in under fences on `CredentialVersion`, `KillSwitchVersion` and the run's lease; the worker's re-verification then proves the new token. The Twitch session is the one new secret of this design and it never reaches the server; the trust boundary and its consequences (emergency-stop order, restore step) are in DECISIONS "Wish emotes, child 4" (s), (t) and (u). Alarms come from a payload-free `GET /api/health/bot-account` (404 while `BotAccount:Enabled` is off; `GET /api/health` is never affected). A helper mode `capture-session` of the same project attaches to a hand-started browser to export the cookie file; the image itself never performs a password login. Runbook: [Operations.md](Operations.md) "Automatic token renewal".

Chat capture of wish emotes (child 6 of the wish epic, behind `Wishes:Enabled` and `Wishes:Capture:Enabled`): the existing chat handler in `TwitchChatManager` reads the IRC tag `custom-reward-id` of a line, checks its shape and hands a `RewardObservation` to a bounded in-memory queue (1,000 entries; no I/O on the read loop; overflow and shutdown refusals are counted). `WishCaptureWorker` drains the queue in order and passes each observation to `IWishCaptureService`, which decides it on the database behind the channel lock: a candidate while a manager is teaching a reward, or an open (`pending`) wish for a known reward, deduplicated by the IRC message id. The reconcile then links an open wish to a set entry by emote id or alias. The same worker runs the housekeeping tick every minute (also with the capture switched off) and, with the capture on, records stretches in which it was not listening (`WishCaptureGaps`, an approximation) and a life stamp. Only rewards that require a text input arrive in chat and can be captured. Switch, migration and rollback: [Operations.md](Operations.md) "Wish emotes"; contracts: [DECISIONS.md](DECISIONS.md) "Wish emotes, child 6".

#### A.1 IRC chat listener & spam protection

- Connects via `TwitchLib.Client` to all active Twitch channels.
- Messages are split on spaces (`string.Split(' ')`) and matched against a `HashSet<string>`.
- **Spam protection:** Every emote that occurs is counted **at most once per chat message** (prevents distortion by spam copypastas).
- **Connecting and reconnecting.** Three roles are cleanly separated: the transport (`TwitchChatManager`) holds exactly one `TwitchClient`, performs joins under a throttle and makes no timing decision of its own. TwitchLib events and a periodic tick only deliver a signal when the connection is gone or suspect — several signals in quick succession coalesce into a single rebuild. A dedicated rebuild loop (`TwitchConnectionWatchdog`) waits for that signal or the tick, replaces the client where needed instead of repairing it and afterwards rejoins under a throttle outside the read loop; TwitchLib no longer reconnects by itself. Alongside that, a watchdog net covers a connection that goes silent without TwitchLib reporting anything: on an idle connection it sends a `PING` of its own, and rebuilds when no IRC frame (the `PONG` included) has arrived for about two minutes — the numbers behind this (backoff curve, thresholds) are in `docs/DECISIONS.md`, not here.

#### A.2 In-Memory Aggregator & Batch Flush

- Counts are incremented in a `ConcurrentDictionary<string, int>` (key: `EmoteId`).
- A timer performs a batch flush into the PostgreSQL database every **30 seconds**.

#### A.3 7TV sync engine (hybrid: EventAPI WebSocket live deltas + periodic REST reconciliation)

> **Deviation from the original specification — history:** Originally implemented as **one shared** WebSocket connection to `wss://events.7tv.io/v3` (`ISevenTvEventClient`/`SevenTvEventClient`) with `emote_set.update` subscriptions per channel on a single connection. Investigated systematically on 2026-07-24/25 across several live tests (channels `vassilly`, `sensitron`, among others): dispatches demonstrably did **not** arrive reliably — sometimes delayed by several minutes, sometimes not at all (e.g. an emote "REITEN" added live that never arrived by dispatch, although another 7TV client (DankChat) received the update correctly). The subscriptions themselves were registered correctly on the server side (confirmed by `Ack` frame, `subscription_limit` far from exhausted). An analysis of the official 7TV browser extension source code (github.com/SevenTV/Extension, `src/worker/worker.http.ts`) revealed two differences — wildcard subscription type `emote_set.*` instead of `emote_set.update`, plus an additional channel-scoped subscription (`condition: {ctx: "channel", platform: "TWITCH", id: <TwitchChannelId>}`, survives set changes) — both retrofitted on a trial basis without measurably improving reliability. Since the REST full sync (`ISevenTvSyncService.SyncChannelAsync`) was reliable in every test, the entire WebSocket logic was removed and replaced by a periodic REST resync (**decision**, see docs/DECISIONS.md for the full course of events).
>
> **Addendum 2026-07-30:** The re-investigation [Untersuchung-7TV-WebSocket-2026-07-30.md](Untersuchung-7TV-WebSocket-2026-07-30.md) **refuted** the attribution "demonstrably unreliable on 7TV's side": the cause was two implementation errors of our own (resubscribe before the connection was established; the parser read `added`/`removed` instead of the actual wire format `pushed`/`pulled`), and the channel-scoped subscription is a presence scope on the server side that structurally does not deliver channel set updates. The WebSocket was thereupon reintroduced as a **supplement** (entry "7TV-EventAPI-WebSocket wieder eingeführt" in docs/DECISIONS.md): `SevenTvEventWorker`/`SevenTvEventClient` deliver live deltas (`emote_set.*` + `user.*`, each `{object_id}`), the periodic REST resync stays in place as mandatory reconciliation — the EventAPI has no resume/replay and drops every connection after a TTL of about 1 h. Feature flag `SevenTv:EventApi:Enabled` (default off), resync cadence `SevenTv:ResyncIntervalSeconds` (default 60 s, manually stretchable once WS operation has proven itself).
>
> **API version:** the backend (REST + read-only GQL for the Twitch→7TV user resolution + EventAPI) stays on 7TV v3, not v4. v4 exists as a GraphQL API but has no event channel (no `events.7tv.io/v4`, GQL schema without subscriptions) — the v3 EventAPI is the only live path and is not deprecated (as of 2026-07-30). **Exception since 2026-09-10 (#149):** the frontend's write surface (module D, mass-delete engine: import, restore, delete) talks to `https://7tv.io/v4/gql`, because `v3`'s alias validator rejects umlauts and `v4` fixed that — see section "Module D" and DECISIONS.md.
>
> **Resolving channel → emote set:** 7TV's REST endpoint (`/v3/users/twitch/{twitchUserId}`) accepts only the numeric Twitch user ID, not the username. `ISevenTvApiClient` resolves the Twitch username through 7TV's own GraphQL user search instead (`/v3/gql`, `users(query: ...)`, filtered to an exact hit in `connections[]` with `platform=="TWITCH"`). That already populates `Channel.TwitchChannelId` today (not only through the future Module B) — semantically the same numeric ID, only populated by a different route. **This path is older than the Twitch app registration and its stated rationale has expired:** it used to read "since no Twitch Helix API/app registration is used by design", which stopped being true on 2026-08-03, when `ITwitchAppTokenProvider` arrived with the live-coverage poll. Helix is used in several places today — `TwitchLivePollWorker`, `ChannelIdentityService`, `MyChannelsService` and the live role checks of §B.2. The 7TV resolution path itself is unchanged; only the reason given for it was wrong.

- On every join: a one-off full sync (`SyncChannelAsync`) — resolves Twitch username → 7TV emote set, reconciles all `Emote` rows (add/update/archive) against Postgres, refreshes `IEmoteMatchCache` and registers the set plus the 7TV user ID as the desired EventAPI subscriptions (`SevenTvSubscriptionRegistry`, desired-state-first).
- **Live path (feature flag):** `SevenTvEventWorker` holds exactly one EventAPI connection (`SevenTvEventClient`); subscriptions are rebuilt from the registry after **every** hello (deduplicated per `(type, object_id)` — shared sets yield one subscription), dispatches are processed strictly sequentially and applied as deltas via `ApplyEmoteSetUpdateAsync` under the `ChannelSyncGate` (followed by a full `IEmoteMatchCache` reload, no incremental cache patching). `user.update` detects set changes; heartbeat watchdog (3× the interval), op-4/7 reconnects and the ~1 h server TTL are normal cases with a gap-filling full sync after every reconnect.
- `SevenTvPeriodicResyncWorker` (its own `BackgroundService`) periodically repeats the same full sync for **all** `IsBotActive=true` channels (default 60 s) — mandatory as reconciliation alongside the WebSocket (no resume/replay at 7TV), catches set/account changes and missed dispatches and converges the subscriptions (`EnsureSubscribed` on every tick). A sync that fails for one channel is logged and skipped without affecting the other channels or the worker host.
- **Leave observations and entry stamps (#201 T-C).** Besides the emote rows the sync records *where it credibly saw an emote leave a set* (`EmoteSetLeaveObservations`, an atomic `GREATEST` upsert inside an explicit transaction per save attempt, written for EventAPI pulls, our own delete reports and REST-observed archivals once the row is outside a 30-minute credibility window) and stamps `Emote.LastEnteredSetAtUtc` when a row begins as a member. It deletes no tag placement: whether a placement still holds is decided when it is read, against its own `RegisteredAtUtc`. This changes the worker's behaviour without a worker source change, so the worker image is rebuilt and deployed with the Api. Rationale and limits: DECISIONS "Tags gain placements" (#201 T-C).
- Cost: one 7TV REST request per active channel and resync tick plus one standing WebSocket connection — negligible at the current/foreseeable channel count, no rate limiting observed. Health: `GET /api/worker/health` returns the EventAPI state as a `sevenTv` sub-object (`disabled/disconnected/stale/connected`, staleness measured on heartbeat frames).
- **7TV's search bucket is the one 7TV limit this module can hit (since 2026-10-03).** The `users(query:)` resolution above draws from the same `x-ratelimit-search-*` bucket as the Api's leaderboard import (`emotes.search`): 100 requests per ~60 s across v3 and v4, an overdraft locks it for about an hour, and the lockout arrives as HTTP 200 with `extensions.status: 429`. Both consumers charge one shared, fail-closed budget in Redis (`ISevenTvSearchBudget`, `RedisSevenTvSearchBudget`: rolling window of 50 per 60 s, at most 40 of them for the resolution, so the leaderboard keeps a reserve) before every search, and the client reports every answer back, so a rate limit (or, as a precaution, a nearly empty bucket) seen by one process blocks both until 7TV's reset; only the rate limit is shown to leaderboard users as one. A channel whose Twitch id does not resolve backs off per channel (`TwitchIdResolutionBackoff`, 1 min doubling to 1 h) instead of costing a search on every tick. Redis down or slower than 1 s refuses the search only; channels with a stored id sync as before. Configuration `SevenTv:SearchBudget:*`; design note [Konzept-7TV-Such-Budget-2026-10-03.md](Konzept-7TV-Such-Budget-2026-10-03.md), rationale in DECISIONS.md.

### Module B: Auth & dynamic role system

#### B.1 Authentication

- Twitch OAuth2 flow via the web API: `/api/auth/twitch/login` and `/api/auth/twitch/callback`.
- Requests exactly `user:read:moderated_channels` and `user:read:subscriptions` (`TwitchOAuthDefaults.RequestedScopes`) — no email scope, nothing writable (#242).

#### B.2 Live role check

- Twitch roles are not stored persistently in PostgreSQL.
- On a vote request the backend checks the user's roles live via the Twitch Helix API.
- Results are cached in Redis (`Auth:ModCheckCacheTtlMinutes`, default **10 minutes**) to conserve rate limits.

#### B.3 Roles and authorization filters — the binding overview

There is **no** `Role` column and no role enum. "Role" here means: one of four check methods fires. Authorization runs exclusively through `IEndpointFilter` classes in `src/EmotePurge.Api/Auth/`, never through ASP.NET Core policies (rule 6).

**The four role sources** (`Infrastructure/Services/ChannelAccessService.cs`):

| Role | Where from | Particularity |
|---|---|---|
| **Global Admin** | Config `Auth:AdminTwitchUserIds`, matched ordinally against `principal.TwitchUserId` (a comma-separated scalar from env/user secret **beats** the JSON array from `appsettings.json`). `Auth:AdminTwitchLogins` is a transitional fallback that applies only while the id list is empty; a non-empty id list decides alone and the login list is ignored with a startup warning | channel-independent |
| **Broadcaster** | `Channel.TwitchChannelId` against `principal.TwitchUserId` | Login comparison only as a fallback, as long as the ID has never been resolved. If the login matches but the ID does not → **rejected plus a warning in the log**: Twitch releases names again after a rename |
| **Moderator** | Helix `GetModeratedChannelLogins`, via `IModRoleCache` | cached positively as well as negatively; an `/unmod` takes up to 10 minutes to take effect |
| **7TV editor** | 7TV's `editor_of` relation | **only** read access to usage stats plus the legacy Guid-keyed `sync-deleted`/`sync-restored` (restore-per-set spec 5.6 — audit and a guarded resync, no row change any more), plus tag maintenance and tag runs; never channel management (the settings tab, chat-log backfill, activity log, vote sessions, wishes and channel join/leave stay manager-only; mass delete and import are set operations gated by 7TV editing rights on the set, which editors have) |

**Precedence:** `CanManageChannelAsync` = admin → broadcaster → moderator. `CanViewUsageStatsAsync` = *exactly that* plus 7TV editor. Thus `CanManageChannelAsync ⊂ CanViewUsageStatsAsync` holds strictly; the only difference is the editor.

**The seven filters:**

| Filter | Lets through | Rejection |
|---|---|---|
| `GlobalAdminAuthorizationFilter` | admin only | 401 without a principal, otherwise 403 |
| `ChannelManagementAuthorizationFilter` | admin, broadcaster, moderator | 400 `invalid_channel_name` · 401 · 403 |
| `UsageStatsAccessAuthorizationFilter` | + 7TV editor | as above |
| `ChannelBroadcasterAuthorizationFilter` (#245) | the channel's own broadcaster only — **no** admin, **no** moderator; a row without a stored id passes (the service proves it live) | 400 `invalid_channel_name` · 401 · 404 `channel_not_found` · 403 |
| `ChannelBroadcasterSummaryAuthorizationFilter` (#245, data summary) | as above, but a row without a stored id passes only when its name is the caller's current login — the summary has no live proof | as above |
| `TrackedChannelFilter` (#245) | any principal, but only for a channel with a row; sits *before* the authorization filter on the channel audit log | 400 · 401 · 404 `channel_not_found` |
| `VoteEligibilityFilter` (casting a vote) | admin/broadcaster/mod **always**, otherwise per `AllowedRoles` | 404 `vote_session_not_found` · **409 `vote_session_ended`** · 403 |
| `VoteAudienceFilter` (viewing results) | the same role logic | 404 · 403 — **no 409**: ended sessions stay visible to their target audience |

`ChannelNameValidationFilter` lives in `Validation/`, not `Auth/`: it only checks the format (`^[a-z0-9_]{4,25}$` after `ChannelName.Normalize`) and applies only where the route actually carries a `channelName`.

**Endpoint → filter mapping** (group filters resolved):

| Group | Filter of the group | Deviations of individual endpoints |
|---|---|---|
| `/api/channels` | Auth + ChannelNameValidation | `GET /{name}`, `GET /{name}/audit-log`, `POST /{name}/join`, `DELETE /{name}` → additionally ChannelManagement · **`POST /{name}/resync` → UsageStatsAccess** (deliberately the wider filter, see the decision log) with its own policy `ChannelResync` **plus** a per-channel cooldown · **`DELETE /{name}/purge` → GlobalAdmin** (the only admin endpoint outside `/api/admin`) · **`DELETE /{name}/data` → ChannelBroadcaster, `GET /{name}/data-summary` → ChannelBroadcasterSummary** (the broadcaster's own erasure and its dialog numbers, #245) · `GET /{name}/audit-log` additionally **TrackedChannel** first (404 without a row) · `GET /{name}/permissions` and `GET /mine` → **deliberately without** an authorization filter |
| `/api/channels/{name}/emotes` | Auth + ChannelNameValidation + **UsageStatsAccess** + `ExternalApi` | `POST /sync-deleted` and `POST /sync-restored` use `Bookkeeping` instead of `ExternalApi` — together with `GET /{name}/audit-log` the three endpoints with that policy. Both are now the legacy Guid-keyed form only (restore-per-set spec 5.6): the set-centric report lives at `POST /api/seventv/emote-sets/{emoteSetId}/sync-deleted`/`.../sync-restored` instead, authorized by 7TV editing rights rather than this group's filter chain |
| `GET /api/channels/{name}/emote-sets/{emoteSetId}/emotes` (a route of its own, not in a group) | Auth + ChannelNameValidation + UsageStatsAccess + EmoteSetIdValidation + policy `TrackedEmoteSetPreview` (30/min per user) | Fail-closed membership proof before the preview: 404 bare (channel not tracked) · 404 `emote_set_not_found` (set not in the channel) · 503 `foreign_channel_seventv_unavailable`. A tracked channel's set preview no longer shares the `ForeignEmoteLookup` bucket. |
| `/api/channels/{name}/usage-stats` | Auth + ChannelNameValidation + UsageStatsAccess + `ExternalApi` | — |
| `/api/channels/{name}/tags` (read group) | Auth + ChannelNameValidation + **UsageStatsAccess** + `InteractiveRead` | `GET ""` and `GET /{tagId}/entries` additionally EmoteSetIdValidation (after authorization); 404 `channel_not_found`/`tag_not_found` |
| `/api/channels/{name}/tags` (maintenance group) | Auth + ChannelNameValidation + **UsageStatsAccess** (managers and 7TV editors) + `Bookkeeping` | `POST`, `PATCH /{tagId}`, `DELETE /{tagId}`, `POST /{tagId}/entries`, `POST /{tagId}/entries/remove`; 400 `tag_name_invalid`/`emote_ids_*` · 404 `tag_not_found` · 409 `tag_name_taken`/`tag_limit_reached`/`tag_entry_limit_reached` |
| `/api/channels/{name}/tags/{tagId}` (report group, #201 T-C) | Auth + ChannelNameValidation + **UsageStatsAccess** + `Bookkeeping`; **the 7TV ownership ladder runs in the handler** (`IImportTargetOwnershipService` via `EmoteSetOwnershipRejection`, after the form step and the actor: 404 `emote_set_not_found` · bare 403 · 503 `foreign_channel_seventv_unavailable`) | `POST /operations` (register, 201/200), `POST /placements` (play-in report), `POST /placements/removed` (removal report); 400 `tag_operation_id_invalid`/`tag_operation_kind_invalid`/`invalid_emote_set_id`/`emote_ids_invalid` · 404 `channel_not_found`/`tag_not_found`/`tag_operation_unknown` · 409 `tag_operation_conflict`; `GET /{name}/permissions` additionally carries `tagRunsEnabled` (`Tags:RunsEnabled`) |
| `/api/channels/{name}/vote-sessions` | Auth + ChannelNameValidation | `POST`, `POST /{id}/end`, `DELETE /{id}` → ChannelManagement · `GET /{id}/results` → VoteAudience · `POST`/`DELETE .../votes` → VoteEligibility · `GET` (list) → **no filter**, filtered per session in the handler |
| `/api/admin` | Auth + **GlobalAdmin** | no rate limit (deliberately) and **no `ChannelNameValidationFilter`** — `POST /channels/{name}/resync` therefore returns no 400 for an invalid name |
| `/api/auth` | none | `login`, `callback`, `logout` are public; `logout` deliberately so, so that an expired session can still delete its cookie |

**Authenticated, but open to everyone logged in** — that is intent, not a gap: `GET /{name}/permissions` (reports itself what the caller would be allowed to do), `GET /channels/mine`, `GET /vote-sessions/mine`, `GET /auth/me`, the vote-session list (filtered per row in the handler) and `GET /{name}/live` (SSE events are pure "something has changed" pings without payload).

**Public without login:** `GET /api/worker/health` (minimal payload, feeds the header badge) and, since 2026-08-05, `GET /api/health` (payload-free, status code only: 200 on `connected`, otherwise 503 — the target of the container HEALTHCHECKs and of the external uptime monitor, rate-limit policy `PublicHealth`) plus, since #516, `GET /api/health/channels` (payload-free as well: 200 while every channel the worker is meant to be in is confirmed or within its grace, 503 when one is overdue or the verdict cannot be reached; own policy `PublicChannelHealth`, never a container HEALTHCHECK target). This completes finding **Z1** from wave E in full: admin detail behind `GET /api/admin/health` (since 2026-07-31), badge payload minimal, machine endpoint payload-free.

**`AllowedRoles` in practice:** `Everyone` (1) short-circuits immediately. `Subs` (2) triggers a Helix sub check. `Mods` (8) and `Broadcaster` (16) are **never evaluated explicitly** — they are already covered by the `CanManageChannelAsync` short circuit, which gives managers voting rights independently of the flags. **`VIPs` (4) is defined but unusable**: session creation rejects it with `vips_not_supported`, because Twitch has no endpoint through which a user can report their own VIP status.

### Module C: Voting engine & net vote score

- Voting venue: voting takes place exclusively in the web dashboard (not in chat).
- Parallel sessions: allow flexible votes (e.g. "July monthly clean-up").
- Target-audience restriction (`AllowedRoles`, `[Flags]`): who may vote can be specified — `Everyone = 1`, `Subs = 2`, `VIPs = 4`, `Mods = 8`, `Broadcaster = 16`.
- **Emote subset per session (since 2026-08-01):** The creator can give the session an explicit ballot (`VoteSessionEmote` join table, `emoteIds` at creation time). Without a selection the session dynamically covers all non-archived channel emotes (the pre-existing behaviour, no join rows). A curated ballot is fixed from creation onwards; if a member drops out of the 7TV set mid-session it stays visible with a badge (votes preserved), further votes on it are blocked.
- The score (since 2026-08-01, previously `f(Chat-Nutzung) + (Keep − Delete)`):

$$\text{Score} = \text{Keep-Votes} - \text{Delete-Votes}$$

  Chat usage **no longer** enters into it — the mods already consume the usage data while curating the ballot, and normalised 0–100 usage points dominated raw ±N votes. Usage stays available to managers as a context column (`TotalUseCount`, `null` for non-managers). Results sort ascending (delete candidates first), tiebreaker: more total votes. `VoterCount` (distinct voters) qualifies thin participation in the UI.

### Module D: Angular dashboard (overview, usage stats, voting UI, mass-delete engine)

> **Implementation status:** Fully implemented (2026-07-26) — full details/gotchas in the decision log in CLAUDE.md, only the concretised specification here.

- **Pages/routes (`web/src/app/app.routes.ts`):** `/welcome` (public, guard-less landing page — the entry point for anonymous visitors, e.g. via a shared link), `/login`, `/unavailable` (stands in for a guarded page while `/api/auth/me` fails without a 401; the address bar keeps the requested URL — DECISIONS 2026-12-30), `/` (overview, `homeGuard` — anonymous visitors end up on `/welcome` instead of the login form; when logged in: one's own tracked **and** untracked moderated channels, `GET /api/channels/mine` — the former admin section "all tracked channels + join form" on the same page was removed on 2026-07-31 in favour of the `/admin` area), `/admin/*` (global admin area, `adminGuard`: monitoring, channel list, audit log), `/my-votings` (one's own cross-channel voting history, `authGuard` — deliberately a sibling route of the channel workspace routes, not nested underneath them, since it is not bound to any single `channelName` route value), `/channels/:channelName/usage-stats` (`usageStatsAccessGuard` — a real permission for the channel, not just a login: admin/broadcaster/live moderator or 7TV editor), `/channels/:channelName/vote-sessions` (list, `authGuard` — login required only, the list itself has no session-specific role restriction), `/channels/:channelName/vote-sessions/:sessionId` (detail, `voteSessionAccessGuard` — login **and** genuine membership of the target audience of this particular session). **Anonymous share links were removed on 2026-07-27** (an explicit user decision, reversing an earlier design decision): voting pages were originally reachable without a login requirement by design, but now require a login throughout — see the decision log in CLAUDE.md for the full course of events.
- **Grid instead of list:** With up to ~1,000 emotes per channel a single-column list would be impractically long to scroll. Usage stats and voting results therefore render the emotes as a responsive grid (2–8 columns depending on window width) — `CdkVirtualScrollViewport` virtualises **rows** of several cards each (row chunking), not individual emotes; the column count reacts to resizing live.
- Multi-selection (checkbox + shift-click range selection) identical on both grid pages.
- Virtual scrolling: use of the Angular CDK `CdkVirtualScrollViewport` for smooth rendering.
- Direct GraphQL execution: write tokens stay locally in the browser (`sessionStorage`).
- Batch delete queue: on the delete command the frontend sends the mutation directly from the browser to `https://7tv.io/v4/gql` (`v3` until 2026-09-10, see #149 and DECISIONS.md — `v4` dropped the `action` enum and gives each operation its own field under `emoteSets { emoteSet(id:) { … } }`):

```graphql
mutation RemoveEmote($setId: Id!, $emoteId: Id!) {
  emoteSets {
    emoteSet(id: $setId) {
      removeEmote(id: { emoteId: $emoteId }) {
        id
      }
    }
  }
}
```

- **Two removal forms (since #378).** The mutation above is the **id form**: one `removeEmote` with `{ emoteId }` takes **every** entry of that 7TV id out of the set. It stays the form for the vote page's removals, the import run's replace rows, the undo, and the delete run's id rows (a card that is in emote mode, for example one whose seed is still unsettled). A card of a slot-aware usage page is one set entry, so its delete run sends the **slot form** (`REMOVE_SLOT_ENTRY_MUTATION` in `seven-tv-delete.service.ts`), which names the entry by its alias and removes only that one:

```graphql
mutation RemoveSlotEntry($setId: Id!, $emoteId: Id!, $alias: String!) {
  emoteSets {
    emoteSet(id: $setId) {
      removeEmote(id: { emoteId: $emoteId, alias: $alias }) {
        id
      }
    }
  }
}
```

  `$alias` is required (`String!`) on purpose: without an alias 7TV reads the request as "every entry of the id". The two forms are separate constants, so the id form keeps sending today's bytes. An emote under two aliases is therefore deleted per card, and the sibling alias stays in the set.

- **Rate limiting: sequential, self-regulating (since 2026-08-01).** Starts at a delay of ~275 ms between requests; 7TV's actual quota for the `emote_set_change` bucket is not public (it lives in 7TV's database, not in the open-source tree), so it is learned at runtime from the first rejection. A rate-limited mutation does **not** count as failed: 7TV answers with HTTP 200 and the details in `errors[0].extensions` (`code: "RATE_LIMIT_EXCEEDED"`, `headers["x-ratelimit-emote_set_change-*"]`), the emote is retried after the reported `reset` (max. 5 wait cycles) and the pacing of the rest of the run is set to `window / quota × 1.1`. The identically named response headers are **not** readable via CORS (`Access-Control-Expose-Headers` lists only `x-access-token`, `x-request-id`, `x-auth-failure`), so proactive pacing is impossible in the browser — details and sources in [DECISIONS.md](DECISIONS.md).
- **Backend sync — deviation from the original specification:** The frontend reports deleted/restored ids to the C# API via `POST /api/seventv/emote-sets/{emoteSetId}/sync-deleted`/`.../sync-restored` (set-centric, restore-per-set spec 5.1) — the reported 7TV emote set, not a channel, is the address, and every tracked channel with that set active is written; an untracked or non-active set still leaves an audit trail. It marks the affected `Emote` rows as `IsArchived = true`/`false` (soft archive, no hard delete — see the decision log in CLAUDE.md); the 1-minute `SevenTvPeriodicResyncWorker` remains the actual safety net. **Reports can name the entries (since #376/#378).** Besides `sevenTvEmoteIds`, the body may carry `entries`, each `{ sevenTvEmoteId, slotId, alias, addedAt }` (`SyncInSetRequest.Entries`; `addedAt` is the `firstSeenAt` of the usage row the `slotId` was read from, i.e. the generation the browser acted on, and a `slotId` requires an `addedAt`). With entries the report archives (`sync-deleted`) or resumes (`sync-restored`) **per slot**: a slot is only touched while it still is the reported generation in the channel its `slotId` belongs to, and the emote row is archived, together with its leave observation, only when the report removed the emote's **last** active slot — deleting one of two aliases leaves the emote active. Entries resolve by three rules, and a call that resolves nothing still answers 2xx: (1) the generation check applies only in the **origin** channel, the one the `slotId` belongs to — there the slot must still carry the reported `addedAt`, otherwise (re-dated, provisional date, re-keyed) the entry is a no-op; (2) in every other hit channel, and in all of them when the `slotId` is unknown or belongs to a channel that is no hit, the slot is the one own authoritative slot with the same date (on a tie the one named like the alias) — none or still several means nothing is written there and the REST reconcile settles it, so an unknown or foreign `slotId` is **not** a no-op overall; (3) on the resolved slot a delete of an already archived target is a slot no-op (it can still write one leave observation when the emote has no active own slot left, is archived and is no never-active placeholder), and a restore of an already active target is a no-op. The refusals are a `slotId` that belongs to another 7TV emote than the entry, answered 400 `emote_ids_invalid` with nothing written, and, before the owner check, a formally malformed body (for example a `slotId` without `addedAt`), answered 400 `invalid_request_body`. An entry without `slotId` is skipped, and a report without `entries` keeps the per-id behaviour of before slots. The response shape is unchanged. **The channel-scoped `POST /api/channels/{channelName}/emotes/sync-deleted`/`.../sync-restored` still exist** (consistent with every other channel-related endpoint, sitting behind `UsageStatsAccessAuthorizationFilter` — not `ChannelManagementAuthorizationFilter`, since 7TV editors of the channel may report as well, see that class's comment), **but only as the legacy Guid-keyed form (E4): it changes no `Emote` row at all any more** — a browser tab open across a 7TV set switch could otherwise archive a row of the *new* active set on the strength of a body that carries no set of its own. It only counts and audits (`legacyBodyForm: true`) and then triggers the same guarded per-channel resync the set-centric routes use, which is what actually reconciles the row against 7TV.
- **Voting UI:** Thumbs up/down per emote (keep/delete), one's own vote is highlighted (`MyVote`, delivered along with the results — since the login requirement of 2026-07-27 always a real user, no anonymous `null` case any more); session creation/ending/deletion is visible only to managers (`ChannelManagementAuthorizationFilter`), the results view sits behind `VoteAudienceFilter` (login + membership of the session's target audience, still visible to the original target audience after the session has ended). **One creation entry point (since 2026-09-19):** "Put up for vote" from the multi-selection of the usage-stats grid (`CreateVoteSessionDialog`, which passes the selection on as a fixed ballot). The voting list's own inline form is gone, but the dynamic whole-set ballot it used to produce (`emoteIds: null`) is still a valid shape in the API contract (`CreateVoteSessionRequest`, `VoteSessionCreateRequest`, `VoteSessionService.CreateAsync`) — it just has no UI surface creating it anymore.
- **Internationalisation (i18n):** Transloco (`@jsverse/transloco`), two languages (`de`/`en`), locale files under `web/public/i18n/{de,en}.json`. `web/src/app/core/i18n/language.service.ts` (`LanguageService`) holds the active language as a signal, persists the choice in `localStorage` and, without a stored preference, falls back to the browser language or German (the primary target audience). Switching at runtime without a reload.
- **Stable error-code contract:** On errors the Api returns exclusively language-neutral codes (`{ errorCode = "..." }`), never finished text — translation happens exactly once, in the frontend. The chain: `src/EmotePurge.Api/Validation/ApiErrorCodes.cs` (constants) → `web/src/app/core/i18n/api-error.ts` (`apiErrorTranslationKey`, maps `errorCode` to an `errors.api.<code>` translation key, with a status-code fallback for responses without a body, e.g. a bare `Forbid()`) → `errors.api.*` entries in both locale files. The contract is kept in sync manually across these three places by design (no generator); `web/src/app/core/i18n/api-error.spec.ts` reconciles the known codes against both locale files.
- **Pagination:** `PagedResult<T>` (`src/EmotePurge.Core/Services/PagedResult.cs`, a `record` with `Items`/`Page`/`PageSize`/`TotalCount`/computed `TotalPages`) as the generic paging envelope for list endpoints (among others the vote-session lists). `web/src/app/shared/pagination/pager.ts` (the `Pager` component) renders next/previous + "page X of Y" on top of it, reused on all paginated list pages.

### Module Admin: Global admin area

Not part of the original specification, but in scope a module of its own: a vertical slice from the entity through to the page, reachable under `/admin/*` behind the `adminGuard`. Access is governed exclusively by the allowlist `Auth:AdminTwitchUserIds` (Twitch user ids; the login list `Auth:AdminTwitchLogins` is only a transitional fallback) — channel-independent, no Twitch role.

**Eight endpoints**, all in the `/api/admin` group behind `GlobalAdminAuthorizationFilter`:

| Endpoint | Purpose |
|---|---|
| `GET /health` | Worker health snapshot, the authenticated sister of the public `/api/worker/health` |
| `GET /live` | its own SSE stream (implemented in `LiveEndpoints.OpenAdminAsync`, registered in `AdminEndpoints` — only that way does it inherit the group's admin filter) |
| `GET /channels` | all tracked channels together with aggregates (emote and vote-session counts) |
| `POST /channels/{name}/resync` | trigger a 7TV full sync for one channel |
| `GET /users` | all users with a derived token status |
| `POST /users/{id}/revoke-sessions` | sets `User.SessionsValidFromUtc` — invalidates existing cookies on the server side |
| `POST /users/{id}/invalidate-role-cache` | deletes the user's `modcheck:`/`subcheck:`/`7tveditor:` keys from Redis without waiting out the 10-minute TTL |
| `GET /audit-log` | paginated history of privileged actions |

**Audit log.** Every privileged action writes an `AuditLogEntry` row with the actor, `Action` (one of the `AuditActions` constants), an optional channel reference, a target and free-form `DetailsJson`. Logged are channel join/leave/purge/resync, channel rename and merge, vote-session creation/ending/deletion, the three emote sync actions (`emotes.syncDeleted`, `emotes.syncRestored`, `emotes.syncImported`), session revoke and role-cache invalidation.

**`DELETE /api/channels/{name}/purge` is the only admin endpoint outside the group** and carries its `GlobalAdminAuthorizationFilter` individually. It deletes the channel along with the cascade (emotes, usage stats, vote sessions) and deliberately does **not** sit behind `ChannelManagementAuthorizationFilter`: that filter's moderator branch depends on a cache up to 10 minutes old, and a freshly de-modded user could thereby still destroy an entire channel. **The broadcaster has their own, narrower route (#245):** `DELETE /api/channels/{name}/data?expectedTwitchUserId=` behind `ChannelBroadcasterAuthorizationFilter` removes the channel's data and leaves a re-add lock (see the decision log); the admin purge above stays unlocked and writes no lock.

**Two known deviations:** The `/api/admin` group registers **no** `RequireRateLimiting` (deliberately — admins are a closed, small set) and **no** `ChannelNameValidationFilter`. The latter means: for a formally invalid channel name `POST /channels/{name}/resync` does not answer with `400 invalid_channel_name` as everywhere else, but runs into the normal not-found path.

## 5. Database model (Entity Framework Core schema)

> **Deviation from the original specification (`Emote`):** The 7TV ObjectID is **no longer** the primary key; it lives in `SevenTvEmoteId`. Reason: one 7TV emote can be active in several channels at the same time; since `Emote` is a row per channel (`ChannelId` column), the 7TV ID as a global PK would have caused a primary-key collision for shared emotes. Instead `Id` is an internal Guid PK, and a unique index on `(ChannelId, SevenTvEmoteId)` ensures uniqueness per channel. `UsageStat.EmoteId` references this internal PK.
>
> In addition, `UsageStat` has a unique index on `(SlotId, EmoteSetId, Date)` (since migration `SwitchUsageStatsToSlotKey`, #373; before that `(EmoteId, EmoteSetId, Date)` from #200 and originally `(EmoteId, Date)`, the emote index now stays as a non-unique covering index), so that the 30-second batch flush maintains exactly one aggregated row per slot, emote set and day instead of many individual rows. `Date` is typed as `DateOnly`/Postgres `date` (not `DateTime`/`timestamptz`) — that makes the "UTC calendar day" character of the column type-safe instead of merely a comment, and the index carries `UseCount` as an include column so that time-range sum queries (`SUM(UseCount) WHERE Date BETWEEN from AND to`) can in principle run as an index-only scan — `BotUseCount` (see DECISIONS 2026-09-01) is deliberately **not** in the include, because no aggregate query reads it. `SharedChatUseCount` (see DECISIONS 2026-09-06) is **not** in the include for the same reason. Since move 2 of #73 (DECISIONS 2026-09-08) the productive read queries in `UsageStatQueryService` again sum and filter exclusively over `UseCount`, so that the index-only scan takes effect again by itself; the transitional period in which the sum ran over `UseCount + SharedChatUseCount` is thereby over, and the index had to be neither extended nor rolled back for it. This daily granularity is deliberately the basis for flexible dashboard time ranges (day/week/month/custom) — a time range is simply a sum over the matching daily rows, no finer granularity or rollup table needed (see the decision log in CLAUDE.md).
>
> **The entities are implemented:** `Channel`, `Emote`, `UsageStat`, `User`, `VoteSession`, `VoteSessionEmote`, `Vote`, `AuditLogEntry`, `ChannelLiveDay` (plus `AllowedRoles`/`VoteType` as enums and `AuditActions` as a constants class) live completely under `src/EmotePurge.Core/Entities/` and have been applied through migrations — the state that held until 2026-07-25 ("only module 1 implemented") is obsolete. In addition, `ChannelName.cs` lives there — not an entity but a static normalisation helper class (`Normalize(string) => value.Trim().ToLowerInvariant()`) that pins the silent invariant "`Channel.ChannelName` is always lowercase/trimmed in the DB" down in one place.
>
> **`VoteSessionEmote`** (migration `20260801005055`) is the membership row of the explicit ballot: `(VoteSessionId, EmoteId)` as a composite key. The semantics are deliberately asymmetric — a session **without** such rows dynamically covers all non-archived channel emotes (the behaviour before the subset redesign and at the same time the "whole set" mode), a session **with** rows has a ballot fixed at creation time that is never edited afterwards. As with `Vote`, `EmoteId` is the internal `Emote` Guid, not the 7TV ID.
>
> **`AuditLogEntry`** (migrations `20260731101655` and `20260731134345` for the `ChannelName` index) logs privileged actions: `OccurredAtUtc`, `ActorTwitchUserId`/`ActorLogin`, `Action` (one of the `AuditActions` values, e.g. `channel.purge`, `voteSession.delete`, `user.revokeSessions`), optionally `ChannelName`, `TargetType`/`TargetId` and a free-form `DetailsJson`.
>
> **System-load telemetry** (migration `AddSystemLoadSampling`) stores raw `SystemLoadSamples` with source, process-instance identity, timestamp and nullable CPU, memory, load-average and workload measurements. `SystemLoadHourly` uses `(Source, HourUtc)` as its key and stores sample count, per-process/cgroup/host rate summaries, gauge summaries, and workload totals/averages. Missing platform values remain null; there is no API endpoint for these tables in this first cut.
>
> **`EmoteTag` / `EmoteTagEntry`** (migration `AddEmoteTags`, #201) are the channel-owned emote tags: `EmoteTags(Id, ChannelId, Name, NormalizedName, CreatedAtUtc)` with a unique `(ChannelId, NormalizedName)` and an FK to `Channels` (`Cascade`), and `EmoteTagEntries(TagId, SevenTvEmoteId, Alias, ImageUrl, AddedAtUtc)` with the key `(TagId, SevenTvEmoteId)` and an FK to `EmoteTags` (`Cascade`). There is deliberately **no** FK to `Emote` — an entry is keyed by the 7TV id and carries an alias/image snapshot, so a tag survives its emote leaving and re-entering the set. A channel purge removes both tables through the cascades. Limits (50 tags per channel, 1000 entries per tag) are constants enforced under the channel row lock; see DECISIONS 2026-10-04.
>
> **Columns that were added later and are easily overlooked:**
>
> | Entity | Column | Migration | Purpose |
> |---|---|---|---|
> | `VoteSession` | `HideResultsUntilEnd` | `20260801120155` | Secret ballot — tallies are withheld on the server side until the session ends, not merely hidden in the frontend |
> | `User` | `TwitchRefreshToken`, `TwitchAccessToken`, `TwitchAccessTokenExpiresAtUtc`, `TwitchTokenScopes` | `20260730160215` | server-side token refresh; the two token columns are stored **encrypted** (`AesGcmTokenCipher`, key from `Auth:Twitch:TokenEncryptionKey`) |
> | `User` | `SessionsValidFromUtc` | `20260729222651` | logout / session revoke that takes effect on the server side: older cookies count as invalid |
> | `Channel` | `ActiveEmoteSetCapacity` | `20260801183949` | slot limit of the active 7TV set, `null` = 7TV reported none (never assume 1000 — subscribers have larger sets). Written only together with `ActiveEmoteSetId` in the REST full sync, never in the EventAPI delta |
> | `Channel` | `TrackingResumedAt` | `20260801183949` | point in time of the last join that **reactivated** the channel. `CreatedAt` overstates the coverage because `LeaveAsync` keeps the row — "we have been counting since" is `TrackingResumedAt ?? CreatedAt` |
> | `Channel` | `LastSyncedAtUtc` | `20260801195038` | when a REST full sync last **ran through successfully**, regardless of whether it changed anything. Deliberately separate from `MAX(Emote.LastSyncedAt)` (= last inventory change): emote rows are stamped only on a real change, so a channel syncing successfully every minute with a static set would otherwise read as "last synchronised three days ago". Written only in the REST path, never in the delta path, and never part of change detection |
> | `Emote` | `FirstSeenAt` | `20260801191203` | when the emote entered the 7TV set, since 2026-08-03 taken from `EmoteSetEmote.addedAt` of the v4 GraphQL API (the v3 `timestamp` turned out to be the emote's upload date) — which also makes it retroactively correct for pre-existing rows, unlike a "first seen" stamp. `null` = unknown, **never** "new". Only the REST sync writes it (correct-on-deviation, `null` never overwrites; the dispatch path decides via the ChangeTracker and stamps `UtcNow` only on `push`), and the correction does not count as an inventory change |
>
> `AllowedRoles` is a `[Flags]` enum with **five** values: `Everyone = 1`, `Subs = 2`, `VIPs = 4`, `Mods = 8`, `Broadcaster = 16`.
>
> **Second deviation (`Channel.TwitchChannelId`):** it is `string?` (nullable) instead of non-nullable — since the column has a unique index, a non-nullable default (`""`) would have triggered a unique-constraint violation on the second channel created (an empty string counts for unique indexes, NULL does not). It stays `null` until it can be resolved. It is meanwhile (module A.3) populated at channel join through 7TV's GraphQL user search, not only through the future module B (Twitch OAuth) — see the module A.3 section.

The complete field lists for all entities are directly in `src/EmotePurge.Core/Entities/` (`Channel.cs`, `Emote.cs`, `UsageStat.cs`, `ChannelLiveDay.cs` — live coverage per channel per UTC day, since 2026-08-03, see DECISIONS —, `User.cs`, `VoteSession.cs`, `Vote.cs`) — deliberately not mirrored here, since that was exactly the reason this section went stale last time. What you have to know when reading the database are the two invariants described above:

```csharp
public class Emote
{
    public string Id { get; set; } = Guid.NewGuid().ToString(); // internal PK, NOT the 7TV ObjectID

    // 7TV ObjectID (24-hex string). Unique only per channel via the unique index
    // on (ChannelId, SevenTvEmoteId) — the same 7TV emote can be active in
    // several channels at the same time.
    public string SevenTvEmoteId { get; set; } = string.Empty;
    // ... ChannelId, Name, ImageUrl, IsArchived, LastSyncedAt, Channel, UsageStats
}

public class UsageStat
{
    public long Id { get; set; }
    public string EmoteId { get; set; } = string.Empty; // FK to Emote.Id (internal PK)

    // UTC calendar day, Postgres `date` (not `timestamptz`). The row is unique per
    // (SlotId, EmoteSetId, Date) since M2 (#373, index includes UseCount); the flush's
    // ON CONFLICT target. (EmoteId, EmoteSetId, Date) stays as a non-unique covering index for
    // the emote-wide readers.
    public DateOnly Date { get; set; }
    public int UseCount { get; set; }
    public int BotUseCount { get; set; } // bots in the channel's own room, see DECISIONS 2026-09-01
    public int SharedChatUseCount { get; set; } // foreign rooms of a shared-chat session, see DECISIONS 2026-09-06
    public string EmoteSetId { get; set; } = string.Empty; // the 7TV set the usage was counted against (#200)
    public string SlotId { get; set; } = string.Empty; // FK to EmoteSlot.Id, required since M2 (#373)
    // ... Source (live or chat-log import), Emote
}
```

**`EmoteSlot` (epic #365).** The counting unit is the set entry, not the 7TV emote id: an emote under two aliases in one set is two slots (`src/EmotePurge.Core/Entities/EmoteSlot.cs`, table `EmoteSlots`, cascade with its `Emote`). A slot carries the alias (`Name`), the entry's 7TV add date (`AddedAt`, authoritative when `AddedAtFromRest`; the date, not the alias, is the identity, so a rename keeps the slot) and its lifecycle (`IsArchived`/`ArchivedAt`; a slot created by the chat-log backfill is archived with no `ArchivedAt`, "was never in"). Migration seeds (`SeedUnsettled`) stand in for a pair's old usage rows until a sync settles them onto a real entry. Usage rows, the backfill snapshot (`ChatLogBackfillRunEmotes`, keyed `(RunId, SlotId)` since M3) and the usage readers work per slot; the emote-wide index above serves the readers that deliberately sum over slots. The slot reconcile, the per-slot EventAPI deltas and the slot readers are always on since #379 part B (the switch `SevenTv:SlotReconcile:Enabled` is gone and its variable is ignored); updating and rolling back are in [Operations.md](Operations.md) "Upgrade and rollback (#379, part B)", the design in DECISIONS (2026-10-10, #365).

## 6. Docker topology

> **Deviations from the original specification:** `redis:7-alpine` → `redis:7.2-alpine` (licence reason, see section 2). `depends_on` uses `condition: service_healthy` instead of a plain list, along with healthchecks for `postgres`/`redis` — without that, `api`/`worker` would start before the database accepts connections at all and crash on the first access. The concrete Dockerfiles live under `src/EmotePurge.Api/Dockerfile` and `src/EmotePurge.Worker/Dockerfile` (multi-stage build: SDK image for build/publish, slim runtime image for `final`, for the Api additionally a `web-build` Node stage for the Angular build, see module D).

There are two compose files, and no YAML is mirrored here any more — the embedded copy went stale for exactly the reason that it was a copy. For the complete, current content the file itself is the source of truth in each case.

### 6a. Local (`docker-compose.yml`)

For local development/tests: `docker compose up -d --build` builds `api`/`worker` from the repo state (`build:` section, no prebuilt image). Started with `redis`, `postgres`, `api`, `worker` in the shared `emotepurge-network` bridge network.

### 6b. Production (`docker-compose.prod.yml` + `.github/workflows/publish.yml`)

Runs on a VPS next to an existing, independent app, imported as a Portainer stack (`docker-compose.prod.yml` is the file that lives on GitHub for that purpose). On every push to `main` (after a green `test` and `test-web` job) `.github/workflows/publish.yml` builds both images and pushes them to `ghcr.io/emotepurge/emotepurge-{api,worker}:latest` (additionally tagged with the commit SHA); a redeploy of the Portainer stack pulls `:latest` again.

**Differences local vs. production:**

| Aspect | Local (`docker-compose.yml`) | Production (`docker-compose.prod.yml`) |
| :--- | :--- | :--- |
| `api`/`worker` images | `build:` from the local repo state | `image: ghcr.io/emotepurge/emotepurge-{api,worker}:latest`, built by CI |
| Host port `api` | `127.0.0.1:8080:8080` | `127.0.0.1:4300:8080` — port 8080 on the VPS is already taken by the other app |
| Host port `postgres` | `127.0.0.1:5432:5432` | `127.0.0.1:5433:5432` — likewise, its own isolated Postgres instance instead of sharing the other app's |
| Host port `redis` | `127.0.0.1:6379:6379` | `127.0.0.1:6380:6379` |
| TLS/reverse proxy | none, direct HTTP access to `localhost:8080` | A host-native (not containerised) reverse proxy in front of the loopback port terminates TLS for `emotepurge.app` and sets `X-Forwarded-Proto`/`-For`; `ForwardedHeadersMiddleware` in `Program.cs` trusts it because `172.16.0.0/12` — Docker's default address pool, which the bridge gateway the proxy arrives from belongs to — is in `KnownIPNetworks`, alongside the loopback defaults. Until 2026-09-16 it trusted nothing beyond loopback and dropped both headers silently, see the DECISIONS entry of that date |
| `Auth:Twitch:RedirectUri` | `http://localhost:8080/api/auth/twitch/callback` | `https://emotepurge.app/api/auth/twitch/callback` |
| `dataprotection-keys` volume | present — deliberate parity with prod, so that this path is tested locally at all | present — without a persisted key ring every container restart would throw all logged-in users out of the cookie session |

Deliberately **not** different: `redis` runs in both files with `--maxmemory 256mb --maxmemory-policy allkeys-lru`. Besides the role/health cache, Redis here also carries `channel:bot:commands`; an uncontrollably growing Redis would therefore take the bot control down with it, and a locally unlimited Redis would have left exactly the path that matters untested.

Configuration is done in both cases through a `.env` file at the repo root (`POSTGRES_USER`, `POSTGRES_PASSWORD`, `REDIS_PASSWORD`, `TWITCH_CLIENT_ID`, `TWITCH_CLIENT_SECRET`) — template in `.env.example`, `.env` itself is git-ignored.

## 7. Local development & debugging

For debugging `EmotePurge.Api`/`EmotePurge.Worker` directly in VS Code (breakpoints, F5):

- `.vscode/launch.json` contains the `coreclr` launch configs `Api` and `Worker` as well as a compound config `Api + Worker` for debugging both processes together; `.vscode/tasks.json` builds beforehand in each case (`build-api`/`build-worker`).
- These configs use the `localhost` connection strings from `appsettings.json`, so `docker compose up -d postgres redis` must be running locally first.
- The `Api` launch config binds to `http://0.0.0.0:8080` (`ASPNETCORE_URLS`), matching the port that the productive `api` container exposes. This does **not** match the locally registered Twitch OAuth redirect (`http://localhost:5151/api/auth/twitch/callback`) — for login/frontend work, run `dotnet run --project src/EmotePurge.Api` instead (port `5151`).
