import * as fs from 'node:fs';
import * as path from 'node:path';

import AxeBuilder from '@axe-core/playwright';
import { Page, expect, test } from '@playwright/test';

import { VoteSessionResult } from '../../src/app/core/voting/vote-session.model';
import {
  AUTH_USER,
  MockChannel,
  buildLogEntry,
  installLiveStub,
  mockActiveEmoteSet,
  mockAdminChannelDetail,
  mockAdminChannelList,
  mockAdminDashboardActivity,
  mockAdminDashboardLoad,
  mockAdminHealth,
  mockAdminLogStatus,
  mockAdminLogs,
  mockAdminRateLimits,
  mockAdminRateLimitsTrend,
  mockAdminRoster,
  mockAdminUsers,
  mockAuditLog,
  mockAuthMe,
  mockBackfillStatus,
  mockChannelAuditLog,
  mockChannelEmoteSetList,
  mockChannelPermissions,
  mockChannelStatus,
  mockContactConfig,
  mockEmoteList,
  mockEmoteSetTargets,
  mockLegalAvailability,
  mockLegalDocument,
  mockSetWarning,
  mockSevenTvEmoteReads,
  mockSevenTvGql,
  mockSyncDeletedInSet,
  mockTagEntries,
  mockTags,
  mockTurnstile,
  sevenTvGqlRequestKind,
  failLive,
  mockLiveQuota,
  mockUsageChannelSeries,
  mockUsageDaily,
  mockUsageTotals,
  mockWishBackend,
  mockWishBot,
  mockWishMine,
  mockWishSummary,
  mockWorkerHealth,
  buildWish,
  buildWishReward,
  buildWishSlot,
  buildWishUsage,
  trendBursts,
  wishInstant,
  wishUlid,
} from '../support/mocks';

// ---------------------------------------------------------------------------
// UI/UX-audit harness: screenshots every route in 5 viewports, both locales
// and edge states (empty/error/long names), plus JSON metrics on horizontal
// overflow and touch-target sizes. Not part of the regular e2e suite — run on
// demand via playwright.audit.config.ts. Output: web/.audit-out/ (gitignored).
// ---------------------------------------------------------------------------

const OUT = path.resolve(__dirname, '../../.audit-out');

const VIEWPORTS = [
  // `pointerCoarse` matches what the viewport ships with, not what the runner defaults to:
  // Chromium under Playwright reports `(pointer: fine)` regardless of viewport size unless touch
  // emulation is switched on. `PointerModeService` (core/pointer/pointer-mode.service.ts) gates the
  // 7TV mass-delete write paths on exactly that media query, so an unemulated `mobile` run rendered
  // a state no phone ever produces -- 360px with a mouse. Everything from `tablet` up keeps a fine
  // pointer on purpose: those are real trackpad/mouse widths, not just "not mobile".
  { name: 'mobile', width: 360, height: 800, pointerCoarse: true },
  // `narrow` closes a real gap, not a hypothetical one: a fine pointer below 768px is a state real
  // users produce every day -- a desktop window at 200% browser zoom, a window snapped to half the
  // screen, a laptop with DevTools docked to one side -- none of which switch the OS pointer to
  // touch. Before this entry, every fine-pointer-only surface (`@if (!isCoarse() ...)`, gated by
  // PointerModeService the same way the mobile-vs-coarse fix above is) was measured only at 768px
  // and up, so nothing here ever caught an overflow anywhere below that width. That is exactly the
  // gap #91 fell into: the header button group in `usage-stats-grid` overflowed at a measured 503px
  // window, a plain desktop browser at less than half a 1080p screen, and the harness had no
  // viewport in that range to catch it. 480 sits below Tailwind's `sm` breakpoint (640), so this
  // measures the unprefixed, mobile-first layout under a mouse -- the same layout `mobile` sees,
  // minus the touch affordances -- rather than re-measuring `sm:` rules `tablet` already covers.
  // 480 is only a single sample of that whole sub-768px range, though: an overflow that starts
  // somewhere between 480 and 768 still passes here unnoticed. This viewport narrows the blind
  // spot, it does not close it.
  // A mouse at 360px: no phone produces it, but a squeezed desktop window does, and the fine-pointer
  // write surfaces (dock, assign dialog) never mount on `mobile`. Runs only the scenarios that opt
  // in with `includeMouseAt360` — not the whole matrix.
  { name: 'mobile-mouse', width: 360, height: 800, pointerCoarse: false },
  { name: 'narrow', width: 480, height: 800, pointerCoarse: false },
  { name: 'tablet', width: 768, height: 1024, pointerCoarse: false },
  // Two desktop cases, because one cannot cover both ends of the lg range.
  // `desktop-narrow` is lg at its tightest: 1024 is exactly Tailwind's lg breakpoint, so both atlas
  // pages open their 16rem sidecar while the shell's 80rem cap does not bind yet -- 992px of content,
  // the geometry in which the sheet is squeezed hardest and wrapping breaks first. It is also what
  // the old 1280 case measured back when the cap was 64rem, so its metrics stay comparable.
  // `desktop` is the capped state: wider than the cap on purpose, because at 1280 the 80rem column
  // (#93) would fill the viewport edge to edge and the state that actually ships would appear in no
  // scenario at all. 1536 is the operator's own screen (1080p at 125%). Raise it with the cap.
  { name: 'desktop-narrow', width: 1024, height: 900, pointerCoarse: false },
  { name: 'desktop', width: 1536, height: 900, pointerCoarse: false },
] as const;

// Theme is the fourth dimension of the matrix. Running it in full would double a run that is
// already minutes long and gets started by hand — so light is desktop-only, the same trade the
// `en` locale already makes. Layout breaks are theme-independent (colour changes no box sizes);
// what light actually needs checking for is contrast, and that is measured per state either way.
// In the wave that first ships a theme, drop the skip below and look at both sets of screenshots.
const THEMES = ['dark', 'light'] as const;

// 1x1 PNG stub so emote images from cdn.7tv.app never hit the network.
const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

async function stubSevenTvCdn(page: Page): Promise<void> {
  await page.route('**cdn.7tv.app/**', (route) =>
    route.fulfill({ status: 200, contentType: 'image/png', body: PNG_1X1 }),
  );
}

interface MyChannelsFlags {
  helixUnavailable?: boolean;
  reauthRequired?: boolean;
  sevenTvUnavailable?: boolean;
}

async function mockMyChannelsWithFlags(
  page: Page,
  channels: MockChannel[],
  flags: MyChannelsFlags = {},
): Promise<void> {
  await page.route('**/api/channels/mine', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        helixUnavailable: flags.helixUnavailable ?? false,
        reauthRequired: flags.reauthRequired ?? false,
        sevenTvUnavailable: flags.sevenTvUnavailable ?? false,
        channels: channels.map((c) => ({
          channelName: c.channelName,
          isBroadcaster: c.isBroadcaster ?? false,
          isModerator: c.isModerator ?? false,
          isSevenTvEditor: c.isSevenTvEditor ?? false,
          isTracked: c.isTracked ?? false,
          isBotActive: c.isBotActive ?? false,
          liveState: c.liveState ?? 'unknown',
        })),
        livePolledAtUtc: null,
      }),
    }),
  );
}

function json(route: Parameters<Parameters<Page['route']>[1]>[0], status: number, body: unknown) {
  return route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
}

// --- data builders ---------------------------------------------------------

const LONG_EMOTE = 'xXSuperMegaLangesEmoteMitVielZuLangemNamenXx';

function usageEmotes(count: number) {
  return Array.from({ length: count }, (_, i) => ({
    emoteId: `e${i + 1}`,
    emoteName: i === 1 ? LONG_EMOTE : i === 5 ? 'catJAMJAMJAMJAMJAMJAM' : `Emote${i + 1}PogU`,
    sevenTvEmoteId: `7tv-${i + 1}`,
    imageUrl: 'https://cdn.7tv.app/emote/stub/1x.webp',
    totalUseCount: Math.max(1, Math.round(98765 / (i + 1))),
  }));
}

/**
 * Daily curves for the sidecar sparkline, keyed by 7TV id like the real /series response. Only the emotes the
 * sidecar can land on need one — it opens on the busiest, which is `7tv-1` (`e1`).
 */
function usageSeries(): Record<string, [number, number][]> {
  return {
    '7tv-1': Array.from({ length: 18 }, (_, i) => [
      i * 1.5 + 1,
      40 + Math.round(90 * Math.sin(i / 2.2)),
    ])
      .filter(([, count]) => count > 0)
      .map(([day, count]) => [Math.round(day), count] as [number, number]),
    '7tv-2': [
      [3, 12],
      [4, 30],
      [11, 4],
    ],
  };
}

function voteSummaries(count: number) {
  return Array.from({ length: count }, (_, i) => ({
    id: i + 1,
    title:
      i === 0
        ? 'Frühjahrsputz 2026 — welche Emotes fliegen endgültig raus? (Community-Abstimmung, Runde 2)'
        : `Emote-Voting Runde ${i + 1}`,
    allowedVoterRoles: i % 2 === 0 ? 1 : 8,
    isActive: i < 3,
    startedAt: '2026-07-01T12:00:00Z',
    endedAt: i < 3 ? null : '2026-07-10T12:00:00Z',
    // Mixed ballot scopes: curated subsets and whole-set (null) sessions side by side.
    emoteCount: i % 3 === 0 ? null : 10 + i,
    // Second card carries the "hidden" badge next to the active one — the widest badge row.
    hideResultsUntilEnd: i === 1,
  }));
}

interface VoteResultsOptions {
  // false = the voter view: the server withholds usage entirely (null, not 0).
  withUsage?: boolean;
  // Marks the first two emotes as archived subset members ("no longer in the set" badge).
  withArchived?: boolean;
  voterCount?: number;
  count?: number;
  // A running secret-ballot session. 'voter' is what the server sends to non-managers: all three
  // tally fields null, so the cards render the "Ergebnis verborgen" line and the vote buttons lose
  // their counts. 'manager' keeps the numbers — the flag is set, but this viewer sees through it.
  hidden?: 'voter' | 'manager';
}

function voteResults(sessionId: number, isActive: boolean, options: VoteResultsOptions = {}) {
  const { withUsage = true, withArchived = false, voterCount = 25, count = 12, hidden } = options;
  const talliesWithheld = hidden === 'voter';
  return {
    sessionId,
    title:
      'Frühjahrsputz 2026 — welche Emotes fliegen endgültig raus? (Community-Abstimmung, Runde 2)',
    isActive,
    startedAt: '2026-07-01T12:00:00Z',
    endedAt: isActive ? null : '2026-07-10T12:00:00Z',
    voterCount,
    hideResultsUntilEnd: hidden !== undefined,
    // Backend order: ascending net score, delete candidates first (name order when withheld).
    emotes: usageEmotes(count).map((e, i): VoteSessionResult => ({
      ...e,
      totalUseCount: withUsage ? e.totalUseCount : null,
      keepVotes: talliesWithheld ? null : 2 + i * 4,
      deleteVotes: talliesWithheld ? null : 40 - i * 3,
      score: talliesWithheld ? null : -38 + i * 7,
      isArchived: withArchived && i < 2,
      // Same rule as e2e/support/mocks.ts's mockVoteSessionResults (~:1171): eligible defaults
      // to !isArchived. Left inline here rather than defaulted through `?? !isArchived` because
      // this fixture builds isArchived itself a line below rather than reading it off an input.
      eligible: !(withArchived && i < 2),
      myVote: i % 3 === 0 ? 1 : i % 3 === 1 ? 2 : null,
    })),
  };
}

function myVoteSessions(count: number) {
  return Array.from({ length: count }, (_, i) => ({
    sessionId: i + 1,
    title:
      i === 0
        ? 'Frühjahrsputz 2026 — welche Emotes fliegen endgültig raus? (Runde 2)'
        : `Voting Runde ${i + 1}`,
    channelName: i % 2 === 0 ? 'sensitron' : 'superlangertwitchchannelx',
    isActive: i < 2,
    startedAt: '2026-07-01T12:00:00Z',
    endedAt: i < 2 ? null : '2026-07-08T09:30:00Z',
    lastVotedAt: '2026-07-05T18:45:00Z',
  }));
}

// --- per-page mock bundles -------------------------------------------------

async function authedShell(page: Page): Promise<void> {
  await mockAuthMe(page, AUTH_USER);
  await mockWorkerHealth(page, 'connected');
}

/** Same shell, but the session is a global admin — unlocks the /admin area and its nav entry. */
async function adminShell(page: Page): Promise<void> {
  await mockAuthMe(page, { ...AUTH_USER, isGlobalAdmin: true });
  await mockWorkerHealth(page, 'connected');
}

/**
 * The dashboard endpoints of /admin/monitoring (activity series, rate-limit snapshot and 24 h
 * trend). Without them the page would render its error banners and the scenarios below would
 * measure those instead of the layout under audit.
 */
async function adminDashboard(
  page: Page,
  options: {
    activity?: Parameters<typeof mockAdminDashboardActivity>[1];
    rateLimits?: Parameters<typeof mockAdminRateLimits>[1];
    trend?: Parameters<typeof mockAdminRateLimitsTrend>[1];
    load?: Parameters<typeof mockAdminDashboardLoad>[1];
    logStatus?: Parameters<typeof mockAdminLogStatus>[1];
  } = {},
): Promise<void> {
  await mockAdminDashboardLoad(page, options.load);
  await mockAdminDashboardActivity(page, options.activity);
  await mockAdminRateLimits(page, options.rateLimits);
  await mockAdminRateLimitsTrend(page, options.trend);
  await mockAdminLogStatus(page, options.logStatus);
}

/** /admin/logs with every level, a long message, an exception and properties in the first rows. */
async function adminLogs(page: Page): Promise<void> {
  await adminShell(page);
  await mockAdminLogs(page, {
    entries: [
      buildLogEntry(10, {
        level: 'warn',
        category: 'EmotePurge.Worker.TwitchConnectionWatchdog',
        message: 'Twitch-Verbindung seit 912 s ohne Frame, Neuaufbau angestoßen (Quelle: watchdog)',
      }),
      buildLogEntry(9, {
        level: 'error',
        source: 'api',
        category: 'EmotePurge.Api.Endpoints.ChannelEndpoints',
        eventId: 1203,
        eventName: 'SevenTvSyncFailed',
        message: 'Sync of emote set 01HXYZABCDEF0123456789 for channel handofblood failed',
        hasException: true,
        exceptionType: 'System.Net.Http.HttpRequestException',
        properties: { channel: 'handofblood', attempt: 3, emoteSetId: '01HXYZABCDEF0123456789' },
      }),
      buildLogEntry(8, { level: 'crit', message: 'Flush failed five times in a row' }),
      ...Array.from({ length: 7 }, (_, i) => buildLogEntry(7 - i)),
    ],
    summary: { dropped: { total: 3, queueFull: 2, rejected: 1 } },
    exception:
      'System.Net.Http.HttpRequestException: Response status code does not indicate success: 429\n' +
      '   at EmotePurge.Infrastructure.SevenTv.SevenTvClient.GetEmoteSetAsync(String id, CancellationToken ct)\n' +
      '   at EmotePurge.Infrastructure.Services.EmoteSyncService.SyncAsync(Channel channel)',
  });
}

async function channelWorkspace(
  page: Page,
  overrides: Parameters<typeof mockChannelPermissions>[2] = {},
): Promise<void> {
  await mockChannelPermissions(page, 'sensitron', overrides);
  await mockChannelStatus(page, 'sensitron');
  await mockActiveEmoteSet(page, 'sensitron');
  await page.route(
    (url) => url.pathname === '/api/channels/sensitron/emotes/set-warning',
    (route) =>
      json(route, 200, {
        available: true,
        isOwnSet: true,
        otherTrackedChannelsSharingSet: [],
        otherModeratedChannelsSharingSet: [],
      }),
  );
}

