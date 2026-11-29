import { ConsoleMessage, Page, Route } from '@playwright/test';

export const AUTH_USER = {
  twitchUserId: '1',
  login: 'sensitron',
  displayName: 'Sensitron',
  tokenExpiresAtUtc: '2099-01-01T00:00:00Z',
  // Non-admin by default — admin flows pass { ...AUTH_USER, isGlobalAdmin: true }.
  isGlobalAdmin: false,
  // Null on purpose: the e2e run has no route to Twitch's CDN, so the monogram fallback is both
  // the honest and the only stable thing to assert against.
  profileImageUrl: null as string | null,
};

async function fulfillJson(
  route: Parameters<Parameters<Page['route']>[1]>[0],
  status: number,
  body: unknown,
): Promise<void> {
  await route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
}

/**
 * GET /api/auth/me — pass `null` to simulate a logged-out visitor (401).
 *
 * With a user it also registers the default for the header's wish count (#485): 404
 * `wishes_disabled`, the switch off, so no wishes link and no further request. The count is asked on
 * every page as soon as someone is signed in; unmocked it would fall through to the dev proxy.
 * Wish specs override it with `mockWishSummary` (a later route wins).
 */
export async function mockAuthMe(page: Page, user: typeof AUTH_USER | null): Promise<void> {
  await page.route('**/api/auth/me', (route) =>
    user ? fulfillJson(route, 200, user) : route.fulfill({ status: 401 }),
  );
  if (user) {
    await mockWishSummary(page, 'disabled');
  }
}

/**
 * Chromium logs every 4xx answer as a console error ("Failed to load resource"). The 404 of the
 * default summary mock is the switch-off answer the app expects, not a problem — specs that assert a
 * clean console skip exactly this message.
 */
export function isWishSummaryNotFound(message: ConsoleMessage): boolean {
  return message.type() === 'error' && message.location().url.endsWith('/api/wishes/summary');
}

/**
 * GET /api/wishes/summary — the header's count of wishes needing action (#485). `'disabled'` answers
 * 404 `wishes_disabled` (the switch off). Register after `mockAuthMe` to replace its default.
 */
export async function mockWishSummary(page: Page, actionCount: number | 'disabled'): Promise<void> {
  await page.route('**/api/wishes/summary', (route) =>
    actionCount === 'disabled'
      ? fulfillJson(route, 404, { errorCode: 'wishes_disabled' })
      : fulfillJson(route, 200, { actionCount }),
  );
}

export async function mockWorkerHealth(
  page: Page,
  status: 'connected' | 'disconnected' | 'unknown' = 'unknown',
): Promise<void> {
  await page.route('**/api/worker/health', (route) => fulfillJson(route, 200, { status }));
}

/**
 * GET /api/legal/availability (issue #247) — drives whether the footer shows the imprint/privacy
 * links at all. Defaults to "nothing configured", the opposite of `mockWorkerHealth`'s default,
 * because most specs unrelated to this feature should see the footer stay silent rather than
 * carry two extra links they never asked for.
 */
export async function mockLegalAvailability(
  page: Page,
  overrides: { imprintAvailable?: boolean; privacyAvailable?: boolean } = {},
): Promise<void> {
  await page.route('**/api/legal/availability', (route) =>
    fulfillJson(route, 200, {
      imprintAvailable: overrides.imprintAvailable ?? false,
      privacyAvailable: overrides.privacyAvailable ?? false,
    }),
  );
}

/** GET /api/legal/{kind}/{language}. Pass `null` to simulate "not configured" (404). */
export async function mockLegalDocument(
  page: Page,
  kind: 'imprint' | 'privacy',
  language: 'de' | 'en',
  document: { html: string; isGermanFallback?: boolean } | null,
): Promise<void> {
  await page.route(`**/api/legal/${kind}/${language}`, (route) =>
    document
      ? fulfillJson(route, 200, {
          html: document.html,
          isGermanFallback: document.isGermanFallback ?? false,
        })
      : fulfillJson(route, 404, { errorCode: 'legal_document_not_found' }),
  );
}

export interface MockAdminHealth {
  snapshotAvailable: boolean;
  status: 'connected' | 'stale' | 'disconnected' | 'unknown';
  isConnected: boolean;
  lastMessageReceivedUtc: string | null;
  connectAttemptedUtc: string | null;
  secondsSinceLastMessage: number | null;
  /** #486: the worker's capture state and the Api's switch; absent from an older Api. */
  wishCaptureActive?: boolean | null;
  apiWishCaptureEnabled?: boolean;
  sevenTv: {
    status: 'connected' | 'stale' | 'disconnected' | 'unknown' | 'disabled';
    enabled: boolean;
    connected: boolean;
    lastFrameUtc: string | null;
    lastDispatchUtc: string | null;
    connectAttemptedUtc: string | null;
    secondsSinceLastFrame: number | null;
    desiredChannelCount: number | null;
    desiredSubscriptionCount: number | null;
    unacknowledgedCount: number | null;
    subscriptionLimit: number;
  };
  flush: {
    consecutiveFailures: number | null;
    lastSuccessUtc: string | null;
    lastRowCount: number | null;
    pendingEmoteCount: number | null;
  };
}

/**
 * GET /api/admin/health — the admin monitoring page. Defaults to a fully healthy worker; pass
 * overrides for the degraded cases. `sevenTv`/`flush` are merged one level deep so a test can
 * override a single field without restating the whole sub-object.
 */
export async function mockAdminHealth(
  page: Page,
  overrides: Partial<Omit<MockAdminHealth, 'sevenTv' | 'flush'>> & {
    sevenTv?: Partial<MockAdminHealth['sevenTv']>;
    flush?: Partial<MockAdminHealth['flush']>;
  } = {},
): Promise<void> {
  const { sevenTv, flush, ...rest } = overrides;
  await page.route('**/api/admin/health', (route) =>
    fulfillJson(route, 200, {
      snapshotAvailable: true,
      status: 'connected',
      isConnected: true,
      lastMessageReceivedUtc: '2026-07-31T12:00:00Z',
      connectAttemptedUtc: '2026-07-31T11:00:00Z',
      secondsSinceLastMessage: 12,
      ...rest,
      sevenTv: {
        status: 'connected',
        enabled: true,
        connected: true,
        lastFrameUtc: '2026-07-31T12:00:00Z',
        lastDispatchUtc: '2026-07-31T11:59:00Z',
        connectAttemptedUtc: '2026-07-31T11:00:00Z',
        secondsSinceLastFrame: 5,
        desiredChannelCount: 7,
        desiredSubscriptionCount: 14,
        unacknowledgedCount: 0,
        subscriptionLimit: 500,
        resyncIntervalSeconds: 60,
        ...sevenTv,
      },
      flush: {
        consecutiveFailures: 0,
        lastSuccessUtc: '2026-07-31T11:59:30Z',
        lastRowCount: 42,
        pendingEmoteCount: 3,
        ...flush,
      },
      worker: {
        instanceId: 'a1b2c3d4',
        processStartedUtc: '2026-07-31T09:00:00Z',
      },
    }),
  );
}

export interface MockAdminRoster {
  snapshotAvailable?: boolean;
  trackedChannelCount?: number;
  bootRecoveryCompleted?: boolean;
  ircConfirmedCount?: number;
  sevenTvAcknowledgedCount?: number;
  ageSeconds?: number;
  missingFromSevenTv?: string[];
  maxActiveChannels?: number;
  joinHealthStatus?: 'healthy' | 'starting' | 'unavailable' | 'failing';
  ircUnjoined?: {
    channelName: string;
    unconfirmedSeconds: number;
    reason: string | null;
    overdue: boolean;
    countsForAlarm: boolean;
  }[];
  missingIntent?: { channelName: string; waitingSeconds: number; overdue: boolean }[];
}

/** GET /api/admin/roster — the monitoring page's roster card. Defaults to a complete roster; the
 *  interesting cases are the deficit ones, which a test states explicitly. */
export async function mockAdminRoster(page: Page, overrides: MockAdminRoster = {}): Promise<void> {
  const tracked = overrides.trackedChannelCount ?? 3;
  const missingFromSevenTv = overrides.missingFromSevenTv ?? [];
  const ircUnjoined = overrides.ircUnjoined ?? [];
  const missingIntent = overrides.missingIntent ?? [];
  await page.route('**/api/admin/roster', (route) =>
    fulfillJson(route, 200, {
      snapshotAvailable: overrides.snapshotAvailable ?? true,
      trackedChannelCount: tracked,
      ceilings: {
        twitchConcurrentChannelLimit: 100,
        maxActiveChannels: overrides.maxActiveChannels ?? 80,
      },
      joinHealth: {
        status: overrides.joinHealthStatus ?? 'healthy',
        graceSeconds: 60,
        alarmingTotal:
          ircUnjoined.filter((row) => row.countsForAlarm && row.overdue).length +
          missingIntent.filter((row) => row.overdue).length,
        excludedTotal: ircUnjoined.filter((row) => row.overdue && !row.countsForAlarm).length,
      },
      ircUnjoined,
      ircUnjoinedTotal: ircUnjoined.length,
      missingIntent,
      missingIntentTotal: missingIntent.length,
      missingIntentOverdueTotal: missingIntent.filter((row) => row.overdue).length,
      generatedAtUtc: '2026-08-01T12:00:00Z',
      ageSeconds: overrides.ageSeconds ?? 12,
      workerInstanceId: 'a1b2c3d4',
      processStartedUtc: '2026-08-01T09:00:00Z',
      bootRecoveryCompleted: overrides.bootRecoveryCompleted ?? true,
      truncated: false,
      rosterChannelCount: tracked,
      // Unconfirmed in IRC is either wished but unanswered or not wished at all.
      ircConfirmedCount:
        overrides.ircConfirmedCount ?? tracked - ircUnjoined.length - missingIntent.length,
      sevenTvAcknowledgedCount:
        overrides.sevenTvAcknowledgedCount ?? tracked - missingFromSevenTv.length,
      missingFromSevenTv,
      missingFromSevenTvTotal: missingFromSevenTv.length,
      unknownToDatabase: [],
      unknownToDatabaseTotal: 0,
    }),
  );
}

/** Counts how often a mocked endpoint was hit. */
export interface MockCallLog {
  count: number;
}

/** The activity endpoint additionally records each requested `range`, in order. */
export interface MockActivityCallLog extends MockCallLog {
  ranges: string[];
}

export interface MockRateLimitPolicy {
  name: string;
  acceptedLastMinute?: number;
  rejectedLastMinute?: number;
  acceptedLast24Hours?: number;
  rejectedLast24Hours?: number;
}

export interface MockRateLimitProvider {
  providerName: string;
  callSource: string;
  requestsLast24Hours?: number;
  rateLimitedLastMinute?: number;
  rateLimitedLast24Hours?: number;
}

export interface MockAdminRateLimits {
  telemetryAvailable?: boolean;
  policies?: MockRateLimitPolicy[];
  providers?: MockRateLimitProvider[];
}

/** Four registered policies, none rejecting anything: the "quiet" snapshot (exceptions list empty). */
export const QUIET_RATE_LIMIT_POLICIES: MockRateLimitPolicy[] = [
  { name: 'InteractiveRead', acceptedLastMinute: 14, acceptedLast24Hours: 5200 },
  { name: 'Voting', acceptedLastMinute: 2, acceptedLast24Hours: 410 },
  { name: 'Bookkeeping', acceptedLastMinute: 5, acceptedLast24Hours: 980 },
  { name: 'PublicHealth', acceptedLastMinute: 3, acceptedLast24Hours: 4320 },
];

/**
 * GET /api/admin/rate-limits — the snapshot behind the rate-limit exceptions list and the details
 * dialog. Defaults to a healthy, quiet system. Registering the route again replaces the answer
 * (Playwright tries the most recently added matching route first), which is how a test changes the
 * numbers between two polls. The returned log counts the requests.
 */
export async function mockAdminRateLimits(
  page: Page,
  overrides: MockAdminRateLimits = {},
): Promise<MockCallLog> {
  const log: MockCallLog = { count: 0 };
  const available = overrides.telemetryAvailable ?? true;
  const policies = overrides.policies ?? QUIET_RATE_LIMIT_POLICIES;
  const providers = overrides.providers ?? [];
  await page.route(
    (url) => url.pathname === '/api/admin/rate-limits',
    (route) => {
      log.count++;
      return fulfillJson(route, 200, {
        telemetryAvailable: available,
        policies: policies.map((p) => ({
          name: p.name,
          type: 'token-bucket',
          capacity: 60,
          tokensPerPeriod: 30,
          replenishmentPeriodSeconds: 10,
          windowSeconds: null,
          partition: 'user',
          queueLimit: 0,
          acceptedLastMinute: available ? (p.acceptedLastMinute ?? 0) : 0,
          rejectedLastMinute: available ? (p.rejectedLastMinute ?? 0) : 0,
          acceptedLast24Hours: available ? (p.acceptedLast24Hours ?? 0) : 0,
          rejectedLast24Hours: available ? (p.rejectedLast24Hours ?? 0) : 0,
        })),
        lastLocalRejection: null,
        caches: available
          ? [
              {
                cacheName: 'subscriber-check',
                hitsLastMinute: 8,
                missesLastMinute: 1,
                hitsLast24Hours: 900,
                missesLast24Hours: 60,
              },
            ]
          : [],
        providers: available
          ? providers.map((p) => ({
              providerName: p.providerName,
              callSource: p.callSource,
              requestsLastMinute: 4,
              requestsLast24Hours: p.requestsLast24Hours ?? 700,
              rateLimitedLastMinute: p.rateLimitedLastMinute ?? 0,
              rateLimitedLast24Hours: p.rateLimitedLast24Hours ?? 0,
              lastRetryAfterSeconds: null,
              lastRateLimitedAtUtc: null,
              lastHeaderSample: null,
            }))
          : [],
      });
    },
  );
  return log;
}

export interface MockRateLimitsTrend {
  telemetryAvailable?: boolean;
  /** Per-minute local rejections; defaults to 1,440 zeros. */
  localRejections?: number[];
  providers?: { providerName: string; callSource: string; rateLimited: number[] }[];
}

const TREND_MINUTES = 1440;
const TREND_START_MS = Date.UTC(2026, 9, 10, 12, 0, 0);

/** A 1,440-minute series with a few rejection bursts, so the chart has something to draw. */
export function trendBursts(peak: number): number[] {
  return Array.from({ length: TREND_MINUTES }, (_, i) => (i % 240 < 6 ? peak : 0));
}

/** GET /api/admin/rate-limits/trend — the last 24 h in UTC minute buckets (column-oriented). */
export async function mockAdminRateLimitsTrend(
  page: Page,
  overrides: MockRateLimitsTrend = {},
): Promise<MockCallLog> {
  const log: MockCallLog = { count: 0 };
  const available = overrides.telemetryAvailable ?? true;
  await page.route(
    (url) => url.pathname === '/api/admin/rate-limits/trend',
    (route) => {
      log.count++;
      if (!available) {
        return fulfillJson(route, 200, {
          telemetryAvailable: false,
          fromUtc: new Date(TREND_START_MS).toISOString(),
          toUtc: new Date(TREND_START_MS + TREND_MINUTES * 60_000).toISOString(),
          minuteStartsUtc: [],
          localRejections: [],
          providers: [],
        });
      }
      return fulfillJson(route, 200, {
        telemetryAvailable: true,
        fromUtc: new Date(TREND_START_MS).toISOString(),
        toUtc: new Date(TREND_START_MS + TREND_MINUTES * 60_000).toISOString(),
        minuteStartsUtc: Array.from({ length: TREND_MINUTES }, (_, i) =>
          new Date(TREND_START_MS + i * 60_000).toISOString(),
        ),
        localRejections: overrides.localRejections ?? new Array<number>(TREND_MINUTES).fill(0),
        providers: overrides.providers ?? [],
      });
    },
  );
  return log;
}

const ACTIVITY_RANGE_DAYS: Record<string, number> = { '30d': 30, '90d': 90, '13mo': 396 };
const ACTIVITY_LAST_DAY_MS = Date.UTC(2026, 9, 11);

export interface MockDashboardActivity {
  /** Value for the day at `index` of `count` (0 = oldest); `null` = nobody observed that day. */
  value?: (index: number, count: number) => number | null;
  /** Answer every request with this status and `{ errorCode }` instead of a series. */
  failWith?: { status: number; errorCode: string };
}

/**
 * GET /api/admin/dashboard/activity?range=… — live channels per UTC day. The log records each
 * requested `range` in order. Registering the route again replaces the answer.
 */
export async function mockAdminDashboardActivity(
  page: Page,
  overrides: MockDashboardActivity = {},
): Promise<MockActivityCallLog> {
  const log: MockActivityCallLog = { count: 0, ranges: [] };
  const value = overrides.value ?? ((index: number) => 20 + (index % 9));
  await page.route(
    (url) => url.pathname === '/api/admin/dashboard/activity',
    (route) => {
      const range = new URL(route.request().url()).searchParams.get('range') ?? '';
      log.count++;
      log.ranges.push(range);
      if (overrides.failWith) {
        return fulfillJson(route, overrides.failWith.status, {
          errorCode: overrides.failWith.errorCode,
        });
      }
      const count = ACTIVITY_RANGE_DAYS[range] ?? 30;
      const days = Array.from({ length: count }, (_, i) => ({
        date: new Date(ACTIVITY_LAST_DAY_MS - (count - 1 - i) * 86_400_000)
          .toISOString()
          .slice(0, 10),
        liveChannels: value(i, count),
      }));
      return fulfillJson(route, 200, {
        range,
        fromDate: days[0].date,
        toDate: days[count - 1].date,
        todayIsPartial: true,
        generatedAtUtc: '2026-10-11T12:00:00Z',
        days,
      });
    },
  );
  return log;
}

export type MockLoadRange = '1h' | '24h' | '7d' | '30d' | '90d' | '13mo';

const LOAD_BUCKET_SECONDS: Record<MockLoadRange, number> = {
  '1h': 60,
  '24h': 300,
  '7d': 3600,
  '30d': 7200,
  '90d': 21600,
  '13mo': 86400,
};

/** The server's full ladder per range (the running bucket included); see IAdminDashboardQueryService. */
export const LOAD_FULL_BUCKETS: Record<MockLoadRange, number> = {
  '1h': 61,
  '24h': 289,
  '7d': 169,
  '30d': 361,
  '90d': 361,
  '13mo': 397,
};

// "Now" of every load mock: the running bucket ends here, so a series is identical across reloads.
const LOAD_NOW_MS = Date.UTC(2026, 9, 11, 12, 3, 0);

export interface BuildDashboardLoadOptions {
  /** Buckets actually delivered (leading empty ones are omitted like the server does); 0 = `available: false`. */
  buckets?: number;
  /** `true` turns the bucket into an all-`null` gap. */
  gap?: (index: number, count: number) => boolean;
  /** Overrides "now" (the end of the running bucket's window). */
  nowMs?: number;
}

type Column = (number | null)[];

/**
 * One `GET /api/admin/dashboard/load` body, column-oriented and camelCase like the real record.
 * Raw ranges (`1h`, `24h`) carry per-minute workload and quota shares; hourly ranges carry
 * `perBucket` workload and no quota shares.
 */
