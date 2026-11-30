namespace EmotePurge.Api.Validation;

/// <summary>
/// Stable, language-neutral error identifiers returned in API error bodies as
/// <c>{ errorCode = ApiErrorCodes.X }</c>. The frontend owns the actual display text (translated
/// per the active language) — the API never returns human-readable prose, so there is exactly one
/// place (the frontend's translation files) that needs updating per supported language, not two.
/// </summary>
internal static class ApiErrorCodes
{
    public const string InvalidChannelName = "invalid_channel_name";
    public const string InvalidChannelOrSessionId = "invalid_channel_or_session_id";
    public const string EmoteIdsEmpty = "emote_ids_empty";
    public const string EmoteIdsInvalid = "emote_ids_invalid";
    public const string InvalidDateFormat = "invalid_date_format";
    public const string FromAfterTo = "from_after_to";
    public const string RangeTooLarge = "range_too_large";
    public const string InvalidOAuthState = "invalid_oauth_state";
    public const string TwitchTokenExchangeFailed = "twitch_token_exchange_failed";
    public const string TwitchUserInfoUnavailable = "twitch_user_info_unavailable";
    public const string VoteSessionTitleEmpty = "vote_session_title_empty";
    public const string VoteSessionRolesEmpty = "vote_session_roles_empty";
    public const string VipsNotSupported = "vips_not_supported";
    public const string StartedAtInFuture = "started_at_in_future";
    public const string ChannelNotJoined = "channel_not_joined";
    public const string EmoteIdEmpty = "emote_id_empty";
    public const string InvalidVoteType = "invalid_vote_type";
    // sync-imported's SourceKind: a closed vocabulary ("channel"/"file"/"seventv-channel") the
    // frontend itself constructs, so an unrecognized value is a frontend bug to surface, not a case
    // to guess at. Also answers a body whose kind and source name contradict each other.
    public const string InvalidSourceKind = "invalid_source_kind";
    public const string ChannelNotFound = "channel_not_found";
    // 404 from the join endpoint, and distinct from ChannelNotFound above: that one means "we do not
    // track this channel", this one means Twitch itself knows no account under that login. Only a
    // definite Helix answer produces it — an unreachable Helix lets the join through unchanged.
    public const string ChannelNotOnTwitch = "channel_not_on_twitch";
    // 409 from the join endpoint: the configured active-channel cap (Channels:MaxActiveChannels) is
    // reached and the caller is not a global admin. Never returned for a join that would not itself
    // activate a channel — an already-active channel stays idempotent regardless of the cap.
    public const string ChannelCapacityReached = "channel_capacity_reached";
    // 403 from the join endpoint: the channel's immutable Twitch id is on the configured block list
    // (Channels:ExcludedChannelIds, GDPR Art. 21 objection — issue #252). Unlike
    // ChannelCapacityReached above, global admins are NOT exempt from this one. Deliberately
    // language-neutral and free of any mention of a legal objection — the frontend text says only
    // that the channel cannot be added.
    public const string ChannelExcluded = "channel_excluded";
    // From the join endpoint (#245): the broadcaster purged this channel's data and locked it against
    // re-adding. 403 for everyone who cannot lift the lock; a global admin gets a 409 that also
    // carries lockedAtUtc, and can repeat the join with liftBroadcasterLock=true.
    public const string ChannelLockedByBroadcaster = "channel_locked_by_broadcaster";
    // 409 from DELETE /api/channels/{name}/data (#245): the channel row has no stored Twitch id yet and
    // Helix could not prove the caller owns it right now. Nothing was deleted; retry later.
    public const string ChannelIdentityUnresolved = "channel_identity_unresolved";
    // 409 from DELETE /api/auth/me: the account the client asked to delete (expectedTwitchUserId)
    // is not the one the session cookie belongs to — another tab signed in as someone else. Nothing
    // was deleted, the session is untouched.
    public const string AccountMismatch = "account_mismatch";
    // Four codes for GET /api/seventv/channels/{channelName}/emotes (foreign-channel-import spec,
    // section 5) — ChannelNotOnTwitch above covers the fifth state that row shares with the join
    // endpoint. All four carry a 503/404 body with no further detail: the caller cannot act on more
    // than "not now" or "nothing there".
    public const string ForeignChannelTwitchUnavailable = "foreign_channel_twitch_unavailable";
    public const string ForeignChannelNoSevenTvAccount = "foreign_channel_no_seventv_account";
    public const string ForeignChannelNoActiveEmoteSet = "foreign_channel_no_active_emote_set";
    // Covers both a generic 7TV outage and a confirmed 429 (HTTP 429, or HTTP 200 with
    // extensions.status: 429) — one code for both, because the caller cannot act on the two any
    // differently (spec section 5: "7TV nicht erreichbar / 429" is a single table row).
    public const string ForeignChannelSevenTvUnavailable = "foreign_channel_seventv_unavailable";
    // GET /api/seventv/leaderboard (7TV-leaderboard-as-import-source spec, section 5, E13): a
    // missing or unrecognized sortBy. The three failure states of ISevenTvLeaderboardService itself
    // (7TV unreachable, 429, our own window budget refused) deliberately reuse
    // ForeignChannelSevenTvUnavailable above rather than getting a code of their own — its text is
    // already source-neutral, and the caller cannot act on the three any differently.
    public const string InvalidLeaderboardSort = "invalid_leaderboard_sort";
    // 429 with a body, unlike the rate limiter's bare 429: the client can tell the two apart and
    // say "already running, try again shortly" instead of a generic throttling message.
    public const string ResyncCooldownActive = "resync_cooldown_active";
    public const string VoteSessionNotFound = "vote_session_not_found";
    public const string VoteSessionEnded = "vote_session_ended";
    public const string EmoteNotEligible = "emote_not_eligible";
    // The generic rate limiter's 429, distinct from ResyncCooldownActive above: that one names a
    // per-channel cooldown any moderator can trip, this one means the caller's own per-minute budget
    // is spent. Both carry retryAfterSeconds and a Retry-After header, so the frontend can say which
    // of the two happened instead of falling back to one message for every 429 in existence.
    public const string RateLimitExceeded = "rate_limit_exceeded";
    // 503 with a body: RedisLiveEventStream could not subscribe to the Redis channel at all — an
    // infrastructure failure, not the caller's fault (issue #42). Distinct from
    // LiveStreamQuotaExhausted below so a bare 503 no longer hides which of the two happened.
    public const string LiveStreamUnavailable = "live_stream_unavailable";
    // 429 with a body: either the process-wide or the per-login live-stream connection limit is
    // exhausted (RedisLiveEventStream.MaxSubscriptions / MaxPerSubscriber) — one code for both,
    // because a caller cannot act on the two any differently: no slot right now, try again shortly.
    // Carries retryAfterSeconds and a Retry-After header like ResyncCooldownActive/RateLimitExceeded
    // above, but — unlike those — the value is a fixed heuristic, not a measured remaining cooldown:
    // neither connection limit has a natural expiry to report.
    public const string LiveStreamQuotaExhausted = "live_stream_quota_exhausted";