function mockVoteList(page: Page, sessions: ReturnType<typeof voteSummaries>): Promise<void> {
  return page.route(
    (url) => url.pathname === '/api/channels/sensitron/vote-sessions',
    (route) => {
      const url = new URL(route.request().url());
      const p = Number(url.searchParams.get('page') ?? '1');
      const ps = Number(url.searchParams.get('pageSize') ?? '20');
      return json(route, 200, {
        items: sessions.slice((p - 1) * ps, p * ps),
        page: p,
        pageSize: ps,
        totalCount: sessions.length,
        totalPages: Math.max(1, Math.ceil(sessions.length / ps)),
      });
    },
  );
}

function mockVoteResults(
  page: Page,
  sessionId: number,
  isActive: boolean,
  options: VoteResultsOptions = {},
): Promise<void> {
  return page.route(
    (url) => url.pathname === `/api/channels/sensitron/vote-sessions/${sessionId}/results`,
    (route) => json(route, 200, voteResults(sessionId, isActive, options)),
  );
}

function mockMyVotings(page: Page, sessions: ReturnType<typeof myVoteSessions>): Promise<void> {
  return page.route(
    (url) => url.pathname === '/api/vote-sessions/mine',
    (route) => {
      const url = new URL(route.request().url());
      const p = Number(url.searchParams.get('page') ?? '1');
      const ps = Number(url.searchParams.get('pageSize') ?? '10');
      return json(route, 200, {
        items: sessions.slice((p - 1) * ps, p * ps),
        page: p,
        pageSize: ps,
        totalCount: sessions.length,
        totalPages: Math.max(1, Math.ceil(sessions.length / ps)),
      });
    },
  );
}

// --- scenarios -------------------------------------------------------------

const TYPICAL_CHANNELS: MockChannel[] = [
  { channelName: 'sensitron', isBroadcaster: true, isTracked: true, isBotActive: true },
  { channelName: 'handofblood', isModerator: true, isTracked: true, isBotActive: true },
  {
    channelName: 'superlangertwitchchannelx',
    isModerator: true,
    isTracked: true,
    isBotActive: false,
  },
  { channelName: 'untrackedbuddy', isSevenTvEditor: true, isTracked: false, isBotActive: false },
];

interface Scenario {
  slug: string;
  path: string;
  setup: (page: Page) => Promise<void>;
  /**
   * Runs after the page has settled, for states that only exist once something is opened. Popovers
   * were invisible to this harness until it had this hook — an overflowing dropdown panel is
   * exactly the kind of locale-dependent break the mobile viewport is here to catch.
   */
  afterLoad?: (page: Page) => Promise<void>;
  /**
   * Marks a scenario whose `afterLoad` drives a control that only renders behind
   * `!isCoarse()` — the 7TV write paths in the usage-stats header (`PointerModeService`,
   * core/pointer/pointer-mode.service.ts) are gated on `matchMedia('(pointer: coarse)')` because
   * there is no write token off a phone. Before the CDP pointer emulation above this file's
   * `mobile` viewport measured `(pointer: fine)` regardless of its 360px width, so these scenarios
   * used to "work" only because the harness itself was rendering a control no touch device ever
   * sees. Now that `mobile` actually reports `coarse`, that control never mounts, its `afterLoad`
   * never finds it and the test hangs to its timeout — correctly, because the state the scenario
   * describes does not exist on a coarse pointer.
   *
   * This is a pointer condition, not a width one: deliberately not a `skipViewports: ['mobile']`
   * list, so a future coarse-pointer viewport (a tablet in touch mode, say) is covered without
   * editing this file again. Skipping it does not shrink coverage — the scenario was never a real
   * mobile state to begin with, only an artifact of the harness's former pointer bug.
   */
  requiresFinePointer?: boolean;
  /** Also runs at the `mobile-mouse` viewport (360 px, fine pointer). */
  includeMouseAt360?: boolean;
  /** Emulates `prefers-reduced-motion: reduce` (in the same CDP call as pointer and colour scheme). */
  reducedMotion?: boolean;
  /**
   * Fails the case on any axe finding tagged WCAG 2.0/2.1 A or AA or WCAG 2.2 AA (`target-size`, 24 px) — the full rule set, not only
   * `color-contrast`. For pages whose spec demands an AA-clean audit (the admin log viewer, §9.8).
   */
  wcagAA?: boolean;
  /** Runs the light theme at every viewport, not only at `desktop` (spec §9.8 asks for both themes
   *  on the small and the large viewport). */
  lightEverywhere?: boolean;
  /**
   * Fails the case on any horizontal overflow or any interactive element past the right edge.
   * `horizontalOverflowPx` alone is blind to `position: fixed` surfaces (the action dock), whose
   * overhang never widens the document — `beyondRightEdge` sees them.
   */
  strictRightEdge?: boolean;
}

/** An alias at the server's limit's order of magnitude, one unbroken word like a real 7TV name. */
const LONG_WISH_ALIAS = 'PrachtvollerLangerWunschnameOhneLeerzeichenDerDieZeileAufDieProbeStellt1';
const LONG_REQUESTER = 'ein_sehr_langer_login_ab';

/**
 * The wish lists of the channel page with long names in all three sections (#485, plan T14): a due
 * wish, an approved and a failed one under "Handlungsbedarf"; running ones in and out of probation, one
 * permanent, one with a usage series; ended ones of every kind, one without a stored picture. With
 * `withoutImages` no wish carries an `imageUrl` (the picture rule falls back to the still).
 */
function wishAuditLists(options: { withoutImages?: boolean } = {}) {
  const image = options.withoutImages ? { imageUrl: null } : {};
  const open = [
    buildWish(1, {
      status: 'presented',
      statusReason: 'expired',
      alias: LONG_WISH_ALIAS,
      requesterLogin: LONG_REQUESTER,
      expiresAtUtc: wishInstant(-2),
      probationStartsAtUtc: wishInstant(-9),
      extensionCount: 3,
      ...image,
    }),
    buildWish(2, {
      status: 'approved',
      alias: 'GenehmigtUndBereit',
      requesterLogin: 'chatter',
      slotId: null,
      slotAddedAtUtc: null,
      startsAtUtc: null,
      probationStartsAtUtc: null,
      expiresAtUtc: null,
      ...image,
    }),
    buildWish(3, {
      status: 'failed',
      statusReason: 'alias_conflict',
      alias: `${LONG_WISH_ALIAS}Zwei`,
      slotId: null,
      slotAddedAtUtc: null,
      startsAtUtc: null,
      probationStartsAtUtc: null,
      expiresAtUtc: null,
      ...image,
    }),
  ];
  const running = [
    buildWish(4, {
      alias: LONG_WISH_ALIAS,
      requesterLogin: LONG_REQUESTER,
      probationStartsAtUtc: wishInstant(-1),
      expiresAtUtc: wishInstant(2),
      ...image,
    }),
    buildWish(5, { alias: 'Dauerhaft', permanent: true, expiresAtUtc: null, ...image }),
    buildWish(6, { alias: 'NochLangeDabei', ...image }),
  ];
  const ended = [
    buildWish(7, {
      status: 'removed',
      alias: LONG_WISH_ALIAS,
      slotId: null,
      endedAtUtc: wishInstant(-3),
      ...image,
    }),
    buildWish(8, { status: 'kept', alias: 'Behalten', endedAtUtc: wishInstant(-8), ...image }),
    buildWish(9, { status: 'closed', alias: 'Geschlossen', slotId: null, ...image }),
    buildWish(10, { status: 'surprise_status', alias: 'Unbekannt', ...image }),
  ];
  return { open, running, ended };
}

/**
 * Everything interactive inside the open dialog lies inside the viewport. The channel scenarios leave
 * `strictRightEdge` off (the scrolling tab bar trips it), so the dialogs check their own contents:
 * one unbroken long alias once pushed the whole entry list past the edge.
 */
async function assertDialogInsideViewport(page: Page): Promise<void> {
  const outside = await page.evaluate(() => {
    const width = window.innerWidth;
    return Array.from(
      document.querySelectorAll<HTMLElement>(
        '[role="dialog"] button, [role="dialog"] input, [role="dialog"] a',
      ),
    )
      .map((el) => ({
        text: (el.getAttribute('aria-label') || el.textContent || el.id).trim().slice(0, 40),
        right: Math.round(el.getBoundingClientRect().right),
      }))
      .filter((hit) => hit.right > width + 1)
      .map((hit) => `"${hit.text}" ends at ${hit.right} of ${width}`);
  });
  expect(outside, 'dialog contents past the right edge').toEqual([]);
}

/** A usage with a daily series, so the sparkline's row is the tallest the row gets. */
function wishAuditUsage(): Record<string, unknown> {
  const days = Array.from({ length: 7 }, (_, i) => ({
    date: new Date(Date.now() - (6 - i) * 86_400_000).toISOString().slice(0, 10),
    useCount: [2, 5, 0, 9, 14, 3, 11][i],
  }));
  return {
    ...buildWishUsage(44),
    rank: 12,
    rankOf: 340,
    coverageGap: true,
    daily: days,
  };
}

const LONG_TAG = 'Fuer-die-Halloween-Wochen-Auswahl-2026-xx';

const TAG_LIST = [
  { id: 7, name: LONG_TAG, entryCount: 24, inSetCount: 20 },
  { id: 8, name: 'Leer', entryCount: 0, inSetCount: 0 },
  { id: 9, name: 'Favoriten', entryCount: 12, inSetCount: 12 },
];

/** Entries of one tag: every sixth has left the set, the first carries a 40-character alias. */
function tagEntries(count: number) {
  return Array.from({ length: count }, (_, i) => ({
    sevenTvEmoteId: `7tv-${i + 1}`,
    alias: i === 0 ? 'xXSuperMegaLangerAliasMitVierzigZeichen' : `Emote${i + 1}PogU`,
    inSet: i % 6 !== 5,
    currentName: i % 6 === 5 ? `Renamed${i + 1}` : null,
  }));
}

/**
 * The tag routes with T-C's fields (#201 T-C): tag 7 is played in to the active set `set-1` with
 * 18 valid placements (every in-set entry among the first 20), its entries carry the placement
 * fields, and the registration/report routes of a clear-out answer — plus a 7TV behind
 * `7tv.io/v4/gql` that reads the set and accepts every REMOVE, so a clear-out can run to its end
 * and leave its settled run in the tags page's dock. Registered instead of `mockTags`/
 * `mockTagEntries` (whose answers predate the T-C fields).
 */
async function mockTagRuns(page: Page): Promise<void> {
  const entries = tagEntries(24).map((entry, i) => {
    const placed = entry.inSet && i < 20;
    return {
      ...entry,
      imageUrl: `https://cdn.7tv.app/emote/${entry.sevenTvEmoteId}/2x.webp`,
      placedByThisTag: placed,
      placedAtUtc: placed ? '2026-10-01T18:00:00Z' : null,
      placementOperationId: placed ? `rev-${i + 1}` : null,
      // One entry another active tag still needs: the dialog's "not proposed" block.
      heldByActiveTags: i === 1 ? [{ id: 9, name: 'Favoriten' }] : [],
      placedByOtherTags: [],
    };
  });
  const tags = TAG_LIST.map((tag) =>
    tag.id === 7
      ? { ...tag, placedCount: 18, active: true, activatedAtUtc: '2026-10-01T18:00:00Z' }
      : { ...tag, placedCount: 0, active: false, activatedAtUtc: null },
  );
  await page.route(
    (url) => url.pathname === '/api/channels/sensitron/tags',
    (route) => json(route, 200, { emoteSetId: 'set-1', isActiveSet: true, tags }),
  );
  await page.route(
    (url) => /^\/api\/channels\/sensitron\/tags\/\d+\/entries$/.test(url.pathname),
    (route) => {
      const id = Number(new URL(route.request().url()).pathname.split('/')[5]);
      return json(route, 200, {
        emoteSetId: 'set-1',
        isActiveSet: true,
        activationOperationId: id === 7 ? 'act-7' : null,
        entries: id === 7 ? entries : [],
      });
    },
  );
  await page.route(
    (url) => url.pathname === '/api/channels/sensitron/tags/7/operations',
    (route) => json(route, 200, { registeredAtUtc: '2026-10-05T10:00:00Z' }),
  );
  await page.route(
    (url) => url.pathname === '/api/channels/sensitron/tags/7/placements/removed',
    (route) =>
      json(route, 200, {
        replayed: false,
        deletedCount: 17,
        transferredCount: 1,
        droppedCount: 0,
        sweptCount: 0,
        deactivated: true,
      }),
  );
  await mockEmoteSetTargets(page, [
    {
      twitchChannelId: 'tw-sensitron',
      twitchLogin: 'sensitron',
      isOwnAccount: true,
      trackedChannelName: 'sensitron',
      activeEmoteSetId: 'set-1',
      sets: [{ id: 'set-1', name: 'Hauptset', isActive: true }],
    },
  ]);
  await mockSyncDeletedInSet(page, 'set-1');
  const live = entries.filter((entry) => entry.inSet);
  await mockSevenTvGql(page, (request) => {
    const kind = sevenTvGqlRequestKind(request);
    if (kind === 'removeEmote') {
      return {
        data: { emoteSets: { emoteSet: { removeEmote: { id: request.variables['emoteId'] } } } },
      };
    }
    const items = live.map((entry) => ({
      alias: entry.alias,
      emote: { id: entry.sevenTvEmoteId, defaultName: entry.alias },
    }));
    return {
      data: {
        emoteSets: { emoteSet: { emotes: { totalCount: items.length, pageCount: 1, items } } },
      },
    };
  });
}