export function buildDashboardLoad(
  range: MockLoadRange,
  options: BuildDashboardLoadOptions = {},
): Record<string, unknown> {
  const bucketSeconds = LOAD_BUCKET_SECONDS[range];
  const raw = range === '1h' || range === '24h';
  const nowMs = options.nowMs ?? LOAD_NOW_MS;
  const full = LOAD_FULL_BUCKETS[range];
  const count = options.buckets ?? full;
  const lastStartMs = Math.floor(nowMs / (bucketSeconds * 1000)) * bucketSeconds * 1000;
  const fromMs = lastStartMs - (full - 1) * bucketSeconds * 1000;
  const base = {
    range,
    sourceKind: raw ? 'raw' : 'hourly',
    bucketSeconds,
    fromUtc: new Date(fromMs).toISOString(),
    toUtc: new Date(nowMs).toISOString(),
    generatedAtUtc: new Date(nowMs).toISOString(),
    samplingIntervalSeconds: 30,
  };
  const emptyColumn: Column = [];
  const emptyProcess = {
    processCpuP95: emptyColumn,
    processCpuMax: emptyColumn,
    cgroupCpuP95: emptyColumn,
    cgroupCpuMax: emptyColumn,
    cgroupCpuQuotaCores: emptyColumn,
    cgroupCpuQuotaShareP95: emptyColumn,
    cgroupCpuQuotaShareMax: emptyColumn,
    cgroupMemoryP95Bytes: emptyColumn,
    cgroupMemoryMaxBytes: emptyColumn,
    cgroupMemoryLimitBytes: emptyColumn,
    cgroupMemoryShareP95: emptyColumn,
    cgroupMemoryShareMax: emptyColumn,
    sampleCount: emptyColumn,
  };
  if (count <= 0) {
    return {
      ...base,
      available: false,
      dataThroughUtc: null,
      bucketStartsUtc: [],
      host: {
        cpuBusyP95: emptyColumn,
        cpuBusyMax: emptyColumn,
        memoryUsedP95Bytes: emptyColumn,
        memoryUsedMaxBytes: emptyColumn,
        memoryTotalBytes: emptyColumn,
        loadAverage1P95: emptyColumn,
        loadAverage1Max: emptyColumn,
        provenance: [],
        cpuValueSource: [],
        memoryValueSource: [],
        loadAverageValueSource: [],
        apiSampleCount: emptyColumn,
        workerSampleCount: emptyColumn,
        apiCpuBusyMean: emptyColumn,
        workerCpuBusyMean: emptyColumn,
        apiMemoryUsedMeanBytes: emptyColumn,
        workerMemoryUsedMeanBytes: emptyColumn,
        apiLoadAverage1Mean: emptyColumn,
        workerLoadAverage1Mean: emptyColumn,
      },
      api: emptyProcess,
      worker: emptyProcess,
      workload: {
        workloadUnit: raw ? 'perMinute' : 'perBucket',
        activeChannelsMax: emptyColumn,
        liveChannelsMax: emptyColumn,
        chatLines: emptyColumn,
        emoteMatches: emptyColumn,
        workloadIntervalSeconds: emptyColumn,
        workloadHoursWithData: emptyColumn,
      },
      swap: null,
    };
  }
  const isGap = (i: number) => options.gap?.(i, count) ?? false;
  const col = (fn: (i: number) => number): Column =>
    Array.from({ length: count }, (_, i) => (isGap(i) ? null : fn(i)));
  const wave = (i: number, period: number, low: number, high: number) =>
    low + ((high - low) * (1 + Math.sin((i * 2 * Math.PI) / period))) / 2;
  const nulls = (): Column => new Array<number | null>(count).fill(null);
  const GIB = 1024 ** 3;
  const process = (offset: number) => ({
    processCpuP95: col((i) => Math.round(wave(i + offset, 37, 0.05, 0.6) * 1e4) / 1e4),
    processCpuMax: col((i) => Math.round(wave(i + offset, 37, 0.1, 0.9) * 1e4) / 1e4),
    cgroupCpuP95: col((i) => Math.round(wave(i + offset, 41, 0.08, 0.7) * 1e4) / 1e4),
    cgroupCpuMax: col((i) => Math.round(wave(i + offset, 41, 0.12, 0.95) * 1e4) / 1e4),
    cgroupCpuQuotaCores: col(() => 1.5),
    cgroupCpuQuotaShareP95: raw
      ? col((i) => Math.round(wave(i + offset, 41, 5, 48) * 10) / 10)
      : nulls(),
    cgroupCpuQuotaShareMax: raw
      ? col((i) => Math.round(wave(i + offset, 41, 8, 63) * 10) / 10)
      : nulls(),
    cgroupMemoryP95Bytes: col((i) => Math.round(wave(i + offset, 53, 0.3, 0.9) * GIB)),
    cgroupMemoryMaxBytes: col((i) => Math.round(wave(i + offset, 53, 0.35, 1.0) * GIB)),
    cgroupMemoryLimitBytes: col(() => 1.5 * GIB),
    cgroupMemoryShareP95: raw
      ? col((i) => Math.round(wave(i + offset, 53, 20, 60) * 10) / 10)
      : nulls(),
    cgroupMemoryShareMax: raw
      ? col((i) => Math.round(wave(i + offset, 53, 23, 66) * 10) / 10)
      : nulls(),
    sampleCount: col(() => (raw ? Math.round(bucketSeconds / 30) : 120)),
  });
  const bucketStartsUtc = Array.from({ length: count }, (_, i) =>
    new Date(lastStartMs - (count - 1 - i) * bucketSeconds * 1000).toISOString(),
  );
  const source = (i: number): 'A' | 'W' | null => (isGap(i) ? null : i % 3 === 0 ? 'A' : 'W');
  return {
    ...base,
    available: true,
    dataThroughUtc: new Date(nowMs - 20_000).toISOString(),
    bucketStartsUtc,
    host: {
      cpuBusyP95: col((i) => Math.round(wave(i, 43, 8, 72) * 10) / 10),
      cpuBusyMax: col((i) => Math.round(wave(i, 43, 12, 96) * 10) / 10),
      memoryUsedP95Bytes: col((i) => Math.round(wave(i, 61, 5.5, 9.5) * GIB)),
      memoryUsedMaxBytes: col((i) => Math.round(wave(i, 61, 6, 10.5) * GIB)),
      memoryTotalBytes: col(() => 24 * GIB),
      loadAverage1P95: col((i) => Math.round(wave(i, 47, 0.2, 3.2) * 100) / 100),
      loadAverage1Max: col((i) => Math.round(wave(i, 47, 0.4, 5.1) * 100) / 100),
      provenance: Array.from({ length: count }, (_, i) => (isGap(i) ? null : 'AW')),
      cpuValueSource: Array.from({ length: count }, (_, i) => source(i)),
      memoryValueSource: Array.from({ length: count }, (_, i) => source(i + 1)),
      loadAverageValueSource: Array.from({ length: count }, (_, i) => source(i + 2)),
      apiSampleCount: col(() => 10),
      workerSampleCount: col(() => 10),
      apiCpuBusyMean: col((i) => Math.round(wave(i, 43, 5, 40) * 10) / 10),
      workerCpuBusyMean: col((i) => Math.round(wave(i, 43, 6, 41) * 10) / 10),
      apiMemoryUsedMeanBytes: col((i) => Math.round(wave(i, 61, 5, 9) * GIB)),
      workerMemoryUsedMeanBytes: col((i) => Math.round(wave(i, 61, 5.1, 9.1) * GIB)),
      apiLoadAverage1Mean: col((i) => Math.round(wave(i, 47, 0.1, 2.5) * 100) / 100),
      workerLoadAverage1Mean: col((i) => Math.round(wave(i, 47, 0.1, 2.6) * 100) / 100),
    },
    api: process(0),
    worker: process(9),
    workload: {
      workloadUnit: raw ? 'perMinute' : 'perBucket',
      activeChannelsMax: col((i) => 14 + (i % 5 === 0 ? 1 : 0)),
      liveChannelsMax: col((i) => Math.round(wave(i, 71, 2, 9))),
      chatLines: col((i) =>
        raw
          ? Math.round(wave(i, 29, 120, 900))
          : Math.round(wave(i, 29, 120, 900) * (bucketSeconds / 60)),
      ),
      emoteMatches: col((i) =>
        raw
          ? Math.round(wave(i, 31, 40, 410))
          : Math.round(wave(i, 31, 40, 410) * (bucketSeconds / 60)),
      ),
      workloadIntervalSeconds: col(() => (raw ? bucketSeconds : 0)),
      workloadHoursWithData: col(() => (raw ? 0 : Math.max(1, bucketSeconds / 3600))),
    },
    swap: raw
      ? {
          lastSwapUsedBytes: Math.round(0.4 * GIB),
          lastSwapTotalBytes: 2 * GIB,
          observedAtUtc: new Date(nowMs - 20_000).toISOString(),
        }
      : null,
  };
}

/** What a load request is answered with: a body, or a bodyless failure (503 carries Retry-After: 5). */
export type MockLoadReply = { load: Record<string, unknown> } | { status: number };

export interface MockDashboardLoad {
  /** Buckets delivered per range (0 = `available: false`); others get the full ladder. */
  buckets?: Partial<Record<MockLoadRange, number>>;
  gap?: BuildDashboardLoadOptions['gap'];
  /**
   * Custom answer, `callNumber` counting the requests of this `range` from 1. Return `undefined`
   * to fall back to the generated default.
   */
  respond?: (range: MockLoadRange, callNumber: number) => MockLoadReply | undefined;
}

export interface MockLoadCallLog extends MockCallLog {
  /** Requested `range` per request, in order. */
  ranges: string[];
  /** Request counts per range. */
  byRange: Record<string, number>;
}

/**
 * GET /api/admin/dashboard/load?range=… — the "load and work" section. The log records each
 * requested range in order. Registering the route again replaces the answer.
 */
export async function mockAdminDashboardLoad(
  page: Page,
  overrides: MockDashboardLoad = {},
): Promise<MockLoadCallLog> {
  const log: MockLoadCallLog = { count: 0, ranges: [], byRange: {} };
  await page.route(
    (url) => url.pathname === '/api/admin/dashboard/load',
    (route) => {
      const range = (new URL(route.request().url()).searchParams.get('range') ??
        '24h') as MockLoadRange;
      log.count++;
      log.ranges.push(range);
      log.byRange[range] = (log.byRange[range] ?? 0) + 1;
      const reply =
        overrides.respond?.(range, log.byRange[range]) ??
        ({
          load: buildDashboardLoad(range, {
            buckets: overrides.buckets?.[range],
            gap: overrides.gap,
          }),
        } satisfies MockLoadReply);
      if ('status' in reply) {
        return route.fulfill({
          status: reply.status,
          headers: reply.status === 503 ? { 'Retry-After': '5' } : {},
        });
      }
      return fulfillJson(route, 200, reply.load);
    },
  );
  return log;
}

/** GET/POST /api/auth/twitch/login — the real endpoint is a full OAuth redirect; here it just
 *  proves the browser actually navigated there, without needing a live Twitch app. */
export async function mockTwitchLoginRedirect(page: Page): Promise<void> {
  await page.route('**/api/auth/twitch/login', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'text/html',
      body: '<html><body>twitch login stub</body></html>',
    }),
  );
}

export interface MockChannel {
  channelName: string;
  isBroadcaster?: boolean;
  isModerator?: boolean;
  isSevenTvEditor?: boolean;
  isTracked?: boolean;
  isBotActive?: boolean;
  liveState?: 'live' | 'offline' | 'unknown';
}

/** GET /api/channels/mine — the overview page's "Meine Channels" section. */
export async function mockMyChannels(page: Page, channels: MockChannel[]): Promise<void> {
  await page.route('**/api/channels/mine', (route) =>
    fulfillJson(route, 200, {
      helixUnavailable: false,
      reauthRequired: false,
      sevenTvUnavailable: false,
      channels: channels.map((c) => ({
        channelName: c.channelName,
        isBroadcaster: c.isBroadcaster ?? false,
        isModerator: c.isModerator ?? false,
        isSevenTvEditor: c.isSevenTvEditor ?? false,
        isTracked: c.isTracked ?? false,
        isBotActive: c.isBotActive ?? false,
        liveState: c.liveState ?? 'unknown',
      })),
      livePolledAtUtc: channels.some((c) => (c.liveState ?? 'unknown') !== 'unknown')
        ? '2026-08-03T18:00:00Z'
        : null,
    }),
  );
}

export interface MockAdminChannel {
  channelName: string;
  twitchChannelId?: string | null;
  isBotActive?: boolean;
  createdAt?: string;
  emoteCount?: number;
  archivedEmoteCount?: number;
  activeVoteSessionCount?: number;
  voteSessionCount?: number;
  lastSyncedAtUtc?: string | null;
  lastInventoryChangeUtc?: string | null;
  activeEmoteSetId?: string | null;
  activeEmoteSetCapacity?: number | null;
  lastSyncFailureReason?: string | null;
  lastSyncAttemptAtUtc?: string | null;
  liveState?: 'live' | 'offline' | 'unknown';
}

/**
 * GET /api/admin/channels — the admin channel page's aggregate list, and since the overview's admin
 * section was removed the only global channel list in the app.
 */
export async function mockAdminChannelList(
  page: Page,
  channels: MockAdminChannel[],
): Promise<void> {
  await page.route('**/api/admin/channels', (route) =>
    fulfillJson(route, 200, {
      channels: channels.map((c) => ({
        channelName: c.channelName,
        twitchChannelId: c.twitchChannelId ?? null,
        isBotActive: c.isBotActive ?? true,
        createdAt: c.createdAt ?? '2026-01-01T00:00:00Z',
        emoteCount: c.emoteCount ?? 0,
        archivedEmoteCount: c.archivedEmoteCount ?? 0,
        activeVoteSessionCount: c.activeVoteSessionCount ?? 0,
        voteSessionCount: c.voteSessionCount ?? 0,
        lastSyncedAtUtc: c.lastSyncedAtUtc ?? null,
        lastInventoryChangeUtc: c.lastInventoryChangeUtc ?? null,
        activeEmoteSetId: c.activeEmoteSetId ?? null,
        activeEmoteSetCapacity: c.activeEmoteSetCapacity ?? null,
        lastSyncFailureReason: c.lastSyncFailureReason ?? null,
        lastSyncAttemptAtUtc: c.lastSyncAttemptAtUtc ?? null,
        trackingResumedAt: null,
        liveState: c.liveState ?? 'unknown',
      })),
      livePolledAtUtc: channels.some((c) => (c.liveState ?? 'unknown') !== 'unknown')
        ? '2026-08-03T18:00:00Z'
        : null,
    }),
  );
}

/**
 * GET /api/admin/channels/{channelName} — the support drilldown. Registered after
 * mockAdminChannelList so it wins for the longer path (Playwright matches handlers in reverse
 * registration order); the list's own pattern does not match this sub-route anyway.
 */
export async function mockAdminChannelDetail(
  page: Page,
  channel: MockAdminChannel,
  roster: {
    available?: boolean;
    bootRecoveryCompleted?: boolean;
    channel?: {
      ircJoinConfirmed?: boolean;
      lastMessageUtc?: string | null;
      sevenTvEmoteSetId?: string | null;
      sevenTvEmoteSetAcknowledged?: boolean;
      sevenTvUserId?: string | null;
      sevenTvUserAcknowledged?: boolean;
    } | null;
  } = {},
): Promise<void> {
  const rosterChannel = roster.channel === null ? null : (roster.channel ?? {});
  await page.route(`**/api/admin/channels/${channel.channelName}`, (route) =>
    fulfillJson(route, 200, {
      channel: {
        channelName: channel.channelName,
        twitchChannelId: channel.twitchChannelId ?? null,
        isBotActive: channel.isBotActive ?? true,
        createdAt: channel.createdAt ?? '2026-01-01T00:00:00Z',
        emoteCount: channel.emoteCount ?? 0,
        archivedEmoteCount: channel.archivedEmoteCount ?? 0,
        activeVoteSessionCount: channel.activeVoteSessionCount ?? 0,
        voteSessionCount: channel.voteSessionCount ?? 0,
        lastSyncedAtUtc: channel.lastSyncedAtUtc ?? null,
        lastInventoryChangeUtc: channel.lastInventoryChangeUtc ?? null,
        activeEmoteSetId: channel.activeEmoteSetId ?? null,
        activeEmoteSetCapacity: channel.activeEmoteSetCapacity ?? null,
        lastSyncFailureReason: channel.lastSyncFailureReason ?? null,
        lastSyncAttemptAtUtc: channel.lastSyncAttemptAtUtc ?? null,
        trackingResumedAt: null,
        liveState: channel.liveState ?? 'unknown',
      },
      roster: {
        available: roster.available ?? true,
        ageSeconds: 12,
        bootRecoveryCompleted: roster.bootRecoveryCompleted ?? true,
        workerInstanceId: 'a1b2c3d4',
        channel:
          rosterChannel === null
            ? null
            : {
                channelName: channel.channelName,
                ircJoinConfirmed: rosterChannel.ircJoinConfirmed ?? true,
                lastMessageUtc: rosterChannel.lastMessageUtc ?? '2026-08-01T11:59:00Z',
                sevenTvEmoteSetId: rosterChannel.sevenTvEmoteSetId ?? '01HSET',
                sevenTvEmoteSetAcknowledged: rosterChannel.sevenTvEmoteSetAcknowledged ?? true,
                sevenTvUserId: rosterChannel.sevenTvUserId ?? '01HUSER',
                sevenTvUserAcknowledged: rosterChannel.sevenTvUserAcknowledged ?? true,
              },
      },
    }),
  );
}

/**
 * POST /api/admin/channels/{channelName}/resync — answers 202 like the real endpoint ("accepted",
 * not "finished"). Registered after mockAdminChannelList so it wins for this longer path; the list
 * route pattern (`**\/api/admin/channels`) does not match the sub-route anyway.
 */
export async function mockChannelResync(page: Page, channelName: string): Promise<void> {
  await page.route(`**/api/admin/channels/${channelName}/resync`, (route) =>
    route.fulfill({ status: 202 }),
  );
}

/**
 * POST /api/channels/{name}/resync — the channel-scoped variant. Defaults to 202 (queued); pass a
 * status to drive the cooldown case, which answers 429 with its own error code.
 */
export async function mockChannelScopedResync(
  page: Page,
  channelName: string,
  status: 202 | 429 = 202,
): Promise<void> {
  await page.route(`**/api/channels/${channelName}/resync`, (route) =>
    status === 202
      ? route.fulfill({ status: 202 })
      : fulfillJson(route, 429, { errorCode: 'resync_cooldown_active', retryAfterSeconds: 42 }),
  );
}

export interface MockAuditLogEntry {
  id: number;
  occurredAtUtc?: string;
  actorLogin?: string;
  action: string;
  channelName?: string | null;
  targetType?: string | null;
  targetId?: string | null;
  /** Already whitelisted by the server — the raw jsonb column never reaches a client. */
  detail?: { kind: string; count: number | null; text: string | null } | null;
}

/**
 * GET /api/admin/audit-log — the paged log. `entries` is keyed by page number, so one registration
 * can serve a pagination flow: the handler reads the `page` query parameter the app actually sent
 * and answers with that page's rows (empty array for a page the test did not define).
 *
 * `totalCount` defaults to enough rows to make the requested pages exist, because `totalPages` is
 * what decides whether the pager renders at all.
 *
 * When the request carries `action`/`channel`/`actor` filter params, the handler mirrors the
 * server's semantics over the union of all defined pages instead: action and channel match exactly
 * (channel case-insensitively — the server normalizes), actor is a case-insensitive substring, and
 * the filtered set is re-paged with its own total.
 */
export async function mockAuditLog(
  page: Page,
  entriesByPage: Record<number, MockAuditLogEntry[]>,
  totalCount?: number,
): Promise<void> {
  const pageSize = 25;
  const pageNumbers = Object.keys(entriesByPage).map(Number);
  const sortedPageNumbers = [...pageNumbers].sort((a, b) => a - b);
  const highestPage = pageNumbers.length > 0 ? Math.max(...pageNumbers) : 1;
  const effectiveTotal =
    totalCount ??
    (highestPage > 1
      ? (highestPage - 1) * pageSize + (entriesByPage[highestPage]?.length ?? 0)
      : (entriesByPage[1]?.length ?? 0));

  const withDefaults = (entry: MockAuditLogEntry) => ({
    id: entry.id,
    occurredAtUtc: entry.occurredAtUtc ?? '2026-07-31T12:00:00Z',
    actorLogin: entry.actorLogin ?? 'sensitron',
    action: entry.action,
    channelName: entry.channelName ?? null,
    targetType: entry.targetType ?? null,
    targetId: entry.targetId ?? null,
    detail: entry.detail ?? null,
  });

  await page.route('**/api/admin/audit-log**', (route) => {
    const params = new URL(route.request().url()).searchParams;
    const requestedPage = Number(params.get('page') ?? '1');
    const action = params.get('action');
    const channel = params.get('channel')?.trim().toLowerCase() || null;
    const actor = params.get('actor')?.trim().toLowerCase() || null;

    if (action || channel || actor) {
      const filtered = sortedPageNumbers
        .flatMap((pageNumber) => entriesByPage[pageNumber])
        .map(withDefaults)
        .filter(
          (entry) =>
            (!action || entry.action === action) &&
            (!channel || entry.channelName?.toLowerCase() === channel) &&
            (!actor || entry.actorLogin.toLowerCase().includes(actor)),
        );
      return fulfillJson(route, 200, {
        items: filtered.slice((requestedPage - 1) * pageSize, requestedPage * pageSize),
        page: requestedPage,
        pageSize,
        totalCount: filtered.length,
        totalPages: filtered.length === 0 ? 0 : Math.ceil(filtered.length / pageSize),
      });
    }

    const items = entriesByPage[requestedPage] ?? [];
    return fulfillJson(route, 200, {
      items: items.map(withDefaults),
      page: requestedPage,
      pageSize,
      totalCount: effectiveTotal,
      totalPages: effectiveTotal === 0 ? 0 : Math.ceil(effectiveTotal / pageSize),
    });
  });
}

/**
 * GET /api/channels/{name}/audit-log — a channel's own activity feed. Same page-keyed shape as
 * `mockAuditLog`, minus the channel filter: the server takes the channel from the route, so the
 * handler asserts that no `channel` query parameter arrives and fails loudly if one ever does.
 */
export async function mockChannelAuditLog(
  page: Page,
  channelName: string,
  entriesByPage: Record<number, MockAuditLogEntry[]>,
): Promise<void> {
  const pageSize = 25;
  const pageNumbers = Object.keys(entriesByPage).map(Number);
  const sortedPageNumbers = [...pageNumbers].sort((a, b) => a - b);
  const highestPage = pageNumbers.length > 0 ? Math.max(...pageNumbers) : 1;
  const effectiveTotal =
    highestPage > 1
      ? (highestPage - 1) * pageSize + (entriesByPage[highestPage]?.length ?? 0)
      : (entriesByPage[1]?.length ?? 0);

  const withDefaults = (entry: MockAuditLogEntry) => ({
    id: entry.id,
    occurredAtUtc: entry.occurredAtUtc ?? '2026-07-31T12:00:00Z',
    actorLogin: entry.actorLogin ?? 'sensitron',
    action: entry.action,
    channelName: entry.channelName ?? channelName,
    targetType: entry.targetType ?? null,
    targetId: entry.targetId ?? null,
    detail: entry.detail ?? null,
  });

  await page.route(`**/api/channels/${channelName}/audit-log**`, (route) => {
    const params = new URL(route.request().url()).searchParams;
    if (params.has('channel')) {
      return fulfillJson(route, 400, { errorCode: 'channel_must_come_from_the_route' });
    }

    const requestedPage = Number(params.get('page') ?? '1');
    const action = params.get('action');
    const actor = params.get('actor')?.trim().toLowerCase() || null;

    if (action || actor) {
      const filtered = sortedPageNumbers
        .flatMap((pageNumber) => entriesByPage[pageNumber])
        .map(withDefaults)
        .filter(
          (entry) =>
            (!action || entry.action === action) &&
            (!actor || entry.actorLogin.toLowerCase().includes(actor)),
        );
      return fulfillJson(route, 200, {
        items: filtered.slice((requestedPage - 1) * pageSize, requestedPage * pageSize),
        page: requestedPage,
        pageSize,
        totalCount: filtered.length,
        totalPages: filtered.length === 0 ? 0 : Math.ceil(filtered.length / pageSize),
      });
    }

    const items = entriesByPage[requestedPage] ?? [];
    return fulfillJson(route, 200, {
      items: items.map(withDefaults),
      page: requestedPage,
      pageSize,
      totalCount: effectiveTotal,
      totalPages: effectiveTotal === 0 ? 0 : Math.ceil(effectiveTotal / pageSize),
    });
  });
}