    // Returned by the global exception handler — deliberately opaque, no exception detail.
    public const string UnexpectedError = "unexpected_error";

    // Returned by the same handler for a request body (or other input) Minimal API could not bind:
    // unparseable JSON, an unknown enum member, a missing body. Status stays the 4xx the framework
    // chose (400 for all of these), never a 500.
    public const string InvalidRequestBody = "invalid_request_body";
    public const string NoHealthData = "no_health_data";
    public const string HealthDataUnreadable = "health_data_unreadable";

    // Three codes for the emote-set surface (spec 2026-09-20, E13). All three land in this one
    // task even though only the first is wired to a route yet: the other two belong to routes
    // later tasks build (the set-centric import endpoint, the vote-session ballot rule), and
    // adding codes piecemeal per task would leave this file, api-error.ts and the locale files out
    // of step for the stretch between tasks — exactly the drift Regel 7 exists to prevent (AK 45).
    // A fourth code originally landed here too, for sync-deleted/sync-restored's set-scoped body
    // form — EmoteSetIdEmpty, retired along with that body shape (restore-per-set spec 5.6/E4, T3:
    // "Delete, restore and a replace's removals report per emote set", DECISIONS 2026-09-25).
    // EmoteSetIdValidationFilter's format check (E14) — the one code this task's routes return.
    public const string InvalidEmoteSetId = "invalid_emote_set_id";
    // The set-centric import endpoint (6.7, T2.4) and the tracked-channel set preview (#220, where it
    // means "this set does not belong to the channel") — 7TV does not know the given set id. Distinct
    // from ForeignChannelNoActiveEmoteSet above, which the query-parameter preview path (6.4) reuses
    // for the very same underlying "unknown set" answer: that path already had a code whose text
    // fits, this one has no existing endpoint to borrow from.
    public const string EmoteSetNotFound = "emote_set_not_found";
    // CreateVoteSessionRequest's exclusion rule (6.9, K6): emoteSetId and sevenTvEmoteIds/emoteIds
    // disagree about which of the two session shapes this is.
    public const string VoteSessionSetBallotInvalid = "vote_session_set_ballot_invalid";