const SCENARIOS: Scenario[] = [
  {
    slug: 'welcome',
    path: '/welcome',
    setup: async (page) => {
      await mockAuthMe(page, null);
      // Both true rather than mockLegalAvailability's own "nothing configured" default: this is
      // also the scenario that exercises the landing footer's link row with both legal links
      // actually present (Codex Sol review of #247, P2 — the row used to let an individual link's
      // label break mid-word here rather than wrapping as whole items; flex-wrap on that row is
      // what this scenario now guards against regressing).
      await mockLegalAvailability(page, { imprintAvailable: true, privacyAvailable: true });
    },
  },
  {
    slug: 'login',
    path: '/login',
    setup: async (page) => {
      await mockAuthMe(page, null);
      // Same reasoning as 'welcome' above: both true so this scenario actually renders (and
      // guards the wrapping of) the footer this page and app-shell.ts share the shape of.
      await mockLegalAvailability(page, { imprintAvailable: true, privacyAvailable: true });
    },
  },
  {
    // The retry page that stands in for a guarded page while /api/auth/me fails. A Retry-After
    // beyond the app's budget ends the attempt at once, so the scenario waits for nothing.
    slug: 'unavailable',
    path: '/my-votings',
    setup: async (page) => {
      await page.route('**/api/auth/me', (route) =>
        route.fulfill({ status: 429, headers: { 'Retry-After': '30' }, body: '' }),
      );
      await mockLegalAvailability(page, { imprintAvailable: true, privacyAvailable: true });
    },
  },
  {
    // Issue #247: reachable without login, before the Twitch OAuth redirect. Both documents
    // configured so the scenario also proves the footer's two links render correctly here. The
    // audit runs each scenario under both the 'de' and 'en' Playwright projects (browser locale,
    // not a runtime switch — see playwright.audit.config.ts), and LegalPage requests the document
    // in whichever language the browser starts in, so both languages need a real, non-fallback
    // mock or the 'en' project's screenshot would show the unrelated "not configured" empty state.
    slug: 'imprint',
    path: '/imprint',
    setup: async (page) => {
      await mockAuthMe(page, null);
      await mockLegalAvailability(page, { imprintAvailable: true, privacyAvailable: true });
      await mockLegalDocument(page, 'imprint', 'de', {
        html: '<h1>Impressum</h1><p>Max Mustermann, Musterstraße 1, 12345 Musterstadt.</p><p>Kontakt: max@example.invalid</p>',
      });
      await mockLegalDocument(page, 'imprint', 'en', {
        html: '<h1>Imprint</h1><p>Max Mustermann, Musterstraße 1, 12345 Musterstadt.</p><p>Contact: max@example.invalid</p>',
      });
    },
  },
  {
    // The German-fallback notice (no privacy.en.md on the operator's side), for the same reason
    // 'shell-both-warnings' above exists as its own scenario: a state the harness should keep
    // catching a regression in, not one that only happens to appear. The 'de' project pass shows
    // the ordinary case (a real German document, no banner); the 'en' pass is where the fallback
    // and its notice actually show — between the two projects, one scenario slug covers both.
    slug: 'privacy',
    path: '/privacy',
    setup: async (page) => {
      await mockAuthMe(page, null);
      await mockLegalAvailability(page, { imprintAvailable: true, privacyAvailable: true });
      const germanDocument = {
        html: '<h1>Datenschutzerklärung</h1><p>Wir erheben nur, was für den Betrieb notwendig ist.</p>',
      };
      await mockLegalDocument(page, 'privacy', 'de', germanDocument);
      await mockLegalDocument(page, 'privacy', 'en', { ...germanDocument, isGermanFallback: true });
    },
  },
  {
    // Contact form (docs/DECISIONS.md 2026-09-24, "contact form"): reachable without login, outside
    // the app shell, same reasoning as 'imprint'/'privacy' above. mockTurnstile stubs Cloudflare's
    // script so the widget actually renders in the screenshot instead of the harness either hanging
    // on a real network request or leaving an empty container.
    slug: 'contact',
    path: '/contact',
    setup: async (page) => {
      await mockAuthMe(page, null);
      await mockContactConfig(page);
      await mockTurnstile(page);
    },
  },
  {
    slug: 'overview-typical',
    path: '/',
    setup: async (page) => {
      await authedShell(page);
      await mockMyChannelsWithFlags(page, TYPICAL_CHANNELS);
      // Both true (departing from mockLegalAvailability's own "nothing configured" default): this
      // is one of the pages an operator's real footer-height complaint was reported against — a
      // handful of rows, shorter than most viewports, with the legal footer actually configured
      // and therefore visible. Exercises the AppShell sticky-footer layout together with real
      // content instead of only via the empty-state scenario below.
      await mockLegalAvailability(page, { imprintAvailable: true, privacyAvailable: true });
    },
  },
  {
    slug: 'overview-empty',
    path: '/',
    setup: async (page) => {
      await authedShell(page);
      await mockMyChannelsWithFlags(page, []);
      // See 'overview-typical' above — the shortest possible case of the same page.
      await mockLegalAvailability(page, { imprintAvailable: true, privacyAvailable: true });
    },
  },
  {
    // Both header warning *conditions* true at once — worker stale and the live-quota budget full
    // (issue #42). The expected picture is one badge, not two: this run is what established that a
    // single badge already truncates the wordmark to 3px at 360px, so the quota marker yields to
    // the worker one. Keeping the scenario is what stops a later change from quietly bringing the
    // second badge back.
    slug: 'shell-both-warnings',
    path: '/',
    setup: async (page) => {
      await mockAuthMe(page, AUTH_USER);
      await mockWorkerHealth(page, 'disconnected');
      await mockMyChannelsWithFlags(page, TYPICAL_CHANNELS);
      await mockLiveQuota(page, {
        openConnections: 6,
        maxPerSubscriber: 6,
        perSubscriberLimitReached: true,
      });
    },
    afterLoad: async (page) => {
      // The state only exists after a stream has been refused — that is what makes the app ask.
      await failLive(page);
      // The worker marker, not the quota one: waiting for the quota button here would be waiting
      // for the very thing this scenario exists to prove does *not* appear alongside it.
      await page.locator('header app-health-marker').waitFor();
    },
  },
  {
    // The quota explanation open. The panel hangs off a trigger in the *left* group, unlike every
    // other popover in the app, so the alignment that works for the account menu cannot be assumed
    // to work here — this is the scenario that decides it.
    slug: 'shell-live-quota-open',
    path: '/',
    setup: async (page) => {
      await mockAuthMe(page, AUTH_USER);
      await mockWorkerHealth(page, 'connected');
      await mockMyChannelsWithFlags(page, TYPICAL_CHANNELS);
      await mockLiveQuota(page, {
        openConnections: 6,
        maxPerSubscriber: 6,
        perSubscriberLimitReached: true,
      });
    },
    afterLoad: async (page) => {
      await failLive(page);
      await page.locator('header button:has(app-health-marker)').click();
    },
  },
  {
    // The account menu open — the only place theme and language can be changed, and the one panel
    // that hangs out of the header instead of out of a filter toolbar. The admin session because
    // that is the tallest the panel ever gets, which is what the clipping question is about.
    slug: 'account-menu-open',
    path: '/',
    setup: async (page) => {
      await adminShell(page);
      await mockMyChannelsWithFlags(page, TYPICAL_CHANNELS);
    },
    afterLoad: async (page) => {
      await page.locator('header [aria-haspopup="dialog"]').click();
    },
  },
  {
    // The same panel one level down. Its own shot because this is where theme and language live
    // now, and a scenario that only ever sees the root would leave both controls unmeasured.
    slug: 'account-menu-preferences',
    path: '/',
    setup: async (page) => {
      await adminShell(page);
      await mockMyChannelsWithFlags(page, TYPICAL_CHANNELS);
    },
    afterLoad: async (page) => {
      await page.locator('header [aria-haspopup="dialog"]').click();
      // By shape, not by label — this harness runs de and en, and "Einstellungen"/"Settings" would
      // pass in one and fail in the other. The preferences row is the only button in the panel
      // carrying an icon; Logout has none and the admin entry is a link.
      await page.locator('app-popover button:has(svg)').click();
    },
  },
  {
    // The one state in which the header says anything about the worker at all. Worth a shot of its
    // own precisely because it is rare: at 360px the warning shares the bar with the wordmark and
    // the account-menu trigger, and nothing else in the app ever puts a third thing in that row.
    slug: 'overview-worker-stale',
    path: '/',
    setup: async (page) => {
      await mockAuthMe(page, AUTH_USER);
      await mockWorkerHealth(page, 'stale');
      await mockMyChannelsWithFlags(page, TYPICAL_CHANNELS);
    },
  },
  {
    // The wishes link with a count next to "Abstimmungen" while a header badge stands (#485, F4,
    // AK44): the fullest the header row gets. Step 2 shows the bare count below sm and word plus
    // count from sm on. The worker warning because it is the longer of the two badges in both
    // locales; a two-digit count because it is wider than one. The document metrics cannot see an
    // element that an ancestor clips, so afterLoad checks the fit explicitly (assertHeaderFits).
    // Operator decision 2026-11-19 (DECISIONS (z), option B): below `sm` the count gives way while a
    // badge stands, so this state shows no wishes link at 360 px (nothing may be overlapped); from
    // `sm` on the link stays and must fit.
    slug: 'shell-wishes-count-badge',
    path: '/',
    setup: async (page) => {
      await mockAuthMe(page, AUTH_USER);
      await mockWorkerHealth(page, 'stale');
      await mockWishSummary(page, 12);
      await mockMyChannelsWithFlags(page, TYPICAL_CHANNELS);
    },
    afterLoad: async (page) => {
      // Attached, not visible: below sm the link is in the DOM but yields to the badge.
      await page.locator('header a[href="/my-wishes"]').waitFor({ state: 'attached' });
      await page.locator('header app-health-marker').waitFor();
      await assertHeaderFits(page, 'shell-wishes-count-badge', { badge: true });
    },
  },
  {
    // The same count without a badge: the everyday case of the header with the wishes link.
    slug: 'shell-wishes-count',
    path: '/',
    setup: async (page) => {
      await mockAuthMe(page, AUTH_USER);
      await mockWorkerHealth(page, 'connected');
      await mockWishSummary(page, 12);
      await mockMyChannelsWithFlags(page, TYPICAL_CHANNELS);
    },
    afterLoad: async (page) => {
      await page.locator('header a[href="/my-wishes"]').waitFor();
      await assertHeaderFits(page, 'shell-wishes-count', { badge: false });
    },
  },
  {
    // The channel's wish page with long names in all three sections (#485, plan T14): the ended list
    // opened, a usage series on two rows, a wish of a status the client does not know. The 360 px
    // mouse viewport because the fine-pointer row carries the 7TV buttons a phone never shows.
    // No `strictRightEdge` on the channel scenarios: the tab bar scrolls sideways on purpose
    // (`overflow-x-auto`), and with six tabs its last links lie past the edge of a 360 px screen.
    slug: 'wishes-page',
    path: '/channels/sensitron/wishes',
    includeMouseAt360: true,
    setup: async (page) => {
      await authedShell(page);
      await channelWorkspace(page, { wishesEnabled: true });
      const backend = await mockWishBackend(page, 'sensitron', wishAuditLists());
      backend.usage.set(1, wishAuditUsage());
      backend.usage.set(4, wishAuditUsage());
    },
    afterLoad: async (page) => {
      await page.locator('#wishes-ended-title button').click();
      await page
        .locator('section[aria-labelledby="wishes-ended-title"] [data-wish-id="7"]')
        .waitFor();
    },
  },
  {
    // No wish carries a stored picture and the reader asked for reduced motion: the rows ask for the
    // still alone (and the plate stays empty where it is not there). Fails on any request for a
    // rendition that can move.
    slug: 'wishes-page-no-images',
    path: '/channels/sensitron/wishes',
    reducedMotion: true,
    setup: async (page) => {
      await authedShell(page);
      await channelWorkspace(page, { wishesEnabled: true });
      await mockWishBackend(page, 'sensitron', wishAuditLists({ withoutImages: true }));
      const asked: string[] = [];
      (page as Page & { wishImageRequests?: string[] }).wishImageRequests = asked;
      await page.route('**cdn.7tv.app/**', (route) => {
        asked.push(route.request().url());
        return route.fallback();
      });
    },
    afterLoad: async (page) => {
      await page.locator('[data-wish-id="1"]').waitFor();
      const asked = (page as Page & { wishImageRequests?: string[] }).wishImageRequests ?? [];
      expect(asked.length).toBeGreaterThan(0);
      expect(asked.filter((url) => !url.endsWith('_static.webp'))).toEqual([]);
    },
  },
  {
    // "Meine Wünsche": both groups, a long alias, a long channel name, the requester-less and the
    // requester rows.
    slug: 'my-wishes',
    path: '/my-wishes',
    strictRightEdge: true,
    setup: async (page) => {
      await authedShell(page);
      await mockWishSummary(page, 3);
      const lists = wishAuditLists();
      await mockWishMine(page, [
        ...lists.open.map((wish) => ({ channelName: 'superlangertwitchchannelx', wish })),
        ...lists.running.slice(0, 2).map((wish) => ({ channelName: 'handofblood', wish })),
      ]);
    },
  },
  {
    // The settings tab with both sections: the wish block above the backfill, the bot hint shown.
    slug: 'channel-settings-wishes',
    path: '/channels/sensitron/settings',
    setup: async (page) => {
      await authedShell(page);
      await channelWorkspace(page, { wishesEnabled: true, chatLogBackfillEnabled: true });
      await mockBackfillStatus(page, 'sensitron');
      await mockChannelEmoteSetList(page, 'sensitron', {
        activeEmoteSetId: 'set-active',
        sets: [{ id: 'set-active', name: 'Normal' }],
      });
      await mockWishBackend(page, 'sensitron', { settings: { botModeEnabled: true } });
    },
  },
  {
    // The bot block of the settings tab, three states (#488, K5): activation offered, a request
    // still pending, and bot mode on with its switch-off. The dialog's consent step follows below.
    slug: 'channel-settings-bot-offered',
    path: '/channels/sensitron/settings',
    setup: async (page) => {
      await authedShell(page);
      await channelWorkspace(page, { wishesEnabled: true, wishBotModeAvailable: true });
      await mockWishBackend(page, 'sensitron');
      await mockWishBot(page, 'sensitron');
    },
  },
  {
    slug: 'channel-settings-bot-pending',
    path: '/channels/sensitron/settings',
    setup: async (page) => {
      await authedShell(page);
      await channelWorkspace(page, { wishesEnabled: true, wishBotModeAvailable: true });
      await mockWishBackend(page, 'sensitron');
      await mockWishBot(page, 'sensitron', {
        activationPending: true,
        activationRequestedAtUtc: '2026-11-29T10:00:00.123456Z',
      });
    },
  },
  {
    slug: 'channel-settings-bot-active',
    path: '/channels/sensitron/settings',
    setup: async (page) => {
      await authedShell(page);
      await channelWorkspace(page, { wishesEnabled: true, wishBotModeAvailable: true });
      await mockWishBackend(page, 'sensitron', { settings: { botModeEnabled: true } });
      await mockWishBot(page, 'sensitron', {
        enabled: true,
        mode: 'bot',
        activatedByLogin: 'sensitron',
        activatedAtUtc: '2026-11-29T10:00:00.123456Z',
      });
    },
  },
  {
    // The activation dialog at its consent step: the three statements, the box, the buttons.
    slug: 'wish-bot-activate-dialog',
    path: '/channels/sensitron/settings',
    setup: async (page) => {
      await authedShell(page);
      await channelWorkspace(page, { wishesEnabled: true, wishBotModeAvailable: true });
      await mockWishBackend(page, 'sensitron');
      await mockWishBot(page, 'sensitron');
    },
    afterLoad: async (page) => {
      await page.getByRole('button', { name: /Bot-Modus aktivieren|Activate bot mode/ }).click();
      await page.getByRole('dialog').waitFor();
    },
  },
  {
    // The same block with its field error showing (a lead of 31).
    slug: 'channel-settings-wishes-invalid',
    path: '/channels/sensitron/settings',
    setup: async (page) => {
      await authedShell(page);
      await channelWorkspace(page, { wishesEnabled: true, chatLogBackfillEnabled: false });
      await mockWishBackend(page, 'sensitron');
    },
    afterLoad: async (page) => {
      const lead = page.locator('#wish-settings-lead');
      await lead.fill('31');
      await lead.blur();
      await page.locator('#wish-settings-lead-error').waitFor();
    },
  },
  {
    // The work list of captured wishes (#486, plan T14): one open wish per hint, one without a hint,
    // long redeemed texts (markup, a link, an unbroken word) and a long reward label, next to a
    // running wish that came from the chat. The 360 px mouse viewport carries the 7TV buttons.
    slug: 'wishes-pending',
    path: '/channels/sensitron/wishes',
    includeMouseAt360: true,
    setup: async (page) => {
      await authedShell(page);
      await channelWorkspace(page, { wishesEnabled: true, wishCaptureEnabled: true });
      const pending = (id: number, overrides: Record<string, unknown>) =>
        buildWish(id, {
          status: 'pending',
          source: 'irc',
          linkOrigin: null,
          sevenTvEmoteId: '',
          emoteName: '',
          alias: '',
          approvedAtUtc: null,
          startsAtUtc: null,
          probationStartsAtUtc: null,
          expiresAtUtc: null,
          slotId: null,
          slotAddedAtUtc: null,
          imageUrl: null,
          requesterLogin: LONG_REQUESTER,
          rewardLabel:
            'Ein Wunsch-Emote für den Kanal, aber mit einem sehr langen Namen der Belohnung',
          matchKind: 'name',
          ...overrides,
        });
      await mockWishBackend(page, 'sensitron', {
        open: [
          pending(1, {
            requestText: 'catJAM bitte!',
            requestedName: 'catJAM',
            createdAtUtc: wishInstant(-1),
          }),
          pending(2, {
            statusReason: 'unparsed',
            matchKind: 'none',
            requestedName: null,
            requestText:
              `<b>das Emote</b> mit dem Frosch https://example.org/frosch ${LONG_WISH_ALIAS} `.repeat(
                4,
              ),
            createdAtUtc: wishInstant(-5),
          }),
          pending(3, {
            statusReason: 'ambiguous_match',
            requestText: LONG_WISH_ALIAS,
            requestedName: LONG_WISH_ALIAS,
          }),
          pending(4, {
            statusReason: 'already_in_set',
            requestText: 'peepoHappy',
            requestedName: 'peepoHappy',
          }),
          pending(5, {
            statusReason: 'already_running',
            sevenTvEmoteId: wishUlid('R5'),
            matchKind: 'link',
            requestText: `7tv.app/emotes/${wishUlid('R5')} pls`,
            requestedName: null,
            createdAtUtc: wishInstant(-3),
          }),
          buildWish(6, {
            status: 'presented',
            statusReason: 'expired',
            alias: 'Faellig',
            expiresAtUtc: wishInstant(-2),
            probationStartsAtUtc: wishInstant(-9),
          }),
        ],
        running: [buildWish(7, { source: 'irc', linkOrigin: 'auto', alias: LONG_WISH_ALIAS })],
      });
    },
  },
  {
    // The reward block of the settings tab while learning: a candidate with a long text and login,
    // two learned rewards (one paused, one with a long label), the gaps list opened.
    slug: 'wish-rewards-learning',
    path: '/channels/sensitron/settings',
    setup: async (page) => {
      await authedShell(page);
      await channelWorkspace(page, {
        wishesEnabled: true,
        wishCaptureEnabled: true,
        chatLogBackfillEnabled: false,
      });
      await mockWishBackend(page, 'sensitron', {
        rewards: {
          rewards: [
            buildWishReward(1, {
              label:
                'Ein Wunsch-Emote für den Kanal, aber mit einem sehr langen Namen der Belohnung',
              lastRedemptionSeenAtUtc: wishInstant(-1),
            }),
            buildWishReward(2, { label: 'Pausiert', isActive: false }),
          ],
          learning: {
            sessionId: 'session-a',
            startedAtUtc: wishInstant(0),
            expiresAtUtc: new Date(Date.now() + 8 * 60_000).toISOString(),
            candidate: {
              candidateId: 'candidate-1',
              text: `https://7tv.app/emotes/${wishUlid('C1')} ${LONG_WISH_ALIAS} `.repeat(3),
              login: LONG_REQUESTER,
              seenAtUtc: wishInstant(0),
            },
          },
          gaps: [
            { fromUtc: wishInstant(-1), toUtc: wishInstant(-0.9), reason: 'disconnect' },
            { fromUtc: wishInstant(-3), toUtc: wishInstant(-2.8), reason: 'worker_restart' },
          ],
        },
      });
    },
    afterLoad: async (page) => {
      await page.locator('app-wish-rewards-section').getByText('Pausiert').first().waitFor();
      await page.getByRole('button', { name: /Erfassungslücken|Capture gaps/ }).click();
    },
  },
  {
    // "Nachtragen" with a long found name and the "already in the set" notice and its way on.
    slug: 'wishes-entry-dialog',
    path: '/channels/sensitron/wishes',
    includeMouseAt360: true,
    setup: async (page) => {
      await authedShell(page);
      await channelWorkspace(page, { wishesEnabled: true });
      const backend = await mockWishBackend(page, 'sensitron');
      backend.onCommand = (call) =>
        call.kind === 'create'
          ? {
              status: 409,
              body: {
                errorCode: 'wish_emote_already_in_set',
                slotIds: ['slot-1'],
                wishId: null,
              },
            }
          : undefined;
      await mockSevenTvEmoteReads(page, { [wishUlid('D1')]: { name: LONG_WISH_ALIAS } });
    },
    afterLoad: async (page) => {
      await page.locator('app-channel-wishes-page button').first().click();
      await page.locator('#wish-entry-emote').fill(`https://7tv.app/emotes/${wishUlid('D1')}`);
      await expect(page.locator('#wish-entry-alias')).toHaveValue(LONG_WISH_ALIAS);
      await page.locator('button[dialog-actions]').last().click();
      await page.locator('app-notice-banner').first().waitFor();
      await assertDialogInsideViewport(page);
    },
  },
  {
    // "Bestand übernehmen": a free entry, a link entry and the three locked kinds, long aliases.
    slug: 'wishes-adopt-dialog',
    path: '/channels/sensitron/wishes',
    includeMouseAt360: true,
    setup: async (page) => {
      await authedShell(page);
      await channelWorkspace(page, { wishesEnabled: true });
      await mockWishBackend(page, 'sensitron', {
        slots: [
          buildWishSlot('slot-free', { alias: LONG_WISH_ALIAS }),
          buildWishSlot('slot-link', {
            alias: 'WirdVerknuepft',
            runningWishId: 2,
            runningWishAdoptable: true,
          }),
          buildWishSlot('slot-held', { alias: 'Vergeben', heldByWishId: 4 }),
          buildWishSlot('slot-elsewhere', {
            alias: `${LONG_WISH_ALIAS}Zwei`,
            runningWishId: 6,
            runningWishAdoptable: false,
          }),
          buildWishSlot('slot-undated', { alias: 'OhneDatum', addedAtUtc: null }),
        ],
        ...wishAuditLists(),
      });
    },
    afterLoad: async (page) => {
      await page.locator('app-channel-wishes-page button').nth(1).click();
      await page.locator('#wish-adopt-entry-slot-free').check();
      await page.locator('#wish-adopt-duration').waitFor();
      await assertDialogInsideViewport(page);
    },
  },
  {
    slug: 'overview-reauth',
    path: '/',
    setup: async (page) => {
      await authedShell(page);
      await mockMyChannelsWithFlags(page, TYPICAL_CHANNELS, { reauthRequired: true });
    },
  },
  {
    slug: 'overview-helix-down',
    path: '/',
    setup: async (page) => {
      await authedShell(page);
      await mockMyChannelsWithFlags(page, [], { helixUnavailable: true });
    },
  },
  {
    slug: 'overview-worker-down',
    path: '/',
    setup: async (page) => {
      await mockAuthMe(page, AUTH_USER);
      await mockWorkerHealth(page, 'disconnected');
      await mockMyChannelsWithFlags(page, TYPICAL_CHANNELS);
    },
  },
  // The global channel list moved out of the overview into /admin/channels — these three replace the
  // former `overview-admin` scenario.
  {
    slug: 'admin-monitoring',
    path: '/admin/monitoring',
    wcagAA: true,
    lightEverywhere: true,
    setup: async (page) => {
      await adminShell(page);
      await mockAdminHealth(page);
      await mockAdminRoster(page);
      await adminDashboard(page);
    },
  },
  {
    slug: 'admin-monitoring-degraded',
    path: '/admin/monitoring',
    setup: async (page) => {
      await adminShell(page);
      await mockAdminHealth(page, {
        status: 'stale',
        isConnected: false,
        secondsSinceLastMessage: 4212,
        sevenTv: { status: 'disconnected', connected: false, unacknowledgedCount: 3 },
        flush: { consecutiveFailures: 5, pendingEmoteCount: 1843 },
      });
      // The roster's own degraded shape: deficits on both transports, so the card renders its
      // banners and deficit lists rather than the all-green layout.
      await mockAdminRoster(page, {
        trackedChannelCount: 24,
        joinHealthStatus: 'failing',
        missingIntent: [
          { channelName: 'sensitron', waitingSeconds: 900, overdue: true },
          { channelName: 'olaf_olaf_son', waitingSeconds: 40, overdue: false },
        ],
        missingFromSevenTv: ['sensitron'],
      });
      await adminDashboard(page, {
        rateLimits: { telemetryAvailable: false },
        trend: { telemetryAvailable: false },
      });
    },
  },
  {
    // Both capacity bars in their early-warning band (86 % subscriptions, 90 % of our own channel
    // cap, 72 / 80): the amber fills plus their mandatory text lines and the roster's log link are a
    // distinct page state the happy path and the degraded scenario never reach.
    slug: 'admin-monitoring-near-capacity',
    path: '/admin/monitoring',
    setup: async (page) => {
      await adminShell(page);
      await mockAdminHealth(page, {
        sevenTv: { desiredSubscriptionCount: 430, desiredChannelCount: 215 },
      });
      await mockAdminRoster(page, { trackedChannelCount: 72, maxActiveChannels: 80 });
      await adminDashboard(page);
    },
  },
  {
    // Rejections everywhere: the longest German policy and provider names, the acute badge, and a
    // 1,440-point trend with a local series plus three provider series (a text legend).
    slug: 'admin-monitoring-rejections',
    path: '/admin/monitoring',
    setup: async (page) => {
      await adminShell(page);
      await mockAdminHealth(page);
      await mockAdminRoster(page, { trackedChannelCount: 62 });
      await adminDashboard(page, {
        activity: { value: (index) => (index % 11 === 0 ? null : 30 + ((index * 7) % 40)) },
        rateLimits: {
          policies: [
            {
              name: 'TrackedEmoteSetPreview',
              acceptedLast24Hours: 12_480,
              rejectedLast24Hours: 3_207,
              rejectedLastMinute: 14,
            },
            { name: 'ForeignEmoteLookup', acceptedLast24Hours: 900, rejectedLast24Hours: 31 },
            { name: 'InteractiveRead', acceptedLast24Hours: 0, rejectedLast24Hours: 1 },
          ],
          providers: [
            {
              providerName: 'seventv',
              callSource: 'seventv-foreign-preview',
              rateLimitedLast24Hours: 212,
              rateLimitedLastMinute: 3,
            },
            { providerName: 'twitch', callSource: 'twitch-auth', rateLimitedLast24Hours: 4 },
          ],
        },
        trend: {
          localRejections: trendBursts(9),
          providers: [
            {
              providerName: 'seventv',
              callSource: 'seventv-foreign-preview',
              rateLimited: trendBursts(3),
            },
            { providerName: 'twitch', callSource: 'twitch-auth', rateLimited: trendBursts(1) },
            {
              providerName: 'seventv',
              callSource: 'seventv-leaderboard',
              rateLimited: trendBursts(2),
            },
          ],
        },
      });
    },
  },
  {
    // No samples at all, in 24 h and in the hourly history: the section's empty state, no range menu.
    slug: 'admin-monitoring-load-empty',
    path: '/admin/monitoring',
    setup: async (page) => {
      await adminShell(page);
      await mockAdminHealth(page);
      await mockAdminRoster(page);
      await adminDashboard(page, { load: { buckets: { '24h': 0, '13mo': 0 } } });
    },
  },
  {
    // The default range with its full 289 raw buckets: eleven charts, the rate-limit series on the
    // same axis below them (bursts, so that chart draws something).
    slug: 'admin-monitoring-load-24h',
    path: '/admin/monitoring',
    setup: async (page) => {
      await adminShell(page);
      await mockAdminHealth(page);
      await mockAdminRoster(page);
      await adminDashboard(page, {
        load: { buckets: { '24h': 289 } },
        trend: { localRejections: trendBursts(5) },
      });
    },
  },
  {
    // 13 months of daily hourly-rollup buckets (397) with gaps: hourly titles, perBucket workload,
    // the quota chart with its "no quota in hourly values" note, the rate-limit series hidden.
    slug: 'admin-monitoring-load-13mo',
    path: '/admin/monitoring',
    setup: async (page) => {
      await adminShell(page);
      await mockAdminHealth(page);
      await mockAdminRoster(page);
      await adminDashboard(page, {
        load: {
          buckets: { '13mo': 397 },
          gap: (index) => (index >= 120 && index < 131) || index === 250 || index === 251,
        },
        trend: { localRejections: trendBursts(5) },
      });
    },
    afterLoad: async (page) => {
      await page
        .getByRole('radiogroup', { name: /Lastzeitraum|Load range/ })
        .getByRole('radio', { name: /13 Monate|13 months/ })
        .click();
      await page.waitForLoadState('networkidle');
      await page.waitForTimeout(400);
    },
  },
  {
    // The errors row at its widest: a warning count with two reasons, one of them a stalled source.
    slug: 'admin-monitoring-log-errors-incomplete',
    path: '/admin/monitoring',
    wcagAA: true,
    lightEverywhere: true,
    setup: async (page) => {
      await adminShell(page);
      await mockAdminHealth(page);
      await mockAdminRoster(page);
      await adminDashboard(page, {
        logStatus: {
          sources: [
            {
              source: 'api',
              state: 'healthy',
              instanceId: 'a1b2c3d4',
              startedUtc: '2026-10-13T20:00:00Z',
              lastFlushUtc: '2026-10-14T11:59:30Z',
            },
            {
              source: 'worker',
              state: 'stale',
              instanceId: 'e5f6a7b8',
              startedUtc: '2026-10-13T20:00:00Z',
              lastFlushUtc: '2026-10-14T11:41:00Z',
            },
          ],
          coverage24h: { complete: false, recordedErrors: 3, incompleteSince: [] },
          retention: { oldestEntryUtc: '2026-10-05T12:00:00Z', overdue: true },
        },
      });
    },
  },
  {
    slug: 'admin-monitoring-telemetry-down',
    path: '/admin/monitoring',
    setup: async (page) => {
      await adminShell(page);
      await mockAdminHealth(page);
      await mockAdminRoster(page);
      await adminDashboard(page, {
        activity: { value: () => null },
        rateLimits: { telemetryAvailable: false },
        trend: { telemetryAvailable: false },
      });
    },
  },
  {
    slug: 'admin-channel-detail',
    path: '/admin/channels/handofblood',
    setup: async (page) => {
      await adminShell(page);
      await mockAdminChannelDetail(
        page,
        {
          channelName: 'handofblood',
          twitchChannelId: '4711',
          emoteCount: 903,
          archivedEmoteCount: 17,
          lastSyncedAtUtc: '2026-08-01T11:59:00Z',
          lastInventoryChangeUtc: '2026-05-01T09:00:00Z',
          activeEmoteSetId: '01HSET',
          activeEmoteSetCapacity: 1000,
        },
        { channel: null },
      );
    },
  },
  {
    slug: 'admin-channels',
    path: '/admin/channels',
    setup: async (page) => {
      await adminShell(page);
      await mockAdminChannelList(
        page,
        Array.from({ length: 10 }, (_, i) => ({
          channelName: i === 3 ? 'superlangertwitchchannelx' : `channel${i + 1}`,
          isBotActive: i % 3 !== 0,
          emoteCount: 87 * (i + 1),
          archivedEmoteCount: 3 * i,
          activeVoteSessionCount: i % 4 === 0 ? 1 : 0,
          voteSessionCount: i % 2,
          lastSyncedAtUtc: i === 5 ? null : '2026-07-31T11:45:00Z',
        })),
      );
    },
  },
  {
    slug: 'admin-channels-empty',
    path: '/admin/channels',
    setup: async (page) => {
      await adminShell(page);
      await mockAdminChannelList(page, []);
    },
  },
  {
    slug: 'admin-users',
    path: '/admin/users',
    setup: async (page) => {
      await adminShell(page);
      await mockAdminUsers(
        page,
        Array.from({ length: 25 }, (_, i) => ({
          twitchUserId: String(1000 + i),
          twitchUsername: i === 3 ? 'superlangertwitchusernamex' : `user${i + 1}`,
          displayName: i === 3 ? 'SuperLangerTwitchUsernameX' : `User${i + 1}`,
          hasRefreshToken: i % 3 !== 0,
          sessionsValidFromUtc: i % 5 === 0 ? '2026-07-30T10:00:00Z' : null,
          twitchAccessTokenExpiresAtUtc: i % 3 !== 0 ? '2026-07-31T16:00:00Z' : null,
          twitchTokenScopes: i % 3 !== 0 ? 'user:read:email moderation:read' : null,
        })),
      );
    },
  },
  {
    slug: 'admin-audit-log',
    path: '/admin/audit-log',
    setup: async (page) => {
      await adminShell(page);
      await mockAuditLog(
        page,
        {
          1: Array.from({ length: 25 }, (_, i) => ({
            id: 100 - i,
            action: [
              'channel.join',
              'channel.leave',
              'channel.purge',
              'voteSession.create',
              'tag.create',
              'tag.rename',
              'tag.delete',
            ][i % 7],
            channelName: i % 3 === 0 ? 'superlangertwitchchannelx' : 'sensitron',
            targetType: i % 7 === 3 ? 'VoteSession' : i % 7 >= 4 ? 'emoteTag' : 'Channel',
            targetId: String(i + 1),
          })),
        },
        63,
      );
    },
  },
  // The admin log viewer (spec §9.8): the page as it loads, the facet sheet open (below lg the facets
  // sit behind "Filter"; from lg on they are the left column, so the state is the page itself) and
  // one row unfolded with its exception and properties.
  {
    slug: 'admin-logs',
    path: '/admin/logs',
    setup: adminLogs,
    wcagAA: true,
    lightEverywhere: true,
  },
  {
    slug: 'admin-logs-facets-open',
    path: '/admin/logs',
    setup: adminLogs,
    wcagAA: true,
    lightEverywhere: true,
    afterLoad: async (page) => {
      const open = page.getByRole('button', { name: /^(Filter|Filters)$/ });
      if (await open.isVisible()) {
        await open.click();
        await page.getByRole('dialog').waitFor();
      }
    },
  },
  {
    slug: 'admin-logs-row-expanded',
    path: '/admin/logs',
    setup: adminLogs,
    wcagAA: true,
    lightEverywhere: true,
    afterLoad: async (page) => {
      await page.locator('[data-log-id="9"] button').first().click();
      await page.locator('[data-log-id="9"] pre').waitFor();
    },
  },
  {
    slug: 'my-votings-list',
    path: '/my-votings',
    setup: async (page) => {
      await authedShell(page);
      await mockMyVotings(page, myVoteSessions(23));
      // See 'overview-typical' above — the other page the operator's footer-height report named.
      await mockLegalAvailability(page, { imprintAvailable: true, privacyAvailable: true });
    },
  },
  {
    slug: 'my-votings-empty',
    path: '/my-votings',
    setup: async (page) => {
      await authedShell(page);
      await mockMyVotings(page, []);
      await mockLegalAvailability(page, { imprintAvailable: true, privacyAvailable: true });
    },
  },
  {
    slug: 'usage-stats-grid',
    path: '/channels/sensitron/usage-stats',
    setup: async (page) => {
      await authedShell(page);
      await channelWorkspace(page);
      await mockUsageTotals(page, 'sensitron', usageEmotes(24));
      // The sidecar's curve is only visible from lg upwards, so this shows up in the desktop shots
      // and is correctly absent from the mobile ones.
      await mockUsageChannelSeries(page, 'sensitron', usageSeries(), [2, 3, 4, 9, 10, 15, 16]);
    },
  },
  {
    // The fixed action dock (.app-dock) against the shell's sticky footer at once (fix/footer-
    // placement): the dock is position: fixed to the viewport bottom regardless of scroll, and the
    // footer's own sticky-footer layout can put it in that exact strip on a page short enough to
    // reach the viewport's bottom edge — see DockClearanceService (core/layout/) for the fix. Only
    // eight emotes rather than the usual 24, so the page itself stays well short of every viewport
    // in the matrix and the "short page" case this exists to cover is the one actually measured.
    slug: 'usage-stats-dock',
    path: '/channels/sensitron/usage-stats',
    requiresFinePointer: true,
    setup: async (page) => {
      await authedShell(page);
      await channelWorkspace(page);
      await mockUsageTotals(page, 'sensitron', usageEmotes(8));
      await mockLegalAvailability(page, { imprintAvailable: true, privacyAvailable: true });
    },
    afterLoad: async (page) => {
      await page.getByRole('button', { name: /^Emote1PogU ·/ }).click();
      await page.locator('.app-dock').waitFor();
    },
  },
  {
    // A set with a real never-used band — the group the whole page exists to find, and until now
    // the one no shot contained. usageEmotes() never produces a zero, so the tail is spliced on
    // here. Also the case that shows whether a band of identical cells still reads as "unused"
    // after they lost their separate plate on 2026-08-06.
    slug: 'usage-stats-dead-band',
    path: '/channels/sensitron/usage-stats',
    setup: async (page) => {
      await authedShell(page);
      await channelWorkspace(page);
      await mockUsageTotals(page, 'sensitron', [
        ...usageEmotes(10),
        ...Array.from({ length: 14 }, (_, i) => ({
          emoteId: `d${i + 1}`,
          emoteName: `Dead${i + 1}Emote`,
          sevenTvEmoteId: `7tv-d${i + 1}`,
          imageUrl: 'https://cdn.7tv.app/emote/stub/1x.webp',
          totalUseCount: 0,
        })),
      ]);
      await mockUsageChannelSeries(page, 'sensitron', usageSeries(), [2, 3, 4, 9, 10, 15, 16]);
    },
  },
  {
    // The date-range menu open on its custom entry: the widest the panel ever gets, and the state
    // its trigger-less predecessor never had a screenshot of.
    slug: 'usage-stats-range-menu',
    path: '/channels/sensitron/usage-stats',
    setup: async (page) => {
      await authedShell(page);
      await channelWorkspace(page);
      await mockUsageTotals(page, 'sensitron', usageEmotes(24));
    },
    afterLoad: async (page) => {
      // Locale-independent handles: the label is translated, these are not. Both are scoped to the
      // menu component, because neither handle is unique on this page: the account-menu trigger in
      // the header carries the same aria-haspopup and comes first in the DOM, and the last radio
      // belongs to the sort control — which sits *behind* the open panel and cannot be clicked.
      const rangeMenu = page.locator('app-date-range-menu');
      await rangeMenu.locator('[aria-haspopup="dialog"]').click();
      await rangeMenu.getByRole('radio').last().click();
    },
  },
  {
    // The A6/#91 import path in its refusal state: a protocol whose set is in none of the caller's
    // target lists (#253: the file names the target, the target list checks it) renders the error
    // banner inside the import dialog's file step, under the sort list and the file control (§1.1's
    // body order) — deterministic (no token prompt, no further dialog).
    slug: 'usage-stats-restore-import-error',
    path: '/channels/sensitron/usage-stats',
    requiresFinePointer: true,
    setup: async (page) => {
      await authedShell(page);
      await channelWorkspace(page);
      await mockActiveEmoteSet(page, 'sensitron');
      await mockUsageTotals(page, 'sensitron', usageEmotes(8));
      await mockEmoteSetTargets(page, [
        { twitchChannelId: 'own-1', twitchLogin: 'sensitron', isOwnAccount: true, sets: [] },
      ]);
    },
    afterLoad: async (page) => {
      // The file control now lives inside the import dialog (#91, #147), not directly on the page,
      // so the trigger has to be opened first — same position-based handle as the
      // import-target-dialog scenario above, `.nth(2)` because the import trigger sits after export
      // and transfer — and since #147 the file source has to be picked in the dialog's first step.
      await page.locator('main header button').nth(2).click();
      await page.locator('#app-dialog-title').waitFor();
      // "Aus einer Datei" / "From a file" (import.source.file.label) — no shared substring, so
      // both languages need to be in the pattern, unlike the export trigger above.
      await page
        .getByRole('dialog')
        .getByRole('button', { name: /^(Aus einer Datei|From a file)/ })
        .click();

      const foreignProtocol = JSON.stringify({
        source: 'emotepurge',
        kind: 'purge-run',
        formatVersion: 1,
        exportedAt: '2026-08-02T10:00:00Z',
        channelName: 'handofblood',
        withheld: [],
        meta: {
          emoteSetId: 'set-1',
          startedAt: '2026-08-02T10:00:00Z',
          finishedAt: '2026-08-02T10:05:00Z',
          counts: { requested: 1, succeeded: 1, failed: 0, cancelled: 0 },
        },
        rows: [
          {
            emoteId: 'i1',
            sevenTvEmoteId: '7tv-1',
            name: 'PogU',
            status: 'done',
            errorMessage: null,
          },
        ],
      });
      // The input stays a hidden native <input type="file"> inside the open dialog (plan §1.1) —
      // setInputFiles works on it directly regardless of visibility.
      await page.locator('input[type="file"]').setInputFiles({
        name: 'emotepurge_handofblood_purge.json',
        mimeType: 'application/json',
        buffer: Buffer.from(foreignProtocol, 'utf-8'),
      });
      await page.getByRole('alert').waitFor();
    },
  },
  {
    // The import dialog's first step (#147): the source rows. Each row is a two-line label, and the
    // German hints are the longest strings in the dialog — §12 flags exactly that as the most
    // common wrap break.
    slug: 'usage-stats-import-source-dialog',
    path: '/channels/sensitron/usage-stats',
    requiresFinePointer: true,
    setup: async (page) => {
      await authedShell(page);
      await channelWorkspace(page);
      await mockActiveEmoteSet(page, 'sensitron');
      await mockUsageTotals(page, 'sensitron', usageEmotes(8));
    },
    afterLoad: async (page) => {
      // Same position-based handle as the scenario above: export, transfer, then this trigger.
      await page.locator('main header button').nth(2).click();
      await page.locator('#app-dialog-title').waitFor();
    },
  },
  {
    // The file step (#91) in its starting state: sort list, file control, no error yet. Its own
    // scenario because the list holds the longest new strings the cutover introduced (three
    // full-sentence-length entries) and §12 flags longer German strings as the most common wrap
    // break — the starting state otherwise has no screenshot of its own at all.
    slug: 'usage-stats-file-import-dialog',
    path: '/channels/sensitron/usage-stats',
    requiresFinePointer: true,
    setup: async (page) => {
      await authedShell(page);
      await channelWorkspace(page);
      await mockActiveEmoteSet(page, 'sensitron');
      await mockUsageTotals(page, 'sensitron', usageEmotes(8));
    },
    afterLoad: async (page) => {
      await page.locator('main header button').nth(2).click();
      await page.locator('#app-dialog-title').waitFor();
      // "Aus einer Datei" / "From a file" (import.source.file.label) — no shared substring, so
      // both languages need to be in the pattern, unlike the export trigger above.
      await page
        .getByRole('dialog')
        .getByRole('button', { name: /^(Aus einer Datei|From a file)/ })
        .click();
    },
  },
  {
    // The drilldown dialog with a real series: sparkline, peak line and the stats grid.
    slug: 'usage-stats-drilldown',
    path: '/channels/sensitron/usage-stats',
    setup: async (page) => {
      await authedShell(page);
      await channelWorkspace(page);
      await mockUsageTotals(page, 'sensitron', usageEmotes(24));
      await mockUsageDaily(page, 'sensitron', [
        { date: '2026-07-02', useCount: 4 },
        { date: '2026-07-05', useCount: 19 },
        { date: '2026-07-06', useCount: 7 },
        { date: '2026-07-12', useCount: 11 },
      ]);
    },
    afterLoad: async (page) => {
      // Locale-independent handle: the emote name is part of the button's aria-label in both
      // languages, and Emote1PogU sorts first (highest mocked usage). The :not([aria-pressed])
      // is what tells the sidecar's details trigger apart from the atlas sprite of the same
      // emote — the sprite rebuild added that second match and `.first()` had been landing on it.
      await page.locator('[aria-label*="Emote1PogU"]:not([aria-pressed])').first().click();
      await page.locator('#app-dialog-title').waitFor();
    },
  },
  {
    // The same dialog on an emote without any usage — the empty state is its own layout.
    slug: 'usage-stats-drilldown-empty',
    path: '/channels/sensitron/usage-stats',
    setup: async (page) => {
      await authedShell(page);
      await channelWorkspace(page);
      await mockUsageTotals(page, 'sensitron', usageEmotes(24));
      await mockUsageDaily(page, 'sensitron', []);
    },
    afterLoad: async (page) => {
      await page.locator('[aria-label*="Emote1PogU"]:not([aria-pressed])').first().click();
      await page.locator('#app-dialog-title').waitFor();
    },
  },
  {
    // The overview's two-line row shape below sm. The long "not tracked yet" sentence is the branch
    // that used to drop the whole right-hand group onto a second, right-aligned line and wrap again
    // inside it; German is 26 % longer than English, so this is the locale that shows it.
    slug: 'overview-narrow-rows',
    path: '/channels',
    setup: async (page) => {
      await authedShell(page);
      // TYPICAL_CHANNELS carries 'untrackedbuddy' — the one row that hits the notTrackedYet branch
      // this case exists to show; without it the fetch would go unmocked and the screenshot would
      // just be an error banner.
      await mockMyChannelsWithFlags(page, TYPICAL_CHANNELS);
    },
  },
  {
    // The export dialog is a page state of its own: the purpose-sorted option group (#141, three
    // two-line rows here — the third only because channelWorkspace gives sensitron an active set),
    // row count and (elsewhere) the withheld-columns notice all render only here.
    slug: 'usage-stats-export-dialog',
    path: '/channels/sensitron/usage-stats',
    setup: async (page) => {
      await authedShell(page);
      await channelWorkspace(page);
      await mockUsageTotals(page, 'sensitron', usageEmotes(24));
    },
    afterLoad: async (page) => {
      // Locale-independent handle: the visible label is translated, the aria-label key is not
      // unique — the export trigger sits in the header action row next to the refresh button.
      await page
        .getByRole('button', { name: /export/i })
        .first()
        .click();
      await page.locator('#app-dialog-title').waitFor();
    },
  },
  {
    // The push flow's first step (#72, K3): the target picker, opened without a grid selection so
    // the scope radiogroup does not render and every visible row is the implied scope. One tracked,
    // one untracked (disabled with its hint) channel is the state the picker is in most often — the
    // file destination moved to the export dialog (#141), see `usage-stats-export-dialog` above.
    slug: 'usage-stats-import-target-dialog',
    path: '/channels/sensitron/usage-stats',
    requiresFinePointer: true,
    setup: async (page) => {
      await authedShell(page);
      await channelWorkspace(page);
      await mockUsageTotals(page, 'sensitron', usageEmotes(24));
      await mockMyChannelsWithFlags(page, [
        ...TYPICAL_CHANNELS,
        { channelName: 'aatrociity', isSevenTvEditor: true, isTracked: true },
      ]);
      // The picker's own data source since K2 (spec 6.2, same mock the confirm-dialog scenario
      // below uses) — stale since then, because this scenario predates K2 and was never updated:
      // without it the picker's target-loading request 404s against the route mock and the dialog
      // renders its load-failed banner instead of the radio group the screenshot is meant to show.
      await mockEmoteSetTargets(page, [
        {
          twitchChannelId: 'aatrociity-id',
          twitchLogin: 'aatrociity',
          trackedChannelName: 'aatrociity',
          activeEmoteSetId: 'target-set',
          sets: [{ id: 'target-set', name: 'Main', isActive: true }],
        },
      ]);
    },
    afterLoad: async (page) => {
      // Locale-independent handle: the visible label is translated ("Übertragen" / "Transfer")
      // with no shared word and no aria-label of its own, unlike the export trigger next
      // to it — so this goes by position in the header action row instead (export, then import,
      // then the file-import trigger "Importieren" / "Import" (#91, `.nth(2)` below),
      // then refresh; see usage-stats-page.html). Scoped to `main` because the app shell has its
      // own top-level `<header>` (the account menu) — an unscoped `header button` counts that one
      // first and silently opens the export dialog instead.
      await page.locator('main header button').nth(1).click();
      await page.locator('#app-dialog-title').waitFor();
      // The target radio group loads async off the mock above; without waiting for it the
      // screenshot can still land on the loading skeleton depending on timing.
      await page.getByRole('radio', { name: /^Main/ }).waitFor();
    },
  },
  {
    // The confirmation step, past the picker: origin, target, an already-present row and a name
    // collision — the two findings that make a copy differ from the naive "N emotes copied" reading
    // (R8/T5's row-order contract).
    slug: 'usage-stats-import-confirm-dialog',
    path: '/channels/sensitron/usage-stats',
    requiresFinePointer: true,
    setup: async (page) => {
      await authedShell(page);
      await channelWorkspace(page);
      await mockUsageTotals(page, 'sensitron', usageEmotes(24));
      await mockMyChannelsWithFlags(page, [
        ...TYPICAL_CHANNELS,
        { channelName: 'aatrociity', isSevenTvEditor: true, isTracked: true },
      ]);
      // The picker's own data source since K2 (spec 6.2) — replaces the pre-K2 assumption that
      // `/api/channels/mine` above was enough to open it on. `target-set` is both this account's
      // active set and the one `mockActiveEmoteSet`/`mockSetWarning`/`mockEmoteList` below already
      // answer for, so picking it below stays on the "chosen set is the account's active one" fast
      // path (spec 8.6 fourth bullet, AK 36) the same way this scenario always has.
      await mockEmoteSetTargets(page, [
        {
          twitchChannelId: 'aatrociity-id',
          twitchLogin: 'aatrociity',
          trackedChannelName: 'aatrociity',
          activeEmoteSetId: 'target-set',
          sets: [{ id: 'target-set', name: 'Main', isActive: true }],
        },
      ]);
      await mockActiveEmoteSet(page, 'aatrociity', 'target-set', {
        capacity: 1000,
        occupiedSlots: 3,
      });
      await mockSetWarning(page, 'aatrociity');
      await mockEmoteList(page, 'aatrociity', [
        { sevenTvEmoteId: '7tv-1', name: 'Emote1PogU' },
        { sevenTvEmoteId: 'target-99', name: 'Emote3PogU' },
      ]);
    },
    afterLoad: async (page) => {
      // See the target-dialog scenario above for why this goes by position, not by label, and for
      // why it is scoped to `main`.
      await page.locator('main header button').nth(1).click();
      const picker = page.getByRole('dialog');
      // Every set is its own radio since addendum 39 (#217) — there is no more merged
      // "#aatrociity" account-header radio to check. The set's own name ("Main", from the mock
      // above) is not translated, so a prefix match on it stays locale-independent the same way the
      // old channel-login match was — unlike its "(aktiv)"/"(active)" suffix, which this regex
      // deliberately does not pin down.
      await picker.getByRole('radio', { name: /^Main/ }).check();
      await picker.locator('[dialog-actions]').last().click();
      // The target load starts async and the dialog opens on its loading skeleton (R8). Waiting on
      // the resolve-collisions trigger (an element id, present only once `ready()` is true AND the
      // mocked target actually collides, which Emote3PogU/target-99 above always does) is what
      // actually proves the confirm dialog has filled in rather than still showing its skeleton —
      // unlike a wait on the raw set id text, the header now shows the set's resolved NAME ("Main")
      // once a picker choice carries one, so the id itself never appears.
      await page.locator('#import-confirm-resolve-nameCollision').waitFor();
    },
  },
  {
    // The confirm dialog's second step (#230): the per-row resolution table for the one name
    // collision the mock below already produces (Emote3PogU/7tv-3 colliding with a different
    // target id, same data as usage-stats-import-confirm-dialog above — one step further, not a
    // new fixture). No coarse-pointer variant exists for this step at all (every 7TV write path is
    // behind `!isCoarse()`), which is what `requiresFinePointer` below is for.
    slug: 'usage-stats-import-resolve-step',
    path: '/channels/sensitron/usage-stats',
    requiresFinePointer: true,
    setup: async (page) => {
      await authedShell(page);
      await channelWorkspace(page);
      await mockUsageTotals(page, 'sensitron', usageEmotes(24));
      await mockMyChannelsWithFlags(page, [
        ...TYPICAL_CHANNELS,
        { channelName: 'aatrociity', isSevenTvEditor: true, isTracked: true },
      ]);
      await mockEmoteSetTargets(page, [
        {
          twitchChannelId: 'aatrociity-id',
          twitchLogin: 'aatrociity',
          trackedChannelName: 'aatrociity',
          activeEmoteSetId: 'target-set',
          sets: [{ id: 'target-set', name: 'Main', isActive: true }],
        },
      ]);
      await mockActiveEmoteSet(page, 'aatrociity', 'target-set', {
        capacity: 1000,
        occupiedSlots: 3,
      });
      await mockSetWarning(page, 'aatrociity');
      await mockEmoteList(page, 'aatrociity', [
        { sevenTvEmoteId: '7tv-1', name: 'Emote1PogU' },
        { sevenTvEmoteId: 'target-99', name: 'Emote3PogU' },
      ]);
    },
    afterLoad: async (page) => {
      // Same opening sequence as usage-stats-import-confirm-dialog above (position-based header
      // click, unnamed-radio-by-prefix, last dialog-actions element). The resolve-collisions
      // trigger below both proves the confirm dialog has filled in (it only renders once `ready()`
      // is true, same reasoning as that scenario's own wait) and is the very element this scenario
      // exists to open — an element id, not a translated label, same reason as everywhere else in
      // this file that needs to work under both locale projects.
      await page.locator('main header button').nth(1).click();
      const picker = page.getByRole('dialog');
      await picker.getByRole('radio', { name: /^Main/ }).check();
      await picker.locator('[dialog-actions]').last().click();
      await page.locator('#import-confirm-resolve-nameCollision').click();
      await page.locator('[data-resolve-index="0"]').waitFor();

      // AK 22 (plan §0.1, docs/plans/Plan-230-Namenskonflikte.md): since the resolution step has no
      // coarse-pointer variant, its 360 px requirement means a squeezed DESKTOP window with a
      // mouse — not the matrix's own 'mobile' viewport, which is coarse and this scenario never
      // reaches (requiresFinePointer above). Resizing within the already fine-pointer-emulated
      // viewport reproduces exactly that state. Pinned once — at the 'desktop-narrow' matrix cell,
      // dark theme only (light only runs at 'desktop') — rather than redundantly at every fine
      // viewport this afterLoad also runs at.
      const original = page.viewportSize();
      if (original?.width === 1024) {
        await page.setViewportSize({ width: 360, height: original.height });
        await page.waitForTimeout(50);
        const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
        expect(
          scrollWidth,
          'AK 22: no horizontal scroll inside the dialog pane at 360px',
        ).toBeLessThanOrEqual(360);
        // Rows stack source over target below the step's own narrow threshold (760px content
        // width, comfortably crossed at 360px viewport) — read geometrically (the target block
        // starts at or below the source block's bottom edge) rather than off a CSS class, which a
        // redesign could rename without the layout itself changing.
        const row = page.locator('[data-resolve-index="0"] > div');
        const sourceBox = await row.locator('> div').nth(0).boundingBox();
        const targetBox = await row.locator('> div').nth(1).boundingBox();
        if (sourceBox && targetBox) {
          expect(
            targetBox.y,
            'AK 22: rows stack source over target at 360px',
          ).toBeGreaterThanOrEqual(sourceBox.y + sourceBox.height - 2);
        }
        await page.setViewportSize(original);
        await page.waitForTimeout(50);
      }

      // Row-height fix: the side-by-side layout's fixed row height must track its rendered
      // content — no big empty band below it — and the content must sit vertically centred, not
      // pinned to the top. Checked once at the 'desktop' matrix cell (1536px, side-by-side layout
      // there, both themes) rather than at every wide viewport this afterLoad also runs at. This
      // row is untouched (the default `skip` decision), so its own content is only the 40px sprite
      // — the row's fixed height still has to leave room for the tallest a row here ever gets, so
      // some gap is structural to a virtualized list's one-height-fits-all row and not itself a
      // defect. That budget (`ROW_WIDE_PX`, import-conflict-resolution-step.ts) grew 120 -> 136 in
      // #268's own P2 fix round and stayed there through #268's own clipping-at-narrow-widths
      // follow-up, which re-measured the wide layout's own worst case at 110px content — an
      // untracked target's bracketed "replace" disabled reason, plus a checked rename whose typed
      // alias collides (aliasHeldByTarget) and its field error, all built around one unbreakable
      // ~50-char name — comfortably inside 136, so the wide budget itself didn't move again. A
      // plain skip row's own structural gap is therefore 136 - 40 = 96px; 104 (96 + an 8px margin,
      // the same margin family that component's own doc comment uses) catches a gross regression
      // without failing on that now-larger, but still entirely structural, slack.
      if (original?.width === 1536) {
        const row = page.locator('[data-resolve-index="0"]');
        const rowBox = await row.boundingBox();
        const contentBox = await row.locator('> div').first().boundingBox();
        if (rowBox && contentBox) {
          expect(
            rowBox.height - contentBox.height,
            'row-height fix: no large empty band below the content in the side-by-side layout',
          ).toBeLessThan(104);
          const topGap = contentBox.y - rowBox.y;
          const bottomGap = rowBox.y + rowBox.height - (contentBox.y + contentBox.height);
          expect(
            Math.abs(topGap - bottomGap),
            'row-height fix: content is vertically centred, not top-aligned',
          ).toBeLessThan(4);
        }
      }
    },
  },
  {
    slug: 'usage-stats-empty',
    path: '/channels/sensitron/usage-stats',
    setup: async (page) => {
      await authedShell(page);
      await channelWorkspace(page);
      await mockUsageTotals(page, 'sensitron', []);
    },
  },
  {
    slug: 'usage-stats-error',
    path: '/channels/sensitron/usage-stats',
    setup: async (page) => {
      await authedShell(page);
      await channelWorkspace(page);
      await page.route(
        (url) => url.pathname === '/api/channels/sensitron/usage-stats/totals',
        (route) => json(route, 500, { error: 'boom' }),
      );
    },
  },
  {
    slug: 'usage-stats-shared-set',
    path: '/channels/sensitron/usage-stats',
    setup: async (page) => {
      await authedShell(page);
      await mockChannelPermissions(page, 'sensitron');
      await mockChannelStatus(page, 'sensitron');
      await mockActiveEmoteSet(page, 'sensitron');
      await page.route(
        (url) => url.pathname === '/api/channels/sensitron/emotes/set-warning',
        (route) =>
          json(route, 200, {
            available: true,
            isOwnSet: false,
            otherTrackedChannelsSharingSet: ['handofblood', 'superlangertwitchchannelx'],
            otherModeratedChannelsSharingSet: ['handofblood'],
          }),
      );
      await mockUsageTotals(page, 'sensitron', usageEmotes(8));
    },
  },
  {
    slug: 'usage-stats-viewer-only',
    path: '/channels/sensitron/usage-stats',
    setup: async (page) => {
      await authedShell(page);
      await channelWorkspace(page, { canManage: false });
      await mockUsageTotals(page, 'sensitron', usageEmotes(8));
    },
  },
  {
    slug: 'channel-activity',
    path: '/channels/sensitron/activity',
    setup: async (page) => {
      await authedShell(page);
      await channelWorkspace(page);
      await mockChannelAuditLog(page, 'sensitron', {
        1: Array.from({ length: 25 }, (_, i) => ({
          id: 100 - i,
          // The three tag actions carry id-only details the server projects to no detail line.
          action: [
            'channel.join',
            'channel.resync',
            'voteSession.delete',
            'emotes.syncDeleted',
            'tag.create',
            'tag.rename',
            'tag.delete',
          ][i % 7],
          actorLogin: i % 2 === 0 ? 'sensitron' : 'averylongmoderatorname',
          detail:
            i % 7 === 2
              ? { kind: 'title', count: null, text: 'Sommer-Purge 2026' }
              : i % 7 === 3
                ? { kind: 'emoteCount', count: 128, text: null }
                : null,
        })),
      });
    },
  },
  {
    slug: 'channel-activity-empty',
    path: '/channels/sensitron/activity',
    setup: async (page) => {
      await authedShell(page);
      await channelWorkspace(page);
      await mockChannelAuditLog(page, 'sensitron', { 1: [] });
    },
  },
  {
    slug: 'vote-list',
    path: '/channels/sensitron/vote-sessions',
    setup: async (page) => {
      await authedShell(page);
      await channelWorkspace(page);
      await mockVoteList(page, voteSummaries(23));
    },
  },
  {
    slug: 'vote-list-empty',
    path: '/channels/sensitron/vote-sessions',
    setup: async (page) => {
      await authedShell(page);
      await channelWorkspace(page);
      await mockVoteList(page, []);
    },
  },
  {
    slug: 'vote-list-voter-only',
    path: '/channels/sensitron/vote-sessions',
    setup: async (page) => {
      await authedShell(page);
      await channelWorkspace(page, { canManage: false });
      await mockVoteList(page, voteSummaries(5));
    },
  },
  {
    slug: 'vote-detail-active',
    path: '/channels/sensitron/vote-sessions/5',
    setup: async (page) => {
      await authedShell(page);
      await channelWorkspace(page);
      await mockVoteResults(page, 5, true);
    },
  },
  {
    slug: 'vote-detail-ended',
    path: '/channels/sensitron/vote-sessions/5',
    setup: async (page) => {
      await authedShell(page);
      await channelWorkspace(page);
      await mockVoteResults(page, 5, false);
    },
  },
  {
    // The card without its usage line: the results endpoint reports TotalUseCount as null to
    // everyone but managers, so a voter sees the score alone — and the usage filters disappear
    // with the data.
    slug: 'vote-detail-voter-only',
    path: '/channels/sensitron/vote-sessions/5',
    setup: async (page) => {
      await authedShell(page);
      await channelWorkspace(page, { canManage: false });
      await mockVoteResults(page, 5, true, { withUsage: false });
    },
  },
  {
    // Running secret ballot as a voter sees it: no tallies on the cards, the info banner naming
    // the reason, own votes still marked. The h-44 card contract has to survive the swapped
    // score line and the vote buttons losing their counts.
    slug: 'vote-detail-hidden-voter',
    path: '/channels/sensitron/vote-sessions/5',
    setup: async (page) => {
      await authedShell(page);
      await channelWorkspace(page, { canManage: false });
      await mockVoteResults(page, 5, true, { withUsage: false, hidden: 'voter' });
    },
  },
  {
    // Same session as a manager: numbers visible, plus the banner saying the voters can't see them.
    slug: 'vote-detail-hidden-manager',
    path: '/channels/sensitron/vote-sessions/5',
    setup: async (page) => {
      await authedShell(page);
      await channelWorkspace(page);
      await mockVoteResults(page, 5, true, { hidden: 'manager' });
    },
  },
  {
    // Curated subset ballot: short enough (10 < FILTER_TOOLBAR_MIN_EMOTES) that the filter
    // toolbar disappears, with two archived members carrying the amber badge and disabled
    // vote buttons.
    slug: 'vote-detail-subset-archived',
    path: '/channels/sensitron/vote-sessions/5',
    setup: async (page) => {
      await authedShell(page);
      await channelWorkspace(page);
      await mockVoteResults(page, 5, true, { withArchived: true, count: 10 });
    },
  },
  {
    // Thin participation: the info banner qualifies the numbers as not-a-verdict-yet.
    slug: 'vote-detail-low-participation',
    path: '/channels/sensitron/vote-sessions/5',
    setup: async (page) => {
      await authedShell(page);
      await channelWorkspace(page);
      await mockVoteResults(page, 5, false, { voterCount: 3 });
    },
  },
  {
    // The tags page (#201, spec 9.4): list and detail side by side from lg, drilldown below. Long
    // names on both sides (a 40-character tag, a 40-character alias), entries that left the set
    // (void plate + dimmed sprite + "today: ..." line), and the deep link `?tag=` that opens the
    // detail on narrow viewports as well.
    slug: 'tags-page-list-detail',
    strictRightEdge: true,
    path: '/channels/sensitron/tags?tag=7',
    setup: async (page) => {
      await authedShell(page);
      await channelWorkspace(page);
      await mockTags(page, 'sensitron', TAG_LIST);
      await mockTagEntries(page, 'sensitron', 7, tagEntries(24));
      await mockLegalAvailability(page, { imprintAvailable: true, privacyAvailable: true });
    },
  },
  {
    // The tags page with one entry marked (#201, spec 7.0a/E17): the small dock in the flow carries
    // "Remove from '...' (n)" with a 40-character tag name -- appButton is nowrap, so the whole
    // label used to push the page past a 360px viewport under a fine pointer. Fine pointer only
    // (the dock's write buttons do not exist on a coarse one).
    slug: 'tags-page-marked',
    includeMouseAt360: true,
    strictRightEdge: true,
    requiresFinePointer: true,
    path: '/channels/sensitron/tags?tag=7',
    setup: async (page) => {
      await authedShell(page);
      await channelWorkspace(page);
      await mockTags(page, 'sensitron', TAG_LIST);
      await mockTagEntries(page, 'sensitron', 7, tagEntries(24));
      await mockLegalAvailability(page, { imprintAvailable: true, privacyAvailable: true });
    },
    afterLoad: async (page) => {
      await page
        .getByRole('button', { name: /Emote2PogU/ })
        .first()
        .click();
      await page.getByRole('button', { name: /^(Auswahl aufheben|Clear selection)/ }).waitFor();
    },
  },
  {
    // The list alone on the drilldown viewports (no `?tag=`): every tag row, long name truncating.
    slug: 'tags-page-list',
    strictRightEdge: true,
    path: '/channels/sensitron/tags',
    setup: async (page) => {
      await authedShell(page);
      await channelWorkspace(page);
      await mockTags(page, 'sensitron', TAG_LIST);
      await mockTagEntries(page, 'sensitron', 7, tagEntries(24));
    },
  },
  {
    // More than VIRTUALIZE_ABOVE (200) entries: the window-scrolled virtual viewport path.
    slug: 'tags-page-virtualized',
    strictRightEdge: true,
    path: '/channels/sensitron/tags?tag=7',
    setup: async (page) => {
      await authedShell(page);
      await channelWorkspace(page);
      await mockTags(page, 'sensitron', [{ ...TAG_LIST[0], entryCount: 250, inSetCount: 230 }]);
      await mockTagEntries(page, 'sensitron', 7, tagEntries(250));
    },
  },
  {
    // A tag without entries: the detail's own empty state beside a populated list.
    slug: 'tags-page-tag-empty',
    strictRightEdge: true,
    path: '/channels/sensitron/tags?tag=8',
    setup: async (page) => {
      await authedShell(page);
      await channelWorkspace(page);
      await mockTags(page, 'sensitron', TAG_LIST);
      await mockTagEntries(page, 'sensitron', 8, []);
    },
  },
  {
    // No tag at all: the page's empty state with its way to the usage grid.
    slug: 'tags-page-empty',
    strictRightEdge: true,
    path: '/channels/sensitron/tags',
    setup: async (page) => {
      await authedShell(page);
      await channelWorkspace(page);
      await mockTags(page, 'sensitron', []);
    },
  },
  {
    // The filter row with the tag select chosen (#201, spec 9.2): the select alone (no summary, no run
    // buttons) and, with one emote marked, the dock's
    // "Remove from '...' (n)" carrying a 40-character tag name — the longest label the dock gets.
    // Fine pointer only: the dock's write buttons do not exist on a coarse one.
    slug: 'usage-filter-with-tag',
    includeMouseAt360: true,
    strictRightEdge: true,
    path: '/channels/sensitron/usage-stats',
    requiresFinePointer: true,
    setup: async (page) => {
      await authedShell(page);
      await channelWorkspace(page);
      await mockUsageTotals(page, 'sensitron', usageEmotes(24));
      await mockTags(page, 'sensitron', TAG_LIST);
      await mockTagEntries(page, 'sensitron', 7, tagEntries(3));
      await mockLegalAvailability(page, { imprintAvailable: true, privacyAvailable: true });
    },
    afterLoad: async (page) => {
      // The select's name is "Tag" in both locales.
      await page.getByRole('combobox', { name: /^Tag$/ }).selectOption('7');
      await page.getByRole('button', { name: /^Emote1PogU ·/ }).click();
      await page.locator('.app-dock').waitFor();
    },
  },
  {
    // The assign dialog (#201, spec 7.0) over two marked emotes: the tag checklist with a
    // 40-character name, the create row and the confirm button. Fine pointer only (the write path).
    slug: 'tag-assign-dialog',
    includeMouseAt360: true,
    strictRightEdge: true,
    path: '/channels/sensitron/usage-stats',
    requiresFinePointer: true,
    setup: async (page) => {
      await authedShell(page);
      await channelWorkspace(page);
      await mockUsageTotals(page, 'sensitron', usageEmotes(24));
      await mockTags(page, 'sensitron', TAG_LIST);
    },
    afterLoad: async (page) => {
      await page.getByRole('button', { name: /^Emote1PogU ·/ }).click();
      await page.getByRole('button', { name: /^Emote3PogU ·/ }).click();
      await page.getByRole('button', { name: /^(Tag zuweisen|Assign tag)/ }).click();
      await page.getByRole('dialog').waitFor();
    },
  },
  {
    // The tags page with a played-in tag (#201 T-C, spec 9.4): state line, the
    // list's "n über den Tag ins Set geholt", the run buttons in the detail head — and, after a
    // clear-out has run to its end against the mocked 7TV, the page-level run dock with the
    // delete section's settled run, tag report line, restore hint and buttons (the fixed dock has
    // to pass the right-edge gate at 360 px under a mouse). Fine pointer only: no runs on a coarse
    // one.
    slug: 'tags-page-active-with-dock',
    includeMouseAt360: true,
    strictRightEdge: true,
    requiresFinePointer: true,
    path: '/channels/sensitron/tags?tag=7',
    setup: async (page) => {
      await authedShell(page);
      await channelWorkspace(page, { tagRunsEnabled: true });
      await mockTagRuns(page);
      await mockLegalAvailability(page, { imprintAvailable: true, privacyAvailable: true });
    },
    afterLoad: async (page) => {
      await page
        .getByRole('button', {
          name: /^(Aus dem aktiven Set entfernen|Remove from active set)( \(\d+\))?$/,
        })
        .click();
      const dialog = page.getByRole('dialog');
      await dialog
        .getByRole('button', {
          name: /^(Aus dem aktiven Set entfernen|Remove from active set)( \(\d+\))?$/,
        })
        .click();
      await page.locator('.app-dock').waitFor();
      await page
        .locator('.app-dock')
        .getByRole('button', { name: /(wiederherstellen|restore)/i })
        .waitFor();
    },
  },
  {
    // The clear-out preview (#201 T-C, spec 7.2/6) over a played-in tag: the "proposed" block with
    // placement dates, the "not proposed" block with a held-by reason and a 40-character alias,
    // the summary and the set line. Opened against the mocked 7TV set read. Includes the 480 px
    // fine-pointer case (`narrow`) the Task 11 report left unverified.
    slug: 'tag-removal-dialog',
    includeMouseAt360: true,
    strictRightEdge: true,
    requiresFinePointer: true,
    path: '/channels/sensitron/tags?tag=7',
    setup: async (page) => {
      await authedShell(page);
      await channelWorkspace(page, { tagRunsEnabled: true });
      await mockTagRuns(page);
    },
    afterLoad: async (page) => {
      await page
        .getByRole('button', {
          name: /^(Aus dem aktiven Set entfernen|Remove from active set)( \(\d+\))?$/,
        })
        .click();
      await page.getByRole('dialog').waitFor();
    },
  },
];