export interface MockAdminUser {
  twitchUserId: string;
  twitchUsername?: string;
  displayName?: string;
  lastLogin?: string;
  sessionsValidFromUtc?: string | null;
  hasRefreshToken?: boolean;
  twitchAccessTokenExpiresAtUtc?: string | null;
  twitchTokenScopes?: string | null;
}

/**
 * GET /api/admin/users — the paged user overview. The URL pattern also matches the POST
 * revoke-sessions sub-route, so non-GET requests fall through to a separately registered
 * mockRevokeSessions handler.
 */
export async function mockAdminUsers(page: Page, users: MockAdminUser[]): Promise<void> {
  const pageSize = 25;
  await page.route('**/api/admin/users**', (route) => {
    if (route.request().method() !== 'GET') {
      return route.fallback();
    }
    const requestedPage = Number(new URL(route.request().url()).searchParams.get('page') ?? '1');
    const items = users.slice((requestedPage - 1) * pageSize, requestedPage * pageSize);
    return fulfillJson(route, 200, {
      items: items.map((user) => ({
        twitchUserId: user.twitchUserId,
        twitchUsername: user.twitchUsername ?? 'sensitron',
        displayName: user.displayName ?? 'Sensitron',
        lastLogin: user.lastLogin ?? '2026-07-31T12:00:00Z',
        sessionsValidFromUtc: user.sessionsValidFromUtc ?? null,
        hasRefreshToken: user.hasRefreshToken ?? true,
        twitchAccessTokenExpiresAtUtc: user.twitchAccessTokenExpiresAtUtc ?? null,
        twitchTokenScopes: user.twitchTokenScopes ?? null,
      })),
      page: requestedPage,
      pageSize,
      totalCount: users.length,
      totalPages: users.length === 0 ? 0 : Math.ceil(users.length / pageSize),
    });
  });
}

/** POST /api/admin/users/{twitchUserId}/revoke-sessions — answers 204 like the real endpoint. */
export async function mockRevokeSessions(page: Page, twitchUserId: string): Promise<void> {
  await page.route(`**/api/admin/users/${twitchUserId}/revoke-sessions`, (route) =>
    route.fulfill({ status: 204 }),
  );
}

/** DELETE /api/admin/users/{twitchUserId} — the account-deletion path (#243/#244), answers 204
 *  like the real endpoint. The exact path (no trailing wildcard) keeps this from also matching the
 *  revoke-sessions/invalidate-role-cache sub-routes on the same user id. */
export async function mockDeleteUser(page: Page, twitchUserId: string): Promise<void> {
  await page.route(`**/api/admin/users/${twitchUserId}`, (route) => {
    if (route.request().method() !== 'DELETE') {
      return route.fallback();
    }
    return route.fulfill({ status: 204 });
  });
}

/** POST /api/admin/users/{twitchUserId}/invalidate-role-cache — answers 200 with the number of
 *  Redis entries that were dropped, which is what the page renders back to the admin. */
export async function mockInvalidateRoleCache(
  page: Page,
  twitchUserId: string,
  removedEntries = 3,
): Promise<void> {
  await page.route(`**/api/admin/users/${twitchUserId}/invalidate-role-cache`, (route) =>
    fulfillJson(route, 200, { removedEntries }),
  );
}

/** DELETE /api/channels/{channelName}/purge — answers 204 like the real endpoint. Registered
 *  before mockChannelStatus-style routes would matter; the path suffix keeps it unambiguous. */
export async function mockPurge(page: Page, channelName: string): Promise<void> {
  await page.route(`**/api/channels/${channelName}/purge`, (route) =>
    route.fulfill({ status: 204 }),
  );
}

/** GET /api/channels/{channelName} — join status and the "join" response shape. */
export async function mockChannelStatus(
  page: Page,
  channelName: string,
  isBotActive = true,
): Promise<void> {
  await page.route(`**/api/channels/${channelName}`, (route) => {
    if (route.request().method() !== 'GET') {
      return route.fallback();
    }
    return fulfillJson(route, 200, {
      channelId: '1',
      channelName,
      isBotActive,
      activeEmoteSetId: 'set-1',
    });
  });
}

/**
 * GET /api/channels/{channelName}/permissions — the single permission read behind
 * usageStatsAccessGuard, ChannelWorkspaceLayout and the vote-session list's "may manage" section.
 * Defaults to a full-access manager; pass overrides for the restricted cases.
 */
export async function mockChannelPermissions(
  page: Page,
  channelName: string,
  overrides: Partial<{
    canManage: boolean;
    canViewUsageStats: boolean;
    isGlobalAdmin: boolean;
    isTracked: boolean;
    isBotActive: boolean;
    /** #201 T-C: the operator switch for tag runs. On by default (the run buttons are what the
     *  tag specs exercise); pass `false` for the switched-off case. */
    tagRunsEnabled: boolean;
    /** #245: the channel's own broadcaster may delete its data. Off by default — mods and admins
     *  never see the button. */
    canPurgeAsBroadcaster: boolean;
    /** #346: the operator switch for the chat-log backfill. On by default; the routes it unlocks
     *  are mocked per spec, so nothing else depends on it yet. */
    chatLogBackfillEnabled: boolean;
    /** #485: the operator switch for wish emotes. Off by default; the wish specs switch it on. */
    wishesEnabled: boolean;
    /** #486: the operator switch for chat capture of wishes. Off by default; the capture specs switch it on. */
    wishCaptureEnabled: boolean;
    /** #487: the bot mode for wishes could be switched on here. Off by default. */
    wishBotModeAvailable: boolean;
  }> = {},
): Promise<void> {
  await page.route(`**/api/channels/${channelName}/permissions`, (route) =>
    fulfillJson(route, 200, {
      canManage: true,
      canViewUsageStats: true,
      isGlobalAdmin: false,
      isTracked: true,
      isBotActive: true,
      tagRunsEnabled: true,
      canPurgeAsBroadcaster: false,
      chatLogBackfillEnabled: true,
      wishesEnabled: false,
      wishCaptureEnabled: false,
      wishBotModeAvailable: false,
      ...overrides,
    }),
  );
}

/** GET /api/channels/{channelName}/data-summary — the numbers the broadcaster self-purge dialog names. */
export async function mockChannelDataSummary(
  page: Page,
  channelName: string,
  summary: Partial<{
    emoteCount: number;
    voteSessionCount: number;
    liveDayCount: number;
    tagCount: number;
  }> = {},
): Promise<void> {
  await page.route(`**/api/channels/${channelName}/data-summary`, (route) =>
    fulfillJson(route, 200, {
      emoteCount: 12,
      voteSessionCount: 3,
      liveDayCount: 45,
      tagCount: 2,
      ...summary,
    }),
  );
}

/**
 * DELETE /api/channels/{channelName}/data — the broadcaster's own purge. Answers 204 by default;
 * `status: 409` with a `body` carries the coded refusals (`account_mismatch`,
 * `channel_identity_unresolved`). The returned list holds the request URLs it saw.
 */
export async function mockPurgeOwnData(
  page: Page,
  channelName: string,
  options: { status?: number; body?: unknown } = {},
): Promise<string[]> {
  const seen: string[] = [];
  await page.route(new RegExp(String.raw`/api/channels/${channelName}/data(\?|$)`), (route) => {
    if (route.request().method() !== 'DELETE') {
      return route.fallback();
    }
    seen.push(route.request().url());
    const status = options.status ?? 204;
    return status === 204
      ? route.fulfill({ status })
      : fulfillJson(route, status, options.body ?? null);
  });
  return seen;
}

/**
 * POST /api/channels/{channelName}/join for a channel its broadcaster deleted and locked.
 * `403` is the moderator's final refusal; `409` is the admin's prompt, answered `200` once the
 * retry carries `liftBroadcasterLock=true` and, like the server, the confirmed lock date exactly as
 * the 409 sent it (`confirmedLockedAtUtc`). The returned list holds every request URL it saw.
 */
export async function mockJoinLocked(
  page: Page,
  channelName: string,
  options: { status: 403 | 409; lockedAtUtc?: string },
): Promise<string[]> {
  const seen: string[] = [];
  await page.route(`**/api/channels/${channelName}/join*`, (route) => {
    seen.push(route.request().url());
    const params = new URL(route.request().url()).searchParams;
    if (
      options.status === 409 &&
      params.get('liftBroadcasterLock') === 'true' &&
      params.get('confirmedLockedAtUtc') === options.lockedAtUtc
    ) {
      return fulfillJson(route, 200, {
        channelId: '1',
        channelName,
        isBotActive: true,
        activeEmoteSetId: 'set-1',
      });
    }
    return fulfillJson(
      route,
      options.status,
      options.status === 409
        ? { errorCode: 'channel_locked_by_broadcaster', lockedAtUtc: options.lockedAtUtc }
        : { errorCode: 'channel_locked_by_broadcaster' },
    );
  });
  return seen;
}

export interface MockEmoteUsage {
  emoteId: string;
  emoteName: string;
  sevenTvEmoteId: string;
  imageUrl: string;
  totalUseCount: number;
  lastUsedDate?: string | null;
  previousWindowUseCount?: number;
  firstSeenAt?: string | null;
  // Emote slots (#365): the defaults describe an emote-mode answer, where no row carries a slot, so
  // no spec grows a slot marker it did not ask for.
  slotId?: string | null;
  firstSeenAtFromRest?: boolean;
  siblingNames?: string[];
  firstSeenAtShared?: boolean;
}

/** GET /api/channels/{channelName}/usage-stats/totals — the usage-stats page's actual data. */
export async function mockUsageTotals(
  page: Page,
  channelName: string,
  emotes: MockEmoteUsage[],
): Promise<void> {
  await page.route(`**/api/channels/${channelName}/usage-stats/totals**`, (route) =>
    fulfillJson(
      route,
      200,
      emotes.map((emote) => ({
        ...emote,
        // Defaulted so existing specs keep describing only what they assert on. null firstSeenAt
        // is the deliberate default: unknown never counts as under observation, so no spec grows a
        // "New" badge it did not ask for.
        lastUsedDate: emote.lastUsedDate ?? null,
        previousWindowUseCount: emote.previousWindowUseCount ?? 0,
        firstSeenAt: emote.firstSeenAt ?? null,
        slotId: emote.slotId ?? null,
        firstSeenAtFromRest: emote.firstSeenAtFromRest ?? false,
        siblingNames: emote.siblingNames ?? [],
        firstSeenAtShared: emote.firstSeenAtShared ?? false,
        // The two fields `/totals` gained with spec #200 (6.5, K1) — part of the contract the page
        // reads, so the mock sends them like the endpoint does: the active set never returns an
        // archived row, and a name twin is the exception.
        isArchived: false,
        nameTwinEmoteSetIds: [],
      })),
    ),
  );
}

/** GET /api/channels/{channelName}/usage-stats/daily — the drilldown's per-emote series (A5). */
export async function mockUsageDaily(
  page: Page,
  channelName: string,
  days: { date: string; useCount: number }[],
  liveDays: string[] = [],
): Promise<void> {
  await page.route(`**/api/channels/${channelName}/usage-stats/daily**`, (route) => {
    const url = new URL(route.request().url());
    return fulfillJson(route, 200, {
      emoteId: url.searchParams.get('emoteId') ?? 'emote-1',
      emoteName: 'MockEmote',
      from: url.searchParams.get('from') ?? '2026-07-01',
      to: url.searchParams.get('to') ?? '2026-07-28',
      totalUseCount: days.reduce((sum, day) => sum + day.useCount, 0),
      firstUsedDate: days[0]?.date ?? null,
      lastUsedDate: days.at(-1)?.date ?? null,
      days,
      liveDays,
    });
  });
}

/**
 * GET /api/channels/{channelName}/usage-stats/series — the whole set's daily curves in one
 * response, which is what feeds the atlas sidecar's sparkline.
 *
 * `days` is keyed by the emote's **7TV id** — the key the page matches a curve to its cell by since
 * spec #200 (7.2) — and holds `[dayOffset, useCount]` pairs counted from the range's
 * `from` — the encoding the real endpoint uses, deliberately not prettied up here, because a mock
 * that speaks a friendlier dialect than the server is a mock that cannot catch a decoding bug.
 * Emotes absent from the map get no entry at all, which is how the server says "no usage".
 */
export interface MockSlotSeries {
  slotId: string;
  sevenTvEmoteId: string;
  name: string;
  days: [number, number][];
}

export async function mockUsageChannelSeries(
  page: Page,
  channelName: string,
  days: Record<string, [number, number][]>,
  liveDays: number[] = [],
  // Slot-mode entries (#365), one per slot; none by default, which is an emote-mode answer.
  slotSeries: MockSlotSeries[] = [],
): Promise<void> {
  await page.route(`**/api/channels/${channelName}/usage-stats/series**`, (route) => {
    const url = new URL(route.request().url());
    return fulfillJson(route, 200, {
      from: url.searchParams.get('from') ?? '2026-07-01',
      to: url.searchParams.get('to') ?? '2026-07-28',
      liveDays,
      // The server's range-scoped bounds; the e2e suite asserts no set-view caption on them.
      firstCountedDay: null,
      lastCountedDay: null,
      channelFirstCountedDay: null,
      // Both fields, because the endpoint sends both (spec 6.5 step 1: `sevenTvEmoteId` added,
      // `emoteId` kept until follow-up issue 5). The mock mirrors the contract, not the reader: the
      // page no longer reads `emoteId`, so its value here only has to be a string.
      emotes: [
        ...Object.entries(days).map(([sevenTvEmoteId, entries]) => ({
          sevenTvEmoteId,
          emoteId: `emote-of-${sevenTvEmoteId}`,
          slotId: null,
          name: sevenTvEmoteId,
          days: entries,
        })),
        ...slotSeries.map((slot) => ({
          sevenTvEmoteId: slot.sevenTvEmoteId,
          emoteId: `emote-of-${slot.sevenTvEmoteId}`,
          slotId: slot.slotId,
          name: slot.name,
          days: slot.days,
        })),
      ],
    });
  });
}

export interface MockEmoteListItem {
  sevenTvEmoteId: string;
  name: string;
}

/** GET /api/channels/{channelName}/emotes — the import target dialog's own picture of the target
 *  set (#72, K3): no usage numbers, just enough to answer "already there?" / "name collision?". */
export async function mockEmoteList(
  page: Page,
  channelName: string,
  emotes: MockEmoteListItem[],
): Promise<void> {
  await page.route(`**/api/channels/${channelName}/emotes`, (route) => {
    if (route.request().method() !== 'GET') {
      return route.fallback();
    }
    return fulfillJson(route, 200, { emotes });
  });
}

/**
 * GET /api/channels/{channelName}/emotes/set-warning — the shared/foreign-set ownership check both
 * the mass-delete panel and the import confirm dialog read. Defaults to a clean, own, unshared set;
 * pass overrides for the shared-set-warning or check-unavailable cases. The trailing `*` covers the
 * optional `?emoteSetId=` query a non-active target's check adds (spec 6.8) — without it a glob
 * with no wildcard at the end only matches the bare, parameterless URL.
 */
export async function mockSetWarning(
  page: Page,
  channelName: string,
  overrides: {
    available?: boolean;
    isOwnSet?: boolean;
    otherTrackedChannelsSharingSet?: string[];
    otherModeratedChannelsSharingSet?: string[];
  } = {},
): Promise<void> {
  await page.route(`**/api/channels/${channelName}/emotes/set-warning*`, (route) =>
    fulfillJson(route, 200, {
      available: overrides.available ?? true,
      isOwnSet: overrides.isOwnSet ?? true,
      otherTrackedChannelsSharingSet: overrides.otherTrackedChannelsSharingSet ?? [],
      otherModeratedChannelsSharingSet: overrides.otherModeratedChannelsSharingSet ?? [],
    }),
  );
}

/** POST /api/channels/{channelName}/emotes/sync-imported — the import run's only server-side
 *  effect (the audit entry at the target). Answers 204 like the real endpoint. */
export async function mockSyncImported(page: Page, channelName: string): Promise<void> {
  await page.route(`**/api/channels/${channelName}/emotes/sync-imported`, (route) =>
    route.fulfill({ status: 204 }),
  );
}

/** POST /api/seventv/emote-sets/{emoteSetId}/sync-imported (spec 6.7) — the set-centric report
 *  for a run into an *untracked* account's set (T2.6). Same "204, nothing else to say" contract as
 *  {@link mockSyncImported}'s channel-scoped sibling; the two never share a channel name because
 *  this route carries none. */
export async function mockSyncImportedToSet(page: Page, emoteSetId: string): Promise<void> {
  await page.route(`**/api/seventv/emote-sets/${emoteSetId}/sync-imported`, (route) =>
    route.fulfill({ status: 204 }),
  );
}

/** The body of both set-centric bookkeeping routes (spec 5.1), as the client sends it. */
export interface MockSyncInSetBody {
  sevenTvEmoteIds: string[];
  expectedChannelName: string | null;
  /** Present only on a slot run's report (#378): one entry per removed or restored set entry,
   *  verbatim as the client sent it (`sevenTvEmoteId`, `slotId`, `alias`, `addedAt`). */
  entries?: Record<string, unknown>[];
}

/** How {@link mockSyncDeletedInSet}/{@link mockSyncRestoredInSet} answer (spec 5.3). The default
 *  is a paper-only 200 — `channels: []`, no `unresolvedChannel`, nothing resynced — which the
 *  client reads as a plain success. `channels[].count` is `archivedCount`/`restoredCount`; left
 *  out, it is the full reported count. `status` other than 200 answers with that status and no
 *  body instead. */
export interface MockSyncInSetAnswer {
  status?: number;
  channels?: { channelName: string; count?: number; notFoundIds?: string[] }[];
  unresolvedChannel?: { channelName: string; reason: 'notTracked' | 'activeSetDiffers' } | null;
  resyncTriggered?: string[];
}

async function mockSyncInSet(
  page: Page,
  emoteSetId: string,
  direction: 'deleted' | 'restored',
  answer: MockSyncInSetAnswer,
): Promise<MockSyncInSetBody[]> {
  const bodies: MockSyncInSetBody[] = [];
  await page.route(`**/api/seventv/emote-sets/${emoteSetId}/sync-${direction}`, (route) => {
    const body = route.request().postDataJSON() as MockSyncInSetBody;
    bodies.push(body);
    if (answer.status !== undefined && answer.status !== 200) {
      return route.fulfill({ status: answer.status });
    }
    const reportedCount = new Set(body.sevenTvEmoteIds).size;
    const countField = direction === 'deleted' ? 'archivedCount' : 'restoredCount';
    return fulfillJson(route, 200, {
      reportedCount,
      channels: (answer.channels ?? []).map((channel) => ({
        channelName: channel.channelName,
        [countField]: channel.count ?? reportedCount,
        notFoundIds: channel.notFoundIds ?? [],
      })),
      unresolvedChannel: answer.unresolvedChannel ?? null,
      resyncTriggered: answer.resyncTriggered ?? [],
    });
  });
  return bodies;
}

/** POST /api/seventv/emote-sets/{emoteSetId}/sync-deleted (spec 5.1, 5.3) — the set-centric
 *  deletion report of a delete run and of a replace run's removals. Resolves to the list the
 *  request bodies land in as they arrive, for a test to assert `{ sevenTvEmoteIds,
 *  expectedChannelName }` against (AK 8). */
export async function mockSyncDeletedInSet(
  page: Page,
  emoteSetId: string,
  answer: MockSyncInSetAnswer = {},
): Promise<MockSyncInSetBody[]> {
  return mockSyncInSet(page, emoteSetId, 'deleted', answer);
}

/** POST /api/seventv/emote-sets/{emoteSetId}/sync-restored (spec 5.1, 5.3) — the restore's
 *  counterpart of {@link mockSyncDeletedInSet}, same answer options, same captured bodies (AK 7). */
export async function mockSyncRestoredInSet(
  page: Page,
  emoteSetId: string,
  answer: MockSyncInSetAnswer = {},
): Promise<MockSyncInSetBody[]> {
  return mockSyncInSet(page, emoteSetId, 'restored', answer);
}

export interface MockEmoteSetTargetSet {
  id: string;
  name: string;
  capacity?: number | null;
  /** 7TV's `EmoteSetKind`, verbatim (E7) — `'NORMAL'` unless a test exercises the
   *  `PERSONAL`/`GLOBAL`/`SPECIAL` "not a target set" labelling. */
  kind?: string;
  isActive?: boolean;
  isPersonal?: boolean;
  ownerDisplayName?: string | null;
  /** `owner.id` (spec 5.8/E19) — only meaningful together with a
   *  {@link MockEmoteSetTargetAccount.sevenTvUserId} for a test that exercises `editable`'s own
   *  computation; every other test only needs {@link editable} itself. */
  ownerSevenTvUserId?: string | null;
  /** Spec 5.8/E19, F9 — defaults to `true`: every caller of this mock that predates `editable`
   *  (#253) expects every mocked set to be a valid target, the way the picker and the shared
   *  pre-check (`resolveEditableSet`) already behaved before this field existed. A test for
   *  `targetNotEditable`/`targetCheckUnavailable` sets it (or `sevenTvUnavailable`/
   *  `setsUnavailable`) explicitly. */
  editable?: boolean;
}

export interface MockEmoteSetTargetAccount {
  twitchChannelId: string;
  twitchLogin: string;
  isOwnAccount?: boolean;
  /** `null` (the default) is what puts this account in the picker's *untracked* group (spec 8.6) —
   *  set it to put the account (and therefore its sets) under the *tracked* one instead. */
  trackedChannelName?: string | null;
  activeEmoteSetId?: string | null;
  /** `userByConnection.id` (spec 5.8/E19) — `null` (the default) reads as "this account's own 7TV
   *  id is unknown to the mock", harmless for every test that only cares about `editable` itself
   *  rather than its computation. */
  sevenTvUserId?: string | null;
  sets?: MockEmoteSetTargetSet[];
  setsUnavailable?: boolean;
}