    // 404 from GET /api/legal/{kind}/{language} (issue #247): the operator has not configured this
    // document (no ContentPath, or no German file for it — German is authoritative, see
    // ILegalContentService), or the route carried a kind/language outside the closed vocabulary
    // (imprint/privacy, de/en). One code for both, because a caller cannot act on the two any
    // differently — the availability endpoint is what tells the frontend which links to show at all,
    // so a caller only ever reaches this by an unconfigured deep link or a route typo.
    public const string LegalDocumentNotFound = "legal_document_not_found";

    // POST /api/contact (docs/DECISIONS.md 2026-09-24, "contact form"). One code for every shape
    // failure (email syntax/length, message length, name length, control characters in name/email) —
    // the caller cannot act on which specific check failed any more than it can for the other
    // grouped codes above, and the form re-validates client-side before submitting anyway.
    public const string ContactInvalid = "contact_invalid";
    // 400: the Turnstile token itself was rejected by Cloudflare (a real answer, not a timeout — see
    // TurnstileVerificationResult.Failed). Distinct from ContactUnavailable below, which covers both
    // "Turnstile could not be reached at all" and "the feature is not configured" — a caller can act
    // on a rejected token (get a fresh one and retry) in a way it cannot act on either of those.
    public const string ContactCaptchaFailed = "contact_captcha_failed";
    // 503: the feature is not fully configured (GET /api/contact/config already said so), Turnstile
    // could not be reached to verify the token, or the SMTP send itself failed. One code for all
    // three, same reasoning as ForeignChannelSevenTvUnavailable — "not now" is the only actionable
    // fact in any of the three cases.
    public const string ContactUnavailable = "contact_unavailable";

    // Channel emote tags (#201). 400: the name is missing, blank, over 40 characters or carries control
    // characters (a missing request body counts as a missing name).
    public const string TagNameInvalid = "tag_name_invalid";
    // 409: another tag of the channel has the same name after trimming and lower-casing.
    public const string TagNameTaken = "tag_name_taken";
    // 409: the channel already has EmoteTagLimits.MaxTagsPerChannel tags.
    public const string TagLimitReached = "tag_limit_reached";
    // 404: no such tag in this channel (a tag of another channel is the same answer).
    public const string TagNotFound = "tag_not_found";
    // 409: adding would push the tag past EmoteTagLimits.MaxEntriesPerTag; nothing was written.
    public const string TagEntryLimitReached = "tag_entry_limit_reached";
    // 409: assigning from a non-active set, whose server-side read is truncated; nothing was written.
    public const string TagSourceSetIncomplete = "tag_source_set_incomplete";
    // 409: the explicitly named set was active when the request began but not any more at lock time; nothing was written.
    public const string TagSourceSetChanged = "tag_source_set_changed";
    // Tag operations and placement reports (#201 T-C). 400: the operation id (or a snapshot revision)
    // is not a UUID or is the nil UUID.
    public const string TagOperationIdInvalid = "tag_operation_id_invalid";
    // 404: a report names an operation that was never registered. A deleted tag answers tag_not_found instead.
    public const string TagOperationUnknown = "tag_operation_unknown";
    // 409: the operation id is registered for another tag, kind or set than the request names.
    public const string TagOperationConflict = "tag_operation_conflict";
    // 400: the registration's kind is missing or not one of EmoteTagOperationKind.
    public const string TagOperationKindInvalid = "tag_operation_kind_invalid";