// The action filter's popover open: the panel is the tallest thing either audit page can show, so
// the overflow, locale and contrast checks run against it and not only against the closed trigger.
SCENARIOS.push(
  ...['admin-audit-log', 'channel-activity'].map((slug): Scenario => {
    const base = SCENARIOS.find((scenario) => scenario.slug === slug)!;
    return {
      ...base,
      slug: `${slug}-action-menu`,
      afterLoad: async (page) => {
        await page.locator('app-audit-action-menu button[aria-haspopup="dialog"]').click();
        await page.locator('app-audit-action-menu [role="radiogroup"]').waitFor();
      },
    };
  }),
);

// --- metrics ---------------------------------------------------------------

async function collectMetrics(page: Page) {
  return page.evaluate(() => {
    const vw = window.innerWidth;
    const doc = document.documentElement;
    const interactive = Array.from(
      document.querySelectorAll<HTMLElement>(
        'a,button,input,select,textarea,[role="button"],[role="link"]',
      ),
    )
      .map((el) => {
        const r = el.getBoundingClientRect();
        return {
          tag: el.tagName.toLowerCase(),
          text: (el.getAttribute('aria-label') || el.textContent || '').trim().slice(0, 50),
          x: Math.round(r.x + window.scrollX),
          y: Math.round(r.y + window.scrollY),
          w: Math.round(r.width),
          h: Math.round(r.height),
        };
      })
      .filter((t) => t.w > 0 && t.h > 0);
    return {
      horizontalOverflowPx: Math.max(0, doc.scrollWidth - vw),
      smallTargetsUnder24: interactive.filter((t) => t.w < 24 || t.h < 24),
      targets24to43: interactive.filter((t) => (t.w < 44 || t.h < 44) && !(t.w < 24 || t.h < 24)),
      beyondRightEdge: interactive.filter((t) => t.x + t.w > vw + 1),
      interactiveCount: interactive.length,
    };
  });
}

