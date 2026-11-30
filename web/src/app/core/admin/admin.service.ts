import { HttpClient } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';
import { Observable } from 'rxjs';

import { AuditLogEntry } from '../audit/audit.model';
import { PagedResult } from '../models/paged-result.model';
import {
  AdminChannelDetail,
  AdminChannelsResult,
  AdminDashboardActivity,
  AdminDashboardActivityRange,
  AdminDashboardLoad,
  AdminDashboardLoadRange,
  AdminHealth,
  AdminRoster,
  AdminUser,
  BotAccountState,
  AuditLogFilter,
  RateLimitTelemetrySnapshot,
  RateLimitTelemetryTrend,
} from './admin.model';

/**
 * The /api/admin/* client. Every endpoint here is global-admin-only server-side
 * (GlobalAdminAuthorizationFilter on the route group); the frontend's adminGuard is visibility only.
 */
@Injectable({ providedIn: 'root' })
export class AdminService {
  private readonly http = inject(HttpClient);

  getHealth(): Observable<AdminHealth> {
    return this.http.get<AdminHealth>('/api/admin/health');
  }

  /** Every tracked channel with its emote/vote-session aggregates, plus the timestamp of the live
   *  poll behind each row's `liveState`. The single global channel list since the overview's admin
   *  section (GET /api/channels) was removed. */
  listChannels(): Observable<AdminChannelsResult> {
    return this.http.get<AdminChannelsResult>('/api/admin/channels');
  }

  /** Read-only rate-limit observability: effective policy configuration, accepted/rejected counts,
   *  server-cache hit rates and real provider 429s — no write counterpart exists (design 4 of the
   *  #33 architecture doc). `telemetryAvailable: false` means the counter store is unreachable;
   *  the response still carries the effective configuration, which comes from options and is
   *  unaffected by Redis. */
  getRateLimits(): Observable<RateLimitTelemetrySnapshot> {
    return this.http.get<RateLimitTelemetrySnapshot>('/api/admin/rate-limits');
  }

  /** Live channels per UTC day over the chosen range, including the running (partial) day. */
  getDashboardActivity(range: AdminDashboardActivityRange): Observable<AdminDashboardActivity> {
    return this.http.get<AdminDashboardActivity>('/api/admin/dashboard/activity', {
      params: { range },
    });
  }

  /** The complete load-and-work history of one range, bucketed server-side. A busy server answers
   *  503 with an empty body and `Retry-After: 5`; callers keep their last answer. */
  getDashboardLoad(range: AdminDashboardLoadRange): Observable<AdminDashboardLoad> {
    return this.http.get<AdminDashboardLoad>('/api/admin/dashboard/load', { params: { range } });
  }

  /** The last 24 hours of rate-limit rejections as minute buckets. Redis being down is a 200 with
   *  `telemetryAvailable: false` and empty lists, not an error. */
  getRateLimitTrend(): Observable<RateLimitTelemetryTrend> {
    return this.http.get<RateLimitTelemetryTrend>('/api/admin/rate-limits/trend');
  }

  /** The worker's per-channel roster next to the channels the database considers active. Separate
   *  from getHealth() because the roster is published on a 60 s cadence, a third of the health
   *  snapshot's — folding it in would refetch it twice for nothing. */
  getRoster(): Observable<AdminRoster> {
    return this.http.get<AdminRoster>('/api/admin/roster');
  }

  /** One channel's database row plus what the worker currently believes about it — the support
   *  drilldown behind "why isn't my channel syncing?". */
  getChannel(channelName: string): Observable<AdminChannelDetail> {
    return this.http.get<AdminChannelDetail>(
      `/api/admin/channels/${encodeURIComponent(channelName)}`,
    );
  }

  /** Asks the worker to re-read the channel's 7TV emote set right now instead of waiting for the
   *  periodic resync. Answers 202: the command is published to Redis, so "accepted" is all the Api
   *  can honestly promise — the caller must not present it as a finished sync. */
  resyncChannel(channelName: string): Observable<void> {
    return this.http.post<void>(
      `/api/admin/channels/${encodeURIComponent(channelName)}/resync`,
      null,
    );
  }

