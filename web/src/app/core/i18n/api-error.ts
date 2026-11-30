import { HttpErrorResponse } from '@angular/common/http';

// Mirrors src/EmotePurge.Api/Validation/ApiErrorCodes.cs — the API returns only these stable,
// language-neutral codes (never prose), so translation happens exactly once, here.
//
// Exported so api-error-locales.spec.ts can assert that both locale files carry every entry. That
// mirror used to be maintained by hand and had already drifted: no_health_data and
// health_data_unreadable existed server-side and in neither locale, and silently fell back to the
// generic status message.
export const KNOWN_API_ERROR_CODES = new Set([
  'invalid_channel_name',
  'invalid_channel_or_session_id',
  'emote_ids_empty',
  'emote_ids_invalid',
  'invalid_date_format',
  'from_after_to',
  'range_too_large',
  'invalid_oauth_state',
  'twitch_token_exchange_failed',
  'twitch_user_info_unavailable',
  'vote_session_title_empty',
  'vote_session_roles_empty',
  'vips_not_supported',
  'started_at_in_future',
  'channel_not_joined',
  'emote_id_empty',
  'invalid_vote_type',
  'invalid_source_kind',
  'channel_not_found',
  'channel_not_on_twitch',
  'channel_capacity_reached',
  'channel_excluded',
  'channel_locked_by_broadcaster',
  'channel_identity_unresolved',
  'account_mismatch',
  'foreign_channel_twitch_unavailable',
  'foreign_channel_no_seventv_account',
  'foreign_channel_no_active_emote_set',
  'foreign_channel_seventv_unavailable',
  'invalid_leaderboard_sort',
  'invalid_dashboard_range',
  'invalid_log_filter',
  'invalid_log_range',
  'invalid_log_filter_name',
  'log_filter_name_taken',
  'log_filter_limit_reached',
  'log_filter_not_found',
  'log_entry_not_found',
  'log_query_timeout',
  'vote_session_not_found',
  'vote_session_ended',
  'emote_not_eligible',
  'resync_cooldown_active',
  'rate_limit_exceeded',
  'live_stream_unavailable',
  'live_stream_quota_exhausted',
  'unexpected_error',
  'invalid_request_body',
  'no_health_data',
  'health_data_unreadable',
  // Four codes for the emote-set surface (spec 2026-09-20, E13). Added together even though only
  // the first is wired to a route yet (T2.3) — the other three belong to routes later tasks build,
  // and adding codes piecemeal per task would leave this mirror and the locale files out of step
  // for the stretch between tasks (AK 45).
  'invalid_emote_set_id',
  'emote_set_not_found',
  'vote_session_set_ballot_invalid',
  'legal_document_not_found',
  'contact_invalid',
  'contact_captcha_failed',
  'contact_unavailable',
  'tag_name_invalid',
  'tag_name_taken',
  'tag_limit_reached',
  'tag_not_found',
  'tag_entry_limit_reached',
  'tag_source_set_incomplete',
  'tag_source_set_changed',
  'tag_operation_id_invalid',
  'tag_operation_unknown',
  'tag_operation_conflict',
  'tag_operation_kind_invalid',
  // Chat-log backfill (#346). The routes also reuse invalid_emote_set_id, emote_set_not_found,
  // foreign_channel_seventv_unavailable, channel_not_found, channel_not_joined and channel_excluded.
  'backfill_disabled',
  'backfill_months_invalid',
  'backfill_window_empty',
  'backfill_already_active',
  'backfill_no_active_run',
  'backfill_twitch_id_unknown',
  'backfill_set_empty',
  'backfill_set_truncated',
  'backfill_channel_identity_changed',
  'backfill_slots_unsettled',
  'backfill_remove_run_active',
  'backfill_remove_scope_changed',
  'wishes_disabled',
  'wish_not_found',
  'wish_state_conflict',
  'wish_emote_already_in_set',
  'wish_already_running',
  'wish_duration_out_of_range',
  'wish_alias_invalid',
  'wish_requester_invalid',
  'wish_settings_out_of_range',
  'wish_settings_restricted',
  'wish_slot_not_found',
  'wish_slot_already_linked',
  'wish_emote_required',
  'wish_running_not_extendable',
  'wish_capture_disabled',
  'wish_channel_unbound',
  'wish_learning_active',
  'wish_learning_stale',
  'wish_reward_no_candidate',
  'wish_reward_already_known',
  'wish_reward_limit',
  'wish_reward_not_found',
  'wish_repair_check_open',
  'wish_bot_unavailable',
  'wish_bot_channel_not_listed',
  'wish_bot_activation_forbidden',
  'wish_bot_account_changed',
  'wish_bot_already_active',
  'wish_not_bot_owned',
  'wish_start_unconfirmed',
  'wish_bot_set_changed',
  'bot_account_disabled',
  'bot_account_token_malformed',
  'bot_account_token_expired',
  'bot_account_renewer_secret_malformed',
]);