/**
 * The header fit gate of #485 (plan T12, Sol-R2-P3), its own gate beside the document metrics: those
 * measure page overflow, and an element that an ancestor clips (`overflow: hidden`, `truncate`)
 * lengthens nothing. Checks the wishes link, the header badge, the "Abstimmungen" link and the
 * account trigger: each whole inside the viewport and inside every ancestor that clips; no text cut
 * (no element of it narrower than its content, its text on one line and inside every clipping
 * ancestor); no two of them overlapping. The wordmark may truncate as before and is not checked.
 * Writes what it measured to `.audit-out/fit/` and fails softly, so the screenshot still lands.
 */
async function assertHeaderFits(
  page: Page,
  slug: string,
  options: { badge: boolean },
): Promise<void> {
  const report = await page.evaluate((withBadge) => {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    // Below `sm` (640 px) a badge in the header takes the count's place (DECISIONS (z)): the link must
    // not be there at all. Everywhere else it is measured like the rest.
    const wishesLink = document.querySelector('header a[href="/my-wishes"]');
    const wishesYields = withBadge && vw < 640;
    const problems: string[] = [];
    if (wishesYields && wishesLink && wishesLink.getBoundingClientRect().width > 0) {
      problems.push('wishesLink: shown below sm next to a status badge');
    }
    const targets: [string, Element | null][] = [
      ...(wishesYields ? [] : ([['wishesLink', wishesLink]] as [string, Element | null][])),
      ['votingsLink', document.querySelector('header a[href="/my-votings"]')],
      // Scoped to the menu: the live-quota badge is a dialog trigger as well.
      [
        'accountTrigger',
        document.querySelector('header app-account-menu [aria-haspopup="dialog"]'),
      ],
    ];
    if (withBadge) {
      targets.push([
        'badge',
        document.querySelector('header app-health-marker app-status-badge > span'),
      ]);
    }
    type Box = { left: number; top: number; right: number; bottom: number };
    const box = (r: DOMRect): Box => ({
      left: Math.round(r.left * 10) / 10,
      top: Math.round(r.top * 10) / 10,
      right: Math.round(r.right * 10) / 10,
      bottom: Math.round(r.bottom * 10) / 10,
    });
    const inside = (inner: Box, outer: Box) =>
      inner.left >= outer.left - 0.5 &&
      inner.top >= outer.top - 0.5 &&
      inner.right <= outer.right + 0.5 &&
      inner.bottom <= outer.bottom + 0.5;
    const clippers = (el: Element): Element[] => {
      const found: Element[] = [];
      for (let up = el.parentElement; up; up = up.parentElement) {
        const style = getComputedStyle(up);
        if (style.overflowX !== 'visible' || style.overflowY !== 'visible') {
          found.push(up);
        }
      }
      return found;
    };
    const boxes: Record<string, Box> = {};
    for (const [name, el] of targets) {
      if (!el) {
        problems.push(`${name}: not rendered`);
        continue;
      }
      const rect = box(el.getBoundingClientRect());
      boxes[name] = rect;
      if (!inside(rect, { left: 0, top: 0, right: vw, bottom: vh })) {
        problems.push(`${name}: outside the viewport ${JSON.stringify(rect)}`);
      }
      const clipping = clippers(el);
      for (const clip of clipping) {
        const clipBox = box(clip.getBoundingClientRect());
        if (!inside(rect, clipBox)) {
          problems.push(
            `${name}: clipped by <${clip.tagName.toLowerCase()} class="${clip.className}">`,
          );
        }
      }
      for (const part of [el, ...Array.from(el.querySelectorAll('*'))]) {
        const style = getComputedStyle(part);
        if (style.display !== 'inline' && part.scrollWidth > part.clientWidth + 0.5) {
          problems.push(
            `${name}: <${part.tagName.toLowerCase()}> narrower than its content (${part.clientWidth} < ${part.scrollWidth})`,
          );
        }
      }
      // Per text node: one node on two lines is a wrap; the chip and the word sitting at different
      // heights inside one flex row are not.
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (!node.textContent?.trim()) {
          continue;
        }
        const range = document.createRange();
        range.selectNodeContents(node);
        const rects = Array.from(range.getClientRects()).filter((r) => r.width > 0);
        if (rects.length === 0) {
          continue;
        }
        const lines = new Set(rects.map((r) => Math.round(r.top)));
        if (lines.size > 1) {
          problems.push(`${name}: "${node.textContent.trim()}" wraps onto ${lines.size} lines`);
        }
        const textBox = box(range.getBoundingClientRect());
        if (!inside(textBox, { left: 0, top: 0, right: vw, bottom: vh })) {
          problems.push(`${name}: "${node.textContent.trim()}" outside the viewport`);
        }
        for (const clip of clipping) {
          if (!inside(textBox, box(clip.getBoundingClientRect()))) {
            problems.push(
              `${name}: "${node.textContent.trim()}" clipped by <${clip.tagName.toLowerCase()}>`,
            );
          }
        }
      }
    }
    const names = Object.keys(boxes);
    for (let i = 0; i < names.length; i++) {
      for (let j = i + 1; j < names.length; j++) {
        const a = boxes[names[i]];
        const b = boxes[names[j]];
        const overlapX = Math.min(a.right, b.right) - Math.max(a.left, b.left);
        const overlapY = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
        if (overlapX > 0.5 && overlapY > 0.5) {
          problems.push(`${names[i]} overlaps ${names[j]} by ${overlapX.toFixed(1)} px`);
        }
      }
    }
    const header = document.querySelector('header');
    const wordmark = document.querySelector('header a[href="/"] span');
    const ordered = [...names].sort((a, b) => boxes[a].left - boxes[b].left);
    return {
      viewport: { width: vw, height: vh },
      headerHeight: header ? Math.round(header.getBoundingClientRect().height) : null,
      wordmarkWidth: wordmark ? Math.round(wordmark.getBoundingClientRect().width * 10) / 10 : null,
      boxes,
      // Free space between neighbours, left to right, and after the last one to the viewport edge.
      gaps: ordered.length
        ? [
            ...ordered.slice(1).map((name, i) => ({
              between: `${ordered[i]}|${name}`,
              px: Math.round((boxes[name].left - boxes[ordered[i]].right) * 10) / 10,
            })),
            {
              between: `${ordered[ordered.length - 1]}|edge`,
              px: Math.round((vw - boxes[ordered[ordered.length - 1]].right) * 10) / 10,
            },
          ]
        : [],
      problems,
    };
  }, options.badge);
  const info = test.info();
  const dir = path.join(OUT, 'fit');
  fs.mkdirSync(dir, { recursive: true });
  const name = `${slug}--${report.viewport.width}--${info.project.name}--${info.title.replace(/[^a-z0-9-]+/gi, '_')}`;
  fs.writeFileSync(path.join(dir, `${name}.json`), JSON.stringify(report, null, 2));
  expect.soft(report.problems, `header fit at ${report.viewport.width}px`).toEqual([]);
  expect.soft(report.headerHeight, 'the header keeps its h-14 contract').toBe(56);
}