/**
 * GET /api/seventv/me/emote-set-targets (spec 6.2) — the target picker's own offer list (K2):
 * the caller's own 7TV account, plus every account they hold a 7TV editor grant on. Replaces the
 * picker's former `GET /api/channels/mine` data source (AK 34) — a test that only needs the
 * account-menu/overview channel list still wants {@link mockMyChannels}, not this.
 */
export async function mockEmoteSetTargets(
  page: Page,
  accounts: MockEmoteSetTargetAccount[],
  options: { sevenTvUnavailable?: boolean } = {},
): Promise<void> {
  await page.route('**/api/seventv/me/emote-set-targets', (route) =>
    fulfillJson(route, 200, {
      accounts: accounts.map((account) => ({
        twitchChannelId: account.twitchChannelId,
        twitchLogin: account.twitchLogin,
        isOwnAccount: account.isOwnAccount ?? false,
        trackedChannelName: account.trackedChannelName ?? null,
        activeEmoteSetId: account.activeEmoteSetId ?? null,
        sevenTvUserId: account.sevenTvUserId ?? null,
        sets: (account.sets ?? []).map((set) => ({
          id: set.id,
          name: set.name,
          capacity: set.capacity ?? 1000,
          kind: set.kind ?? 'NORMAL',
          isActive: set.isActive ?? false,
          isPersonal: set.isPersonal ?? false,
          ownerDisplayName: set.ownerDisplayName ?? null,
          ownerSevenTvUserId: set.ownerSevenTvUserId ?? null,
          editable: set.editable ?? true,
        })),
        setsUnavailable: account.setsUnavailable ?? false,
      })),
      sevenTvUnavailable: options.sevenTvUnavailable ?? false,
    }),
  );

  // GET /api/seventv/me/emote-set-targets/{emoteSetId} (owner-hint design 3.4) — `resolveEditableSet`'s
  // cold path (plan decision 19), answered from the very same fixture so every existing caller of this
  // mock stays correct without touching its own spec: a fresh page (or one past the 60 s client
  // copy) reaches this route instead of the list one above. The classification mirrors
  // `classifyEditableSet` exactly (kind !== NORMAL wins over editable; not found or editable:false
  // is notEditable unless the list was incomplete, then unavailable), so the two routes can never
  // disagree about the same fixture. The trailing `/*` requires a path segment after
  // `emote-set-targets/` (a single `*` never crosses a `/`), so this route and the plain list route
  // above never both match the same request.
  await page.route('**/api/seventv/me/emote-set-targets/*', (route) => {
    const emoteSetId = decodeURIComponent(
      new URL(route.request().url()).pathname.split('/').pop() ?? '',
    );
    const listIncomplete =
      (options.sevenTvUnavailable ?? false) ||
      accounts.some((account) => account.setsUnavailable ?? false);

    let found: { account: MockEmoteSetTargetAccount; set: MockEmoteSetTargetSet } | null = null;
    for (const account of accounts) {
      const set = (account.sets ?? []).find((candidate) => candidate.id === emoteSetId);
      if (set !== undefined) {
        found = { account, set };
        break;
      }
    }

    if (found === null) {
      return fulfillJson(route, 200, {
        status: listIncomplete ? 'unavailable' : 'notEditable',
        target: null,
      });
    }
    const { account: listingAccount, set } = found;
    if ((set.kind ?? 'NORMAL') !== 'NORMAL') {
      return fulfillJson(route, 200, { status: 'notSelectable', target: null });
    }
    if (!(set.editable ?? true)) {
      return fulfillJson(route, 200, {
        status: listIncomplete ? 'unavailable' : 'notEditable',
        target: null,
      });
    }

    // The **owner** account, never merely the listing one (Codex finding 2, plan decision 10): the
    // account whose own `sevenTvUserId` equals the set's `ownerSevenTvUserId`. A set with an owner
    // id that no account of the fixture carries answers `notEditable`, like the server. A set
    // WITHOUT an owner id (`null`, the default) keeps the listing account — a documented legacy
    // shim for the ~20 older callers that never expressed ownership; the real server would answer
    // `notEditable` there, so a test that asserts on the owner's Twitch id sets both fields.
    const ownerAccount =
      set.ownerSevenTvUserId == null
        ? listingAccount
        : accounts.find(
            (account) =>
              account.sevenTvUserId != null && account.sevenTvUserId === set.ownerSevenTvUserId,
          );
    if (ownerAccount === undefined) {
      return fulfillJson(route, 200, { status: 'notEditable', target: null });
    }

    return fulfillJson(route, 200, {
      status: 'editable',
      target: {
        emoteSetId: set.id,
        setName: set.name,
        ownerDisplayName: set.ownerDisplayName ?? null,
        twitchLogin: ownerAccount.twitchLogin,
        twitchChannelId: ownerAccount.twitchChannelId,
        trackedChannelName: ownerAccount.trackedChannelName ?? null,
        isActiveSet: set.isActive ?? false,
      },
    });
  });
}

export interface MockForeignEmoteSetPreview {
  channelName: string;
  sevenTvUserId?: string | null;
  emoteSetId: string;
  emoteSetName?: string | null;
  capacity?: number | null;
  totalCount?: number;
  truncated?: boolean;
  emotes?: { sevenTvEmoteId: string; name: string; addedAt?: string | null }[];
}

/**
 * GET /api/seventv/channels/{channelName}/emotes?emoteSetId=… (spec 6.4, set-ID read mode) — the
 * import target loader's live read for a *specifically chosen* set, tracked-but-not-active or
 * untracked (`import-target-loader.ts`'s `'trackedSet'`/`'untrackedSet'` cases, spec F5). Answers
 * every request for `channelName` regardless of the `emoteSetId` query value — a test that needs to
 * tell two set ids apart registers this twice with two different `channelName`s (the untracked
 * loader path keys the URL on the account's own Twitch login, never its display name, spec 6.2/E7),
 * or checks `route.request().url()` itself.
 */
export async function mockForeignEmoteSetPreview(
  page: Page,
  channelName: string,
  response: MockForeignEmoteSetPreview,
): Promise<void> {
  await page.route(`**/api/seventv/channels/${channelName}/emotes*`, (route) =>
    fulfillEmoteSetPreview(route, response),
  );
}

/**
 * GET /api/channels/{channelName}/emote-sets/{emoteSetId}/emotes (#220) — the tracked-channel set
 * preview: the usage-stats page's non-active set view (K4, deep link or dropdown switch) and the
 * vote-detail page's live-membership read of the session's set. Same body shape as
 * {@link mockForeignEmoteSetPreview}, other route: a page that reads a set through *both* (the
 * import dialog's target loader stays on the foreign route) registers both. The glob names the
 * `/emotes` suffix, so the dropdown's `…/emote-sets` list request is never caught by it. Answers
 * every set id for `channelName` — a test that must tell two sets apart checks
 * `route.request().url()` itself.
 */
export async function mockTrackedEmoteSetPreview(
  page: Page,
  channelName: string,
  response: MockForeignEmoteSetPreview,
): Promise<void> {
  await page.route(`**/api/channels/${channelName}/emote-sets/*/emotes*`, (route) =>
    fulfillEmoteSetPreview(route, response),
  );
}

function fulfillEmoteSetPreview(route: Route, response: MockForeignEmoteSetPreview) {
  if (route.request().method() !== 'GET') {
    return route.fallback();
  }
  const emotes = response.emotes ?? [];
  return fulfillJson(route, 200, {
    channelName: response.channelName,
    sevenTvUserId: response.sevenTvUserId ?? null,
    emoteSetId: response.emoteSetId,
    emoteSetName: response.emoteSetName ?? null,
    capacity: response.capacity ?? 1000,
    totalCount: response.totalCount ?? emotes.length,
    truncated: response.truncated ?? false,
    emotes: emotes.map((emote) => ({
      sevenTvEmoteId: emote.sevenTvEmoteId,
      name: emote.name,
      defaultName: emote.name,
      addedAt: emote.addedAt ?? null,
      imageUrl: `https://cdn.7tv.app/emote/${emote.sevenTvEmoteId}/2x.webp`,
      topAllTime: null,
      trending: null,
    })),
  });
}

/**
 * GET /api/seventv/channels/{channelName}/emote-sets (spec 6.3, K3) — the source-set picker's list
 * route `ForeignChannelStep` calls first, before it ever asks for a preview. Reuses
 * {@link MockEmoteSetTargetSet}'s shape (same fields 6.3's `EmoteSetSummary` carries, minus
 * `observations`, which this route always answers `[]` and no test here needs to see).
 */
export async function mockForeignChannelEmoteSets(
  page: Page,
  channelName: string,
  response: { activeEmoteSetId: string; sets: MockEmoteSetTargetSet[] },
): Promise<void> {
  await page.route(`**/api/seventv/channels/${channelName}/emote-sets`, (route) =>
    fulfillJson(route, 200, {
      activeEmoteSetId: response.activeEmoteSetId,
      sets: response.sets.map((set) => ({
        id: set.id,
        name: set.name,
        capacity: set.capacity ?? 1000,
        kind: set.kind ?? 'NORMAL',
        isActive: set.id === response.activeEmoteSetId,
        isPersonal: set.isPersonal ?? false,
        ownerDisplayName: set.ownerDisplayName ?? null,
        observations: [],
      })),
    }),
  );
}

export interface MockChannelEmoteSet extends MockEmoteSetTargetSet {
  /** Observed-active intervals (spec 6.1, from `ChannelEmoteSetObservations`, ascending). Omitted,
   *  the mock answers what the real route answers for a tracked channel (spec 4.3): the **active**
   *  set carries one open interval — opened by the first successful sync or seeded by the
   *  migration, here from {@link DEFAULT_TRACKED_SINCE} like `mockActiveEmoteSet`'s own default —
   *  and every other set `[]` ("never observed"). Pass it to exercise the caption matrix (spec 8.4). */
  observations?: { fromUtc: string; toUtc: string | null }[];
}

/** `mockActiveEmoteSet`'s default `trackedSince` — the active set's default open observation
 *  interval starts at the same moment, as it does for a channel tracked since then. */
const DEFAULT_TRACKED_SINCE = '2026-06-12T09:14:00Z';

/**
 * GET /api/channels/{channelName}/emote-sets (spec 6.1, K4) — the usage page's own set-dropdown
 * list (`emote-set-menu.ts`, `usage-stats-page.ts`'s `emoteSetListResource`). Distinct from
 * {@link mockForeignChannelEmoteSets}'s `/api/seventv/channels/{c}/emote-sets` sibling above (K3's
 * source-set picker): same wire shape, but `isActive` here is `Channel.ActiveEmoteSetId` — our own
 * observed state (E21) — never 7TV's `style.activeEmoteSetId`.
 *
 * A numeric `response` answers with that HTTP status and the usual `foreign_channel_seventv_
 * unavailable` body instead of a set list — the 6.1-unreadable case the dropdown locks itself for
 * (spec 8.1, AK 62 second half).
 */
export async function mockChannelEmoteSetList(
  page: Page,
  channelName: string,
  response: { activeEmoteSetId: string; sets: MockChannelEmoteSet[] } | number,
): Promise<void> {
  await page.route(`**/api/channels/${channelName}/emote-sets`, (route) => {
    if (typeof response === 'number') {
      return fulfillJson(route, response, { errorCode: 'foreign_channel_seventv_unavailable' });
    }
    return fulfillJson(route, 200, {
      activeEmoteSetId: response.activeEmoteSetId,
      sets: response.sets.map((set) => ({
        id: set.id,
        name: set.name,
        capacity: set.capacity ?? 1000,
        kind: set.kind ?? 'NORMAL',
        isActive: set.id === response.activeEmoteSetId,
        isPersonal: set.isPersonal ?? false,
        ownerDisplayName: set.ownerDisplayName ?? null,
        observations:
          set.observations ??
          (set.id === response.activeEmoteSetId
            ? [{ fromUtc: DEFAULT_TRACKED_SINCE, toUtc: null }]
            : []),
      })),
    });
  });
}

export interface MockLeaderboardEmote {
  sevenTvEmoteId: string;
  /** Sent as both `name` and `defaultName`: a leaderboard row is an `Emote`, not a set's aliased
   *  `EmoteSetEmote`, so it never has a separate alias (spec F7, `buildLeaderboardImportSource`). */
  name: string;
  topAllTime: number | null;
  trending: number | null;
  imageUrl?: string;
}

/**
 * GET /api/seventv/leaderboard?sortBy=... (#148, spec §4) — 7TV's network-wide leaderboard as the
 * import dialog's third source. Keyed by the exact sort code so a test answers only the sorts it
 * exercises; a requested sort with no entry here falls through unhandled (`route.fallback()`), same
 * "answer only what you mock" contract as the rest of this file. A numeric entry answers with that
 * HTTP status instead of a 200 body — used for the 503 the endpoint maps every upstream failure onto
 * (`foreign_channel_seventv_unavailable`, E13).
 */
export async function mockSevenTvLeaderboard(
  page: Page,
  responses: Partial<
    Record<
      'TRENDING_DAILY' | 'TOP_ALL_TIME',
      { totalCount: number; truncated: boolean; emotes: MockLeaderboardEmote[] } | number
    >
  >,
): Promise<void> {
  await page.route('**/api/seventv/leaderboard**', (route) => {
    const sortBy = new URL(route.request().url()).searchParams.get('sortBy');
    const entry =
      sortBy === 'TRENDING_DAILY' || sortBy === 'TOP_ALL_TIME' ? responses[sortBy] : undefined;
    if (entry === undefined) {
      return route.fallback();
    }
    if (typeof entry === 'number') {
      return fulfillJson(route, entry, { errorCode: 'foreign_channel_seventv_unavailable' });
    }
    return fulfillJson(route, 200, {
      sortBy,
      totalCount: entry.totalCount,
      truncated: entry.truncated,
      emotes: entry.emotes.map((emote) => ({
        sevenTvEmoteId: emote.sevenTvEmoteId,
        name: emote.name,
        defaultName: emote.name,
        imageUrl: emote.imageUrl ?? `https://cdn.7tv.app/emote/${emote.sevenTvEmoteId}/2x.webp`,
        topAllTime: emote.topAllTime,
        trending: emote.trending,
      })),
    });
  });
}

/**
 * GET /api/channels/{channelName}/emotes/active-set — needed for the mass-delete panel to render,
 * and the source of the slot-budget bar above the grid. Also carries `duplicateNames` (#45): the
 * usage-stats page's collision banner reads it straight from here since the dedicated
 * `.../emotes/duplicate-names` route was retired — an empty array (the default) means every active
 * emote name is unique and no banner renders.
 */
export async function mockActiveEmoteSet(
  page: Page,
  channelName: string,
  activeEmoteSetId = 'set-1',
  status: {
    capacity?: number | null;
    occupiedSlots?: number;
    trackedSince?: string;
    syncFailureReason?: string | null;
    lastSyncAttemptAtUtc?: string | null;
    // Default null, matching today's behaviour for every existing caller that does not set it: no
    // bot ever seen, no caption. The same holds for the shared-chat date below — no mirrored
    // message ever seen, so no shared-chat sentence.
    botsExcludedSince?: string | null;
    sharedChatSeparatedSince?: string | null;
    duplicateNames?: {
      name: string;
      emotes: { emoteId: string; sevenTvEmoteId: string; imageUrl: string }[];
    }[];
  } = {},
): Promise<void> {
  await page.route(`**/api/channels/${channelName}/emotes/active-set`, (route) =>
    fulfillJson(route, 200, {
      activeEmoteSetId,
      capacity: status.capacity ?? 1000,
      occupiedSlots: status.occupiedSlots ?? 3,
      trackedSince: status.trackedSince ?? DEFAULT_TRACKED_SINCE,
      syncFailureReason: status.syncFailureReason ?? null,
      lastSyncAttemptAtUtc: status.lastSyncAttemptAtUtc ?? null,
      botsExcludedSince: status.botsExcludedSince ?? null,
      sharedChatSeparatedSince: status.sharedChatSeparatedSince ?? null,
      duplicateNames: status.duplicateNames ?? [],
    }),
  );
}

export interface MockImportCoverage {
  sources?: { name: string; url: string }[];
  importedFrom: string;
  /** Exclusive, like the server: the last imported day + 1. */
  importedTo: string;
  hasGaps?: boolean;
  contiguousFrom?: string | null;
}

/**
 * GET /api/channels/{channelName}/usage-stats/import-coverage — the usage page's disclosure read
 * (chat-log backfill). Answers per `emoteSetId`; a set missing from `bySet` (and the unscoped read)
 * has nothing imported, the shape the server uses for that, so most callers need only the default.
 */
export async function mockImportCoverage(
  page: Page,
  channelName: string,
  bySet: Record<string, MockImportCoverage> = {},
): Promise<void> {
  await page.route(`**/api/channels/${channelName}/usage-stats/import-coverage**`, (route) => {
    const emoteSetId = new URL(route.request().url()).searchParams.get('emoteSetId');
    const coverage = emoteSetId === null ? undefined : bySet[emoteSetId];
    if (!coverage) {
      return fulfillJson(route, 200, {
        emoteSetId,
        sources: [],
        importedFrom: null,
        importedTo: null,
        hasGaps: false,
        contiguousFrom: null,
        intervals: [],
      });
    }
    return fulfillJson(route, 200, {
      emoteSetId,
      sources: coverage.sources ?? [{ name: 'logs.cyex.app', url: 'https://logs.cyex.app/' }],
      importedFrom: coverage.importedFrom,
      importedTo: coverage.importedTo,
      hasGaps: coverage.hasGaps ?? false,
      contiguousFrom: coverage.contiguousFrom ?? coverage.importedFrom,
      intervals: [],
    });
  });
}

export interface MockVoteSession {
  id: number;
  title: string;
  isActive?: boolean;
  allowedVoterRoles?: number;
  startedAt?: string;
  endedAt?: string | null;
  emoteCount?: number | null;
  hideResultsUntilEnd?: boolean;
  // The 7TV set a set-session's ballot is scoped to (spec 6.9, K6); null/omitted = a null-session,
  // the behaviour every existing caller of these mocks already gets.
  emoteSetId?: string | null;
}

/** One tag of {@link mockTags}' list (#201, spec 6.2) — counts default to an empty tag. */
export interface MockTagSummary {
  id: number;
  name: string;
  entryCount?: number;
  inSetCount?: number | null;
  /** T-C: valid placements in the shown set. Defaults to 0. */
  placedCount?: number;
  /** T-C: played in to the shown set. Defaults to `false`. */
  active?: boolean;
  /** T-C: defaults to `null` (an inactive tag), or a fixed date for an `active` one. */
  activatedAtUtc?: string | null;
}

/** One entry of {@link mockTagEntries}' answer (spec 6.2): `inSet` null = no set to measure against. */
export interface MockTagEntry {
  sevenTvEmoteId: string;
  alias: string;
  imageUrl?: string;
  inSet?: boolean | null;
  currentName?: string | null;
  /** T-C placement fields — default: no valid placement, held/placed by no other tag. */
  placedByThisTag?: boolean;
  placedAtUtc?: string | null;
  placementOperationId?: string | null;
  heldByActiveTags?: { id: number; name: string }[];
  placedByOtherTags?: { id: number; name: string }[];
}

/** One request the {@link mockTagMutations} routes saw. */
export interface RecordedTagRequest {
  method: string;
  /** The path below `/api/channels/{channel}/tags`, e.g. `''`, `'/7'`, `'/7/entries'`. */
  path: string;
  body: unknown;
}

// The tag routes of one channel share a state, so a write the page makes shows up in the next read
// (create, rename, delete, add/remove entries) the way it does against the real server.
const MOCK_ACTIVATED_AT = '2026-10-01T18:00:00Z';

interface TagMockState {
  tags: Required<MockTagSummary>[];
  entries: Map<number, MockTagEntry[]>;
  /** T-C: the activation operation id each entry read of a tag answers (absent = `null`). */
  activationOperationIds: Map<number, string | null>;
  isActiveSet: boolean;
  nextId: number;
}

const tagMockStates = new WeakMap<Page, Map<string, TagMockState>>();

function tagMockState(page: Page, channelName: string): TagMockState {
  let channels = tagMockStates.get(page);
  if (!channels) {
    channels = new Map();
    tagMockStates.set(page, channels);
  }
  let state = channels.get(channelName);
  if (!state) {
    state = {
      tags: [],
      entries: new Map(),
      activationOperationIds: new Map(),
      isActiveSet: true,
      nextId: 1000,
    };
    channels.set(channelName, state);
  }
  return state;
}

/**
 * GET /api/channels/{channelName}/tags (#201, spec 6.2) — the channel's tag list. Exact pathname,
 * like {@link mockVoteSessionList}: the request carries `?emoteSetId=…`, and the `/{tagId}/entries`
 * sub-routes are not this list. Default: no tags — the page then shows no tag select at all. The
 * list is live state: {@link mockTagMutations} changes what it answers next.
 */
export async function mockTags(
  page: Page,
  channelName: string,
  tags: MockTagSummary[] = [],
): Promise<void> {
  const state = tagMockState(page, channelName);
  state.tags = tags.map((tag) => ({
    id: tag.id,
    name: tag.name,
    entryCount: tag.entryCount ?? 0,
    inSetCount: tag.inSetCount === undefined ? 0 : tag.inSetCount,
    placedCount: tag.placedCount ?? 0,
    active: tag.active ?? false,
    activatedAtUtc: tag.activatedAtUtc ?? (tag.active ? MOCK_ACTIVATED_AT : null),
  }));
  const path = `/api/channels/${channelName}/tags`;
  await page.route(
    (url) => url.pathname === path,
    (route) => {
      if (route.request().method() !== 'GET') {
        return route.fallback();
      }
      const emoteSetId = new URL(route.request().url()).searchParams.get('emoteSetId');
      return fulfillJson(route, 200, {
        emoteSetId,
        isActiveSet: state.isActiveSet,
        tags: state.tags,
      });
    },
  );
}

/**
 * GET /api/channels/{channelName}/tags/{tagId}/entries (spec 6.2) — one tag's entries; a tag this
 * was not called for answers 404 `tag_not_found`. `isActiveSet` is the response's own flag.
 */