/**
 * The last-resort key {@link apiErrorTranslationKey} falls back to for an HTTP status it has no
 * specific message for. Exported so callers that also have to handle *non*-HTTP failures (a resource
 * whose stream threw something that is not an `HttpErrorResponse`) can land on the same message
 * instead of inventing a second generic key.
 */
export const GENERIC_ERROR_TRANSLATION_KEY = 'errors.generic';

/**
 * Resolves an HTTP error from the EmotePurge API to a translation key: `errors.api.<code>` for a
 * recognized `errorCode` body, otherwise a message derived from the status code.
 *
 * The status fallback exists because a large share of real failures carry no body at all — the four
 * authorization endpoint filters answer with a bare `Forbid()`, a dropped connection has status 0.
 * All of those used to collapse into "Etwas ist schiefgelaufen. Bitte versuch es erneut.", which
 * told a freshly promoted moderator to retry an action that could not succeed until the mod-role
 * cache expired.
 *
 * Our own rate limiter left the same gap until 2026-08-29 and now sends `rate_limit_exceeded` with a
 * `Retry-After`. `errors.status.rateLimited` therefore stays, but from here on it covers the 429s
 * that did *not* come from this API — nginx, Cloudflare, a proxy in between. Both keys carry the
 * same sentence on purpose: which service throttled is a diagnostic fact, not a different
 * instruction to the user.
 */
export function apiErrorTranslationKey(error: HttpErrorResponse): string {
  const code = apiErrorCode(error);
  if (code && KNOWN_API_ERROR_CODES.has(code)) {
    return `errors.api.${code}`;
  }
  return statusTranslationKey(error.status);
}

/**
 * The `errorCode` of an EmotePurge API error body, or `undefined` when the response carries none — no
 * body at all (a bare `Forbid()`, a dropped connection), a non-JSON body from a proxy, or a code that
 * is not a string.
 */
export function apiErrorCode(error: HttpErrorResponse): string | undefined {
  const body: unknown = error.error;
  if (typeof body !== 'object' || body === null || !('errorCode' in body)) {
    return undefined;
  }
  return typeof body.errorCode === 'string' ? body.errorCode : undefined;
}

function statusTranslationKey(status: number): string {
  // 0 is Angular's marker for "the request never reached a server" (offline, DNS, CORS, aborted).
  if (status === 0) {
    return 'errors.status.offline';
  }
  if (status >= 500) {
    return 'errors.status.server';
  }
  switch (status) {
    case 401:
      return 'errors.status.unauthorized';
    case 403:
      return 'errors.status.forbidden';
    case 404:
      return 'errors.status.notFound';
    case 409:
      return 'errors.status.conflict';
    case 429:
      return 'errors.status.rateLimited';
    default:
      return GENERIC_ERROR_TRANSLATION_KEY;
  }
}