/**
 * axe's `color-contrast` rule, and nothing else. §10 has demanded an AXE pass since the design doc
 * was written, but until now it was checked by eye. Scoped to the one rule on purpose: a full axe
 * run surfaces unrelated findings that have nothing to do with theming and would turn every audit
 * red for reasons this harness cannot act on — those deserve their own round.
 *
 * Gate: 0 on serious/critical. What it cannot see, and what therefore stays hand-work:
 * semi-transparent stacks it refuses to compute, and non-text graphic contrast (1.4.11).
 */
async function collectContrastViolations(page: Page) {
  const results = await new AxeBuilder({ page }).withRules(['color-contrast']).analyze();
  return results.violations.flatMap((violation) =>
    violation.nodes
      .filter((node) => node.impact === 'serious' || node.impact === 'critical')
      .map((node) => ({
        impact: node.impact,
        target: node.target.join(' '),
        summary: node.failureSummary?.split('\n').slice(0, 3).join(' ') ?? '',
      })),
  );
}

/**
 * Reads the live pointer/colour-scheme state from the page and asserts it matches what
 * `emulateViewportMedia()` set up. Factored out so the exact same check can run twice: once right
 * after the CDP calls (inside `emulateViewportMedia()`, on `about:blank`, before navigation -- pure
 * sanity check that the CDP calls themselves took), and once more immediately before
 * `collectMetrics()` in the test body -- see that call site for why the first check alone is not
 * enough. `hint` is appended to the failure message so each call site can name what it is actually
 * ruling out, instead of both failures reading as a generic "expected true got false".
 *
 * Asserts both `(pointer: coarse)` and `(pointer: fine)`, not just the one matching `vp.pointerCoarse`
 * -- a known Chromium behaviour leaves pointer matching neither after `Emulation.setTouchEmulationEnabled({enabled:
 * false})` runs on a context that previously had touch emulation on (documented above
 * `emulateViewportMedia()`), and a single `coarse` assertion cannot tell that state apart from a
 * genuine fine-pointer emulation: both make `matches(pointer: coarse)` false. Checking `fine` too
 * closes that hole for every fine-pointer viewport, `narrow` included.
 */