export async function mockTagEntries(
  page: Page,
  channelName: string,
  tagId: number,
  entries: MockTagEntry[],
  options: { isActiveSet?: boolean; activationOperationId?: string | null } = {},
): Promise<void> {
  const state = tagMockState(page, channelName);
  state.entries.set(tagId, entries);
  state.activationOperationIds.set(tagId, options.activationOperationId ?? null);
  const pattern = new RegExp(String.raw`^/api/channels/${channelName}/tags/(\d+)/entries$`);
  await page.route(
    (url) => pattern.test(url.pathname),
    (route) => {
      if (route.request().method() !== 'GET') {
        return route.fallback();
      }
      const url = new URL(route.request().url());
      const id = Number(pattern.exec(url.pathname)?.[1]);
      const found = state.entries.get(id);
      if (!found) {
        return fulfillJson(route, 404, { errorCode: 'tag_not_found' });
      }
      return fulfillJson(route, 200, {
        emoteSetId: url.searchParams.get('emoteSetId'),
        isActiveSet: options.isActiveSet ?? true,
        activationOperationId: state.activationOperationIds.get(id) ?? null,
        entries: found.map((entry) => ({
          sevenTvEmoteId: entry.sevenTvEmoteId,
          alias: entry.alias,
          imageUrl: entry.imageUrl ?? `https://cdn.7tv.app/emote/${entry.sevenTvEmoteId}/2x.webp`,
          inSet: entry.inSet === undefined ? true : entry.inSet,
          currentName: entry.currentName ?? null,
          placedByThisTag: entry.placedByThisTag ?? false,
          placedAtUtc: entry.placedAtUtc ?? null,
          placementOperationId: entry.placementOperationId ?? null,
          heldByActiveTags: entry.heldByActiveTags ?? [],
          placedByOtherTags: entry.placedByOtherTags ?? [],
        })),
      });
    },
  );
}

/**
 * The maintenance routes under /api/channels/{channelName}/tags (spec 6.2): create (201), rename
 * (200), delete (204), add entries (200 `{addedCount, alreadyTaggedCount, skippedNotInSetIds}`) and
 * remove entries (200 `{removedCount}`). Every request is recorded with its parsed JSON body, and
 * the list/entries answers of {@link mockTags}/{@link mockTagEntries} follow the writes.
 */
export async function mockTagMutations(
  page: Page,
  channelName: string,
): Promise<{ requests: RecordedTagRequest[] }> {
  const state = tagMockState(page, channelName);
  const requests: RecordedTagRequest[] = [];
  const prefix = `/api/channels/${channelName}/tags`;
  await page.route(
    (url) => url.pathname === prefix || url.pathname.startsWith(`${prefix}/`),
    (route) => {
      const request = route.request();
      const method = request.method();
      const path = new URL(request.url()).pathname.slice(prefix.length);
      // Only the maintenance routes are this mock's; `/operations` and `/placements*` belong to
      // mockTagOperations/mockTagPlacements/mockTagRemoval (#201 T-C), anything else to the next
      // route.
      if (method === 'GET' || !/^(\/\d+(\/entries(\/remove)?)?)?$/.test(path)) {
        return route.fallback();
      }
      const body: { name?: string; sevenTvEmoteIds?: string[] } | null = request.postDataJSON();
      requests.push({ method, path, body });

      if (method === 'POST' && path === '') {
        const tag = {
          id: state.nextId++,
          name: body?.name ?? '',
          entryCount: 0,
          inSetCount: 0,
          placedCount: 0,
          active: false,
          activatedAtUtc: null,
        };
        state.tags.push(tag);
        state.entries.set(tag.id, []);
        return fulfillJson(route, 201, tag);
      }
      const match = /^\/(\d+)(\/entries(?:\/remove)?)?$/.exec(path);
      const tag = match ? state.tags.find((candidate) => candidate.id === Number(match[1])) : null;
      if (!match || !tag) {
        return fulfillJson(route, 404, { errorCode: 'tag_not_found' });
      }
      const ids = body?.sevenTvEmoteIds ?? [];
      const entries = state.entries.get(tag.id) ?? [];
      if (match[2] === '/entries' && method === 'POST') {
        const known = new Set(entries.map((entry) => entry.sevenTvEmoteId));
        const added = ids.filter((id) => !known.has(id));
        for (const id of added) {
          entries.push({ sevenTvEmoteId: id, alias: id });
        }
        state.entries.set(tag.id, entries);
        tag.entryCount += added.length;
        tag.inSetCount += added.length;
        return fulfillJson(route, 200, {
          addedCount: added.length,
          alreadyTaggedCount: ids.length - added.length,
          skippedNotInSetIds: [],
        });
      }
      if (match[2] === '/entries/remove' && method === 'POST') {
        const kept = entries.filter((entry) => !ids.includes(entry.sevenTvEmoteId));
        const removed = entries.length - kept.length;
        state.entries.set(tag.id, kept);
        tag.entryCount -= removed;
        tag.inSetCount = Math.max(0, tag.inSetCount - removed);
        return fulfillJson(route, 200, { removedCount: removed });
      }
      if (method === 'PATCH' && !match[2]) {
        tag.name = body?.name ?? tag.name;
        return fulfillJson(route, 200, tag);
      }
      if (method === 'DELETE' && !match[2]) {
        state.tags.splice(state.tags.indexOf(tag), 1);
        state.entries.delete(tag.id);
        return route.fulfill({ status: 204 });
      }
      return route.fallback();
    },
  );
  return { requests };
}

/** One report or registration the T-C tag-run mocks saw: the parsed JSON body of the POST. */
export interface RecordedTagRunRequest {
  body: unknown;
}

function tagRunPath(channelName: string, tagId: number, suffix: string): string {
  return `/api/channels/${channelName}/tags/${tagId}/${suffix}`;
}

/**
 * POST /api/channels/{channelName}/tags/{tagId}/operations (#201 T-C, spec 6.4) — the registration
 * of a play-in or clear-out. Answers `status`, by default 201 with `{registeredAtUtc}`. Any other
 * status answers `{errorCode}` when `errorCode` is given and an empty object otherwise — a 403 from
 * the owner check carries no code. Every body is captured.
 */
export async function mockTagOperations(
  page: Page,
  channelName: string,
  tagId: number,
  options: { status?: number; errorCode?: string } = {},
): Promise<{ requests: RecordedTagRunRequest[] }> {
  const requests: RecordedTagRunRequest[] = [];
  const status = options.status ?? 201;
  await page.route(
    (url) => url.pathname === tagRunPath(channelName, tagId, 'operations'),
    (route) => {
      requests.push({ body: route.request().postDataJSON() });
      return status < 300
        ? fulfillJson(route, status, { registeredAtUtc: '2026-10-05T10:00:00Z' })
        : fulfillJson(route, status, options.errorCode ? { errorCode: options.errorCode } : {});
    },
  );
  return { requests };
}

/**
 * POST …/tags/{tagId}/placements (spec 6.2) — the play-in report. Captures every body, answers 200
 * with counts derived from the reported ids unless `answer` overrides them, and — like the real
 * server — marks the tag as played in for the page's next read ({@link mockTags} state).
 */
export async function mockTagPlacements(
  page: Page,
  channelName: string,
  tagId: number,
  answer: Partial<{
    replayed: boolean;
    recordedCount: number;
    alreadyRecordedCount: number;
    notTaggedIds: string[];
    discardedStaleIds: string[];
  }> = {},
): Promise<{ requests: RecordedTagRunRequest[] }> {
  const state = tagMockState(page, channelName);
  const requests: RecordedTagRunRequest[] = [];
  await page.route(
    (url) => url.pathname === tagRunPath(channelName, tagId, 'placements'),
    (route) => {
      const body = route.request().postDataJSON() as { sevenTvEmoteIds?: string[] } | null;
      requests.push({ body });
      const ids = body?.sevenTvEmoteIds ?? [];
      const tag = state.tags.find((candidate) => candidate.id === tagId);
      if (tag) {
        tag.active = true;
        tag.activatedAtUtc = MOCK_ACTIVATED_AT;
        tag.placedCount += ids.length;
      }
      return fulfillJson(route, 200, {
        replayed: answer.replayed ?? false,
        recordedCount: answer.recordedCount ?? ids.length,
        alreadyRecordedCount: answer.alreadyRecordedCount ?? 0,
        notTaggedIds: answer.notTaggedIds ?? [],
        discardedStaleIds: answer.discardedStaleIds ?? [],
      });
    },
  );
  return { requests };
}

/**
 * POST …/tags/{tagId}/placements/removed (spec 6.2) — the clear-out report. Captures every body,
 * answers 200 (counts default to the reported `removedIds`) and, unless `deactivated: false`, marks
 * the tag as no longer played in for the page's next read. Like the real server after the run's
 * `sync-deleted`, the removed emotes leave the set for the next reads: the tag's `inSetCount` drops
 * by each removed entry still in the set, and that entry reads `inSet: false`.
 */
export async function mockTagRemoval(
  page: Page,
  channelName: string,
  tagId: number,
  answer: Partial<{
    replayed: boolean;
    deletedCount: number;
    transferredCount: number;
    droppedCount: number;
    sweptCount: number;
    deactivated: boolean;
  }> = {},
): Promise<{ requests: RecordedTagRunRequest[] }> {
  const state = tagMockState(page, channelName);
  const requests: RecordedTagRunRequest[] = [];
  await page.route(
    (url) => url.pathname === tagRunPath(channelName, tagId, 'placements/removed'),
    (route) => {
      const body = route.request().postDataJSON() as { removedIds?: string[] } | null;
      requests.push({ body });
      const deactivated = answer.deactivated ?? true;
      const tag = state.tags.find((candidate) => candidate.id === tagId);
      if (tag && deactivated) {
        tag.active = false;
        tag.activatedAtUtc = null;
        tag.placedCount = 0;
      }
      const removed = new Set(body?.removedIds ?? []);
      for (const entry of state.entries.get(tagId) ?? []) {
        if (removed.has(entry.sevenTvEmoteId) && entry.inSet !== false) {
          entry.inSet = false;
          if (tag && tag.inSetCount !== null) {
            tag.inSetCount = Math.max(0, tag.inSetCount - 1);
          }
        }
      }
      return fulfillJson(route, 200, {
        replayed: answer.replayed ?? false,
        deletedCount: answer.deletedCount ?? body?.removedIds?.length ?? 0,
        transferredCount: answer.transferredCount ?? 0,
        droppedCount: answer.droppedCount ?? 0,
        sweptCount: answer.sweptCount ?? 0,
        deactivated,
      });
    },
  );
  return { requests };
}

/**
 * GET /api/channels/{channelName}/vote-sessions — the session list. Matched by an exact pathname
 * predicate rather than a glob: the request carries `?page=…` (whose `?` a glob would read as a
 * wildcard), and a trailing `**` would also swallow the `/{sessionId}/results` sub-route below.
 */
export async function mockVoteSessionList(
  page: Page,
  channelName: string,
  sessions: MockVoteSession[],
): Promise<void> {
  const path = `/api/channels/${channelName}/vote-sessions`;
  await page.route(
    (url) => url.pathname === path,
    (route) => {
      if (route.request().method() !== 'GET') {
        return route.fallback();
      }
      return fulfillJson(route, 200, {
        items: sessions.map((session) => ({
          id: session.id,
          title: session.title,
          allowedVoterRoles: session.allowedVoterRoles ?? 1,
          isActive: session.isActive ?? true,
          startedAt: session.startedAt ?? '2026-07-31T12:00:00Z',
          endedAt: session.endedAt ?? null,
          emoteCount: session.emoteCount ?? null,
          hideResultsUntilEnd: session.hideResultsUntilEnd ?? false,
          emoteSetId: session.emoteSetId ?? null,
        })),
        page: 1,
        pageSize: 20,
        totalCount: sessions.length,
        totalPages: sessions.length === 0 ? 0 : 1,
      });
    },
  );
}

export interface MockVoteSessionEmote {
  emoteId: string;
  emoteName: string;
  sevenTvEmoteId?: string;
  imageUrl?: string;
  totalUseCount?: number | null;
  keepVotes?: number | null;
  deleteVotes?: number | null;
  score?: number | null;
  isArchived?: boolean;
  // Whether a vote may still be cast on this row (spec section 9, T6.3) — gates the vote buttons
  // and the "left the set" badge, replacing isArchived for that job. Omitted = !isArchived, the
  // same rule the server applies to a null-session row, so every existing caller of this mock
  // (all of them null-session ballots) keeps behaving exactly as before this field existed.
  eligible?: boolean;
  myVote?: 1 | 2 | null;
  // Every name the emote stands under in the set (#365); omitted = just `emoteName`.
  emoteNames?: string[];
}

/** GET /api/channels/{channelName}/vote-sessions/{sessionId}/results — the detail page's data. */
export async function mockVoteSessionResults(
  page: Page,
  channelName: string,
  session: MockVoteSession,
  emotes: MockVoteSessionEmote[],
): Promise<void> {
  await page.route(`**/api/channels/${channelName}/vote-sessions/${session.id}/results`, (route) =>
    fulfillJson(route, 200, {
      sessionId: session.id,
      title: session.title,
      allowedVoterRoles: session.allowedVoterRoles ?? 1,
      isActive: session.isActive ?? true,
      startedAt: session.startedAt ?? '2026-07-31T12:00:00Z',
      endedAt: session.endedAt ?? null,
      voterCount: 3,
      hideResultsUntilEnd: session.hideResultsUntilEnd ?? false,
      emoteSetId: session.emoteSetId ?? null,
      emotes: emotes.map((emote) => ({
        emoteId: emote.emoteId,
        emoteName: emote.emoteName,
        emoteNames: emote.emoteNames ?? [emote.emoteName],
        sevenTvEmoteId: emote.sevenTvEmoteId ?? `7tv-${emote.emoteId}`,
        imageUrl: emote.imageUrl ?? 'https://cdn.7tv.app/emote/1/1x.webp',
        // `?? default` would swallow an explicit null, and null is not "unset" here — it is the
        // server's withholding verdict for a running secret ballot, which a spec has to be able
        // to express. Only `undefined` falls back.
        totalUseCount: emote.totalUseCount === undefined ? 10 : emote.totalUseCount,
        keepVotes: emote.keepVotes === undefined ? 2 : emote.keepVotes,
        deleteVotes: emote.deleteVotes === undefined ? 1 : emote.deleteVotes,
        score: emote.score === undefined ? 1 : emote.score,
        isArchived: emote.isArchived ?? false,
        eligible: emote.eligible ?? !(emote.isArchived ?? false),
        myVote: emote.myVote ?? null,
      })),
    }),
  );
}

export interface LiveEventFrame {
  type: string;
  channel?: string;
  sessionId?: number;
}

/**
 * Replaces `window.EventSource` with an inert stub before the app boots.
 *
 * `page.route()` cannot help here: SSE is a long-lived streaming response, and the live endpoints
 * do not exist behind `ng serve`'s dev proxy in these tests — every page that opens one would sit
 * in the browser's ~3-second reconnect loop for the whole spec. In the audit harness it is worse
 * still: an open EventSource means `waitForLoadState('networkidle')` never resolves.
 *
 * Also exposes `window.__emitLive(event)` so a spec can push a frame into the running app; use the
 * typed {@link emitLive} wrapper below rather than calling it by hand.
 */
export async function installLiveStub(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const instances: StubEventSource[] = [];

    type MessageListener = (event: { data: string }) => void;

    class StubEventSource {
      static readonly CONNECTING = 0;
      static readonly OPEN = 1;
      static readonly CLOSED = 2;

      readyState = 1;
      onopen: (() => void) | null = null;
      onmessage: MessageListener | null = null;
      onerror: (() => void) | null = null;
      private readonly listeners: MessageListener[] = [];

      constructor(readonly url: string) {
        instances.push(this);
      }

      addEventListener(type: string, listener: MessageListener): void {
        if (type === 'message') {
          this.listeners.push(listener);
        }
      }

      removeEventListener(type: string, listener: MessageListener): void {
        if (type !== 'message') {
          return;
        }
        const index = this.listeners.indexOf(listener);
        if (index >= 0) {
          this.listeners.splice(index, 1);
        }
      }

      close(): void {
        this.readyState = 2;
        const index = instances.indexOf(this);
        if (index >= 0) {
          instances.splice(index, 1);
        }
      }

      dispatch(data: string): void {
        this.onmessage?.({ data });
        for (const listener of [...this.listeners]) {
          listener({ data });
        }
      }
    }

    const global = window as unknown as Record<string, unknown>;
    global['EventSource'] = StubEventSource;
    // The refusal half of the stub: the browser signals a rejected handshake by moving to CLOSED
    // and firing onerror, carrying neither status code nor body. That is the whole reason
    // LiveQuotaService has to go and ask — so a state built on it needs this to be reproducible.
    global['__failLive'] = () => {
      for (const instance of [...instances]) {
        instance.readyState = 2;
        instance.onerror?.();
      }
    };
    global['__emitLive'] = (event: unknown) => {
      const data = JSON.stringify(event);
      for (const instance of [...instances]) {
        if (instance.readyState !== 2) {
          instance.dispatch(data);
        }
      }
    };
  });
}

/**
 * Fails every open stream the way a refused handshake does — readyState CLOSED plus `onerror`, and
 * nothing else, because that is all the browser gives the page. What made the stream fail (429 over
 * the connection budget, 503, a revoked session) is only knowable by asking afterwards.
 */
export async function failLive(page: Page): Promise<void> {
  await page.evaluate(() => (window as unknown as { __failLive: () => void }).__failLive());
}

/** Answers GET /api/live/status — the probe LiveQuotaService runs after a stream was refused. */
export async function mockLiveQuota(
  page: Page,
  status: { openConnections: number; maxPerSubscriber: number; perSubscriberLimitReached: boolean },
): Promise<void> {
  await page.route('**/api/live/status', (route) => fulfillJson(route, 200, status));
}

/** Pushes one live-update frame into every EventSource the app currently holds open. */
export async function emitLive(page: Page, event: LiveEventFrame): Promise<void> {
  await page.evaluate(
    (frame) => (window as unknown as { __emitLive: (e: unknown) => void }).__emitLive(frame),
    event,
  );
}

/** One entry of the stateful 7TV set {@link mockSevenTvSetBackend} serves. */
export interface MockSevenTvSetEntry {
  id: string;
  alias: string;
  addedAt: string;
}

/** One request {@link mockSevenTvSetBackend} saw: its kind, its query text and its variables. */
export interface MockSevenTvRecordedRequest {
  kind: SevenTvGqlRequestKind;
  query: string;
  variables: Record<string, unknown>;
}

/** What {@link mockSevenTvSetBackend} hands back: the set's live state and every request seen. */
export interface MockSevenTvSetBackend {
  /** The entries 7TV "holds" right now; a REMOVE/ADD changes it, a test may change it directly. */
  live: MockSevenTvSetEntry[];
  requests: MockSevenTvRecordedRequest[];
  /** The mutations only, in order. */
  mutations(): MockSevenTvRecordedRequest[];
  /** The set reads only, in order. */
  reads(): MockSevenTvRecordedRequest[];
}

/**
 * A stateful stand-in for one 7TV emote set behind `https://7tv.io/v4/gql` that also records what
 * the page sent, so a spec can assert the exact request shape (slot delete, #378): the set read
 * carries `addedAt` per entry only when its query asks for it, a REMOVE with an `alias` variable
 * takes only that entry while one without takes every entry of the id, an ADD appends an entry
 * dated `addedAtOnAdd`. `onRemove` runs after the standard effect and may change `live` further,
 * to play a second editor or 7TV removing more than asked. Call before `page.goto`, like
 * {@link mockSevenTvGql}, which it uses.
 */
export async function mockSevenTvSetBackend(
  page: Page,
  live: MockSevenTvSetEntry[],
  options: {
    addedAtOnAdd?: string;
    onRemove?: (backend: MockSevenTvSetBackend, variables: Record<string, unknown>) => void;
    /**
     * Refuses the REMOVE with these GQL errors, leaving the set as it is: called with the zero-based
     * number of the REMOVE request, `undefined` lets it through. A rate-limit answer is
     * `[{ message, extensions: { status: 429, headers: { reset: '2' } } }]`.
     */
    rejectRemove?: (
      index: number,
      variables: Record<string, unknown>,
    ) => SevenTvGqlErrorFixture[] | undefined;
  } = {},
): Promise<MockSevenTvSetBackend> {
  const requests: MockSevenTvRecordedRequest[] = [];
  let removeIndex = 0;
  const backend: MockSevenTvSetBackend = {
    live: [...live],
    requests,
    mutations: () => requests.filter((r) => r.kind === 'addEmote' || r.kind === 'removeEmote'),
    reads: () => requests.filter((r) => r.kind === 'setRead'),
  };
  await mockSevenTvGql(page, (request) => {
    const kind = sevenTvGqlRequestKind(request);
    requests.push({ kind, query: request.query, variables: request.variables });
    const emoteId = request.variables['emoteId'] as string;
    const alias = request.variables['alias'] as string | undefined;
    switch (kind) {
      case 'removeEmote': {
        const refusal = options.rejectRemove?.(removeIndex++, request.variables);
        if (refusal !== undefined) {
          return { errors: refusal };
        }
        backend.live = backend.live.filter(
          (entry) => !(entry.id === emoteId && (alias === undefined || entry.alias === alias)),
        );
        options.onRemove?.(backend, request.variables);
        return {
          data: { emoteSets: { emoteSet: { removeEmote: { id: request.variables['setId'] } } } },
        };
      }
      case 'addEmote':
        backend.live.push({
          id: emoteId,
          alias: alias ?? emoteId,
          addedAt: options.addedAtOnAdd ?? '2026-10-13T12:00:00.000Z',
        });
        return {
          data: { emoteSets: { emoteSet: { addEmote: { id: request.variables['setId'] } } } },
        };
      case 'emoteRead': {
        // The wish forms' single read (#485 T6): an emote of the mocked set answers with its alias as
        // default name, anything else as unknown to 7TV.
        const entry = backend.live.find((candidate) => candidate.id === request.variables['id']);
        return {
          data: {
            emotes: {
              emote: entry
                ? {
                    id: entry.id,
                    defaultName: entry.alias,
                    deleted: false,
                    flags: { animated: false },
                  }
                : null,
            },
          },
        };
      }
      default: {
        const withDate = request.query.includes('addedAt');
        const items = backend.live.map((entry) => ({
          alias: entry.alias,
          ...(withDate ? { addedAt: entry.addedAt } : {}),
          emote: { id: entry.id, defaultName: entry.alias },
        }));
        return {
          data: {
            emoteSets: {
              emoteSet: { emotes: { totalCount: items.length, pageCount: 1, items } },
            },
          },
        };
      }
    }
  });
  return backend;
}