    // Chat-log backfill (#346, spec 5.5). The routes also reuse invalid_emote_set_id, emote_set_not_found,
    // foreign_channel_seventv_unavailable, channel_not_found, channel_not_joined and channel_excluded.
    // 404 on all three routes while ChatLogBackfill:Enabled is false — after the authorization filter.
    public const string BackfillDisabled = "backfill_disabled";
    // 400: months missing or not one of 1, 3, 6.
    public const string BackfillMonthsInvalid = "backfill_months_invalid";
    // 409: the chosen window has no day before the counting start.
    public const string BackfillWindowEmpty = "backfill_window_empty";
    // 409: the channel already has a queued, running or paused run (pre-check or unique-index race).
    public const string BackfillAlreadyActive = "backfill_already_active";
    // 404 from DELETE: nothing to cancel.
    public const string BackfillNoActiveRun = "backfill_no_active_run";
    // 409: the channel row has no Twitch id yet (identity reconcile has not resolved it).
    public const string BackfillTwitchIdUnknown = "backfill_twitch_id_unknown";
    // 409: 7TV returned no emote for the chosen set; nothing to match.
    public const string BackfillSetEmpty = "backfill_set_empty";
    // 409: the set preview hit its page ceiling; a partial name list would silently under-count.
    public const string BackfillSetTruncated = "backfill_set_truncated";
    // 409: a rename/merge handed the login to another Twitch identity while the request ran.
    public const string BackfillChannelIdentityChanged = "backfill_channel_identity_changed";
    // 409 (emote slots spec 5.6, D12): a preview entry cannot be bound to its slot yet (an unsettled seed
    // of the active set, or an undated entry); nothing written, retry later.
    public const string BackfillSlotsUnsettled = "backfill_slots_unsettled";
    // 409 from POST .../backfill/imported/remove (#384): the channel has a queued, running or paused run;
    // cancel it first.
    public const string BackfillRemoveRunActive = "backfill_remove_run_active";
    // 409 from the same route: the channel's coverage is not the one the confirmation showed.
    public const string BackfillRemoveScopeChanged = "backfill_remove_scope_changed";

    // Admin dashboard (#381).
    // 400 from both dashboard routes: the range query value is present but not one of 30d, 90d, 13mo.
    // A missing or empty range is not an error, it selects the default.
    public const string InvalidDashboardRange = "invalid_dashboard_range";

    // Admin log viewer (#383). The log routes under /api/admin/logs and /api/admin/log-filters.
    // 400, with reason/position/length (UTF-16 indices into the submitted string): the filter string does not parse.
    public const string InvalidLogFilter = "invalid_log_filter";
    // 400: mixed or out-of-bounds range, malformed cursor, or a bad ids list.
    public const string InvalidLogRange = "invalid_log_range";
    // 400 from POST/PUT /log-filters: the name is empty or longer than 60 characters.
    public const string InvalidLogFilterName = "invalid_log_filter_name";
    // 409: another saved filter already has this name (ignoring case and surrounding whitespace).
    public const string LogFilterNameTaken = "log_filter_name_taken";
    // 409: 30 saved filters exist already.
    public const string LogFilterLimitReached = "log_filter_limit_reached";
    // 404 from PUT/DELETE /log-filters/{id}.
    public const string LogFilterNotFound = "log_filter_not_found";
    // 404 from GET /logs/{id}: the entry never existed or has been deleted by retention.
    public const string LogEntryNotFound = "log_entry_not_found";
    // 503: the query exceeded its time limit.
    public const string LogQueryTimeout = "log_query_timeout";

    // Wish emotes (#481, K1). The wish routes also reuse channel_not_found, emote_ids_invalid (a malformed
    // 7TV emote id) and invalid_request_body (an unbindable body, a start date outside its bounds, a re-add
    // mode that is neither timed nor permanent).
    // 404 on every wish route while Wishes:Enabled is false, after the authorization filter.
    public const string WishesDisabled = "wishes_disabled";
    // 404: no such wish in this channel.
    public const string WishNotFound = "wish_not_found";
    // 409: the wish's state does not allow the command, or changed under it; nothing was written.
    public const string WishStateConflict = "wish_state_conflict";
    // 409 from the manual entry: the emote is active in the set; the body carries slotIds.
    public const string WishEmoteAlreadyInSet = "wish_emote_already_in_set";
    // 409: a wish for the emote is running; the body carries wishId.
    public const string WishAlreadyRunning = "wish_already_running";
    // 400: durationDays outside 1..365.
    public const string WishDurationOutOfRange = "wish_duration_out_of_range";
    // 400: the alias is not a valid emote name.
    public const string WishAliasInvalid = "wish_alias_invalid";
    // 400: the requester login is not a valid Twitch login.
    public const string WishRequesterInvalid = "wish_requester_invalid";
    // 400 from PUT /settings: a value outside its bounds.
    public const string WishSettingsOutOfRange = "wish_settings_out_of_range";
    // 403 from PUT /settings in bot mode for a manager who is neither broadcaster, activator nor global admin.
    public const string WishSettingsRestricted = "wish_settings_restricted";
    // 404 from adopt: the slot does not exist, is not active or does not fit the wish.
    public const string WishSlotNotFound = "wish_slot_not_found";
    // 409 from adopt: another live wish holds the slot.
    public const string WishSlotAlreadyLinked = "wish_slot_already_linked";