async function assertEmulatedState(
  page: Page,
  vp: (typeof VIEWPORTS)[number],
  theme: (typeof THEMES)[number],
  hint: string,
): Promise<void> {
  const actual = await page.evaluate(() => ({
    coarse: matchMedia('(pointer: coarse)').matches,
    fine: matchMedia('(pointer: fine)').matches,
    dark: matchMedia('(prefers-color-scheme: dark)').matches,
  }));
  expect(
    actual.coarse,
    `pointer emulation is not in effect for viewport "${vp.name}": expected ` +
      `matchMedia('(pointer: coarse)').matches === ${vp.pointerCoarse}, got ${actual.coarse}. ${hint}`,
  ).toBe(vp.pointerCoarse);
  expect(
    actual.fine,
    `pointer emulation is not in effect for viewport "${vp.name}": expected ` +
      `matchMedia('(pointer: fine)').matches === ${!vp.pointerCoarse}, got ${actual.fine} (neither ` +
      `coarse nor fine matching means touch emulation was toggled off after being on -- see the ` +
      `Chromium caveat documented above emulateViewportMedia()). ${hint}`,
  ).toBe(!vp.pointerCoarse);
  expect(
    actual.dark,
    `colour-scheme emulation is not in effect for viewport "${vp.name}" [${theme}]: expected ` +
      `matchMedia('(prefers-color-scheme: dark)').matches === ${theme === 'dark'}, got ${actual.dark}. ${hint}`,
  ).toBe(theme === 'dark');
}