/** Parsed body of one call to 7TV's GQL endpoint, handed to a `mockSevenTvGql` handler. */
export interface SevenTvGqlRequest {
  query: string;
  variables: Record<string, unknown>;
}

/**
 * One GQL error as 7TV's v4 actually shapes it — `extensions.code`/`extensions.status` alongside the
 * message, not just the message. Mirrors `SevenTvGqlError` in `seven-tv-run-engine.ts`, which is what
 * `abortsForMissingPrivileges` and the rate-limit detection both read. A handler that only needs a
 * plain-text failure can still omit `extensions`.
 */
export interface SevenTvGqlErrorFixture {
  message: string;
  extensions?: {
    code?: string;
    status?: number;
    headers?: Record<string, string>;
  };
}

/**
 * What kind of `https://7tv.io/v4/gql` request one call is, told apart by the mutation/query name
 * inside its `query` text (the same string every caller of `mockSevenTvGql` already receives as
 * `request.query` — matching on the operation's own field name, not on request order, since a read
 * and a mutation share this one endpoint and a caller cannot otherwise tell an `addEmote` from the
 * live set read `loadSevenTvSetEntries` issues before/after a run that touches a `replace` row
 * (#230: the confirm dialog's own pre-removal read, the pre-send duplicate/drift recheck, and the
 * post-run settle read for a lost answer all go through the identical endpoint). `'emoteRead'` is
 * the single-emote read of the wish forms (`seven-tv-emote-lookup.ts`, #485 T6). `'unknown'` is
 * reached only if 7TV's GQL surface grows a sixth request shape this helper does not know yet.
 */
export type SevenTvGqlRequestKind =
  'addEmote' | 'removeEmote' | 'updateEmoteAlias' | 'setRead' | 'emoteRead' | 'unknown';

/** See {@link SevenTvGqlRequestKind}. */
export function sevenTvGqlRequestKind(request: SevenTvGqlRequest): SevenTvGqlRequestKind {
  const query = request.query;
  if (query.includes('removeEmote(')) {
    return 'removeEmote';
  }
  if (query.includes('updateEmoteAlias(')) {
    return 'updateEmoteAlias';
  }
  if (query.includes('addEmote(')) {
    return 'addEmote';
  }
  if (query.includes('emotes(page:')) {
    return 'setRead';
  }
  if (query.includes('emote(id:')) {
    return 'emoteRead';
  }
  return 'unknown';
}

/**
 * Routes `https://7tv.io/v4/gql` — the run engine's one write endpoint (ADD/REMOVE mutations for
 * import, delete and restore alike). The handler sees each call's parsed body plus a zero-based
 * call index (the run engine issues one request per queued row, in order), and returns the GQL
 * response body to answer with; always a 200 with either `data` or `errors` — 7TV's own contract,
 * which is what `SevenTvRunEngine` reads its outcome from rather than the HTTP status. A mutation
 * counts as applied only when `data` carries its result (`emoteSets.emoteSet.removeEmote`,
 * `.addEmote` or `.updateEmoteAlias`, #285) — a bare `{ data: {} }` leaves the row unclear.
 *
 * Sets `ep_7tv_write_token` in `sessionStorage` via `addInitScript` (R14) so the write flow never
 * hits the token prompt — call before `page.goto`, same as `installLiveStub`.
 */
export async function mockSevenTvGql(
  page: Page,
  handler: (
    request: SevenTvGqlRequest,
    callIndex: number,
  ) => { data?: unknown; errors?: SevenTvGqlErrorFixture[] },
): Promise<void> {
  await page.addInitScript(() => {
    window.sessionStorage.setItem('ep_7tv_write_token', 'e2e-fake-write-token');
  });
  let callIndex = 0;
  await page.route('https://7tv.io/v4/gql', (route) => {
    const request = route.request().postDataJSON() as SevenTvGqlRequest;
    const body = handler(request, callIndex);
    callIndex += 1;
    return fulfillJson(route, 200, body);
  });
}

/** GET /api/contact/config. Defaults to "available", the common case for these specs. */
export async function mockContactConfig(
  page: Page,
  overrides: { available?: boolean; turnstileSiteKey?: string | null } = {},
): Promise<void> {
  const available = overrides.available ?? true;
  await page.route('**/api/contact/config', (route) =>
    fulfillJson(route, 200, {
      available,
      turnstileSiteKey: available ? (overrides.turnstileSiteKey ?? 'e2e-site-key') : null,
    }),
  );
}

/**
 * POST /api/contact. Pass `outcome: 'error'` with a `status`/`errorCode` to simulate a rejected
 * submission (captcha failure, unavailable, …); defaults to a successful 204.
 */
export async function mockContactSubmit(
  page: Page,
  options: { outcome?: 'success' | 'error'; status?: number; errorCode?: string } = {},
): Promise<void> {
  const outcome = options.outcome ?? 'success';
  await page.route('**/api/contact', (route) => {
    if (route.request().method() !== 'POST') {
      return route.fallback();
    }
    if (outcome === 'error') {
      return fulfillJson(route, options.status ?? 400, {
        errorCode: options.errorCode ?? 'contact_invalid',
      });
    }
    return route.fulfill({ status: 204 });
  });
}

/**
 * Intercepts Cloudflare's Turnstile script (`api.js?render=explicit`, loaded only by `ContactPage`,
 * only once its form renders — see `core/contact/turnstile.ts`) and serves a tiny stub instead of a
 * real network request. The stub's `render()` calls the caller's `callback` with a fixed fake token
 * on the next tick, so the submit button's Turnstile-gated disabled state clears the same way it
 * would after a real visitor solves the real challenge — exercising the app's actual script-loading
 * code path (unlike `TURNSTILE_LOADER`'s DI override in the Vitest specs, which never touches it).
 * Call before `page.goto`, same as `installLiveStub`/`mockSevenTvGql`.
 *
 * `render()` also inserts a surrogate element into the given container, sized to Cloudflare's
 * documented "normal" widget footprint — 300×65px (developers.cloudflare.com/turnstile/get-started/
 * client-side-rendering/widget-configurations/, "Widget size" table, checked 2026-09-24) — with
 * neutral, inert styling. Before this (Codex P3), the stub called back with a token but never put
 * anything in the DOM, so the UI audit (`ui-audit.audit.ts`, 'contact' scenario) screenshotted an
 * empty gap where the real widget's iframe would sit, instead of a representative reserved footprint.
 * `aria-hidden` and no interactive role: it exists only to occupy layout space for the screenshot,
 * never as something the audit's own accessibility checks should evaluate as a real control — the
 * real widget's own iframe carries its own accessible name, which this stub does not attempt to fake.
 */
export async function mockTurnstile(page: Page, { token = 'e2e-fake-token' } = {}): Promise<void> {
  await page.route('https://challenges.cloudflare.com/turnstile/v0/api.js**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/javascript',
      body: `window.turnstile = (function () {
        var elements = {};
        var nextId = 0;
        return {
          render: function (container, options) {
            var el = document.createElement('div');
            el.setAttribute('aria-hidden', 'true');
            el.style.cssText =
              'width:300px;height:65px;border:1px solid #d1d5db;border-radius:4px;' +
              'background:#f3f4f6;box-sizing:border-box;';
            container.appendChild(el);
            var widgetId = 'e2e-stub-widget-' + (nextId++);
            elements[widgetId] = el;
            setTimeout(function () { options.callback(${JSON.stringify(token)}); }, 0);
            return widgetId;
          },
          remove: function (widgetId) {
            var el = elements[widgetId];
            if (el && el.parentNode) { el.parentNode.removeChild(el); }
            delete elements[widgetId];
          },
          reset: function () {},
        };
      })();`,
    }),
  );
}

/** The `GET /api/channels/{c}/backfill` payload (spec 2026-10-09, §5.1), every field overridable. */
export function backfillStatusBody(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  const option = (months: number, days: number, windowFrom: string) => ({
    months,
    windowFrom,
    windowTo: '2026-10-08',
    days,
    weeks: Math.ceil(days / 7),
    available: true,
    reason: null,
  });
  return {
    countingSince: '2026-10-08',
    archive: { name: 'logs.cyex.app', url: 'https://logs.cyex.app/' },
    requestDelaySeconds: 10,
    options: [
      option(1, 30, '2026-09-08'),
      option(3, 92, '2026-07-08'),
      option(6, 183, '2026-04-08'),
    ],
    activeEmoteSetId: 'set-active',
    coverage: [],
    activeRun: null,
    lastRun: null,
    importedFrom: null,
    importedTo: null,
    importedContiguous: false,
    cooldownUntilUtc: null,
    ...overrides,
  };
}

/** A queued run object as the start route answers with (and the status carries as `activeRun`). */
export function backfillRunBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 1,
    status: 'queued',
    requestedMonths: 3,
    windowFrom: '2026-07-08',
    windowTo: '2026-10-08',
    weeksDone: 0,
    weeksTotal: 14,
    queuePosition: 1,
    pausedUntilUtc: null,
    requestedAtUtc: '2026-10-09T18:02:11Z',
    startedAtUtc: null,
    finishedAtUtc: null,
    requestedByLogin: 'sensitron',
    emoteSetId: 'set-other',
    emoteSetName: 'Other',
    emoteCount: 10,
    errorCode: null,
    errorHttpStatus: null,
    bytesReceived: 0,
    messagesRead: 0,
    ...overrides,
  };
}

/**
 * GET /api/channels/{channelName}/backfill (#352). The returned handle counts the requests and
 * swaps the answer: a spec that starts a run calls `set({ activeRun: … })` so the refetch after the
 * 202 sees it. `requests` staying 0 is how a spec proves the status was never asked for.
 */
export async function mockBackfillStatus(
  page: Page,
  channelName: string,
  initial: Record<string, unknown> = {},
): Promise<{ requests: () => number; set: (next: Record<string, unknown>) => void }> {
  let current = backfillStatusBody(initial);
  let requests = 0;
  await page.route(`**/api/channels/${channelName}/backfill`, (route) => {
    if (route.request().method() !== 'GET') {
      return route.fallback();
    }
    requests++;
    return fulfillJson(route, 200, current);
  });
  return {
    requests: () => requests,
    set: (next) => {
      current = backfillStatusBody(next);
    },
  };
}

/**
 * POST /api/channels/{channelName}/backfill (#352). Records the JSON body the UI actually sent —
 * the seam check reads these, not the mock's own idea of what should have been sent. A numeric
 * `response` answers with that status and `{ errorCode }`; otherwise 202 with a queued run.
 */
export async function mockBackfillStart(
  page: Page,
  channelName: string,
  response: { status: number; errorCode: string } | 'accepted' = 'accepted',
): Promise<{ bodies: () => unknown[] }> {
  const bodies: unknown[] = [];
  await page.route(`**/api/channels/${channelName}/backfill`, (route) => {
    if (route.request().method() !== 'POST') {
      return route.fallback();
    }
    bodies.push(route.request().postDataJSON());
    if (response === 'accepted') {
      return fulfillJson(route, 202, backfillRunBody());
    }
    return fulfillJson(route, response.status, { errorCode: response.errorCode });
  });
  return { bodies: () => bodies };
}

/** One `coverage` interval of the status payload (`to` is exclusive, like the window bounds). */
export function backfillCoverageBody(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    from: '2026-08-01',
    to: '2026-09-01',
    emoteSetId: 'set-other',
    emoteSetName: 'Halloween',
    archiveHost: 'logs.cyex.app',
    ...overrides,
  };
}

/**
 * DELETE /api/channels/{channelName}/backfill (#353). Counts the requests the UI really sent. A
 * `{ status, errorCode }` response answers with that status and `{ errorCode }`; `'accepted'` is 204.
 */
export async function mockBackfillCancel(
  page: Page,
  channelName: string,
  response: { status: number; errorCode: string } | 'accepted' = 'accepted',
): Promise<{ requests: () => number }> {
  let requests = 0;
  await page.route(`**/api/channels/${channelName}/backfill`, (route) => {
    if (route.request().method() !== 'DELETE') {
      return route.fallback();
    }
    requests++;
    if (response === 'accepted') {
      return route.fulfill({ status: 204 });
    }
    return fulfillJson(route, response.status, { errorCode: response.errorCode });
  });
  return { requests: () => requests };
}

export interface MockLogEntry {
  id: number;
  timestampUtc: string;
  level: 'info' | 'warn' | 'error' | 'crit';
  source: 'api' | 'worker';
  instanceId: string;
  category: string;
  eventId: number | null;
  eventName: string | null;
  message: string;
  hasException: boolean;
  exceptionType: string | null;
  properties: Record<string, unknown>;
  truncated: boolean;
}

/** One log entry; ids count down from the newest, one second apart, starting at 12:00:00 UTC. */
export function buildLogEntry(id: number, overrides: Partial<MockLogEntry> = {}): MockLogEntry {
  const second = Math.max(0, 3599 - id);
  return {
    id,
    timestampUtc: `2026-10-14T11:${String(Math.floor(second / 60)).padStart(2, '0')}:${String(second % 60).padStart(2, '0')}Z`,
    level: 'info',
    source: 'worker',
    instanceId: 'a1b2c3d4',
    category: 'EmotePurge.Worker.TwitchChatManager',
    eventId: null,
    eventName: null,
    message: `Entry number ${id}`,
    hasException: false,
    exceptionType: null,
    properties: {},
    truncated: false,
    ...overrides,
  };
}

export interface MockLogSummaryOptions {
  buckets?: number;
  total?: number;
  dropped?: Partial<
    Record<
      | 'total'
      | 'queueFull'
      | 'budget'
      | 'writeUnconfirmed'
      | 'captureFailed'
      | 'reentrant'
      | 'rejected',
      number
    >
  >;
}

/** `GET /api/admin/logs/summary` body: `buckets` 15-minute buckets from 2026-10-13T12:00:00Z. */
export function buildLogSummary(options: MockLogSummaryOptions = {}): Record<string, unknown> {
  const buckets = options.buckets ?? 8;
  const starts = Array.from({ length: buckets }, (_, i) =>
    new Date(Date.parse('2026-10-13T12:00:00Z') + i * 900_000).toISOString().replace('.000Z', 'Z'),
  );
  return {
    rangeFromUtc: '2026-10-13T12:00:00Z',
    rangeToUtc: '2026-10-14T12:00:00Z',
    bucketFromUtc: starts[0],
    bucketToUtc: '2026-10-14T12:00:00Z',
    bucketSeconds: 900,
    bucketStartsUtc: starts,
    counts: {
      info: starts.map((_, i) => 3 + i),
      warn: starts.map((_, i) => (i % 3 === 0 ? 2 : 0)),
      error: starts.map((_, i) => (i === 2 ? 1 : 0)),
    },
    total: options.total ?? 120,
    facets: {
      source: [
        { value: 'worker', count: 100 },
        { value: 'api', count: 20 },
      ],
      level: [
        { value: 'info', count: 110 },
        { value: 'warn', count: 8 },
        { value: 'error', count: 2 },
      ],
      category: [
        { value: 'EmotePurge.Worker.TwitchChatManager', short: 'TwitchChatManager', count: 90 },
        { value: 'EmotePurge.Api.Startup', short: 'Startup', count: 30 },
      ],
      categoryOther: 0,
    },
    dropped: {
      total: 0,
      queueFull: 0,
      budget: 0,
      writeUnconfirmed: 0,
      captureFailed: 0,
      reentrant: 0,
      rejected: 0,
      ...options.dropped,
    },
    processStarts: [
      { source: 'worker', instanceId: 'a1b2c3d4', startedUtc: '2026-10-13T20:00:00Z' },
    ],
  };
}

/** `GET /api/admin/logs/status` body: both sources healthy and complete unless overridden. */
export function buildLogStatus(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const healthy = (source: string) => ({
    source,
    state: 'healthy',
    instanceId: 'a1b2c3d4',
    startedUtc: '2026-10-13T20:00:00Z',
    lastFlushUtc: '2026-10-14T11:59:30Z',
  });
  return {
    generatedAtUtc: '2026-10-14T12:00:00Z',
    sources: [healthy('api'), healthy('worker')],
    coverage24h: { complete: true, recordedErrors: 0, incompleteSince: [] },
    retention: { oldestEntryUtc: '2026-10-08T12:00:00Z', overdue: false },
    ...overrides,
  };
}

/**
 * Only `GET /api/admin/logs/status` — what /admin/monitoring reads for its recorded-errors row.
 * Pages that also need the log list register {@link mockAdminLogs}, which serves the status too.
 * Returns the request URLs in order.
 */
export async function mockAdminLogStatus(
  page: Page,
  status: Record<string, unknown> | { status: number } = {},
): Promise<URL[]> {
  const calls: URL[] = [];
  await page.route('**/api/admin/logs/status', (route) => {
    calls.push(new URL(route.request().url()));
    if (typeof status.status === 'number') {
      return fulfillJson(route, status.status, {});
    }
    return fulfillJson(route, 200, buildLogStatus(status));
  });
  return calls;
}

export type MockLogReply = { status: number; body?: unknown };

export interface MockSavedLogFilter {
  id: number;
  name: string;
  filter: string;
  sortOrder: number;
}

/** The four filters the migration seeds (names and strings as stored). */
export const SEEDED_LOG_FILTERS: MockSavedLogFilter[] = [
  { id: 1, name: 'Start nach Deploy', filter: 'instance:latest uptime<15m', sortOrder: 1 },
  {
    id: 2,
    name: 'Twitch-Reconnects',
    filter:
      'source:worker cat:TwitchConnectionWatchdog,TwitchChatManager,TwitchLib.* -"angestoßen (Quelle" -" gejoint."',
    sortOrder: 2,
  },
  { id: 3, name: '7TV-Sync/EventAPI', filter: 'source:worker cat:SevenTv*', sortOrder: 3 },
  { id: 4, name: 'Alle Fehler', filter: 'level>=error', sortOrder: 4 },
];

export interface MockLogFilterCall {
  method: string;
  id: number | null;
  body: { name?: string; filter?: string } | null;
}

export interface MockAdminLogsOptions {
  /** How many entries exist; the list pages through them 100 at a time by opaque `c<offset>` cursors. */
  totalEntries?: number;
  /** Rows to serve instead of the generated ones (first page only; no paging). */
  entries?: MockLogEntry[];
  /**
   * The server's rows for live tests: the first page, the reconcile's key query (`keysOnly`, every
   * row from `from` on) and the id fetch (`ids=`) all read this array, so a test that pushes a row
   * into it between steps has "stored" a new entry. Served newest first by `(timestampUtc, id)`.
   */
  store?: MockLogEntry[];
  /** Answer the key query with `truncated: true` (more than 2,500 keys). */
  keysTruncated?: boolean;
  summary?: MockLogSummaryOptions;
  status?: Record<string, unknown>;
  /** Overrides the answer to a page, summary, key or id request; return `undefined` to answer normally. */
  fail?: (url: URL, endpoint: 'list' | 'summary' | 'keys' | 'ids') => MockLogReply | undefined;
  /** Exception text served by `GET /api/admin/logs/{id}`. */
  exception?: string;
  /** The saved filters the server holds; the four seeds by default. */
  filters?: MockSavedLogFilter[];
  /** Overrides the answer to a saved-filter write (`POST`/`PUT`/`DELETE`); `undefined` answers normally. */
  failFilter?: (call: MockLogFilterCall) => MockLogReply | undefined;
}

export interface MockAdminLogsCalls {
  /** Page requests only — the reconcile's key and id requests are counted apart. */
  list: URL[];
  /** The reconcile's key queries (`keysOnly=true`). */
  keys: URL[];
  /** The reconcile's id fetches (`ids=`). */
  ids: URL[];
  summary: URL[];
  status: URL[];
  entry: URL[];
  /** Every saved-filter request, in order. */
  filters: MockLogFilterCall[];
}

/**
 * The admin log viewer: `GET /api/admin/logs`, `/summary`, `/status` and `/{id}`. The returned log
 * records every request URL per endpoint, in order.
 */