    // Wish emotes, K6 (#486). 400 from approve: neither the body nor the open wish names an emote.
    public const string WishEmoteRequired = "wish_emote_required";
    // 409 from approve: a wish of the emote runs without an expiry to extend; the body carries wishId.
    public const string WishRunningNotExtendable = "wish_running_not_extendable";
    // 404 on every reward route while the Api's capture switch is off (Wishes:Capture:Enabled, only together with
    // Wishes:Enabled); approve, reject and unlink stay reachable (plan #486 W7).
    public const string WishCaptureDisabled = "wish_capture_disabled";
    // 409: the channel row has no Twitch id yet, so nothing can be learned or captured for it.
    public const string WishChannelUnbound = "wish_channel_unbound";
    // 409 from starting to learn: an unexpired learning session exists.
    public const string WishLearningActive = "wish_learning_active";
    // 409 from confirming or cancelling: the learning row carries another session or candidate than the dialog showed.
    public const string WishLearningStale = "wish_learning_stale";
    // 409 from confirming: no session, an expired one, or one without a candidate.
    public const string WishRewardNoCandidate = "wish_reward_no_candidate";
    // 409 from confirming: the candidate's reward is learned in this channel already.
    public const string WishRewardAlreadyKnown = "wish_reward_already_known";
    // 409 from starting or confirming: the channel holds the maximum number of rewards.
    public const string WishRewardLimit = "wish_reward_limit";
    // 404 from PATCH/DELETE …/rewards/{rewardId}: no such reward in this channel.
    public const string WishRewardNotFound = "wish_reward_not_found";

    // Wish emotes, child 4 (#487). 409 from DELETE …/wishes/{id}: the ended wish carries an open repair phase of a bot
    // removal; it can be deleted once the phase is resolved.
    public const string WishRepairCheckOpen = "wish_repair_check_open";
    // The channel routes of the bot mode (plan 2.9). 409 from activate while the bot account is not available (switch,
    // token, kill switch), and from bot-remove and recheck while the bot does not act for the channel right now.
    public const string WishBotUnavailable = "wish_bot_unavailable";
    // 403 from the activation filter: the channel is not on Wishes:PilotChannelIds (E8), before any 7TV call.
    public const string WishBotChannelNotListed = "wish_bot_channel_not_listed";
    // 403 from the activation filter: a manager who is neither broadcaster, global admin nor a moderator with a
    // confirmed 7TV editor grant for this channel (E24). 7TV unavailable is the shared 503 foreign_channel_seventv_unavailable.
    public const string WishBotActivationForbidden = "wish_bot_activation_forbidden";
    // 409 from activate: the bot mode is active already; the activator is never overwritten.
    public const string WishBotAlreadyActive = "wish_bot_already_active";
    // 409 from the guarded activation: the bot account's 7TV id is not the one the caller invited (#488).
    public const string WishBotAccountChanged = "wish_bot_account_changed";
    // 409 from bot-remove: the bot does not own the wish.
    public const string WishNotBotOwned = "wish_not_bot_owned";
    // 409 from bot-remove: the wish's start is only provisional.
    public const string WishStartUnconfirmed = "wish_start_unconfirmed";
    // 409 from recheck: the attempt has no set, or the channel's active set changed since the write.
    public const string WishBotSetChanged = "wish_bot_set_changed";

    // The bot account (#487, plan 2.10), admin routes under /api/admin/bot-account.
    // 404 from PUT /token while BotAccount:Enabled is false, after the admin filter. The read, the token delete and the
    // kill switch stay reachable with the switch off (emergency stop and rollback). Since PR 3 also from POST /renew and
    // PUT /renewer-secret unless all three switches (Wishes:Enabled, BotAccount:Enabled, BotAccount:Renewal:Enabled) are
    // on; DELETE /renewer-secret stays reachable.
    public const string BotAccountDisabled = "bot_account_disabled";
    // 400 from PUT /token: not three base64url segments, no JSON payload, or no numeric exp.
    public const string BotAccountTokenMalformed = "bot_account_token_malformed";
    // 400 from PUT /token: the token's exp is not in the future.
    public const string BotAccountTokenExpired = "bot_account_token_expired";
    // 400 from PUT /renewer-secret: not 32 bytes as unpadded base64url (43 characters).
    public const string BotAccountRenewerSecretMalformed = "bot_account_renewer_secret_malformed";
}