  /** Every user who ever logged in, most recently seen first. Paged: unlike channels, this list
   *  is not capped by anything. */
  listUsers(page = 1, pageSize = 25): Observable<PagedResult<AdminUser>> {
    return this.http.get<PagedResult<AdminUser>>('/api/admin/users', {
      params: { page, pageSize },
    });
  }

  /** Forced logout for one user: server-side session revocation plus dropping their stored Twitch
   *  tokens — mirrors what POST /api/auth/logout does for oneself, and is audited server-side. */
  revokeSessions(twitchUserId: string): Observable<void> {
    return this.http.post<void>(
      `/api/admin/users/${encodeURIComponent(twitchUserId)}/revoke-sessions`,
      null,
    );
  }

  /** Deletes one user's account irreversibly: their votes are removed, audit-log entries naming
   *  them are pseudonymised rather than deleted, and the row itself (with its Twitch tokens) goes.
   *  The one account-deletion path also used by the retention job — this call always passes
   *  AccountDeletionReason.AdminRequest server-side, so it works on an active account too, not just
   *  an inactive one. 404 when the account is already gone (idempotent second call). */
  deleteUser(twitchUserId: string): Observable<void> {
    return this.http.delete<void>(`/api/admin/users/${encodeURIComponent(twitchUserId)}`);
  }

  /** Drops every cached role answer (mod/sub/7TV editor) of one user, so the next role check
   *  resolves live against Twitch/7TV. Returns how many Redis entries were removed — the only
   *  visible effect of an action that otherwise changes nothing an admin could see. */
  invalidateRoleCache(twitchUserId: string): Observable<{ removedEntries: number }> {
    return this.http.post<{ removedEntries: number }>(
      `/api/admin/users/${encodeURIComponent(twitchUserId)}/invalidate-role-cache`,
      null,
    );
  }

  /** Every audited action, newest first. Paged rather than capped: retention is unbounded by
   *  decision, so this list only grows. Filter fields are sent only when non-blank, so an empty
   *  toolbar produces the same request (and cache key) as no toolbar at all. */
  listAuditLog(
    page = 1,
    pageSize = 25,
    filter?: AuditLogFilter,
  ): Observable<PagedResult<AuditLogEntry>> {
    const params: Record<string, string | number> = { page, pageSize };
    if (filter?.action) {
      params['action'] = filter.action;
    }
    if (filter?.channel?.trim()) {
      params['channel'] = filter.channel.trim();
    }
    if (filter?.actor?.trim()) {
      params['actor'] = filter.actor.trim();
    }
    return this.http.get<PagedResult<AuditLogEntry>>('/api/admin/audit-log', { params });
  }

  /** The bot account's state. Never carries the token or the seal. */
  getBotAccount(): Observable<BotAccountState> {
    return this.http.get<BotAccountState>('/api/admin/bot-account');
  }

  /** Seals and stores a new 7TV token. 400 `bot_account_token_malformed` / `_expired`, 404
   *  `bot_account_disabled`. The caller must clear its input whatever the outcome. */
  setBotAccountToken(token: string): Observable<void> {
    return this.http.put<void>('/api/admin/bot-account/token', { token });
  }

  /** Removes the stored token (idempotent); the kill switch stays as it is. */
  deleteBotAccountToken(): Observable<void> {
    return this.http.delete<void>('/api/admin/bot-account/token');
  }

  setBotAccountKillSwitch(enabled: boolean): Observable<void> {
    return this.http.put<void>('/api/admin/bot-account/kill-switch', { enabled });
  }

  /** Asks the renewer for a run now. 404 `bot_account_disabled` unless all renewal switches are on. */
  renewBotAccount(): Observable<void> {
    return this.http.post<void>('/api/admin/bot-account/renew', null);
  }

  /** Sets the machine secret (43 base64url characters; only its hash is stored). 400
   *  `bot_account_renewer_secret_malformed`, 404 `bot_account_disabled`. The caller must clear its
   *  input whatever the outcome. */
  setBotAccountRenewerSecret(secret: string): Observable<void> {
    return this.http.put<void>('/api/admin/bot-account/renewer-secret', { secret });
  }

  /** Revokes the machine secret (idempotent, reachable with every switch off). */
  deleteBotAccountRenewerSecret(): Observable<void> {
    return this.http.delete<void>('/api/admin/bot-account/renewer-secret');
  }
}