export async function mockAdminLogs(
  page: Page,
  options: MockAdminLogsOptions = {},
): Promise<MockAdminLogsCalls> {
  const calls: MockAdminLogsCalls = {
    list: [],
    keys: [],
    ids: [],
    summary: [],
    status: [],
    entry: [],
    filters: [],
  };
  // Without a store, the key query lists exactly what the list has served: nothing is ever new.
  const served = new Map<number, MockLogEntry>();
  const newestFirst = (a: MockLogEntry, b: MockLogEntry) =>
    a.timestampUtc === b.timestampUtc
      ? b.id - a.id
      : Date.parse(b.timestampUtc) - Date.parse(a.timestampUtc);
  const filters = [...(options.filters ?? SEEDED_LOG_FILTERS)];
  await page.route(
    (url) => /^\/api\/admin\/log-filters(\/\d+)?$/.test(url.pathname),
    (route) => {
      const request = route.request();
      const idText = new URL(request.url()).pathname.split('/')[4];
      const call: MockLogFilterCall = {
        method: request.method(),
        id: idText ? Number(idText) : null,
        body:
          request.method() === 'GET' || request.method() === 'DELETE'
            ? null
            : request.postDataJSON(),
      };
      if (call.method !== 'GET') {
        calls.filters.push(call);
        const reply = options.failFilter?.(call);
        if (reply) {
          return fulfillJson(route, reply.status, reply.body ?? {});
        }
      }
      const clean = (value?: string) => (value ?? '').trim();
      if (call.method === 'POST') {
        const created = {
          id: Math.max(0, ...filters.map((f) => f.id)) + 1,
          name: clean(call.body?.name),
          filter: call.body?.filter ?? '',
          sortOrder: Math.max(0, ...filters.map((f) => f.sortOrder)) + 1,
        };
        filters.push(created);
        return fulfillJson(route, 201, created);
      }
      const index = filters.findIndex((f) => f.id === call.id);
      if (call.method === 'PUT') {
        if (index < 0) {
          return fulfillJson(route, 404, { errorCode: 'log_filter_not_found' });
        }
        filters[index] = {
          ...filters[index],
          name: clean(call.body?.name),
          filter: call.body?.filter ?? '',
        };
        return fulfillJson(route, 200, filters[index]);
      }
      if (call.method === 'DELETE') {
        if (index >= 0) {
          filters.splice(index, 1);
        }
        return route.fulfill({ status: index >= 0 ? 204 : 404 });
      }
      return fulfillJson(route, 200, filters);
    },
  );
  const total = options.totalEntries ?? 8;
  await page.route(
    (url) => /^\/api\/admin\/logs(\/.*)?$/.test(url.pathname),
    (route) => {
      const url = new URL(route.request().url());
      const path = url.pathname;
      if (path === '/api/admin/logs/status') {
        calls.status.push(url);
        return fulfillJson(route, 200, buildLogStatus(options.status));
      }
      if (path === '/api/admin/logs/summary') {
        calls.summary.push(url);
        const reply = options.fail?.(url, 'summary');
        return reply
          ? fulfillJson(route, reply.status, reply.body ?? {})
          : fulfillJson(route, 200, buildLogSummary(options.summary));
      }
      if (path === '/api/admin/logs' && url.searchParams.has('keysOnly')) {
        calls.keys.push(url);
        const reply = options.fail?.(url, 'keys');
        if (reply) {
          return fulfillJson(route, reply.status, reply.body ?? {});
        }
        const from = Date.parse(url.searchParams.get('from') ?? '');
        const rows = options.store
          ? [...options.store].sort(newestFirst).filter((e) => Date.parse(e.timestampUtc) >= from)
          : [...served.values()];
        return fulfillJson(route, 200, {
          entries: rows.map((e) => ({ id: e.id, timestampUtc: e.timestampUtc })),
          nextCursor: null,
          rangeFromUtc: url.searchParams.get('from'),
          rangeToUtc: '2026-10-14T12:00:00Z',
          truncated: options.keysTruncated ?? false,
        });
      }
      if (path === '/api/admin/logs' && url.searchParams.has('ids')) {
        calls.ids.push(url);
        const reply = options.fail?.(url, 'ids');
        if (reply) {
          return fulfillJson(route, reply.status, reply.body ?? {});
        }
        const wanted = new Set((url.searchParams.get('ids') ?? '').split(',').map(Number));
        const pool = options.store ?? [...served.values()];
        return fulfillJson(route, 200, {
          entries: pool.filter((e) => wanted.has(e.id)).sort(newestFirst),
          nextCursor: null,
          rangeFromUtc: null,
          rangeToUtc: null,
          truncated: false,
        });
      }
      if (path === '/api/admin/logs') {
        calls.list.push(url);
        const reply = options.fail?.(url, 'list');
        if (reply) {
          return fulfillJson(route, reply.status, reply.body ?? {});
        }
        const before = url.searchParams.get('before');
        const offset = before ? Number(before.slice(1)) : 0;
        const rows =
          (options.store ? [...options.store].sort(newestFirst) : undefined) ??
          options.entries ??
          Array.from({ length: Math.max(0, Math.min(100, total - offset)) }, (_, i) =>
            buildLogEntry(total - offset - i),
          );
        rows.forEach((row) => served.set(row.id, row));
        const more = !options.store && !options.entries && offset + rows.length < total;
        return fulfillJson(route, 200, {
          entries: rows,
          nextCursor: more ? `c${offset + rows.length}` : null,
          rangeFromUtc: '2026-10-13T12:00:00Z',
          rangeToUtc: '2026-10-14T12:00:00Z',
          truncated: false,
        });
      }
      calls.entry.push(url);
      const id = Number(path.split('/').pop());
      return fulfillJson(route, 200, {
        ...buildLogEntry(id, { hasException: true, level: 'error' }),
        exception: options.exception ?? 'System.InvalidOperationException: nope\n   at Foo.Bar()',
        processStartedUtc: '2026-10-13T20:00:00Z',
        uptimeSeconds: 56000,
      });
    },
  );
  return calls;
}

/**
 * POST /api/channels/{channelName}/backfill/imported/remove (#384). Records the JSON bodies the UI
 * really sent. A `{ status, errorCode }` response answers with that status and `{ errorCode }`;
 * `'removed'` answers 200 with the given counts (default: 31 coverage days, 1200 usage rows).
 */
export async function mockBackfillRemove(
  page: Page,
  channelName: string,
  response:
    | { status: number; errorCode: string }
    | { removedUsageRows: number; removedCoverageDays: number }
    | 'removed' = 'removed',
  onRemoved?: () => void,
): Promise<{ bodies: () => unknown[] }> {
  const bodies: unknown[] = [];
  await page.route(`**/api/channels/${channelName}/backfill/imported/remove`, (route) => {
    if (route.request().method() !== 'POST') {
      return route.fallback();
    }
    bodies.push(route.request().postDataJSON());
    if (typeof response !== 'string' && 'errorCode' in response) {
      return fulfillJson(route, response.status, { errorCode: response.errorCode });
    }
    onRemoved?.();
    return fulfillJson(
      route,
      200,
      response === 'removed' ? { removedUsageRows: 1200, removedCoverageDays: 31 } : response,
    );
  });
  return { bodies: () => bodies };
}

// ---------------------------------------------------------------------------
// Wish emotes (#485, K3). One stateful stand-in for `/api/channels/{c}/wishes/**`, the header's
// summary and `my-wishes`, plus the 7TV reads a wish run needs besides the GQL set backend above.
// ---------------------------------------------------------------------------

const WISH_DAY_MS = 86_400_000;

/**
 * Wraps a route handler that may be held back (`gate`): when the page gave the request up while it
 * was held (an unsubscribed read, a navigation), answering it fails with a protocol error that is no
 * finding. Anything else still surfaces.
 */
function whenHeld(handler: (route: Route) => Promise<unknown>): (route: Route) => Promise<void> {
  return async (route) => {
    try {
      await handler(route);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!/already handled|closed|Invalid InterceptionId|fulfillRequest|aborted/i.test(message)) {
        throw error;
      }
    }
  };
}

/** An ISO instant `days` from now (negative: in the past), whole milliseconds. */
export function wishInstant(days: number): string {
  return new Date(Date.now() + days * WISH_DAY_MS).toISOString();
}

/** A 26-character ULID (the id form 7TV issues) that differs only in its last letters. */
export function wishUlid(suffix: string): string {
  return `01JK${'A'.repeat(22 - suffix.length)}${suffix}`.toUpperCase();
}

/** A wish as the Api sends it (`Wish` of `wish.model.ts`). Dates are relative to now; override freely. */
export type MockWish = Record<string, unknown> & { id: number };

/**
 * One wish DTO. Defaults to an `active` manual wish that holds a slot, runs for 14 days, started five
 * days ago and is not yet in its probation. `imageUrl` is the stored still on the CDN.
 */
export function buildWish(id: number, overrides: Record<string, unknown> = {}): MockWish {
  return {
    id,
    sevenTvEmoteId: wishUlid(`W${id}`),
    emoteName: `Wish${id}`,
    alias: `wish${id}`,
    source: 'manual',
    status: 'active',
    statusReason: null,
    requesterLogin: null,
    durationDays: 14,
    createdAtUtc: wishInstant(-6),
    approvedAtUtc: wishInstant(-6),
    startsAtUtc: wishInstant(-5),
    startsAtAuthoritative: true,
    probationStartsAtUtc: wishInstant(8),
    expiresAtUtc: wishInstant(9),
    endedAtUtc: null,
    slotId: `slot-${id}`,
    slotAddedAtUtc: '2026-11-14T10:00:00.123456Z',
    imageUrl: `https://cdn.7tv.app/emote/wish${id}/static.webp`,
    linkOrigin: 'auto',
    extensionCount: 0,
    permanent: false,
    botOwned: false,
    botWritePending: false,
    botNextAttemptAtUtc: null,
    removalQueuedAtUtc: null,
    mode: 'manual',
    ...overrides,
  };
}

/** The `usage` of a wish detail (`WishUsage`), with a daily series that sums to `total`. */
export function buildWishUsage(total = 10): Record<string, unknown> {
  return {
    windowFromUtc: wishInstant(-5),
    windowToUtc: wishInstant(0),
    total,
    perDayMean: Math.round((total / 5) * 10) / 10,
    perDayMeanWithheld: false,
    rank: null,
    rankOf: null,
    coverageGap: false,
    daily: [],
  };
}

/** One entry of `GET …/wishes/slots`; the free, unheld case unless overridden. */
export function buildWishSlot(slotId: string, overrides: Record<string, unknown> = {}) {
  return {
    slotId,
    sevenTvEmoteId: wishUlid(
      slotId
        .toUpperCase()
        .replace(/[^0-9A-Z]/g, '')
        .slice(-6),
    ),
    alias: slotId,
    addedAtUtc: '2026-11-10T08:00:00.000000Z',
    addedAtAuthoritative: true,
    imageUrl: null as string | null,
    heldByWishId: null as number | null,
    runningWishId: null as number | null,
    runningWishAdoptable: false,
    ...overrides,
  };
}

export type MockWishCallKind =
  | 'list'
  | 'detail'
  | 'slots'
  | 'settings-read'
  | 'settings-write'
  | 'create'
  | 'adopt'
  | 'update'
  | 'delete'
  | 'extend'
  | 'keep'
  | 'close'
  | 'retry'
  | 'recheck'
  | 'complete-removal'
  | 're-add'
  | 'approve'
  | 'reject'
  | 'unlink'
  | 'rewards-read'
  | 'learning-start'
  | 'learning-confirm'
  | 'learning-cancel'
  | 'reward-update'
  | 'reward-delete';

/** One request the wish backend saw, in arrival order. `body` is the parsed JSON body, if any. */
export interface MockWishCall {
  index: number;
  kind: MockWishCallKind;
  method: string;
  id: number | null;
  view: string | null;
  page: number | null;
  sevenTvEmoteId: string | null;
  /** `endedAtUtc` of a `delete`: the end of the row the confirmation showed, as the client sent it. */
  endedAtUtc: string | null;
  body: Record<string, unknown> | null;
}

export interface MockWishSettings {
  defaultDurationDays: number;
  probationLeadDays: number;
  protectionThresholdPerDay: number | null;
  botModeEnabled: boolean;
  botSuspendedReason: string | null;
  pendingExpiryDays: number;
  canEdit: boolean;
}

/** `GET …/wishes/rewards` (#486): the learned rewards, the learning session and the capture gaps. */
export interface MockWishRewards {
  channelBound: boolean;
  rewards: Record<string, unknown>[];
  limit: number;
  /** The running learning session; set `candidate` on it and emit `wish.changed` to show a redemption. */
  learning: Record<string, unknown> | null;
  gaps: { fromUtc: string; toUtc: string; reason: string }[];
  canEdit: boolean;
  pendingExpiryDays: number;
  /** Absent answers "now" at the moment of the read (capture alive); `null` is "never heard of". */
  captureAliveAtUtc?: string | null;
}

/** One learned reward as `…/rewards` lists it. */
export function buildWishReward(id: number, overrides: Record<string, unknown> = {}) {
  return {
    id,
    label: `Reward ${id}`,
    defaultDurationDays: 14,
    isActive: true,
    createdAtUtc: wishInstant(-30),
    lastRedemptionSeenAtUtc: null as string | null,
    ...overrides,
  };
}

export interface MockWishBackend {
  /** The three lists the channel page asks for, newest answer first; a spec may change them any time. */
  open: MockWish[];
  running: MockWish[];
  ended: MockWish[];
  /** Page size is whatever the page asks for; nothing to set. Per-wish overrides of `GET /{id}`: a
   *  wish object, or an HTTP status to answer with. */
  details: Map<number, MockWish | number>;
  /** The `usage` object of `GET /{id}`; a missing key answers `buildWishUsage()`, `null` answers null. */
  usage: Map<number, Record<string, unknown> | null>;
  slots: ReturnType<typeof buildWishSlot>[];
  settings: MockWishSettings;
  /** The state behind `…/wishes/rewards`; only asked while the capture switch is on. */
  rewards: MockWishRewards;
  calls: MockWishCall[];
  /**
   * Awaited before the request is answered: return a promise to hold it back (the order in which
   * answers arrive is the spec's to choose), nothing to answer at once.
   */
  gate?: (call: MockWishCall) => Promise<void> | void;
  /**
   * Replaces the default answer of a write: `{ status, body }` answers with exactly that, `undefined`
   * keeps the default (which also moves the wish between the lists the way the Api would).
   */
  onCommand?: (call: MockWishCall, backend: MockWishBackend) => MockWishCommandAnswer | undefined;
  /** The calls of one kind, optionally for one wish. */
  of(kind: MockWishCallKind, id?: number): MockWishCall[];
  /** A wish by id in any of the three lists. */
  find(id: number): MockWish | undefined;
}

export interface MockWishCommandAnswer {
  /** The HTTP status; 0 fails the connection instead (a network error). */
  status: number;
  body?: unknown;
}

/**
 * `/api/channels/{channelName}/wishes/**` — lists (`view`, `page`, `pageSize`), the detail, the slots,
 * the settings and every command, recorded with their bodies. Defaults make a command do what the Api
 * does closely enough for a flow to continue (a created wish is `approved` and lands in "open", a kept
 * or closed one in "ended"); {@link MockWishBackend.onCommand} replaces any of them, and
 * {@link MockWishBackend.gate} holds any request back. Register before `page.goto`.
 */
export async function mockWishBackend(
  page: Page,
  channelName: string,
  init: Partial<Pick<MockWishBackend, 'open' | 'running' | 'ended' | 'slots'>> & {
    settings?: Partial<MockWishSettings>;
    rewards?: Partial<MockWishRewards>;
  } = {},
): Promise<MockWishBackend> {
  const backend: MockWishBackend = {
    open: init.open ?? [],
    running: init.running ?? [],
    ended: init.ended ?? [],
    details: new Map(),
    usage: new Map(),
    slots: init.slots ?? [],
    settings: {
      defaultDurationDays: 14,
      probationLeadDays: 3,
      protectionThresholdPerDay: null,
      botModeEnabled: false,
      botSuspendedReason: null,
      pendingExpiryDays: 14,
      canEdit: true,
      ...init.settings,
    },
    rewards: {
      channelBound: true,
      rewards: [],
      limit: 10,
      learning: null,
      gaps: [],
      canEdit: true,
      pendingExpiryDays: 14,
      ...init.rewards,
    },
    calls: [],
    of: (kind, id) =>
      backend.calls.filter((call) => call.kind === kind && (id === undefined || call.id === id)),
    find: (id) => [...backend.open, ...backend.running, ...backend.ended].find((w) => w.id === id),
  };
  const lists = ['open', 'running', 'ended'] as const;
  const move = (id: number, to: (typeof lists)[number] | null, patch: Record<string, unknown>) => {
    const wish = backend.find(id);
    if (wish === undefined) {
      return undefined;
    }
    for (const name of lists) {
      backend[name] = backend[name].filter((w) => w.id !== id);
    }
    const next = { ...wish, ...patch };
    if (to !== null) {
      backend[to] = [next, ...backend[to]];
    }
    return next;
  };

  const prefix = `/api/channels/${channelName}/wishes`;
  await page.route(
    (url) => url.pathname === prefix || url.pathname.startsWith(`${prefix}/`),
    whenHeld(async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      const rest = url.pathname.slice(prefix.length).split('/').filter(Boolean);
      const method = request.method();
      const bodyText = request.postData();
      const body = bodyText ? (JSON.parse(bodyText) as Record<string, unknown>) : null;
      const numeric = rest[0] !== undefined && /^\d+$/.test(rest[0]) ? Number(rest[0]) : null;

      // The bot mode's own routes (#488, `…/wishes/bot/**`) are no wish call: every wishes page and
      // settings tab reads the state, so the default answers "bot mode not offered" without being
      // recorded. A spec about the bot registers `mockWishBot`, which wins (a later route does).
      if (rest[0] === 'bot') {
        return method === 'GET' && rest.length === 1
          ? fulfillJson(
              route,
              200,
              buildWishBotChannel({
                available: false,
                listed: false,
                canActivate: null,
                botSevenTvUserId: null,
                twitchChannelId: null,
                ownerSevenTvUserId: null,
                ownerLookup: 'skipped',
              }),
            )
          : fulfillJson(route, 404, null);
      }

      let kind: MockWishCallKind;
      if (rest.length === 0) {
        kind = method === 'GET' ? 'list' : 'create';
      } else if (rest[0] === 'slots') {
        kind = 'slots';
      } else if (rest[0] === 'settings') {
        kind = method === 'GET' ? 'settings-read' : 'settings-write';
      } else if (rest[0] === 'adopt') {
        kind = 'adopt';
      } else if (rest[0] === 'rewards') {
        if (rest.length === 1) {
          kind = 'rewards-read';
        } else if (rest[1] === 'learning') {
          kind =
            rest[2] === 'confirm'
              ? 'learning-confirm'
              : method === 'DELETE'
                ? 'learning-cancel'
                : 'learning-start';
        } else {
          kind = method === 'DELETE' ? 'reward-delete' : 'reward-update';
        }
      } else if (numeric !== null && rest.length === 1) {
        kind = method === 'GET' ? 'detail' : method === 'DELETE' ? 'delete' : 'update';
      } else {
        kind = rest[1] as MockWishCallKind;
      }
      const call: MockWishCall = {
        index: backend.calls.length,
        kind,
        method,
        id:
          rest[0] === 'rewards' && rest[1] !== undefined && /^\d+$/.test(rest[1])
            ? Number(rest[1])
            : numeric,
        view: url.searchParams.get('view'),
        page: url.searchParams.has('page') ? Number(url.searchParams.get('page')) : null,
        sevenTvEmoteId: url.searchParams.get('sevenTvEmoteId'),
        endedAtUtc: url.searchParams.get('endedAtUtc'),
        body,
      };
      backend.calls.push(call);
      // The state a list answer shows is the one at the moment the request arrived, not the one a
      // held-back answer is finally released in: that is what makes an old answer arriving last old.
      const view = (call.view ?? 'open') as (typeof lists)[number];
      const snapshot = kind === 'list' ? backend[view] : [];
      await backend.gate?.(call);

      if (kind === 'list') {
        const pageNumber = call.page ?? 1;
        const pageSize = Number(url.searchParams.get('pageSize') ?? '20');
        const all = snapshot;
        return fulfillJson(route, 200, {
          items: all.slice((pageNumber - 1) * pageSize, pageNumber * pageSize),
          page: pageNumber,
          pageSize,
          totalCount: all.length,
          totalPages: Math.max(1, Math.ceil(all.length / pageSize)),
        });
      }
      if (kind === 'detail') {
        const override = backend.details.get(call.id as number);
        if (typeof override === 'number') {
          return fulfillJson(route, override, { errorCode: 'wish_not_found' });
        }
        const wish = override ?? backend.find(call.id as number);
        if (wish === undefined) {
          return fulfillJson(route, 404, { errorCode: 'wish_not_found' });
        }
        const usage = backend.usage.has(wish.id) ? backend.usage.get(wish.id) : buildWishUsage();
        return fulfillJson(route, 200, { ...wish, usage });
      }
      if (kind === 'slots') {
        const only = call.sevenTvEmoteId;
        return fulfillJson(
          route,
          200,
          backend.slots.filter((slot) => only === null || slot.sevenTvEmoteId === only),
        );
      }
      if (kind === 'settings-read') {
        return fulfillJson(route, 200, backend.settings);
      }
      if (kind === 'rewards-read') {
        const { captureAliveAtUtc, ...read } = backend.rewards;
        return fulfillJson(route, 200, {
          ...read,
          captureAliveAtUtc:
            captureAliveAtUtc === undefined ? new Date().toISOString() : captureAliveAtUtc,
        });
      }
      const custom = backend.onCommand?.(call, backend);
      if (custom !== undefined) {
        // Status 0: the connection fails (no answer at all), as a network error does.
        return custom.status === 0
          ? route.abort('failed')
          : fulfillJson(route, custom.status, custom.body ?? null);
      }
      if (kind === 'settings-write') {
        const { canEdit: _canEdit, ...saved } = {
          ...backend.settings,
          ...(body as Partial<MockWishSettings>),
        };
        backend.settings = { ...saved, canEdit: backend.settings.canEdit };
        return fulfillJson(route, 200, saved);
      }
      if (kind === 'learning-start') {
        const learning = {
          sessionId: `session-${backend.calls.length}`,
          startedAtUtc: new Date().toISOString(),
          expiresAtUtc: new Date(Date.now() + 10 * 60_000).toISOString(),
          candidate: null,
        };
        backend.rewards.learning = learning;
        return fulfillJson(route, 201, learning);
      }
      if (kind === 'learning-confirm') {
        const learning = backend.rewards.learning;
        const candidate = learning?.['candidate'] as Record<string, unknown> | null | undefined;
        if (
          learning === null ||
          candidate === null ||
          candidate === undefined ||
          learning['sessionId'] !== body?.['sessionId'] ||
          candidate['candidateId'] !== body?.['candidateId']
        ) {
          return fulfillJson(route, 409, { errorCode: 'wish_learning_stale' });
        }
        const reward = buildWishReward(
          Math.max(0, ...backend.rewards.rewards.map((r) => r['id'] as number)) + 1,
          {
            label: body?.['label'],
            defaultDurationDays:
              body?.['defaultDurationDays'] ?? backend.settings.defaultDurationDays,
          },
        );
        backend.rewards.rewards = [...backend.rewards.rewards, reward];
        backend.rewards.learning = null;
        return fulfillJson(route, 201, reward);
      }
      if (kind === 'learning-cancel') {
        backend.rewards.learning = null;
        return fulfillJson(route, 204, null);
      }
      if (kind === 'reward-update' || kind === 'reward-delete') {
        const index = backend.rewards.rewards.findIndex((r) => r['id'] === call.id);
        if (index < 0) {
          return fulfillJson(route, 404, { errorCode: 'wish_reward_not_found' });
        }
        if (kind === 'reward-delete') {
          backend.rewards.rewards.splice(index, 1);
          return fulfillJson(route, 204, null);
        }
        const updated = { ...backend.rewards.rewards[index], ...body };
        backend.rewards.rewards[index] = updated;
        return fulfillJson(route, 200, updated);
      }
      if (kind === 'create') {
        const created = buildWish(
          Math.max(
            100,
            ...[...backend.open, ...backend.running, ...backend.ended].map((w) => w.id + 1),
          ),
          {
            status: 'approved',
            source: 'manual',
            sevenTvEmoteId: body?.['sevenTvEmoteId'],
            emoteName: body?.['emoteName'] ?? body?.['alias'],
            alias: body?.['alias'],
            durationDays: body?.['durationDays'],
            requesterLogin: body?.['requesterLogin'] ?? null,
            slotId: null,
            slotAddedAtUtc: null,
            startsAtUtc: null,
            probationStartsAtUtc: null,
            expiresAtUtc: null,
          },
        );
        backend.open = [created, ...backend.open];
        return fulfillJson(route, 201, { ...created, setFull: false });
      }
      if (kind === 'adopt') {
        const slot = backend.slots.find((s) => s.slotId === body?.['slotId']);
        const givenId = typeof body?.['wishId'] === 'number' ? (body['wishId'] as number) : null;
        const patch = {
          status: 'active',
          slotId: slot?.slotId ?? body?.['slotId'],
          slotAddedAtUtc: slot?.addedAtUtc ?? null,
          alias: slot?.alias ?? body?.['expectedAlias'],
          durationDays: body?.['durationDays'],
          source: 'adopted',
          linkOrigin: 'adopted',
          startsAtUtc: wishInstant(0),
          expiresAtUtc: wishInstant(Number(body?.['durationDays'] ?? 14)),
        };
        const adopted =
          (givenId !== null ? move(givenId, 'running', patch) : undefined) ??
          buildWish(Math.max(100, ...[...backend.running].map((w) => w.id + 1)), {
            ...patch,
            sevenTvEmoteId: slot?.sevenTvEmoteId,
          });
        if (givenId === null) {
          backend.running = [adopted, ...backend.running];
        }
        return fulfillJson(route, 200, adopted);
      }
      const id = call.id as number;
      const known = backend.find(id);
      if (known === undefined) {
        return fulfillJson(route, 404, { errorCode: 'wish_not_found' });
      }
      switch (kind) {
        case 'delete': {
          // Gone from the detail and every list (they answer from this state), and the entry it held
          // is free again: that release is what the take-over dialog shows afterwards.
          backend.details.delete(id);
          for (const name of lists) {
            backend[name] = backend[name].filter((w) => w.id !== id);
          }
          backend.slots = backend.slots.map((slot) =>
            slot.heldByWishId === id ? { ...slot, heldByWishId: null } : slot,
          );
          return fulfillJson(route, 204, null);
        }
        case 'approve': {
          // A wish whose emote already runs extends that wish and ends as `merged`; any other one is
          // booked as `approved`, with the emote and alias the body names.
          const running = backend.running.find(
            (w) =>
              w['sevenTvEmoteId'] === known['sevenTvEmoteId'] && known['sevenTvEmoteId'] !== '',
          );
          if (known['statusReason'] === 'already_running' && running !== undefined) {
            const extendedExpiresAtUtc = wishInstant(23);
            move(running.id, 'running', {
              extensionCount: Number(running['extensionCount'] ?? 0) + 1,
              expiresAtUtc: extendedExpiresAtUtc,
            });
            const merged = move(id, 'ended', {
              status: 'merged',
              mergedIntoWishId: running.id,
              statusReason: null,
              endedAtUtc: wishInstant(0),
            });
            return fulfillJson(route, 200, { ...merged, extendedExpiresAtUtc });
          }
          const approved = move(id, 'open', {
            status: 'approved',
            statusReason: null,
            approvedAtUtc: wishInstant(0),
            ...(body?.['sevenTvEmoteId'] === undefined
              ? {}
              : { sevenTvEmoteId: body['sevenTvEmoteId'] }),
            ...(body?.['emoteName'] === undefined ? {} : { emoteName: body['emoteName'] }),
            ...(body?.['alias'] === undefined ? {} : { alias: body['alias'] }),
            ...(body?.['durationDays'] === undefined ? {} : { durationDays: body['durationDays'] }),
          });
          return fulfillJson(route, 200, { ...approved, extendedExpiresAtUtc: null });
        }
        case 'reject':
          return fulfillJson(
            route,
            200,
            move(id, 'ended', {
              status: 'rejected',
              statusReason: null,
              endedAtUtc: wishInstant(0),
            }),
          );
        case 'unlink':
          return fulfillJson(
            route,
            200,
            move(id, 'open', {
              status: 'pending',
              linkOrigin: null,
              statusReason: null,
              slotId: null,
              slotAddedAtUtc: null,
              startsAtUtc: null,
              probationStartsAtUtc: null,
              expiresAtUtc: null,
            }),
          );
        case 'keep':
          return fulfillJson(
            route,
            200,
            move(id, 'ended', { status: 'kept', endedAtUtc: wishInstant(0) }),
          );
        case 'close':
          return fulfillJson(
            route,
            200,
            move(id, 'ended', { status: 'closed', endedAtUtc: wishInstant(0) }),
          );
        case 'complete-removal':
          return fulfillJson(
            route,
            200,
            move(id, 'ended', { status: 'removed', endedAtUtc: wishInstant(0), slotId: null }),
          );
        case 'extend':
          return fulfillJson(
            route,
            200,
            move(id, 'running', {
              status: 'active',
              extensionCount: Number(known['extensionCount'] ?? 0) + 1,
              expiresAtUtc: wishInstant(23),
            }),
          );
        default:
          return fulfillJson(route, 200, known);
      }
    }),
  );
  return backend;
}