/**
 * Emulates viewport-appropriate pointer/hover media features together with the colour scheme, via
 * a single CDP `Emulation.setEmulatedMedia` call, then asserts the emulation actually took.
 *
 * Why CDP instead of `page.emulateMedia()`: Playwright's `emulateMedia()` has no `pointer`/`hover`
 * option at all, which is exactly how the `mobile` scenario used to measure `pointer: fine` --
 * PointerModeService (core/pointer/pointer-mode.service.ts) gates the 7TV write paths on
 * `matchMedia('(pointer: coarse)')`, so the 360px run rendered controls no phone can reach (#107).
 *
 * Two things had to be gotten right, both found by probing this Playwright/Chromium build directly
 * rather than assumed from docs:
 * - `Emulation.setEmulatedMedia` replaces the whole feature set per call, it does not merge into a
 *   previous one. Calling `page.emulateMedia({ colorScheme })` separately (before or after) would
 *   silently drop whichever override was applied first, so colour-scheme and pointer/hover must go
 *   in through the same call.
 * - The `pointer`/`hover` feature values are inert on their own: Chromium derives coarse-vs-fine
 *   from whether touch emulation is active, not from the media-feature override. `coarse` viewports
 *   therefore also need `Emulation.setTouchEmulationEnabled`. Calling it with `enabled: false` for
 *   fine-pointer viewports does not restore the default -- once touch emulation has been toggled in
 *   a context, disabling it leaves pointer matching neither `coarse` nor `fine`. The fix is to never
 *   call it for fine-pointer viewports at all and rely on Chromium's untouched default, which is
 *   `pointer: fine`. Each Playwright test gets its own browser context, so there is no state to
 *   leak between scenarios.
 *
 * Note this only proves the CDP calls above took effect on the current (pre-navigation) page. It
 * does NOT prove the emulation survives navigation, `afterLoad`, or -- critically -- the screenshot
 * call: see the second `assertEmulatedState()` call right before `collectMetrics()` in the test body
 * for the check that actually guards the state this harness measures and ships.
 */
async function emulateViewportMedia(
  page: Page,
  vp: (typeof VIEWPORTS)[number],
  theme: (typeof THEMES)[number],
  reducedMotion = false,
): Promise<void> {
  const client = await page.context().newCDPSession(page);
  if (vp.pointerCoarse) {
    await client.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  }
  await client.send('Emulation.setEmulatedMedia', {
    media: 'screen',
    features: [
      { name: 'prefers-color-scheme', value: theme },
      // In the same call as everything else: a separate emulation call would replace the set.
      ...(reducedMotion ? [{ name: 'prefers-reduced-motion', value: 'reduce' }] : []),
      { name: 'pointer', value: vp.pointerCoarse ? 'coarse' : 'fine' },
      { name: 'any-pointer', value: vp.pointerCoarse ? 'coarse' : 'fine' },
      { name: 'hover', value: vp.pointerCoarse ? 'none' : 'hover' },
      { name: 'any-hover', value: vp.pointerCoarse ? 'none' : 'hover' },
    ],
  });

  // Hard self-check, not a nice-to-have: this is the exact failure mode this function exists to
  // fix, so a silent regression here (a Chromium/Playwright upgrade that changes how emulated media
  // features compose, say) must fail loudly instead of quietly going back to measuring a state
  // nothing ships. Only covers the CDP call itself, on about:blank -- it cannot see a reset that
  // happens later (that is what the pre-collectMetrics check is for).
  await assertEmulatedState(
    page,
    vp,
    theme,
    'Checked right after Emulation.setEmulatedMedia/setTouchEmulationEnabled, before navigation ' +
      '(about:blank) -- Emulation.setTouchEmulationEnabled/setEmulatedMedia may not be composing ' +
      'pointer + prefers-color-scheme the way emulateViewportMedia() assumes in this Chromium build.',
  );
}

// --- test matrix -----------------------------------------------------------

fs.mkdirSync(path.join(OUT, 'shots'), { recursive: true });
fs.mkdirSync(path.join(OUT, 'metrics'), { recursive: true });

for (const theme of THEMES) {
  for (const vp of VIEWPORTS) {
    for (const sc of SCENARIOS) {
      test(`${sc.slug} @ ${vp.name} [${theme}]`, async ({ page }, testInfo) => {
        const locale = testInfo.project.name;
        // English pass only in mobile (worst-case overflow) + both desktop widths, to keep the
        // matrix sane. That is: this skips exactly `tablet` and `narrow`, not "everything but
        // mobile+desktop" -- `desktop-narrow` was never skipped and still runs in en. `tablet` and
        // `narrow` stay de-only for the same reason: German strings are the longer ones, so de is
        // the stricter overflow test at the widths this skip removes from en.
        test.skip(
          locale === 'en' && (vp.name === 'tablet' || vp.name === 'narrow'),
          'en only in mobile+desktop-narrow+desktop',
        );
        test.skip(
          vp.name === 'mobile-mouse' && !sc.includeMouseAt360,
          'the 360 px mouse viewport only runs the scenarios that opt in',
        );
        test.skip(
          theme === 'light' && vp.name !== 'desktop' && !sc.lightEverywhere,
          'light only at the widest viewport',
        );
        test.skip(
          Boolean(sc.requiresFinePointer) && vp.pointerCoarse,
          'shows a control off the coarse-pointer write path (isCoarse) — this state has no ' +
            'coarse-pointer equivalent to measure',
        );

        await page.setViewportSize({ width: vp.width, height: vp.height });
        // Both, and deliberately: media emulation covers the system-preference path, the storage
        // seed covers the explicit-choice path, and together they make the state independent of
        // which one the app happens to read first. Pointer/hover ride along with colour-scheme here
        // (see emulateViewportMedia) because they have to be set in the same CDP call.
        await emulateViewportMedia(page, vp, theme, Boolean(sc.reducedMotion));
        await page.addInitScript(
          (value) => localStorage.setItem('emotepurge.theme', value),
          theme as string,
        );
        await stubSevenTvCdn(page);
        // Mandatory here, not just nice to have: a live EventSource keeps the network busy forever,
        // so the waitForLoadState('networkidle') below would never resolve.
        await installLiveStub(page);
        await sc.setup(page);
        await page.goto(sc.path);
        await page.waitForLoadState('networkidle');
        await page.waitForTimeout(400);
        if (sc.afterLoad) {
          await sc.afterLoad(page);
          await page.waitForTimeout(200);
        }

        const base = `${sc.slug}--${vp.name}--${locale}--${theme}`;

        // `page.screenshot({ fullPage: true })` does not just leave the CDP overrides reset once it
        // *returns* -- measured directly (a data: URL whose colour is driven by a pure-CSS
        // `@media (pointer: coarse)` rule, so no app/JS latency can confound it): a plain
        // viewport-sized screenshot preserves both `Emulation.setEmulatedMedia` and
        // `Emulation.setTouchEmulationEnabled` across the call, but `fullPage: true` does not -- the
        // composed PNG itself came back showing the fine-pointer/light-touch default, even though
        // `matchMedia()` still reported the emulated state the instant before `screenshot()` was
        // called. So the reset happens *during* Playwright's full-page composition, not afterwards,
        // and reordering `collectMetrics()` before the screenshot (the previous attempt at this fix)
        // could not have helped: the screenshot itself would still ship the wrong state. Switching
        // the pointer emulation to Playwright's context-level `hasTouch`/`isMobile` instead of CDP
        // does not sidestep this either (verified the same way) -- the reset lives in the
        // `fullPage: true` capture path itself, independent of how the emulation was established.
        //
        // The workaround: never invoke that composition path. Grow the viewport to the page's actual
        // content height and take a normal, viewport-sized screenshot instead -- confirmed to survive
        // the call, pixels included -- then shrink back so collectMetrics() below runs at the same
        // viewport size as the rest of the scenario (and every other viewport in the matrix).
        const contentHeight = await page.evaluate(() => document.documentElement.scrollHeight);
        await page.setViewportSize({ width: vp.width, height: Math.max(vp.height, contentHeight) });
        await page.screenshot({ path: path.join(OUT, 'shots', `${base}.png`), fullPage: false });

        // A viewport-sized screenshot is exactly what leaves emulation intact (see above), but it
        // is also, by construction, only `vp.width` wide -- horizontally overflowing content is
        // simply outside the captured frame, not composited in and cropped. That is the one thing
        // this audit exists to catch (collectMetrics()'s `horizontalOverflowPx`, below), so silently
        // clipping it out of the screenshot would hide the defect from anyone reading the images.
        // `fullPage: true` would show it, but re-triggers the composition-path emulation reset this
        // fix works around, and a raw CDP `Page.captureScreenshot({ captureBeyondViewport: true })`
        // does too -- the reset lives in Chromium's capture-beyond-viewport path itself, not in
        // Playwright's wrapper, so there is no capture mode that gets both in one shot (measured,
        // not assumed -- see the comment above `assertEmulatedState()`'s CDP note).
        //
        // Scrolling, by contrast, does not touch emulation at all -- it is plain page state, not a
        // capture mode -- so a second viewport-sized screenshot taken after scrolling to the
        // horizontal end reveals the clipped-off content without the trade-off. Only take it when
        // there is actually something past the right edge, so a clean scenario does not grow a
        // second, identical-looking image for no reason.
        const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
        if (scrollWidth > vp.width) {
          await page.evaluate((w) => window.scrollTo(w, 0), scrollWidth);
          await page.screenshot({
            path: path.join(OUT, 'shots', `${base}--right.png`),
            fullPage: false,
          });
          await page.evaluate(() => window.scrollTo(0, 0));
        }

        await page.setViewportSize({ width: vp.width, height: vp.height });

        // The gate that actually matters: collectMetrics() below is what the audit's pass/fail
        // reading is based on, so this is the check that must catch a regression -- e.g. a future
        // Chromium/Playwright upgrade that resets emulation on the resized-viewport screenshot too,
        // or someone reintroducing `fullPage: true` above without reading the comment.
        await assertEmulatedState(
          page,
          vp,
          theme,
          'Checked immediately before collectMetrics() -- if this fires, something between ' +
            'navigation and here reset the CDP pointer/colour-scheme overrides. The known cause is ' +
            'page.screenshot({ fullPage: true }), which resets Emulation.setEmulatedMedia/' +
            'setTouchEmulationEnabled mid-capture; that is why the screenshot above no longer uses ' +
            'fullPage: true. If that comment is still true, look for a new source of the same reset.',
        );
        const metrics = await collectMetrics(page);
        const contrastViolations = await collectContrastViolations(page);
        if (sc.wcagAA) {
          // axe ships `target-size` (WCAG 2.2 AA, 2.5.8) disabled; the tag alone does not run it.
          const axe = await new AxeBuilder({ page })
            .options({ rules: { 'target-size': { enabled: true } } })
            .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
            .analyze();
          expect(
            axe.violations.map(
              (v) => `${v.id} (${v.impact}): ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`,
            ),
            'axe WCAG 2.0/2.1 A/AA + 2.2 AA',
          ).toEqual([]);
          expect(contrastViolations, 'contrast').toEqual([]);
        }
        if (sc.strictRightEdge) {
          expect(metrics.horizontalOverflowPx, 'horizontal overflow').toBe(0);
          expect(
            metrics.beyondRightEdge.map((t) => `${t.tag} "${t.text}" ends at ${t.x + t.w}`),
            'interactive elements past the right edge (fixed surfaces included)',
          ).toEqual([]);
        }
        fs.writeFileSync(
          path.join(OUT, 'metrics', `${base}.json`),
          JSON.stringify(
            {
              scenario: sc.slug,
              viewport: vp.name,
              locale,
              theme,
              url: sc.path,
              ...metrics,
              contrastViolations,
            },
            null,
            2,
          ),
        );
      });
    }
  }
}