/** A counting stand-in for `GET /api/wishes/summary`; `set` changes what the next request sees. */
export interface MockWishSummaryHandle {
  requests(): number;
  set(actionCount: number | 'disabled'): void;
}

export async function mockWishSummaryLive(
  page: Page,
  initial: number | 'disabled',
): Promise<MockWishSummaryHandle> {
  let current = initial;
  let count = 0;
  await page.route('**/api/wishes/summary', (route) => {
    count += 1;
    return current === 'disabled'
      ? fulfillJson(route, 404, { errorCode: 'wishes_disabled' })
      : fulfillJson(route, 200, { actionCount: current });
  });
  return {
    requests: () => count,
    set: (next) => {
      current = next;
    },
  };
}

/**
 * GET /api/wishes/mine — the cross-channel list behind `/my-wishes`. A number answers with that
 * status. The handle's `items` may be replaced between requests; `requests` counts them.
 */
export async function mockWishMine(
  page: Page,
  items: { channelName: string; wish: MockWish }[] | number,
): Promise<{ items: { channelName: string; wish: MockWish }[]; requests(): number }> {
  const handle = { items: typeof items === 'number' ? [] : items, requests: () => count };
  let count = 0;
  await page.route('**/api/wishes/mine', (route) => {
    count += 1;
    return typeof items === 'number'
      ? fulfillJson(route, items, { errorCode: 'wishes_disabled' })
      : fulfillJson(route, 200, handle.items);
  });
  return handle;
}

/** What {@link mockAuthoritativeEmoteSets} answers with and what it saw. */
export interface MockAuthoritativeEmoteSets {
  /** 7TV's own active set (`refresh=true`). `null`: the channel has none. */
  activeEmoteSetId: string | null;
  /** What a request without `refresh` sees (the Api's 60 s copy); defaults to the same. */
  cachedActiveEmoteSetId?: string | null;
  /** A status to answer with instead (503 — "not shown"). */
  failWith?: number;
  /** One entry per request: whether it carried `refresh=true`. */
  calls: { refresh: boolean }[];
  /** Awaited before request number `index` (0-based) is answered. */
  gate?: (index: number) => Promise<void> | void;
}

/**
 * GET /api/seventv/channels/{c}/emote-sets with or without `?refresh=true` — the authoritative read
 * of the channel's active set that every wish run starts from (plan 2.5). Not the glob of
 * `mockForeignChannelEmoteSets`: that one never matches a URL with a query.
 */
export async function mockAuthoritativeEmoteSets(
  page: Page,
  channelName: string,
  activeEmoteSetId: string | null = 'set-1',
): Promise<MockAuthoritativeEmoteSets> {
  const state: MockAuthoritativeEmoteSets = { activeEmoteSetId, calls: [] };
  await page.route(
    (url) => url.pathname === `/api/seventv/channels/${channelName}/emote-sets`,
    whenHeld(async (route) => {
      const index = state.calls.length;
      const refresh = new URL(route.request().url()).searchParams.get('refresh') === 'true';
      state.calls.push({ refresh });
      await state.gate?.(index);
      if (state.failWith !== undefined) {
        return fulfillJson(route, state.failWith, {
          errorCode: 'foreign_channel_seventv_unavailable',
        });
      }
      const shown = refresh
        ? state.activeEmoteSetId
        : (state.cachedActiveEmoteSetId ?? state.activeEmoteSetId);
      return fulfillJson(route, 200, {
        activeEmoteSetId: shown,
        sets: shown
          ? [
              {
                id: shown,
                name: 'Hauptset',
                capacity: 1000,
                kind: 'NORMAL',
                isActive: true,
                isPersonal: false,
                ownerDisplayName: null,
                observations: [],
              },
            ]
          : [],
      });
    }),
  );
  return state;
}

/**
 * The 7TV single read the wish forms make (`emote(id:)` on `https://7tv.io/v4/gql`), answered from
 * `emotes` by the id the page asks for (its canonical ULID); an id not in the map is unknown to 7TV.
 * `gate` holds the answer of one read back (the order of answers is the spec's to choose). Do not
 * combine with {@link mockSevenTvGql}: both route the same URL — the 7TV set backend answers this
 * read itself.
 */
export async function mockSevenTvEmoteReads(
  page: Page,
  emotes: Record<string, { name: string; animated?: boolean }>,
  options: { gate?: (id: string, index: number) => Promise<void> | void } = {},
): Promise<{ requests: string[] }> {
  const requests: string[] = [];
  await page.route(
    'https://7tv.io/v4/gql',
    whenHeld(async (route) => {
      const body = route.request().postDataJSON() as { variables: { id?: string } };
      const id = String(body.variables.id);
      const index = requests.length;
      requests.push(id);
      await options.gate?.(id, index);
      const known = emotes[id];
      return fulfillJson(route, 200, {
        data: {
          emotes: {
            emote: known
              ? {
                  id,
                  defaultName: known.name,
                  deleted: false,
                  flags: { animated: known.animated ?? false },
                }
              : null,
          },
        },
      });
    }),
  );
  return { requests };
}

// ---------------------------------------------------------------------------
// Wish emotes: the bot mode (#488, K5). The channel's bot state behind `…/wishes/bot/**` and the
// editor entry of the bot account behind 7TV's GQL, each stateful and recording what it saw.
// ---------------------------------------------------------------------------

/** The bot's 7TV user, the channel owner's 7TV user and the Twitch id these mocks use by default. */
export const WISH_BOT_SEVEN_TV_USER_ID = 'bot-7tv-user';
export const WISH_OWNER_SEVEN_TV_USER_ID = 'owner-7tv-user';
export const WISH_TWITCH_CHANNEL_ID = 'twitch-1';

/**
 * `GET …/wishes/bot` (`WishBotChannel`) as the Api sends it with `includeOwner`: bot mode offered and
 * off, the caller may activate, owner looked up. Override freely; {@link mockWishBot} hides the owner
 * again for a read without `includeOwner`.
 */
export function buildWishBotChannel(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    available: true,
    listed: true,
    enabled: false,
    activationPending: false,
    activationRequestedAtUtc: null,
    activationError: null,
    canActivate: true,
    canDeactivate: true,
    suspendedReason: null,
    editorCheckedAtUtc: null,
    activatedByLogin: null,
    activatedAtUtc: null,
    botSevenTvUserId: WISH_BOT_SEVEN_TV_USER_ID,
    mode: 'manual',
    twitchChannelId: WISH_TWITCH_CHANNEL_ID,
    ownerSevenTvUserId: WISH_OWNER_SEVEN_TV_USER_ID,
    ownerLookup: 'ok',
    ...overrides,
  };
}

export type MockWishBotCallKind = 'read' | 'activation' | 'withdraw' | 'deactivate' | 'activate';

/** One request {@link mockWishBot} saw, in arrival order. */
export interface MockWishBotCall {
  index: number;
  kind: MockWishBotCallKind;
  method: string;
  /** `read` only: whether it asked for the owner (the dialog's reads do, the section's do not). */
  includeOwner: boolean;
  /** `read` with `includeOwner` only: the zero-based number among those reads; `null` otherwise. */
  ownerReadIndex: number | null;
  /** `withdraw` only: the stamp the request names. */
  requestedAtUtc: string | null;
  body: Record<string, unknown> | null;
}

/** An answer to give instead of the default: a status with a body, or a connection that fails. */
export type MockAnswer = { status: number; body?: unknown } | 'abort';

export interface MockWishBot {
  /** The state behind `GET`; a command changes it the way the Api would, a spec may change it too. */
  state: Record<string, unknown>;
  /** The stamp the default `POST …/activation` answers with and the default {@link confirm} books. */
  stamp: string;
  calls: MockWishBotCall[];
  of(kind: MockWishBotCallKind): MockWishBotCall[];
  /** Awaited before a request is answered (the call is already recorded). */
  gate?: (call: MockWishBotCall) => Promise<void> | void;
  /** Replaces the answer to a read; `undefined` keeps the default. */
  onRead?: (call: MockWishBotCall, bot: MockWishBot) => MockAnswer | undefined;
  /** Replaces the answer to a command (`activation`, `withdraw`, `deactivate`, `activate`). */
  onCommand?: (call: MockWishBotCall, bot: MockWishBot) => MockAnswer | undefined;
  /** The Worker confirms the open request: enabled, in bot mode, activated at the stamp. */
  confirm(overrides?: Record<string, unknown>): void;
}

/**
 * `GET|POST|DELETE …/wishes/bot/**` (#488): the read (`?includeOwner=true` adds the owner), the
 * guarded `POST …/activation` (202 with the stamp), `DELETE …/request?requestedAtUtc=` (withdraw),
 * `DELETE …/wishes/bot` (switch off) and the K4 route `POST …/bot/activate`, which the browser must
 * never call. Register after {@link mockWishBackend}, before `page.goto`.
 */
export async function mockWishBot(
  page: Page,
  channelName: string,
  init: Record<string, unknown> = {},
): Promise<MockWishBot> {
  const bot: MockWishBot = {
    state: buildWishBotChannel(init),
    stamp: '2026-11-29T10:00:00.123456Z',
    calls: [],
    of: (kind) => bot.calls.filter((call) => call.kind === kind),
    confirm: (overrides = {}) => {
      bot.state = {
        ...bot.state,
        enabled: true,
        activationPending: false,
        activationRequestedAtUtc: null,
        activatedAtUtc: bot.stamp,
        activatedByLogin: 'sensitron',
        mode: 'bot',
        ...overrides,
      };
    },
  };
  const prefix = `/api/channels/${channelName}/wishes/bot`;
  let ownerReads = 0;
  await page.route(
    (url) => url.pathname === prefix || url.pathname.startsWith(`${prefix}/`),
    whenHeld(async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      const rest = url.pathname.slice(prefix.length).split('/').filter(Boolean);
      const method = request.method();
      const bodyText = request.postData();
      let kind: MockWishBotCallKind;
      if (rest.length === 0) {
        kind = method === 'GET' ? 'read' : 'deactivate';
      } else if (rest[0] === 'activation') {
        kind = 'activation';
      } else if (rest[0] === 'request') {
        kind = 'withdraw';
      } else {
        kind = 'activate';
      }
      const includeOwner = kind === 'read' && url.searchParams.get('includeOwner') === 'true';
      const call: MockWishBotCall = {
        index: bot.calls.length,
        kind,
        method,
        includeOwner,
        ownerReadIndex: includeOwner ? ownerReads++ : null,
        requestedAtUtc: url.searchParams.get('requestedAtUtc'),
        body: bodyText ? (JSON.parse(bodyText) as Record<string, unknown>) : null,
      };
      bot.calls.push(call);
      await bot.gate?.(call);

      const answer = (given: MockAnswer) =>
        given === 'abort'
          ? route.abort('failed')
          : fulfillJson(route, given.status, given.body ?? null);

      if (kind === 'read') {
        const custom = bot.onRead?.(call, bot);
        if (custom !== undefined) {
          return answer(custom);
        }
        const { ownerSevenTvUserId: _owner, ownerLookup: _lookup, ...shown } = bot.state;
        return fulfillJson(
          route,
          200,
          includeOwner ? bot.state : { ...shown, ownerSevenTvUserId: null, ownerLookup: 'skipped' },
        );
      }
      const custom = bot.onCommand?.(call, bot);
      if (custom !== undefined) {
        return answer(custom);
      }
      switch (kind) {
        case 'activation':
          bot.state = {
            ...bot.state,
            activationPending: true,
            activationRequestedAtUtc: bot.stamp,
            activationError: null,
          };
          return fulfillJson(route, 202, {
            activationPending: true,
            activationRequestedAtUtc: bot.stamp,
          });
        case 'withdraw':
          if (bot.state['activationPending'] !== true || call.requestedAtUtc !== bot.stamp) {
            return fulfillJson(route, 409, { errorCode: 'wish_state_conflict' });
          }
          bot.state = { ...bot.state, activationPending: false, activationRequestedAtUtc: null };
          return fulfillJson(route, 204, null);
        case 'deactivate':
          bot.state = {
            ...bot.state,
            enabled: false,
            activatedAtUtc: null,
            activatedByLogin: null,
            suspendedReason: null,
            mode: 'manual',
          };
          return fulfillJson(route, 204, null);
        default:
          return fulfillJson(route, 204, null);
      }
    }),
  );
  return bot;
}

/** What 7TV's editor list shows for the bot at the channel owner. */
export type MockEditorEntry = 'absent' | 'invitation' | 'editor' | 'noPermission';

/** One request {@link mockSevenTvEditor} saw. `authorization` is the header as sent, `null` if absent. */
export interface MockSevenTvEditorRequest {
  kind: 'editorRead' | 'mutation';
  index: number;
  variables: Record<string, unknown>;
  authorization: string | null;
}

export interface MockSevenTvEditor {
  /** The entry the next read shows; the default mutation turns it into `invitation` (PENDING). */
  entry: MockEditorEntry;
  requests: MockSevenTvEditorRequest[];
  reads(): MockSevenTvEditorRequest[];
  mutations(): MockSevenTvEditorRequest[];
  /** The entry a read shows instead, by the zero-based number of the read; `undefined` keeps `entry`. */
  onRead?: (index: number) => MockEditorEntry | undefined;
  /** The answer to a mutation instead of the default success; `abort` loses the answer. */
  onMutation?: (index: number, variables: Record<string, unknown>) => MockAnswer | undefined;
}

/**
 * The two 7TV GQL calls of the bot activation behind `https://7tv.io/v4/gql`: the public editor read
 * (`editorFor` of the bot) and the `userEditors.create` mutation with the manager's token. Both are
 * told apart by their query text and recorded with their `Authorization` header. Do not combine with
 * {@link mockSevenTvGql} or {@link mockSevenTvSetBackend}: they route the same URL. Sets no token.
 */
export async function mockSevenTvEditor(
  page: Page,
  init: { entry?: MockEditorEntry; ownerSevenTvUserId?: string } = {},
): Promise<MockSevenTvEditor> {
  const owner = init.ownerSevenTvUserId ?? WISH_OWNER_SEVEN_TV_USER_ID;
  const requests: MockSevenTvEditorRequest[] = [];
  const editor: MockSevenTvEditor = {
    entry: init.entry ?? 'absent',
    requests,
    reads: () => requests.filter((r) => r.kind === 'editorRead'),
    mutations: () => requests.filter((r) => r.kind === 'mutation'),
  };
  const listOf = (entry: MockEditorEntry) =>
    entry === 'absent'
      ? []
      : [
          {
            userId: owner,
            state: entry === 'invitation' ? 'PENDING' : 'ACCEPTED',
            permissions: { emoteSet: { manage: entry !== 'noPermission' } },
          },
        ];
  await page.route(
    'https://7tv.io/v4/gql',
    whenHeld(async (route) => {
      const request = route.request();
      const body = request.postDataJSON() as { query: string; variables: Record<string, unknown> };
      const authorization = (await request.allHeaders())['authorization'] ?? null;
      if (body.query.includes('editorFor')) {
        const index = editor.reads().length;
        requests.push({ kind: 'editorRead', index, variables: body.variables, authorization });
        return fulfillJson(route, 200, {
          data: {
            users: { user: { editorFor: listOf(editor.onRead?.(index) ?? editor.entry) } },
          },
        });
      }
      const index = editor.mutations().length;
      requests.push({ kind: 'mutation', index, variables: body.variables, authorization });
      const custom = editor.onMutation?.(index, body.variables);
      if (custom === 'abort') {
        return route.abort('failed');
      }
      if (custom !== undefined) {
        return fulfillJson(route, custom.status, custom.body ?? null);
      }
      editor.entry = 'invitation';
      return fulfillJson(route, 200, {
        data: {
          userEditors: {
            create: {
              userId: body.variables['userId'],
              editorId: body.variables['editorId'],
              state: 'PENDING',
            },
          },
        },
      });
    }),
  );
  return editor;
}
