import { HttpRequest, provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { TranslocoService, TranslocoTestingModule } from '@jsverse/transloco';
import { firstValueFrom } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ImportOrigin, ImportRow } from './import-source';
import { TagPlacementsResult } from '../tags/emote-tag.model';
import { SyncDeletedInSetResponse } from './seven-tv-emote-set.model';
import { ABORTED_DELETE_NOTICE_MS, REPORT_TIMEOUT_MS } from './seven-tv-delete.service';
import { SevenTvImportService } from './seven-tv-import.service';
import { RUN_DELAY_MS } from './seven-tv-run-engine';
import { CANCEL_SETTLE_GRACE_MS, SET_ENTRIES_READ_TIMEOUT_MS } from './seven-tv-run-settlement';
import { SevenTvTokenService } from './seven-tv-token.service';
import { TransferPlan, TransferRow } from './transfer-plan';
import { flushApplied, flushWithoutResult } from './seven-tv-mutation.testing';

// The keys the run engine translates, plus the import service's own row reasons.
const DE_TRANSLATIONS = {
  massDelete: {
    errors: {
      tokenInvalid: 'Token ungültig.',
      rateLimited: 'Rate Limit.',
      networkError: 'Netzwerkfehler.',
      genericStatus: '7TV-Fehler ({{ status }}).',
      rateLimitedGaveUp: 'Übersprungen.',
      cancelledMidRow: 'Mitten in der Zeile abgebrochen.',
    },
  },
  import: {
    errors: {
      nameTakenNow: 'Name inzwischen vergeben.',
      removedButNotAdded: 'Entfernt, aber nicht hinzugefügt.',
      unknownOutcome: 'Laut Nachlesen nicht übernommen.',
    },
  },
};

const GQL_ENDPOINT = 'https://7tv.io/v4/gql';
// `targetOwnerTwitchId: null` on every base target below — none of these tests is about the
// owner-hint design (#216); the field is a required `startImport` input (owner-hint design 3.6)
// with its own dedicated coverage further down (`targetOwnerTwitchId`).
const TARGET_B = { setId: 'set-b', channelName: 'kanal_b', targetOwnerTwitchId: null };
const TARGET_C = { setId: 'set-c', channelName: 'kanal_c', targetOwnerTwitchId: null };
// An untracked target (spec 8.6, T2.6) — `channelName: null`, no `Channel` of ours to resync.
const TARGET_UNTRACKED = {
  setId: 'set-u',
  channelName: null,
  ownerDisplayName: 'Stranger',
  targetOwnerTwitchId: null,
};
const SYNC_IMPORTED_B = '/api/channels/kanal_b/emotes/sync-imported';
const RESYNC_B = '/api/channels/kanal_b/resync';
const SYNC_IMPORTED_C = '/api/channels/kanal_c/emotes/sync-imported';
const RESYNC_C = '/api/channels/kanal_c/resync';
const SYNC_IMPORTED_SET_U = '/api/seventv/emote-sets/set-u/sync-imported';
// The removal report is set-centric (spec 6.5): addressed to the run's target set, not a channel.
const SYNC_DELETED_B = '/api/seventv/emote-sets/set-b/sync-deleted';
// #253, spec 4.5 point 16/6.6: a replace against an untracked target reports through this same
// set-centric route too — there is no longer a guard that keeps it from starting at all.
const SYNC_DELETED_SET_U = '/api/seventv/emote-sets/set-u/sync-deleted';

/** A set-centric `sync-deleted` answer (spec 5.3) — paper only by default. */
function deletedAnswer(
  overrides: Partial<SyncDeletedInSetResponse> = {},
): SyncDeletedInSetResponse {
  return {
    reportedCount: 1,
    channels: [],
    unresolvedChannel: null,
    resyncTriggered: [],
    ...overrides,
  };
}

const CHANNEL_ORIGIN: ImportOrigin = { kind: 'channel', channelName: 'brudivoeller_tv' };
const FOREIGN_CHANNEL_ORIGIN: ImportOrigin = {
  kind: 'seventv-channel',
  channelName: 'handofblood',
};
const FILE_ORIGIN: ImportOrigin = {
  kind: 'file',
  fileName: 'emotepurge_brudivoeller_tv_emote-list_2026-09-05.json',
  exportedAt: '2026-09-05T10:00:00Z',
  // Deliberately set: the file *knows* a channel, and the body must still send null (R3).
  channelName: 'brudivoeller_tv',
  envelopeKind: 'emote-list',
};
const LEADERBOARD_ORIGIN: ImportOrigin = { kind: 'seventv-leaderboard', sortBy: 'TRENDING_DAILY' };

const ROWS: ImportRow[] = [
  { sevenTvEmoteId: '7tv-1', name: 'PogU', imageUrl: null },
  { sevenTvEmoteId: '7tv-2', name: 'KEKW', imageUrl: null },
];

/** The plan of a confirmation that resolved nothing — what every plain copy runs. */
function addPlan(rows: ImportRow[]): TransferPlan {
  return { rows: rows.map((row) => ({ action: 'add', source: row, alias: row.name })) };
}

const SOURCE_X: ImportRow = { sevenTvEmoteId: 'src-x', name: 'Kappa', imageUrl: null };
const SOURCE_Y: ImportRow = { sevenTvEmoteId: 'src-y', name: 'Pog', imageUrl: null };
const SOURCE_Z: ImportRow = { sevenTvEmoteId: 'src-z', name: 'Sadge', imageUrl: null };

function addRow(source: ImportRow): TransferRow {
  return { action: 'add', source, alias: source.name };
}

function renameRow(source: ImportRow, alias: string): TransferRow {
  return { action: 'renameSource', source, alias };
}

/** Replaces the target entry holding the source's own name. */
function replaceRow(source: ImportRow, targetId: string): TransferRow {
  return {
    action: 'replace',
    source,
    alias: source.name,
    target: {
      sevenTvEmoteId: targetId,
      aliases: [source.name],
      hasAliaslessEntry: false,
      defaultName: null,
    },
  };
}

/** Renames the source id's own entry in the target from `currentAlias` to the source name. */
function adoptRow(source: ImportRow, currentAlias: string): TransferRow {
  return {
    action: 'adoptSourceName',
    source,
    alias: source.name,
    target: {
      sevenTvEmoteId: source.sevenTvEmoteId,
      aliases: [currentAlias],
      hasAliaslessEntry: false,
      defaultName: null,
    },
  };
}

function gqlRejection(message: string, status: number) {
  return { errors: [{ message, extensions: { code: 'BAD_REQUEST', status } }] };
}

/** The tokenless settle re-read of the target set, told apart from a mutation on the same endpoint
 *  by its query. */
function isSetRead(request: HttpRequest<unknown>): boolean {
  return (
    request.url === GQL_ENDPOINT &&
    (request.body as { query: string }).query.includes('emotes(page: $page, perPage: $perPage)')
  );
}

/** One page of the tokenless set read (`loadSevenTvSetEntries`) holding exactly `entries`. */
function setEntriesPage(entries: { id: string; alias: string | null }[]) {
  return {
    data: {
      emoteSets: {
        emoteSet: {
          emotes: {
            totalCount: entries.length,
            pageCount: 1,
            items: entries.map((entry) => ({ alias: entry.alias, emote: { id: entry.id } })),
          },
        },
      },
    },
  };
}

describe('SevenTvImportService', () => {
  let service: SevenTvImportService;
  let tokenService: SevenTvTokenService;
  let httpMock: HttpTestingController;

  beforeEach(async () => {
    sessionStorage.clear();
    vi.useFakeTimers();
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    TestBed.configureTestingModule({
      imports: [
        TranslocoTestingModule.forRoot({
          langs: { de: DE_TRANSLATIONS },
          translocoConfig: { availableLangs: ['de', 'en'], defaultLang: 'de' },
        }),
      ],
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    await firstValueFrom(TestBed.inject(TranslocoService).load('de'));
    service = TestBed.inject(SevenTvImportService);
    tokenService = TestBed.inject(SevenTvTokenService);
    httpMock = TestBed.inject(HttpTestingController);
    tokenService.setToken('write-token');
  });

  // Cleanup runs even when `verify()` throws: otherwise one red case leaves fake timers and mocks
  // behind and drags unrelated cases after it down with it. `resetTestingModule()` belongs in here
  // too: the runner's own global TestBed reset is a later after-hook that a rethrow from `verify()`
  // skips, and every following `configureTestingModule()` then throws "already instantiated".
  afterEach(() => {
    try {
      httpMock.verify();
    } finally {
      vi.useRealTimers();
      vi.restoreAllMocks();
      TestBed.resetTestingModule();
    }
  });

  /** Runs both rows of ROWS to 'done' and drains the closing calls of a successful run. */
  function runTwoRowsToDone(): void {
    flushApplied(httpMock.expectOne(GQL_ENDPOINT));
    vi.advanceTimersByTime(RUN_DELAY_MS);
    flushApplied(httpMock.expectOne(GQL_ENDPOINT));
    vi.advanceTimersByTime(RUN_DELAY_MS);
  }

  it('keys every queue row by its source entry (id and name) and carries no internal emoteId', () => {
    service.startImport(TARGET_B, CHANNEL_ORIGIN, addPlan(ROWS));

    expect(service.queue().map((item) => item.key)).toEqual(['5:7tv-1#PogU', '5:7tv-2#KEKW']);
    expect(Object.hasOwn(service.queue()[0], 'emoteId')).toBe(false);

    const req = httpMock.expectOne(GQL_ENDPOINT);
    expect(req.request.headers.get('Authorization')).toBe('Bearer write-token');
    // v4 dropped the ADD action in favour of a dedicated field, and the alias travels *inside* the
    // input object — pin both, not the vanished enum.
    expect(req.request.body.query).toContain('addEmote(id: { emoteId: $emoteId, alias: $alias })');
    expect(req.request.body.variables).toEqual({
      setId: 'set-b',
      emoteId: '7tv-1',
      alias: 'PogU',
    });
    flushApplied(req);
    vi.advanceTimersByTime(RUN_DELAY_MS);
    flushApplied(httpMock.expectOne(GQL_ENDPOINT));
    vi.advanceTimersByTime(RUN_DELAY_MS);
    httpMock.expectOne(SYNC_IMPORTED_B).flush(null, { status: 204, statusText: 'No Content' });
    httpMock.expectOne(RESYNC_B).flush(null, { status: 202, statusText: 'Accepted' });
  });

  // Regression guard for #149: v3 rejected any alias outside ASCII+emoji, umlauts included. v4
  // fixed that server-side, but only if the alias actually reaches the wire unmangled — this is
  // the case that would have caught the old `name`-as-sibling-argument shape just as well as a
  // stray transliteration.
  it('sends an alias containing an umlaut unmangled in the mutation variables', () => {
    service.startImport(
      TARGET_B,
      CHANNEL_ORIGIN,
      addPlan([{ sevenTvEmoteId: '7tv-1', name: 'Sitzgemüse', imageUrl: null }]),
    );

    const req = httpMock.expectOne(GQL_ENDPOINT);
    expect(req.request.body.variables).toEqual({
      setId: 'set-b',
      emoteId: '7tv-1',
      alias: 'Sitzgemüse',
    });

    flushApplied(req);
    vi.advanceTimersByTime(RUN_DELAY_MS);
    httpMock.expectOne(SYNC_IMPORTED_B).flush(null, { status: 204, statusText: 'No Content' });
    httpMock.expectOne(RESYNC_B).flush(null, { status: 202, statusText: 'Accepted' });
  });

  it('adds both aliases of one emote as two rows and reports the id once (#444)', () => {
    const ome: ImportRow = { sevenTvEmoteId: '7tv-1', name: 'ome44', imageUrl: null };
    const hob: ImportRow = { sevenTvEmoteId: '7tv-1', name: 'hob44', imageUrl: null };
    service.startImport(TARGET_B, CHANNEL_ORIGIN, addPlan([ome, hob]));

    expect(service.queue().map((item) => item.key)).toEqual(['5:7tv-1#ome44', '5:7tv-1#hob44']);
    const first = httpMock.expectOne(GQL_ENDPOINT);
    expect(first.request.body.variables).toEqual({
      setId: 'set-b',
      emoteId: '7tv-1',
      alias: 'ome44',
    });
    flushApplied(first);
    vi.advanceTimersByTime(RUN_DELAY_MS);
    const second = httpMock.expectOne(GQL_ENDPOINT);
    expect(second.request.body.variables).toEqual({
      setId: 'set-b',
      emoteId: '7tv-1',
      alias: 'hob44',
    });
    flushApplied(second);
    vi.advanceTimersByTime(RUN_DELAY_MS);

    const reportReq = httpMock.expectOne(SYNC_IMPORTED_B);
    expect(reportReq.request.body.sevenTvEmoteIds).toEqual(['7tv-1']);
    reportReq.flush(null, { status: 204, statusText: 'No Content' });
    httpMock.expectOne(RESYNC_B).flush(null, { status: 202, statusText: 'Accepted' });

    const result = service.run()?.result;
    expect(result?.doneKeys).toEqual(['5:7tv-1#ome44', '5:7tv-1#hob44']);
    expect(result?.items.map((item) => [item.status, item.transfer.alias])).toEqual([
      ['done', 'ome44'],
      ['done', 'hob44'],
    ]);
  });

  it('reports a channel import with its source channel and triggers exactly one resync', () => {
    service.startImport(TARGET_B, CHANNEL_ORIGIN, addPlan(ROWS));
    runTwoRowsToDone();

    const reportReq = httpMock.expectOne(SYNC_IMPORTED_B);
    expect(reportReq.request.body).toEqual({
      sevenTvEmoteIds: ['7tv-1', '7tv-2'],
      sourceChannelName: 'brudivoeller_tv',
      sourceKind: 'channel',
      leaderboardSort: null,
      targetEmoteSetId: 'set-b',
    });
    expect(service.syncReport()).toBe('pending');
    reportReq.flush(null, { status: 204, statusText: 'No Content' });
    expect(service.syncReport()).toBe('succeeded');

    const resyncReq = httpMock.expectOne(RESYNC_B);
    expect(service.resyncTrigger()).toBe('pending');
    resyncReq.flush(null, { status: 202, statusText: 'Accepted' });

    expect(service.resyncTrigger()).toBe('succeeded');
    httpMock.expectNone(RESYNC_B);
    expect(service.run()?.result?.doneKeys).toEqual(['5:7tv-1#PogU', '5:7tv-2#KEKW']);
  });

  it('reports a foreign-channel import with both its kind and its source channel', () => {
    // The expensive failure this pins (spec F6): the body used to be built with a
    // `kind === 'channel'` test, which sent `sourceChannelName: null` for this origin. The server
    // rejects a non-file kind without a name with a 400 — and this call runs *after* the ADD
    // mutations, so the emotes would already be copied and their origin lost for good.
    service.startImport(TARGET_B, FOREIGN_CHANNEL_ORIGIN, addPlan(ROWS));
    runTwoRowsToDone();

    const reportReq = httpMock.expectOne(SYNC_IMPORTED_B);
    expect(reportReq.request.body).toEqual({
      sevenTvEmoteIds: ['7tv-1', '7tv-2'],
      sourceChannelName: 'handofblood',
      sourceKind: 'seventv-channel',
      leaderboardSort: null,
      targetEmoteSetId: 'set-b',
    });
    reportReq.flush(null, { status: 204, statusText: 'No Content' });
    expect(service.syncReport()).toBe('succeeded');

    httpMock.expectOne(RESYNC_B).flush(null, { status: 202, statusText: 'Accepted' });
    expect(service.resyncTrigger()).toBe('succeeded');
  });

  it('sends sourceChannelName null for a file import even when the file names a channel', () => {
    service.startImport(TARGET_B, FILE_ORIGIN, addPlan(ROWS));
    runTwoRowsToDone();

    const reportReq = httpMock.expectOne(SYNC_IMPORTED_B);
    expect(reportReq.request.body).toEqual({
      sevenTvEmoteIds: ['7tv-1', '7tv-2'],
      sourceChannelName: null,
      sourceKind: 'file',
      leaderboardSort: null,
      targetEmoteSetId: 'set-b',
    });
    reportReq.flush(null, { status: 204, statusText: 'No Content' });
    httpMock.expectOne(RESYNC_B).flush(null, { status: 202, statusText: 'Accepted' });
  });

  it('reports a leaderboard import with its sort and no source channel', () => {
    // The case F1 Station 6/#148 exists for: `sourceKind` alone used to be enough to reconstruct the
    // wire body from `origin.kind`. A fourth origin without a source channel needs a second field,
    // and a direct `origin.kind === 'seventv-leaderboard'` test here would be exactly the shortcut
    // that could ship this call without it — sent through the two exhaustive helpers instead.
    service.startImport(TARGET_B, LEADERBOARD_ORIGIN, addPlan(ROWS));
    runTwoRowsToDone();

    const reportReq = httpMock.expectOne(SYNC_IMPORTED_B);
    expect(reportReq.request.body).toEqual({
      sevenTvEmoteIds: ['7tv-1', '7tv-2'],
      sourceChannelName: null,
      sourceKind: 'seventv-leaderboard',
      leaderboardSort: 'TRENDING_DAILY',
      targetEmoteSetId: 'set-b',
    });
    reportReq.flush(null, { status: 204, statusText: 'No Content' });
    httpMock.expectOne(RESYNC_B).flush(null, { status: 202, statusText: 'Accepted' });
  });

  // AK 44: the run's own targetSetId always rides along, whatever it is — this is what lets the
  // audit row say which (possibly non-active) set a copy actually landed in, once T2.6 wires a
  // chosen non-active target through to `startImport`.
  it("sends the run's own targetSetId as targetEmoteSetId, not the channel active set", () => {
    service.startImport(TARGET_C, CHANNEL_ORIGIN, addPlan(ROWS));
    flushApplied(httpMock.expectOne(GQL_ENDPOINT));
    vi.advanceTimersByTime(RUN_DELAY_MS);
    flushApplied(httpMock.expectOne(GQL_ENDPOINT));
    vi.advanceTimersByTime(RUN_DELAY_MS);

    const reportReq = httpMock.expectOne(SYNC_IMPORTED_C);
    expect(reportReq.request.body.targetEmoteSetId).toBe('set-c');
    reportReq.flush(null, { status: 204, statusText: 'No Content' });
    httpMock.expectOne(RESYNC_C).flush(null, { status: 202, statusText: 'Accepted' });
  });

  // AK 41/T2.6: an untracked target (channelName: null, spec 8.6) reports through the
  // set-centric endpoint instead of the channel-scoped one, and never resyncs — there is no
  // Channel of ours to pull rows into.
  it('reports an untracked target through the set-centric endpoint and never resyncs (AK 41)', () => {
    service.startImport(TARGET_UNTRACKED, CHANNEL_ORIGIN, addPlan(ROWS));
    // Threaded straight onto the run record — import-progress-section.ts's own "Ziel: …" line for
    // an untracked run (T2.6) has no channel to read, so this is what it names instead.
    expect(service.run()?.targetOwnerDisplayName).toBe('Stranger');
    runTwoRowsToDone();

    const reportReq = httpMock.expectOne(SYNC_IMPORTED_SET_U);
    expect(reportReq.request.method).toBe('POST');
    // No targetEmoteSetId in the body — the route already names the set (spec 6.7).
    expect(reportReq.request.body).toEqual({
      sevenTvEmoteIds: ['7tv-1', '7tv-2'],
      sourceChannelName: 'brudivoeller_tv',
      sourceKind: 'channel',
      leaderboardSort: null,
      targetOwnerTwitchId: null,
    });
    reportReq.flush(null, { status: 204, statusText: 'No Content' });

    expect(service.syncReport()).toBe('succeeded');
    // Never even touched: onRunComplete's own guard returns before setting it to 'pending', let
    // alone firing a request — afterEach's httpMock.verify() is what proves no resync request went
    // out at all.
    expect(service.resyncTrigger()).toBe('idle');
  });

  // Finding 3 (Live-Verifikation K2 2026-09-21): a resync only ever syncs the channel's *active*
  // set — firing it for a copy into a tracked but non-active set would read the wrong set, succeed,
  // and tell the user a channel page that will never show these emotes just did.
  it('reports a tracked non-active target through the channel-scoped endpoint but never resyncs', () => {
    const targetNonActive = {
      setId: 'set-b',
      channelName: 'kanal_b',
      isActiveSet: false,
      targetOwnerTwitchId: null,
    };
    service.startImport(targetNonActive, CHANNEL_ORIGIN, addPlan(ROWS));
    expect(service.run()?.targetIsActiveSet).toBe(false);
    runTwoRowsToDone();

    // The report is unaffected — the audit trail for the copy is correct regardless of which set
    // received it.
    const reportReq = httpMock.expectOne(SYNC_IMPORTED_B);
    expect(reportReq.request.body.targetEmoteSetId).toBe('set-b');
    reportReq.flush(null, { status: 204, statusText: 'No Content' });
    expect(service.syncReport()).toBe('succeeded');

    // Never even touched — afterEach's httpMock.verify() proves no resync request went out at all.
    expect(service.resyncTrigger()).toBe('idle');
  });

  it('defaults isActiveSet to true and setName to the id when a caller omits both', () => {
    service.startImport(TARGET_B, CHANNEL_ORIGIN, addPlan(ROWS));

    expect(service.run()?.targetIsActiveSet).toBe(true);
    expect(service.run()?.targetSetName).toBe('set-b');

    runTwoRowsToDone();
    httpMock.expectOne(SYNC_IMPORTED_B).flush(null, { status: 204, statusText: 'No Content' });
    httpMock.expectOne(RESYNC_B).flush(null, { status: 202, statusText: 'Accepted' });
  });

  it('aborts the whole run on a 7TV privileges rejection and reports nothing', () => {
    const threeRows = [...ROWS, { sevenTvEmoteId: '7tv-3', name: 'Sadge', imageUrl: null }];
    service.startImport(TARGET_B, CHANNEL_ORIGIN, addPlan(threeRows));

    // v4's shape: HTTP 200, the rejection lives in `extensions.code` — there is no transport-level
    // status to catch this on.
    httpMock.expectOne(GQL_ENDPOINT).flush({
      errors: [
        {
          message: 'LACKING_PRIVILEGES you are not an editor for this user',
          extensions: { code: 'LACKING_PRIVILEGES', status: 403 },
        },
      ],
    });

    expect(service.queue().map((item) => item.status)).toEqual([
      'failed',
      'cancelled',
      'cancelled',
    ]);
    expect(service.abortedForPrivileges()).toBe(true);
    expect(service.isRunning()).toBe(false);
    expect(service.run()?.result?.doneKeys).toEqual([]);
    expect(service.syncReport()).toBe('idle');
    httpMock.expectNone(SYNC_IMPORTED_B);
    httpMock.expectNone(RESYNC_B);
  });

  it('aborts on a 401 as well — the token is gone, every further row would fail the same way', () => {
    service.startImport(TARGET_B, CHANNEL_ORIGIN, addPlan(ROWS));

    httpMock.expectOne(GQL_ENDPOINT).flush({}, { status: 401, statusText: 'Unauthorized' });

    expect(service.queue().map((item) => item.status)).toEqual(['failed', 'cancelled']);
    expect(service.abortedForPrivileges()).toBe(true);
    httpMock.expectNone(SYNC_IMPORTED_B);
  });

  it('keeps running on an ordinary 7TV rejection', () => {
    service.startImport(TARGET_B, CHANNEL_ORIGIN, addPlan(ROWS));

    httpMock
      .expectOne(GQL_ENDPOINT)
      .flush({ errors: [{ message: 'BAD_REQUEST this emote has a conflicting name' }] });
    vi.advanceTimersByTime(RUN_DELAY_MS);
    flushApplied(httpMock.expectOne(GQL_ENDPOINT));
    vi.advanceTimersByTime(RUN_DELAY_MS);

    expect(service.queue().map((item) => item.status)).toEqual(['failed', 'done']);
    expect(service.abortedForPrivileges()).toBe(false);

    const reportReq = httpMock.expectOne(SYNC_IMPORTED_B);
    expect(reportReq.request.body.sevenTvEmoteIds).toEqual(['7tv-2']);
    reportReq.flush(null, { status: 204, statusText: 'No Content' });
    httpMock.expectOne(RESYNC_B).flush(null, { status: 202, statusText: 'Accepted' });
  });

  it('reports the resync cooldown as "coming on its own" and leaves the report untouched', () => {
    service.startImport(TARGET_B, CHANNEL_ORIGIN, addPlan(ROWS));
    runTwoRowsToDone();

    httpMock.expectOne(SYNC_IMPORTED_B).flush(null, { status: 204, statusText: 'No Content' });
    httpMock
      .expectOne(RESYNC_B)
      .flush({ errorCode: 'resync_cooldown_active' }, { status: 429, statusText: 'Too Many' });

    expect(service.resyncTrigger()).toBe('cooldown');
    expect(service.syncReport()).toBe('succeeded');
  });

  it('reads a 429 without our cooldown code as a failed resync', () => {
    service.startImport(TARGET_B, CHANNEL_ORIGIN, addPlan(ROWS));
    runTwoRowsToDone();

    httpMock.expectOne(SYNC_IMPORTED_B).flush(null, { status: 204, statusText: 'No Content' });
    httpMock.expectOne(RESYNC_B).flush('<html>', { status: 429, statusText: 'Too Many' });

    expect(service.resyncTrigger()).toBe('failed');
  });

  it('re-sends a failed report against the current run on retrySyncReport()', () => {
    service.startImport(TARGET_B, CHANNEL_ORIGIN, addPlan(ROWS));
    runTwoRowsToDone();

    // 401 is not retried automatically — waiting cannot fix an expired session.
    httpMock.expectOne(SYNC_IMPORTED_B).flush({}, { status: 401, statusText: 'Unauthorized' });
    expect(service.syncReport()).toBe('failed');
    httpMock.expectOne(RESYNC_B).flush(null, { status: 202, statusText: 'Accepted' });

    service.retrySyncReport();

    const retryReq = httpMock.expectOne(SYNC_IMPORTED_B);
    expect(retryReq.request.body.sevenTvEmoteIds).toEqual(['7tv-1', '7tv-2']);
    retryReq.flush(null, { status: 204, statusText: 'No Content' });
    expect(service.syncReport()).toBe('succeeded');
  });

  it('reset() clears queue, run, report and resync state', () => {
    service.startImport(TARGET_B, CHANNEL_ORIGIN, addPlan(ROWS));
    runTwoRowsToDone();
    httpMock.expectOne(SYNC_IMPORTED_B).flush(null, { status: 204, statusText: 'No Content' });
    httpMock.expectOne(RESYNC_B).flush(null, { status: 202, statusText: 'Accepted' });

    service.reset();

    expect(service.queue()).toEqual([]);
    expect(service.run()).toBeNull();
    expect(service.syncReport()).toBe('idle');
    expect(service.resyncTrigger()).toBe('idle');
    expect(service.abortedForPrivileges()).toBe(false);
  });

  // #149/T5: this service does no filtering of its own — `import-flow.ts` runs the fresh pre-send
  // duplicate check (already-present-filter.ts) before ever calling startImport. What this service
  // owns is surfacing that caller-supplied count to the user, including the case a caller could
  // otherwise leave silent: every row was a duplicate, so nothing gets queued at all.
  describe('whether the run started (#201 T-C: a tag play-in drops its marking only then)', () => {
    it('answers true when the engine starts the run', () => {
      expect(service.startImport(TARGET_B, CHANNEL_ORIGIN, addPlan(ROWS))).toBe(true);
      expect(service.isRunning()).toBe(true);

      runTwoRowsToDone();
      httpMock.expectOne(SYNC_IMPORTED_B).flush(null, { status: 204, statusText: 'No Content' });
      httpMock.expectOne(RESYNC_B).flush(null, { status: 202, statusText: 'Accepted' });
    });

    it('answers false when the engine refuses an empty plan', () => {
      expect(service.startImport(TARGET_B, CHANNEL_ORIGIN, addPlan([]), 0, true, 1)).toBe(false);
      expect(service.isRunning()).toBe(false);
    });

    it('answers false when the engine refuses for a missing token', () => {
      tokenService.clearToken();

      expect(service.startImport(TARGET_B, CHANNEL_ORIGIN, addPlan(ROWS))).toBe(false);
      expect(service.isRunning()).toBe(false);
    });
  });

  describe('skippedDuplicates (#149/T5)', () => {
    it('defaults to 0 when the caller omits it', () => {
      service.startImport(TARGET_B, CHANNEL_ORIGIN, addPlan(ROWS));

      expect(service.skippedDuplicates()).toBe(0);

      runTwoRowsToDone();
      httpMock.expectOne(SYNC_IMPORTED_B).flush(null, { status: 204, statusText: 'No Content' });
      httpMock.expectOne(RESYNC_B).flush(null, { status: 202, statusText: 'Accepted' });
    });

    it('reports the caller-supplied skip count even when every row was a duplicate and nothing queues', () => {
      // The fresh check filtered every row out, leaving an empty list — the engine refuses to
      // start on an empty queue, but the skip count must still reach the user.
      service.startImport(TARGET_B, CHANNEL_ORIGIN, addPlan([]), 2);

      expect(service.isRunning()).toBe(false);
      expect(service.queue()).toEqual([]);
      expect(service.skippedDuplicates()).toBe(2);
    });

    it('reset() clears it back to 0', () => {
      service.startImport(TARGET_B, CHANNEL_ORIGIN, addPlan([]), 2);
      expect(service.skippedDuplicates()).toBe(2);

      service.reset();

      expect(service.skippedDuplicates()).toBe(0);
    });
  });

  // #149: whether the caller's fresh pre-send check (already-present-filter.ts) actually ran —
  // distinct from skippedDuplicates above, which alone cannot tell "nothing to skip" apart from
  // "could not check". A caller that never passes the fifth argument (every pre-fix test above, and
  // every caller that predates this fix) must keep reading as "checked".
  describe('duplicateCheckAvailable (#149)', () => {
    it('defaults to true when the caller omits it', () => {
      service.startImport(TARGET_B, CHANNEL_ORIGIN, addPlan(ROWS));

      expect(service.duplicateCheckAvailable()).toBe(true);

      runTwoRowsToDone();
      httpMock.expectOne(SYNC_IMPORTED_B).flush(null, { status: 204, statusText: 'No Content' });
      httpMock.expectOne(RESYNC_B).flush(null, { status: 202, statusText: 'Accepted' });
    });

    it('reports false when the caller says its check could not run, even though the run itself still starts', () => {
      service.startImport(TARGET_B, CHANNEL_ORIGIN, addPlan(ROWS), 0, false);

      expect(service.duplicateCheckAvailable()).toBe(false);
      // The service runs whatever plan it is handed — the refusal of add/renameSource rows on an
      // unchecked read happens before this call, in `recheckTransferPlan` (#457).
      expect(service.isRunning()).toBe(true);

      runTwoRowsToDone();
      httpMock.expectOne(SYNC_IMPORTED_B).flush(null, { status: 204, statusText: 'No Content' });
      httpMock.expectOne(RESYNC_B).flush(null, { status: 202, statusText: 'Accepted' });
    });

    it('reset() clears it back to true', () => {
      service.startImport(TARGET_B, CHANNEL_ORIGIN, addPlan([]), 2, false);
      expect(service.duplicateCheckAvailable()).toBe(false);

      service.reset();

      expect(service.duplicateCheckAvailable()).toBe(true);
    });
  });

  // #457: the add/renameSource rows the caller's fresh pre-run check refused because its read of
  // the target could not rule out a duplicate (failed, timed out, or incomplete). The service gets
  // the plan already trimmed; this pins that the count reaches the notice and that a trimmed plan
  // puts no ADD on the wire.
  describe('targetUncheckedSkipped (#457)', () => {
    it('defaults to 0 when the caller omits it', () => {
      service.startImport(TARGET_B, CHANNEL_ORIGIN, addPlan([]));

      expect(service.targetUncheckedSkipped()).toBe(0);
      expect(service.duplicateNoticePending()).toBe(false);
    });

    it('opens the notice for rows refused on a failed read too', () => {
      service.startImport(TARGET_B, CHANNEL_ORIGIN, { rows: [] }, 0, false, 0, 1);

      expect(service.duplicateNoticePending()).toBe(true);
      httpMock.expectNone(GQL_ENDPOINT);
    });

    it('opens the notice for a plan emptied by the refusal, and sends nothing', () => {
      const started = service.startImport(TARGET_B, CHANNEL_ORIGIN, { rows: [] }, 0, true, 0, 2);

      expect(started).toBe(false);
      expect(service.targetUncheckedSkipped()).toBe(2);
      expect(service.duplicateNoticePending()).toBe(true);
      httpMock.expectNone(GQL_ENDPOINT);
    });

    it('runs the adopt row the refusal kept as an UPDATE, with no ADD on the wire', () => {
      service.startImport(
        TARGET_B,
        CHANNEL_ORIGIN,
        { rows: [adoptRow(SOURCE_X, 'KappaOld')] },
        0,
        false,
        1,
        2,
      );

      const mutation = nextMutation();
      const query = (mutation.request.body as { query: string }).query;
      expect(query).toContain('UpdateEmoteAlias');
      expect(query).not.toContain('AddEmote');
      flushApplied(mutation);
      vi.advanceTimersByTime(RUN_DELAY_MS);

      expect(service.isRunning()).toBe(false);
      expect(service.targetUncheckedSkipped()).toBe(2);
      httpMock.expectOne(RESYNC_B).flush(null, { status: 202, statusText: 'Accepted' });
    });

    it('is cleared by reset() and by a blocked pre-check', () => {
      service.startImport(TARGET_B, CHANNEL_ORIGIN, { rows: [] }, 0, true, 0, 2);
      service.reset();
      expect(service.targetUncheckedSkipped()).toBe(0);

      service.startImport(TARGET_B, CHANNEL_ORIGIN, { rows: [] }, 0, true, 0, 2);
      service.reportTargetCheckBlocked('unavailable');
      expect(service.targetUncheckedSkipped()).toBe(0);
    });
  });

  // #149 P2 (independent review): a fully-refused (all-duplicates) startImport leaves no run/queue
  // behind, so this transient flag is what lets `dockVisible()` (`usage-stats-page.ts`, via
  // `action-dock.ts`) mount the notice at all — and what lets it clear on its own afterwards rather
  // than requiring a dismiss control that, in that refused case, has nothing to attach to.
  describe('duplicateNoticePending (#149 P2)', () => {
    it('defaults to false when the caller omits skip info entirely', () => {
      service.startImport(TARGET_B, CHANNEL_ORIGIN, addPlan(ROWS));

      expect(service.duplicateNoticePending()).toBe(false);

      runTwoRowsToDone();
      httpMock.expectOne(SYNC_IMPORTED_B).flush(null, { status: 204, statusText: 'No Content' });
      httpMock.expectOne(RESYNC_B).flush(null, { status: 202, statusText: 'Accepted' });
    });

    it('becomes true when the call reports a skip count, even for a refused (all-duplicates) run', () => {
      service.startImport(TARGET_B, CHANNEL_ORIGIN, addPlan([]), 2);

      expect(service.duplicateNoticePending()).toBe(true);
    });

    // #457: an unavailable check alone has nothing left to show — it only picks the wording of the
    // refused-rows line — so it opens no empty notice window (an adopt-only plan on a failed read).
    it('stays false when the call reports the check unavailable but nothing skipped or refused', () => {
      service.startImport(TARGET_B, CHANNEL_ORIGIN, addPlan(ROWS), 0, false);

      expect(service.duplicateNoticePending()).toBe(false);

      runTwoRowsToDone();
      httpMock.expectOne(SYNC_IMPORTED_B).flush(null, { status: 204, statusText: 'No Content' });
      httpMock.expectOne(RESYNC_B).flush(null, { status: 202, statusText: 'Accepted' });
    });

    // #460: a start that ran nothing keeps the longer window; the 4 s one is the mixed plan's.
    it('clears itself after DUPLICATE_NOTICE_MS without any dismiss call, for a start that began a run', () => {
      service.startImport(TARGET_B, CHANNEL_ORIGIN, addPlan(ROWS), 2);
      expect(service.duplicateNoticePending()).toBe(true);

      vi.advanceTimersByTime(3999);
      expect(service.duplicateNoticePending()).toBe(true);

      vi.advanceTimersByTime(1);
      expect(service.duplicateNoticePending()).toBe(false);

      runTwoRowsToDone();
      httpMock.expectOne(SYNC_IMPORTED_B).flush(null, { status: 204, statusText: 'No Content' });
      httpMock.expectOne(RESYNC_B).flush(null, { status: 202, statusText: 'Accepted' });
    });

    it('holds the notice for ABORTED_DELETE_NOTICE_MS when the start began no run (every row refused)', () => {
      service.startImport(TARGET_B, CHANNEL_ORIGIN, addPlan([]), 0, true, 0, 3);
      expect(service.duplicateNoticePending()).toBe(true);
      expect(service.refusalNoticeRunId()).toBeNull();

      vi.advanceTimersByTime(ABORTED_DELETE_NOTICE_MS - 1);
      expect(service.duplicateNoticePending()).toBe(true);

      vi.advanceTimersByTime(1);
      expect(service.duplicateNoticePending()).toBe(false);
    });

    it("a second call within the window restarts it, rather than the first call's timer cutting the new notice short", () => {
      service.startImport(TARGET_B, CHANNEL_ORIGIN, addPlan([]), 2);
      vi.advanceTimersByTime(7000);

      service.startImport(TARGET_C, CHANNEL_ORIGIN, addPlan([]), 3);
      vi.advanceTimersByTime(2000);

      // 9000 ms after the first call, but only 2000 ms after the second — still pending.
      expect(service.duplicateNoticePending()).toBe(true);

      vi.advanceTimersByTime(ABORTED_DELETE_NOTICE_MS - 2000);
      expect(service.duplicateNoticePending()).toBe(false);
    });

    it('reset() clears it immediately, without waiting out the timer', () => {
      service.startImport(TARGET_B, CHANNEL_ORIGIN, addPlan([]), 2);
      expect(service.duplicateNoticePending()).toBe(true);

      service.reset();

      expect(service.duplicateNoticePending()).toBe(false);
    });
  });

  // #460: the refusal counts of the start travel on the run it opened, so the settled summary can
  // keep naming them and a later refused start cannot rewrite them.
  describe('run-bound refusal counts (#460)', () => {
    function settleRun(): void {
      runTwoRowsToDone();
      httpMock.expectOne(SYNC_IMPORTED_B).flush(null, { status: 204, statusText: 'No Content' });
      httpMock.expectOne(RESYNC_B).flush(null, { status: 202, statusText: 'Accepted' });
    }

    it('records both counts and the wording flag on the run the start opened', () => {
      service.startImport(TARGET_B, CHANNEL_ORIGIN, addPlan(ROWS), 0, false, 2, 3);

      const run = service.run();
      expect(run?.targetUncheckedSkipped).toBe(3);
      expect(run?.duplicateCheckAvailable).toBe(false);
      expect(run?.replaceSkippedDrift).toBe(2);
      expect(service.refusalNoticeRunId()).toBe(run?.runId);

      settleRun();
    });

    it('defaults the run-bound counts to none, with the check available', () => {
      service.startImport(TARGET_B, CHANNEL_ORIGIN, addPlan(ROWS));

      expect(service.run()?.targetUncheckedSkipped).toBe(0);
      expect(service.run()?.replaceSkippedDrift).toBe(0);
      expect(service.run()?.duplicateCheckAvailable).toBe(true);

      settleRun();
    });

    it('a refused start leaves the shown run untouched, whatever it refused itself', () => {
      service.startImport(TARGET_B, CHANNEL_ORIGIN, addPlan(ROWS), 0, true, 0, 1);
      const shown = service.run();
      settleRun();
      expect(service.run()?.runId).toBe(shown?.runId);

      expect(service.startImport(TARGET_C, CHANNEL_ORIGIN, addPlan([]), 0, false, 4, 5)).toBe(
        false,
      );

      expect(service.run()?.runId).toBe(shown?.runId);
      expect(service.run()?.targetUncheckedSkipped).toBe(1);
      expect(service.run()?.duplicateCheckAvailable).toBe(true);
      expect(service.run()?.replaceSkippedDrift).toBe(0);
      // The refused call's own counts live on the transient signals only, with no run behind them.
      expect(service.targetUncheckedSkipped()).toBe(5);
      expect(service.refusalNoticeRunId()).toBeNull();
    });

    it('reset() forgets which run the notice belongs to', () => {
      service.startImport(TARGET_B, CHANNEL_ORIGIN, addPlan(ROWS), 0, true, 0, 1);
      settleRun();

      service.reset();

      expect(service.refusalNoticeRunId()).toBeNull();
      expect(service.run()).toBeNull();
    });
  });

  // Spec 4.5 point 17, AK 32: `import-flow.ts`'s `start()` calls this when the shared pre-check
  // blocks a replace-carrying plan before `recheckTransferPlan` even runs — nothing starts, and
  // the reason is shown at the same transient spot the drift/skip notices above use.
  describe('reportTargetCheckBlocked (spec 4.5 point 17, AK 32)', () => {
    it('sets the block reason and the shared duplicateNoticePending window together', () => {
      service.reportTargetCheckBlocked('notEditable');

      expect(service.targetCheckBlockReason()).toBe('notEditable');
      expect(service.duplicateNoticePending()).toBe(true);
    });

    it('clears itself after ABORTED_DELETE_NOTICE_MS: no run is behind it, like any start that began none (#460)', () => {
      service.reportTargetCheckBlocked('unavailable');

      vi.advanceTimersByTime(ABORTED_DELETE_NOTICE_MS - 1);
      expect(service.duplicateNoticePending()).toBe(true);

      vi.advanceTimersByTime(1);
      expect(service.duplicateNoticePending()).toBe(false);
    });

    it('startImport() clears a standing block reason, whatever it goes on to start', () => {
      service.reportTargetCheckBlocked('notEditable');
      expect(service.targetCheckBlockReason()).toBe('notEditable');

      service.startImport(TARGET_B, CHANNEL_ORIGIN, addPlan(ROWS));

      expect(service.targetCheckBlockReason()).toBeNull();

      runTwoRowsToDone();
      httpMock.expectOne(SYNC_IMPORTED_B).flush(null, { status: 204, statusText: 'No Content' });
      httpMock.expectOne(RESYNC_B).flush(null, { status: 202, statusText: 'Accepted' });
    });

    it('reset() clears the block reason immediately, without waiting out the timer', () => {
      service.reportTargetCheckBlocked('notSelectable');
      expect(service.targetCheckBlockReason()).toBe('notSelectable');

      service.reset();

      expect(service.targetCheckBlockReason()).toBeNull();
      expect(service.duplicateNoticePending()).toBe(false);
    });

    // Final fix wave A7: a finished pre-run's duplicate/drift counts used to survive into a
    // *later* blocked pre-check — the dock would still show "N skipped as duplicate" next to a
    // block reason that has nothing to do with that earlier run.
    it('resets skippedDuplicates, replaceSkippedDrift and duplicateCheckAvailable to their neutral values', () => {
      service.skippedDuplicates.set(3);
      service.duplicateCheckAvailable.set(false);
      service.replaceSkippedDrift.set(2);

      service.reportTargetCheckBlocked('notEditable');

      expect(service.skippedDuplicates()).toBe(0);
      expect(service.duplicateCheckAvailable()).toBe(true);
      expect(service.replaceSkippedDrift()).toBe(0);
    });
  });

  // R15: the engine sets isRunning false *before* the closing calls go out, so a second run can be
  // started while the first one's follow-up is still in flight. Everything the follow-up needs hangs
  // off the run's own record — and since #256 so do its answers: a late answer of run 1 is booked on
  // run 1's record, never on the dock's projections of run 2.
  it("books a superseded run's late answers on its own record and retries the current one instead", () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    service.startImport(TARGET_B, CHANNEL_ORIGIN, addPlan(ROWS));
    const firstRunId = service.run()?.runId;
    runTwoRowsToDone();

    const staleReport = httpMock.expectOne(SYNC_IMPORTED_B);
    const staleResync = httpMock.expectOne(RESYNC_B);
    expect(service.syncReport()).toBe('pending');

    // Run 2, started while run 1's follow-up is still open — the engine allows it, isRunning is
    // already false.
    expect(service.isRunning()).toBe(false);
    service.startImport(
      TARGET_C,
      FILE_ORIGIN,
      addPlan([{ sevenTvEmoteId: '7tv-9', name: 'Clueless', imageUrl: null }]),
    );
    expect(service.isRunning()).toBe(true);

    flushApplied(httpMock.expectOne(GQL_ENDPOINT));
    vi.advanceTimersByTime(RUN_DELAY_MS);
    httpMock.expectOne(SYNC_IMPORTED_C).flush(null, { status: 204, statusText: 'No Content' });
    httpMock.expectOne(RESYNC_C).flush(null, { status: 202, statusText: 'Accepted' });
    expect(service.syncReport()).toBe('succeeded');
    expect(service.resyncTrigger()).toBe('succeeded');

    // Run 1 answers late, and badly — it must not flip either signal of run 2.
    expect(service.isSettling()).toBe(true);
    staleReport.flush({}, { status: 401, statusText: 'Unauthorized' });
    staleResync.flush({ errorCode: 'resync_cooldown_active' }, { status: 429, statusText: 'Too' });

    expect(service.syncReport()).toBe('succeeded');
    expect(service.resyncTrigger()).toBe('succeeded');
    expect(service.run()?.targetChannelName).toBe('kanal_c');
    expect(service.run()?.result?.doneKeys).toEqual(['5:7tv-9#Clueless']);
    // Run 1 closed on its failed report; with run 2 on screen it is not shown again — its failure
    // stays on its record and in the console.
    expect(service.isSettling()).toBe(false);
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('did not succeed'),
      expect.objectContaining({ runId: firstRunId, report: 'sync-imported', state: 'failed' }),
    );

    // And a retry now belongs to run 2: run 2's keys, run 2's channel — never run 1's.
    service.retrySyncReport();
    const retryReq = httpMock.expectOne(SYNC_IMPORTED_C);
    expect(retryReq.request.body).toEqual({
      sevenTvEmoteIds: ['7tv-9'],
      sourceChannelName: null,
      sourceKind: 'file',
      leaderboardSort: null,
      targetEmoteSetId: 'set-c',
    });
    retryReq.flush(null, { status: 204, statusText: 'No Content' });
    httpMock.expectNone(SYNC_IMPORTED_B);
  });

  /** Answers the next mutation — as applied unless `body` says otherwise — and waits out the
   *  pacing delay behind it. */
  function answerNext(body?: object): void {
    const request = httpMock.expectOne(GQL_ENDPOINT);
    if (body === undefined) {
      flushApplied(request);
    } else {
      request.flush(body);
    }
    vi.advanceTimersByTime(RUN_DELAY_MS);
  }

  function nextMutation() {
    return httpMock.expectOne(GQL_ENDPOINT);
  }

  // The acceptance check of the plan-driven run: a plan of `add` rows only is a plain copy, and it
  // must put exactly the requests on the wire it always did — the mutations, then the report, then
  // the resync, in that order and with those bodies.
  it('sends exactly the plain-copy requests for a plan of add rows only', () => {
    const sent: { method: string; url: string; body: unknown }[] = [];
    const record = (req: ReturnType<HttpTestingController['expectOne']>) => {
      sent.push({ method: req.request.method, url: req.request.url, body: req.request.body });
      return req;
    };

    service.startImport(TARGET_B, CHANNEL_ORIGIN, addPlan(ROWS));
    flushApplied(record(httpMock.expectOne(GQL_ENDPOINT)));
    vi.advanceTimersByTime(RUN_DELAY_MS);
    flushApplied(record(httpMock.expectOne(GQL_ENDPOINT)));
    vi.advanceTimersByTime(RUN_DELAY_MS);
    record(httpMock.expectOne(SYNC_IMPORTED_B)).flush(null, { status: 204, statusText: 'OK' });
    record(httpMock.expectOne(RESYNC_B)).flush(null, { status: 202, statusText: 'Accepted' });

    // A literal copy of the mutation a plain copy has always sent — not read back from the
    // request, so a changed mutation body fails here.
    const addQuery = `
  mutation AddEmote($setId: Id!, $emoteId: Id!, $alias: String) {
    emoteSets {
      emoteSet(id: $setId) {
        addEmote(id: { emoteId: $emoteId, alias: $alias }) {
          id
        }
      }
    }
  }
`;
    expect(sent).toEqual([
      {
        method: 'POST',
        url: GQL_ENDPOINT,
        body: { query: addQuery, variables: { setId: 'set-b', emoteId: '7tv-1', alias: 'PogU' } },
      },
      {
        method: 'POST',
        url: GQL_ENDPOINT,
        body: { query: addQuery, variables: { setId: 'set-b', emoteId: '7tv-2', alias: 'KEKW' } },
      },
      {
        method: 'POST',
        url: SYNC_IMPORTED_B,
        body: {
          sevenTvEmoteIds: ['7tv-1', '7tv-2'],
          sourceChannelName: 'brudivoeller_tv',
          sourceKind: 'channel',
          leaderboardSort: null,
          targetEmoteSetId: 'set-b',
        },
      },
      { method: 'POST', url: RESYNC_B, body: {} },
    ]);
    expect(service.run()?.settlement).toBe('settled');
    expect(service.removalReport()).toBe('idle');
  });

  describe('transfer plan rows', () => {
    it('sends the alias a rename row carries, not the source name', () => {
      service.startImport(TARGET_B, CHANNEL_ORIGIN, { rows: [renameRow(SOURCE_X, 'KappaAlt')] });

      const req = nextMutation();
      expect(req.request.body.query).toContain('addEmote(');
      expect(req.request.body.variables).toEqual({
        setId: 'set-b',
        emoteId: 'src-x',
        alias: 'KappaAlt',
      });
      flushApplied(req);
      vi.advanceTimersByTime(RUN_DELAY_MS);

      expect(httpMock.expectOne(SYNC_IMPORTED_B).request.body.sevenTvEmoteIds).toEqual(['src-x']);
      httpMock.expectOne(RESYNC_B).flush(null, { status: 202, statusText: 'Accepted' });
    });

    it('sends a replace row as REMOVE of the target, then ADD of the source, back to back on one set', () => {
      service.startImport(TARGET_B, CHANNEL_ORIGIN, {
        rows: [replaceRow(SOURCE_X, 'tgt-x'), addRow(SOURCE_Y)],
      });

      expect(service.destructiveOpen()).toBe(true);
      const remove = nextMutation();
      expect(remove.request.body.query).toContain('removeEmote(id: { emoteId: $emoteId })');
      expect(remove.request.body.variables).toEqual({ setId: 'set-b', emoteId: 'tgt-x' });
      flushApplied(remove);
      vi.advanceTimersByTime(RUN_DELAY_MS);

      // The ADD of the same row comes next — before the next row's request.
      const add = nextMutation();
      expect(add.request.body.query).toContain('addEmote(');
      expect(add.request.body.variables).toEqual({
        setId: 'set-b',
        emoteId: 'src-x',
        alias: 'Kappa',
      });
      flushApplied(add);
      vi.advanceTimersByTime(RUN_DELAY_MS);

      const next = nextMutation();
      expect(next.request.body.variables).toEqual({
        setId: 'set-b',
        emoteId: 'src-y',
        alias: 'Pog',
      });
      flushApplied(next);
      vi.advanceTimersByTime(RUN_DELAY_MS);

      // Destructive until closed (#256): the removal report still has to be answered.
      expect(service.destructiveOpen()).toBe(true);
      httpMock.expectOne(SYNC_IMPORTED_B).flush(null, { status: 204, statusText: 'OK' });
      httpMock.expectOne(SYNC_DELETED_B).flush(deletedAnswer());
      expect(service.destructiveOpen()).toBe(false);
      httpMock.expectOne(RESYNC_B).flush(null, { status: 202, statusText: 'Accepted' });
    });

    describe('a removed target the same run added back (#444)', () => {
      // Source X:A, X:B, Y:C against a target X:C: the replace of Y:C removes X, a further row adds
      // X:B back. `sync-deleted` without entries would archive X with the new X:B.
      const tgtUnderB: ImportRow = { sevenTvEmoteId: 'tgt-x', name: 'B', imageUrl: null };

      it('leaves the re-added id out of sync-deleted and still counts the REMOVE', () => {
        service.startImport(TARGET_B, CHANNEL_ORIGIN, {
          rows: [replaceRow(SOURCE_X, 'tgt-x'), replaceRow(SOURCE_Z, 'tgt-z'), addRow(tgtUnderB)],
        });
        for (let step = 0; step < 5; step++) {
          answerNext();
        }

        expect(service.run()?.removedCount).toBe(2);
        expect(httpMock.expectOne(SYNC_IMPORTED_B).request.body.sevenTvEmoteIds).toEqual([
          'src-x',
          'src-z',
          'tgt-x',
        ]);
        const removalReq = httpMock.expectOne(SYNC_DELETED_B);
        expect(removalReq.request.body.sevenTvEmoteIds).toEqual(['tgt-z']);
        removalReq.flush(deletedAnswer());
        httpMock.expectOne(RESYNC_B).flush(null, { status: 202, statusText: 'Accepted' });
      });

      it('still reports the id when its re-add failed', () => {
        service.startImport(TARGET_B, CHANNEL_ORIGIN, {
          rows: [replaceRow(SOURCE_X, 'tgt-x'), addRow(tgtUnderB)],
        });
        answerNext();
        answerNext();
        answerNext(gqlRejection('BAD_REQUEST something else', 400));

        expect(service.run()?.result?.items[1].status).toBe('failed');
        const removalReq = httpMock.expectOne(SYNC_DELETED_B);
        expect(removalReq.request.body.sevenTvEmoteIds).toEqual(['tgt-x']);
        httpMock.expectOne(SYNC_IMPORTED_B).flush(null, { status: 204, statusText: 'OK' });
        removalReq.flush(deletedAnswer());
        httpMock.expectOne(RESYNC_B).flush(null, { status: 202, statusText: 'Accepted' });
      });

      it('sends no sync-deleted when the only removed id was added back, resyncs directly and closes', () => {
        service.startImport(TARGET_B, CHANNEL_ORIGIN, {
          rows: [replaceRow(SOURCE_X, 'tgt-x'), addRow(tgtUnderB)],
        });
        answerNext();
        answerNext();
        answerNext();

        expect(service.run()?.removalReport).toBe('idle');
        httpMock.expectNone(SYNC_DELETED_B);
        httpMock.expectOne(SYNC_IMPORTED_B).flush(null, { status: 204, statusText: 'OK' });
        httpMock
          .expectOne(RESYNC_B)
          .flush({ errorCode: 'resync_cooldown_active' }, { status: 429, statusText: 'Too Many' });

        expect(service.resyncTrigger()).toBe('cooldown');
        expect(service.run()?.phase).toBe('closed');
        expect(service.destructiveOpen()).toBe(false);
        expect(service.run()?.removedCount).toBe(1);
      });
    });

    it('sends an adopt row as one updateEmoteAlias, old alias in the id and source name as argument, and no addEmote', () => {
      service.startImport(TARGET_B, CHANNEL_ORIGIN, { rows: [adoptRow(SOURCE_X, 'KappaOld')] });

      const req = nextMutation();
      expect(req.request.body.query).toContain(
        'updateEmoteAlias(id: { emoteId: $emoteId, alias: $currentAlias }, alias: $alias)',
      );
      expect(req.request.body.query).not.toContain('addEmote');
      expect(req.request.body.variables).toEqual({
        setId: 'set-b',
        emoteId: 'src-x',
        currentAlias: 'KappaOld',
        alias: 'Kappa',
      });
      flushApplied(req);
      vi.advanceTimersByTime(RUN_DELAY_MS);

      // An adopt reports nothing — only the resync pulls the renamed entry in.
      expect(service.queue()[0].status).toBe('done');
      httpMock.expectNone(SYNC_IMPORTED_B);
      httpMock.expectNone(SYNC_DELETED_B);
      httpMock.expectOne(RESYNC_B).flush(null, { status: 202, statusText: 'Accepted' });
    });

    it('gives a 409 its own reason, keeps 7TV text for the protocol and runs on', () => {
      service.startImport(TARGET_B, CHANNEL_ORIGIN, {
        rows: [adoptRow(SOURCE_X, 'KappaOld'), addRow(SOURCE_Y)],
      });

      answerNext(gqlRejection('BAD_REQUEST emote name conflict', 409));
      answerNext();

      const [adopt, add] = service.run()?.result?.items ?? [];
      expect(adopt.status).toBe('failed');
      expect(adopt.errorMessage).toBe('Name inzwischen vergeben.');
      expect(adopt.sevenTvErrorMessage).toBe('BAD_REQUEST emote name conflict');
      expect(add.status).toBe('done');
      expect(service.abortedForPrivileges()).toBe(false);

      expect(httpMock.expectOne(SYNC_IMPORTED_B).request.body.sevenTvEmoteIds).toEqual(['src-y']);
      httpMock.expectOne(RESYNC_B).flush(null, { status: 202, statusText: 'Accepted' });
    });

    it('marks a replace that failed after its REMOVE with the gap reason and reports the removal', () => {
      service.startImport(TARGET_B, CHANNEL_ORIGIN, { rows: [replaceRow(SOURCE_X, 'tgt-x')] });

      answerNext();
      answerNext(gqlRejection('BAD_REQUEST this emote has a conflicting name', 409));

      const [row] = service.run()?.result?.items ?? [];
      expect(row).toMatchObject({ status: 'failed', failedStep: 1, completedSteps: 1 });
      expect(row.errorMessage).toBe('Entfernt, aber nicht hinzugefügt.');
      expect(row.sevenTvErrorMessage).toBe('BAD_REQUEST this emote has a conflicting name');
      expect(service.run()?.removedCount).toBe(1);

      httpMock.expectNone(SYNC_IMPORTED_B);
      const removalReq = httpMock.expectOne(SYNC_DELETED_B);
      expect(removalReq.request.body.sevenTvEmoteIds).toEqual(['tgt-x']);
      removalReq.flush(deletedAnswer());
      httpMock.expectOne(RESYNC_B).flush(null, { status: 202, statusText: 'Accepted' });
    });

    it("reports the removal to the target set's sync-deleted, expecting the target channel of an active set", () => {
      service.startImport(TARGET_B, CHANNEL_ORIGIN, { rows: [replaceRow(SOURCE_X, 'tgt-x')] });
      answerNext();
      answerNext();

      httpMock.expectOne(SYNC_IMPORTED_B).flush(null, { status: 204, statusText: 'OK' });
      const removal = httpMock.expectOne(SYNC_DELETED_B);
      expect(removal.request.method).toBe('POST');
      expect(removal.request.body).toEqual({
        sevenTvEmoteIds: ['tgt-x'],
        expectedChannelName: 'kanal_b',
        targetOwnerTwitchId: null,
      });
      expect(service.removalReport()).toBe('pending');
      // F15: the resync waits for the removal report's answer.
      httpMock.expectNone(RESYNC_B);
      removal.flush(deletedAnswer());
      expect(service.removalReport()).toBe('succeeded');
      expect(service.removalReportReason()).toBeNull();
      httpMock.expectOne(RESYNC_B).flush(null, { status: 202, statusText: 'Accepted' });
    });

    // Spec 6.5, F15, AK 27: a channel the removal report's answer names in resyncTriggered was
    // resynced by the backend already — the import's own resync skips it.
    it('skips its own resync when the removal report says the backend already resynced the channel', () => {
      service.startImport(TARGET_B, CHANNEL_ORIGIN, { rows: [replaceRow(SOURCE_X, 'tgt-x')] });
      answerNext();
      answerNext();

      httpMock.expectOne(SYNC_IMPORTED_B).flush(null, { status: 204, statusText: 'OK' });
      httpMock.expectOne(SYNC_DELETED_B).flush(
        deletedAnswer({
          channels: [{ channelName: 'kanal_b', archivedCount: 1, notFoundIds: [] }],
          resyncTriggered: ['kanal_b'],
        }),
      );

      httpMock.expectNone(RESYNC_B);
      expect(service.removalReport()).toBe('succeeded');
      // The import never takes 'backendTriggered' — it simply stays idle.
      expect(service.resyncTrigger()).toBe('idle');
    });

    // Spec 6.5: a tracked target that is not the channel's active set expects no channel — and, as
    // before, gets no import resync (it would resync the active set, not this one).
    it('reports a removal from a non-active set without an expected channel and without a resync', () => {
      service.startImport({ ...TARGET_B, isActiveSet: false }, CHANNEL_ORIGIN, {
        rows: [replaceRow(SOURCE_X, 'tgt-x')],
      });
      answerNext();
      answerNext();

      httpMock.expectOne(SYNC_IMPORTED_B).flush(null, { status: 204, statusText: 'OK' });
      const removal = httpMock.expectOne(SYNC_DELETED_B);
      expect(removal.request.body).toEqual({
        sevenTvEmoteIds: ['tgt-x'],
        expectedChannelName: null,
        targetOwnerTwitchId: null,
      });
      removal.flush(deletedAnswer());

      httpMock.expectNone(RESYNC_B);
      expect(service.removalReport()).toBe('succeeded');
    });

    // AK 15: the removal report reads its answer through the same threeway classification.
    // #255: kept apart from the notTracked case below — the two read differently to a user.
    it('reads an unresolved expected channel in the removal answer with reason activeSetDiffers as partial/channelMismatchActiveSetDiffers', () => {
      service.startImport(TARGET_B, CHANNEL_ORIGIN, { rows: [replaceRow(SOURCE_X, 'tgt-x')] });
      answerNext();
      answerNext();

      httpMock.expectOne(SYNC_IMPORTED_B).flush(null, { status: 204, statusText: 'OK' });
      httpMock.expectOne(SYNC_DELETED_B).flush(
        deletedAnswer({
          unresolvedChannel: { channelName: 'kanal_b', reason: 'activeSetDiffers' },
          resyncTriggered: ['kanal_b'],
        }),
      );

      expect(service.removalReport()).toBe('partial');
      expect(service.removalReportReason()).toBe('channelMismatchActiveSetDiffers');
      httpMock.expectNone(RESYNC_B);
    });

    it('reads an unresolved expected channel in the removal answer with reason notTracked as partial/channelMismatchNotTracked', () => {
      service.startImport(TARGET_B, CHANNEL_ORIGIN, { rows: [replaceRow(SOURCE_X, 'tgt-x')] });
      answerNext();
      answerNext();

      httpMock.expectOne(SYNC_IMPORTED_B).flush(null, { status: 204, statusText: 'OK' });
      httpMock.expectOne(SYNC_DELETED_B).flush(
        deletedAnswer({
          unresolvedChannel: { channelName: 'kanal_b', reason: 'notTracked' },
        }),
      );
      // The report's own resyncTriggered is empty here (a notTracked channel is never resynced
      // server-side), so the client's unconditional fallback (import's own resync, unchanged by
      // #255) fires the same as it would for any other unacknowledged channel.
      httpMock.expectOne(RESYNC_B).flush(null, { status: 202, statusText: 'Accepted' });

      expect(service.removalReport()).toBe('partial');
      expect(service.removalReportReason()).toBe('channelMismatchNotTracked');
    });

    // addendum N4, AK 40: a channel mismatch is recorded and, for activeSetDiffers, already being
    // resynced — a retry could only repeat it, so the service refuses one, no request, for either
    // reason.
    it('refuses a manual retry of a removal report that ended partial/channelMismatchActiveSetDiffers', () => {
      service.startImport(TARGET_B, CHANNEL_ORIGIN, { rows: [replaceRow(SOURCE_X, 'tgt-x')] });
      answerNext();
      answerNext();

      httpMock.expectOne(SYNC_IMPORTED_B).flush(null, { status: 204, statusText: 'OK' });
      httpMock.expectOne(SYNC_DELETED_B).flush(
        deletedAnswer({
          unresolvedChannel: { channelName: 'kanal_b', reason: 'activeSetDiffers' },
          resyncTriggered: ['kanal_b'],
        }),
      );
      expect(service.removalReportReason()).toBe('channelMismatchActiveSetDiffers');

      service.retryRemovalReport();

      httpMock.expectNone(SYNC_DELETED_B);
      expect(service.removalReport()).toBe('partial');
    });

    // AK 15, #224: a vanished target set is failed/setNotFound, never succeeded — and the resync,
    // which the failed report did not cover, still runs.
    it('reads a 404 removal report after the retries as failed/setNotFound and still resyncs', () => {
      service.startImport(TARGET_B, CHANNEL_ORIGIN, { rows: [replaceRow(SOURCE_X, 'tgt-x')] });
      answerNext();
      answerNext();

      httpMock.expectOne(SYNC_IMPORTED_B).flush(null, { status: 204, statusText: 'OK' });
      httpMock.expectOne(SYNC_DELETED_B).flush(null, { status: 404, statusText: 'Not Found' });
      vi.advanceTimersByTime(2000);
      httpMock.expectOne(SYNC_DELETED_B).flush(null, { status: 404, statusText: 'Not Found' });
      vi.advanceTimersByTime(4000);
      httpMock.expectOne(SYNC_DELETED_B).flush(null, { status: 404, statusText: 'Not Found' });

      expect(service.removalReport()).toBe('failed');
      expect(service.removalReportReason()).toBe('setNotFound');
      httpMock.expectOne(RESYNC_B).flush(null, { status: 202, statusText: 'Accepted' });
      expect(service.resyncTrigger()).toBe('succeeded');
    });

    // #253, spec 4.5 point 16/6.6: the guard against a replace targeting an untracked account is
    // gone (DECISIONS "The replace lock for an untracked target falls") — the run starts and
    // reports its confirmed REMOVE through the same set-centric route every replace uses, whether
    // the target is tracked or not.
    it('starts a replace plan against an untracked target and reports the removal set-centrically', () => {
      service.startImport(TARGET_UNTRACKED, CHANNEL_ORIGIN, {
        rows: [replaceRow(SOURCE_X, 'tgt-x')],
      });

      expect(service.isRunning()).toBe(true);
      answerNext(); // REMOVE
      answerNext(); // ADD

      httpMock.expectOne(SYNC_IMPORTED_SET_U).flush(null, { status: 204, statusText: 'OK' });
      const removal = httpMock.expectOne(SYNC_DELETED_SET_U);
      expect(removal.request.body).toEqual({
        sevenTvEmoteIds: ['tgt-x'],
        expectedChannelName: null,
        targetOwnerTwitchId: null,
      });
      removal.flush(deletedAnswer());

      expect(service.removalReport()).toBe('succeeded');
      // No channel of ours to resync (T2.6) — untouched by the removal report's own resync fork.
      httpMock.expectNone(RESYNC_B);
      httpMock.expectNone(RESYNC_C);
    });

    // #256 P2-1 (Plan-256 review): a malformed 200 answer makes `classifySyncInSetResponse` throw
    // inside the `map` ahead of `retryTransientSyncFailures` — this proves that throw is retried
    // exactly like an HTTP failure (the comment beside that `map` call explains why: a plain
    // `TypeError`, not an `HttpErrorResponse`, so the 401/403 check never matches it) and, once the
    // retries are exhausted, still reaches an end state rather than leaving the run `reporting`
    // forever. Same case as `seven-tv-delete.service.spec.ts`'s and
    // `seven-tv-restore.service.spec.ts`'s own versions of this test, here for the import's
    // `sync-deleted` removal report.
    it('retries a malformed 200 removal answer that makes the classification throw, and closes the run once the retries are exhausted', () => {
      service.startImport(TARGET_UNTRACKED, CHANNEL_ORIGIN, {
        rows: [replaceRow(SOURCE_X, 'tgt-x')],
      });
      answerNext(); // REMOVE
      answerNext(); // ADD

      httpMock.expectOne(SYNC_IMPORTED_SET_U).flush(null, { status: 204, statusText: 'OK' });
      httpMock.expectOne(SYNC_DELETED_SET_U).flush(null);
      vi.advanceTimersByTime(2000);
      httpMock.expectOne(SYNC_DELETED_SET_U).flush(null);
      vi.advanceTimersByTime(4000);
      httpMock.expectOne(SYNC_DELETED_SET_U).flush(null);

      expect(service.removalReport()).toBe('failed');
      expect(service.removalReportReason()).toBe('other');
      expect(service.run()?.phase).toBe('closed');
    });

    it('sends no removal report when no REMOVE was confirmed — and no ADD after a failed REMOVE', () => {
      service.startImport(TARGET_B, CHANNEL_ORIGIN, {
        rows: [replaceRow(SOURCE_X, 'tgt-x'), addRow(SOURCE_Y)],
      });

      answerNext(gqlRejection('NOT_FOUND emote not in set', 404));
      // The next request is the next row's ADD, not the failed row's second step.
      const next = nextMutation();
      expect(next.request.body.variables.emoteId).toBe('src-y');
      flushApplied(next);
      vi.advanceTimersByTime(RUN_DELAY_MS);

      const [replace] = service.run()?.result?.items ?? [];
      expect(replace).toMatchObject({ status: 'failed', failedStep: 0, completedSteps: 0 });
      expect(replace.errorMessage).toBe('NOT_FOUND emote not in set');
      expect(service.run()?.removedCount).toBe(0);

      httpMock.expectOne(SYNC_IMPORTED_B).flush(null, { status: 204, statusText: 'OK' });
      httpMock.expectNone(SYNC_DELETED_B);
      httpMock.expectOne(RESYNC_B).flush(null, { status: 202, statusText: 'Accepted' });
      expect(service.removalReport()).toBe('idle');
    });

    it('re-sends a failed removal report from the same run record', () => {
      service.startImport(TARGET_B, CHANNEL_ORIGIN, { rows: [replaceRow(SOURCE_X, 'tgt-x')] });
      answerNext();
      answerNext();
      const record = service.run();

      httpMock.expectOne(SYNC_IMPORTED_B).flush(null, { status: 204, statusText: 'OK' });
      httpMock.expectOne(SYNC_DELETED_B).flush({}, { status: 401, statusText: 'Unauthorized' });
      httpMock.expectOne(RESYNC_B).flush(null, { status: 202, statusText: 'Accepted' });
      expect(service.removalReport()).toBe('failed');

      service.retryRemovalReport();

      const retry = httpMock.expectOne(SYNC_DELETED_B);
      expect(retry.request.body).toEqual({
        sevenTvEmoteIds: ['tgt-x'],
        expectedChannelName: 'kanal_b',
        targetOwnerTwitchId: null,
      });
      retry.flush(deletedAnswer());
      expect(service.removalReport()).toBe('succeeded');
      // The same run — its record is a new object after every answer, its id is its identity.
      expect(service.run()?.runId).toBe(record?.runId);
      httpMock.expectNone(SYNC_IMPORTED_B);
    });

    it('asks for unknown on a lost answer only when the plan has a replace row', () => {
      // Add-only: an HTTP 500 is `failed`, as it always was, and nothing is re-read.
      service.startImport(TARGET_B, CHANNEL_ORIGIN, addPlan([SOURCE_X]));
      httpMock.expectOne(GQL_ENDPOINT).flush('boom', { status: 500, statusText: 'Server Error' });
      vi.advanceTimersByTime(RUN_DELAY_MS);
      expect(service.run()?.result?.items[0].status).toBe('failed');
      expect(service.run()?.settlement).toBe('settled');
      httpMock.expectNone(GQL_ENDPOINT);

      // With a replace row in the plan, the same answer on an add row is `unknown`.
      service.startImport(TARGET_B, CHANNEL_ORIGIN, {
        rows: [replaceRow(SOURCE_X, 'tgt-x'), addRow(SOURCE_Y)],
      });
      answerNext();
      answerNext();
      httpMock.expectOne(GQL_ENDPOINT).flush('boom', { status: 500, statusText: 'Server Error' });
      vi.advanceTimersByTime(RUN_DELAY_MS);
      expect(service.run()?.result?.items[1].status).toBe('unknown');
      expect(service.run()?.settlement).toBe('pending');

      // The one re-read, answered with a failure so the run settles without it.
      httpMock.expectOne(GQL_ENDPOINT).flush({ errors: [{ message: 'unavailable' }] });
      httpMock.expectOne(SYNC_IMPORTED_B).flush(null, { status: 204, statusText: 'OK' });
      httpMock.expectOne(SYNC_DELETED_B).flush(deletedAnswer());
      httpMock.expectOne(RESYNC_B).flush(null, { status: 202, statusText: 'Accepted' });
    });

    // #285: a 200 that neither rejects nor confirms follows the same split as a lost answer.
    it('treats a 200 without the mutation result like a lost answer — failed add-only, unknown and re-read with a replace row', () => {
      service.startImport(TARGET_B, CHANNEL_ORIGIN, addPlan([SOURCE_X]));
      flushWithoutResult(nextMutation());
      vi.advanceTimersByTime(RUN_DELAY_MS);
      expect(service.run()?.result?.items[0].status).toBe('failed');
      expect(service.run()?.settlement).toBe('settled');
      httpMock.expectNone(GQL_ENDPOINT);

      service.startImport(TARGET_B, CHANNEL_ORIGIN, {
        rows: [replaceRow(SOURCE_X, 'tgt-x'), addRow(SOURCE_Y)],
      });
      answerNext();
      answerNext();
      flushWithoutResult(nextMutation());
      vi.advanceTimersByTime(RUN_DELAY_MS);
      expect(service.run()?.result?.items[1].status).toBe('unknown');

      // Read at once, like after a 5xx — and it confirms the ADD that was never confirmed.
      httpMock.expectOne(isSetRead).flush(
        setEntriesPage([
          { id: 'src-x', alias: 'Kappa' },
          { id: 'src-y', alias: 'Pog' },
        ]),
      );
      expect(service.run()?.result?.items.map((item) => item.status)).toEqual(['done', 'done']);
      const imported = httpMock.expectOne(SYNC_IMPORTED_B);
      expect(imported.request.body.sevenTvEmoteIds).toEqual(['src-x', 'src-y']);
      imported.flush(null, { status: 204, statusText: 'OK' });
      httpMock.expectOne(SYNC_DELETED_B).flush(deletedAnswer());
      httpMock.expectOne(RESYNC_B).flush(null, { status: 202, statusText: 'Accepted' });
    });

    it('clears up an unknown ADD through the re-read and reports it as imported', () => {
      service.startImport(TARGET_B, CHANNEL_ORIGIN, {
        rows: [replaceRow(SOURCE_X, 'tgt-x'), addRow(SOURCE_Y)],
      });
      answerNext();
      answerNext();
      httpMock.expectOne(GQL_ENDPOINT).flush('boom', { status: 502, statusText: 'Bad Gateway' });
      vi.advanceTimersByTime(RUN_DELAY_MS);

      const read = httpMock.expectOne(GQL_ENDPOINT);
      expect(read.request.body.query).toContain('emotes(page: $page, perPage: $perPage)');
      expect(read.request.headers.has('Authorization')).toBe(false);
      read.flush(
        setEntriesPage([
          { id: 'src-x', alias: 'Kappa' },
          { id: 'src-y', alias: 'Pog' },
        ]),
      );

      expect(service.run()?.settlement).toBe('settled');
      const row = service.run()?.result?.items[1];
      expect(row).toMatchObject({ status: 'done', completedSteps: 1, failedStep: null });
      expect(service.run()?.unknownCount).toBe(0);
      expect(service.run()?.result?.doneKeys).toEqual(['5:src-x#Kappa', '5:src-y#Pog']);

      expect(httpMock.expectOne(SYNC_IMPORTED_B).request.body.sevenTvEmoteIds).toEqual([
        'src-x',
        'src-y',
      ]);
      httpMock.expectOne(SYNC_DELETED_B).flush(deletedAnswer());
      httpMock.expectOne(RESYNC_B).flush(null, { status: 202, statusText: 'Accepted' });
    });

    it('settles an unknown REMOVE whose target is gone as a gap, counts it confirmed and reports the removal', () => {
      service.startImport(TARGET_B, CHANNEL_ORIGIN, { rows: [replaceRow(SOURCE_X, 'tgt-x')] });
      httpMock.expectOne(GQL_ENDPOINT).flush('boom', { status: 503, statusText: 'Unavailable' });
      vi.advanceTimersByTime(RUN_DELAY_MS);
      // No ADD after an unanswered REMOVE: the next request is the re-read.
      const read = httpMock.expectOne(GQL_ENDPOINT);
      expect(read.request.body.query).toContain('emotes(page');
      read.flush(setEntriesPage([{ id: 'other', alias: 'Other' }]));

      const [row] = service.run()?.result?.items ?? [];
      expect(row).toMatchObject({ status: 'failed', completedSteps: 1, failedStep: 1 });
      expect(row.errorMessage).toBe('Entfernt, aber nicht hinzugefügt.');
      expect(service.run()?.removedCount).toBe(1);
      // #256 issue point 4: the removal is confirmed and reported — not an unconfirmed one.
      expect(service.run()?.unknownRemovalCount).toBe(0);

      httpMock.expectNone(SYNC_IMPORTED_B);
      const removalReq = httpMock.expectOne(SYNC_DELETED_B);
      expect(removalReq.request.body.sevenTvEmoteIds).toEqual(['tgt-x']);
      removalReq.flush(deletedAnswer());
      httpMock.expectOne(RESYNC_B).flush(null, { status: 202, statusText: 'Accepted' });
    });

    it('leaves rows unknown when the re-read fails, keeps them out of sync-imported, but still reports their confirmed REMOVE', () => {
      service.startImport(TARGET_B, CHANNEL_ORIGIN, {
        rows: [replaceRow(SOURCE_X, 'tgt-x'), addRow(SOURCE_Y)],
      });
      answerNext();
      // The replace row's ADD gets no answer: REMOVE confirmed, ADD unknown.
      httpMock.expectOne(GQL_ENDPOINT).flush('boom', { status: 500, statusText: 'Server Error' });
      vi.advanceTimersByTime(RUN_DELAY_MS);
      answerNext();

      httpMock.expectOne(GQL_ENDPOINT).error(new ProgressEvent('error'));

      const [replace, add] = service.run()?.result?.items ?? [];
      expect(replace).toMatchObject({ status: 'unknown', completedSteps: 1, failedStep: 1 });
      expect(add.status).toBe('done');
      expect(service.run()).toMatchObject({
        settlement: 'settled',
        unknownCount: 1,
        removedCount: 1,
        // #256 issue point 4: this row's REMOVE is confirmed (failedStep 1 is the ADD) — it does
        // not count as an unconfirmed removal, even while still `unknown` overall.
        unknownRemovalCount: 0,
      });

      expect(httpMock.expectOne(SYNC_IMPORTED_B).request.body.sevenTvEmoteIds).toEqual(['src-y']);
      const removalReq = httpMock.expectOne(SYNC_DELETED_B);
      expect(removalReq.request.body.sevenTvEmoteIds).toEqual(['tgt-x']);
      removalReq.flush(deletedAnswer());
      httpMock.expectOne(RESYNC_B).flush(null, { status: 202, statusText: 'Accepted' });
    });

    it('sends no report before the settled outcome is published', () => {
      service.startImport(TARGET_B, CHANNEL_ORIGIN, {
        rows: [replaceRow(SOURCE_X, 'tgt-x'), addRow(SOURCE_Y)],
      });
      // #256 issue point 4: zero in flight, before the engine has even produced an unknown row.
      expect(service.run()?.unknownRemovalCount).toBe(0);
      answerNext();
      answerNext();
      httpMock.expectOne(GQL_ENDPOINT).flush('boom', { status: 500, statusText: 'Server Error' });
      vi.advanceTimersByTime(RUN_DELAY_MS);

      expect(service.isRunning()).toBe(false);
      expect(service.run()?.settlement).toBe('pending');
      httpMock.expectNone(SYNC_IMPORTED_B);
      httpMock.expectNone(SYNC_DELETED_B);
      httpMock.expectNone(RESYNC_B);
      expect(service.syncReport()).toBe('idle');

      httpMock.expectOne(GQL_ENDPOINT).flush(setEntriesPage([{ id: 'src-x', alias: 'Kappa' }]));

      expect(service.run()?.settlement).toBe('settled');
      expect(service.run()?.result?.items[1].status).toBe('failed');
      expect(service.syncReport()).toBe('pending');
      expect(httpMock.expectOne(SYNC_IMPORTED_B).request.body.sevenTvEmoteIds).toEqual(['src-x']);
      httpMock.expectOne(SYNC_DELETED_B).flush(deletedAnswer());
      httpMock.expectOne(RESYNC_B).flush(null, { status: 202, statusText: 'Accepted' });
    });

    it('settles and reports a run whose re-read outlives a second startImport, without ever showing it again', () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      service.startImport(TARGET_B, CHANNEL_ORIGIN, {
        rows: [replaceRow(SOURCE_X, 'tgt-x'), addRow(SOURCE_Y)],
      });
      answerNext();
      answerNext();
      httpMock.expectOne(GQL_ENDPOINT).flush('boom', { status: 500, statusText: 'Server Error' });
      vi.advanceTimersByTime(RUN_DELAY_MS);
      const read = httpMock.expectOne(GQL_ENDPOINT);

      const secondPlan = addPlan([SOURCE_Z]);
      service.startImport(TARGET_C, FILE_ORIGIN, secondPlan);
      const second = service.run();
      expect(service.items().map((item) => item.key)).toEqual(['5:src-z#Sadge']);

      read.flush(
        setEntriesPage([
          { id: 'src-x', alias: 'Kappa' },
          { id: 'src-y', alias: 'Pog' },
        ]),
      );

      // Run 1's reports go out — they record 7TV changes that happened.
      const staleImported = httpMock.expectOne(SYNC_IMPORTED_B);
      expect(staleImported.request.body.sevenTvEmoteIds).toEqual(['src-x', 'src-y']);
      const staleRemoved = httpMock.expectOne(SYNC_DELETED_B);
      expect(staleRemoved.request.body.sevenTvEmoteIds).toEqual(['tgt-x']);
      // The resync waits for the removal report's answer (F15).
      httpMock.expectNone(RESYNC_B);
      // …but run 1 is never shown again, and none of its report states lands on run 2.
      expect(service.run()).toBe(second);
      expect(service.items().map((item) => item.key)).toEqual(['5:src-z#Sadge']);
      expect(service.syncReport()).toBe('idle');
      expect(service.removalReport()).toBe('idle');
      expect(service.resyncTrigger()).toBe('idle');
      staleImported.flush({}, { status: 401, statusText: 'Unauthorized' });
      staleRemoved.flush({}, { status: 401, statusText: 'Unauthorized' });
      httpMock.expectOne(RESYNC_B).flush(null, { status: 202, statusText: 'Accepted' });
      expect(service.syncReport()).toBe('idle');
      expect(service.removalReport()).toBe('idle');
      expect(service.resyncTrigger()).toBe('idle');
      // Both failures of run 1 are logged, not shown over run 2.
      expect(warn).toHaveBeenCalledTimes(2);
      expect(service.run()).toBe(second);

      answerNext();
      expect(service.run()?.plan).toBe(secondPlan);
      httpMock.expectOne(SYNC_IMPORTED_C).flush(null, { status: 204, statusText: 'OK' });
      httpMock.expectOne(RESYNC_C).flush(null, { status: 202, statusText: 'Accepted' });
      expect(service.syncReport()).toBe('succeeded');
    });

    it('keeps a re-read answer after reset() off the dock but still sends its reports', () => {
      service.startImport(TARGET_B, CHANNEL_ORIGIN, {
        rows: [replaceRow(SOURCE_X, 'tgt-x'), addRow(SOURCE_Y)],
      });
      answerNext();
      answerNext();
      httpMock.expectOne(GQL_ENDPOINT).flush('boom', { status: 500, statusText: 'Server Error' });
      vi.advanceTimersByTime(RUN_DELAY_MS);
      const read = httpMock.expectOne(GQL_ENDPOINT);

      service.reset();
      read.flush(setEntriesPage([{ id: 'src-x', alias: 'Kappa' }]));

      expect(service.run()).toBeNull();
      expect(service.items()).toEqual([]);
      const imported = httpMock.expectOne(SYNC_IMPORTED_B);
      expect(imported.request.body.sevenTvEmoteIds).toEqual(['src-x']);
      const removed = httpMock.expectOne(SYNC_DELETED_B);
      expect(removed.request.body.sevenTvEmoteIds).toEqual(['tgt-x']);
      imported.flush(null, { status: 204, statusText: 'OK' });
      removed.flush(deletedAnswer());
      httpMock.expectOne(RESYNC_B).flush(null, { status: 202, statusText: 'Accepted' });
      expect(service.syncReport()).toBe('idle');
      expect(service.removalReport()).toBe('idle');
      expect(service.resyncTrigger()).toBe('idle');
    });

    it("shows the engine queue while running and the run's own result once it is not", () => {
      service.startImport(TARGET_B, CHANNEL_ORIGIN, { rows: [adoptRow(SOURCE_X, 'KappaOld')] });

      expect(service.items()).toEqual([
        expect.objectContaining({ key: '5:src-x#Kappa', status: 'in-progress' }),
      ]);
      expect(service.items()[0].transfer.action).toBe('adoptSourceName');
      expect(service.destructiveOpen()).toBe(false);
      // Not `done` yet — doneAdoptCount only counts a settled adopt (spec #255).
      expect(service.doneAdoptCount()).toBe(0);

      answerNext();

      expect(service.isRunning()).toBe(false);
      expect(service.items()).toBe(service.run()?.result?.items);
      expect(service.items()[0].status).toBe('done');
      expect(service.doneAdoptCount()).toBe(1);
      httpMock.expectOne(RESYNC_B).flush(null, { status: 202, statusText: 'Accepted' });
    });

    // Spec #255: RunProgressPanel's "N kopiert" splits the adopt out of "done" via this count — it
    // must name only the adopt, never a plain add sitting `done` right next to it in the same run.
    it('counts only the done adopts of a mixed plan, not the plain add beside it', () => {
      service.startImport(TARGET_B, CHANNEL_ORIGIN, {
        rows: [addRow(SOURCE_X), adoptRow(SOURCE_Y, 'PogOld')],
      });
      expect(service.doneAdoptCount()).toBe(0);

      answerNext();
      answerNext();

      expect(service.items().map((item) => item.transfer.action)).toEqual([
        'add',
        'adoptSourceName',
      ]);
      expect(service.doneAdoptCount()).toBe(1);
      httpMock.expectOne(SYNC_IMPORTED_B).flush(null, { status: 204, statusText: 'OK' });
      httpMock.expectOne(RESYNC_B).flush(null, { status: 202, statusText: 'Accepted' });
    });

    // #255 P3.5 (review finding): doneAdoptCount filters on `status === 'done'`, not merely on the
    // action — a failed adopt (a name conflict on the UPDATE, say) must not inflate the "M
    // umbenannt" segment the dock derives from this count.
    it('counts a done adopt but not a failed one, in the same run', () => {
      service.startImport(TARGET_B, CHANNEL_ORIGIN, {
        rows: [adoptRow(SOURCE_X, 'KappaOld'), adoptRow(SOURCE_Y, 'PogOld')],
      });
      expect(service.doneAdoptCount()).toBe(0);

      answerNext(gqlRejection('BAD_REQUEST emote name conflict', 409));
      answerNext();

      const [failedAdopt, doneAdopt] = service.run()?.result?.items ?? [];
      expect(failedAdopt.status).toBe('failed');
      expect(doneAdopt.status).toBe('done');
      expect(service.doneAdoptCount()).toBe(1);

      // Adopts report nothing to sync-imported (only the resync pulls the renamed entry in).
      httpMock.expectNone(SYNC_IMPORTED_B);
      httpMock.expectOne(RESYNC_B).flush(null, { status: 202, statusText: 'Accepted' });
    });

    // #285: the adopt is confirmed by its `updateEmoteAlias` result and by nothing short of it.
    it('does not count an adopt done on a 200 whose data stops short of the updateEmoteAlias result', () => {
      service.startImport(TARGET_B, CHANNEL_ORIGIN, { rows: [adoptRow(SOURCE_X, 'KappaOld')] });
      flushWithoutResult(nextMutation());
      vi.advanceTimersByTime(RUN_DELAY_MS);

      expect(service.run()?.result?.items[0].status).toBe('failed');
      expect(service.doneAdoptCount()).toBe(0);
    });

    it('leaves out a queue row the shown plan does not know instead of throwing', () => {
      service.startImport(TARGET_B, CHANNEL_ORIGIN, addPlan([SOURCE_X]));
      const shown = service.run();
      if (shown === null) {
        throw new Error('run expected');
      }

      service.run.set({ ...shown, plan: { rows: [] } });

      expect(service.items()).toEqual([]);
      // #256: the run completes on its own record, whatever the display holds — its confirmed ADD
      // is reported all the same.
      answerNext();
      expect(httpMock.expectOne(SYNC_IMPORTED_B).request.body.sevenTvEmoteIds).toEqual(['src-x']);
      httpMock.expectOne(RESYNC_B).flush(null, { status: 202, statusText: 'Accepted' });
    });

    it('keeps an unknown ADD unknown when the re-read finds the source id under another name', () => {
      service.startImport(TARGET_B, CHANNEL_ORIGIN, {
        rows: [replaceRow(SOURCE_X, 'tgt-x'), addRow(SOURCE_Y)],
      });
      answerNext();
      answerNext();
      httpMock.expectOne(GQL_ENDPOINT).flush('boom', { status: 500, statusText: 'Server Error' });
      vi.advanceTimersByTime(RUN_DELAY_MS);

      httpMock.expectOne(GQL_ENDPOINT).flush(
        setEntriesPage([
          { id: 'src-x', alias: 'Kappa' },
          { id: 'src-y', alias: 'PogSomeoneElse' },
        ]),
      );

      const add = service.run()?.result?.items[1];
      expect(add?.status).toBe('unknown');
      expect(add?.sevenTvErrorMessage).toBeUndefined();
      expect(service.run()?.unknownCount).toBe(1);
      // #256 issue point 4: an unanswered ADD is not an unanswered REMOVE — it never counts here,
      // whatever the REMOVE it follows did.
      expect(service.run()?.unknownRemovalCount).toBe(0);
      expect(httpMock.expectOne(SYNC_IMPORTED_B).request.body.sevenTvEmoteIds).toEqual(['src-x']);
      httpMock.expectOne(SYNC_DELETED_B).flush(deletedAnswer());
      httpMock.expectOne(RESYNC_B).flush(null, { status: 202, statusText: 'Accepted' });
    });

    it('settles an unknown REMOVE as a gap when a later row of the run added the target id back under another alias (#444)', () => {
      // A multi-alias source: the replace frees "Kappa" from tgt-x, a further row adds tgt-x
      // under "Other". The re-read finds the id — but not under the alias the REMOVE took.
      const tgtUnderOther: ImportRow = { sevenTvEmoteId: 'tgt-x', name: 'Other', imageUrl: null };
      service.startImport(TARGET_B, CHANNEL_ORIGIN, {
        rows: [replaceRow(SOURCE_X, 'tgt-x'), addRow(tgtUnderOther)],
      });
      httpMock.expectOne(GQL_ENDPOINT).flush('boom', { status: 503, statusText: 'Unavailable' });
      vi.advanceTimersByTime(RUN_DELAY_MS);
      answerNext();

      httpMock.expectOne(GQL_ENDPOINT).flush(setEntriesPage([{ id: 'tgt-x', alias: 'Other' }]));

      const [replace] = service.run()?.result?.items ?? [];
      expect(replace).toMatchObject({ status: 'failed', completedSteps: 1, failedStep: 1 });
      expect(replace.errorMessage).toBe('Entfernt, aber nicht hinzugefügt.');
      expect(service.run()?.removedCount).toBe(1);

      expect(httpMock.expectOne(SYNC_IMPORTED_B).request.body.sevenTvEmoteIds).toEqual(['tgt-x']);
      // The run added tgt-x back, so the removal report leaves it out (see the cases below).
      httpMock.expectNone(SYNC_DELETED_B);
      httpMock.expectOne(RESYNC_B).flush(null, { status: 202, statusText: 'Accepted' });
    });

    it('settles an unknown REMOVE whose target is still there as not applied, and reports no removal', () => {
      service.startImport(TARGET_B, CHANNEL_ORIGIN, {
        rows: [replaceRow(SOURCE_X, 'tgt-x'), addRow(SOURCE_Y)],
      });
      httpMock.expectOne(GQL_ENDPOINT).flush('boom', { status: 503, statusText: 'Unavailable' });
      vi.advanceTimersByTime(RUN_DELAY_MS);
      answerNext();

      httpMock.expectOne(GQL_ENDPOINT).flush(
        setEntriesPage([
          { id: 'tgt-x', alias: 'Kappa' },
          { id: 'src-y', alias: 'Pog' },
        ]),
      );

      const [replace] = service.run()?.result?.items ?? [];
      expect(replace).toMatchObject({ status: 'failed', failedStep: 0, completedSteps: 0 });
      expect(replace.errorMessage).toBe('Laut Nachlesen nicht übernommen. (7TV-Fehler (503).)');
      expect(replace.sevenTvErrorMessage).toBe('7TV-Fehler (503).');
      expect(service.run()?.removedCount).toBe(0);
      // #256 issue point 4: the re-read settled it (to `failed`), so it is no longer `unknown` and
      // does not count as an unconfirmed removal.
      expect(service.run()?.unknownRemovalCount).toBe(0);

      expect(httpMock.expectOne(SYNC_IMPORTED_B).request.body.sevenTvEmoteIds).toEqual(['src-y']);
      httpMock.expectNone(SYNC_DELETED_B);
      httpMock.expectOne(RESYNC_B).flush(null, { status: 202, statusText: 'Accepted' });
    });

    it('counts a replace row whose REMOVE stays unknown when the re-read itself fails (#256 issue point 4)', () => {
      service.startImport(TARGET_B, CHANNEL_ORIGIN, { rows: [replaceRow(SOURCE_X, 'tgt-x')] });
      httpMock.expectOne(GQL_ENDPOINT).flush('boom', { status: 503, statusText: 'Unavailable' });
      vi.advanceTimersByTime(RUN_DELAY_MS);
      // Unlike the two tests above, the re-read itself never comes back readable — nothing settles
      // the REMOVE, so it stays exactly as unresolved as it was when the run finished.
      httpMock.expectOne(GQL_ENDPOINT).error(new ProgressEvent('error'));

      const [row] = service.run()?.result?.items ?? [];
      expect(row).toMatchObject({ status: 'unknown', failedStep: 0, completedSteps: 0 });
      expect(service.run()).toMatchObject({
        settlement: 'settled',
        unknownCount: 1,
        unknownRemovalCount: 1,
        removedCount: 0,
      });

      // Nothing 7TV confirmed, so nothing is reported or resynced — the recovery file is the only
      // place this removal is covered, which is exactly what the dock now says (import-progress-
      // section.ts).
      httpMock.expectNone(SYNC_IMPORTED_B);
      httpMock.expectNone(SYNC_DELETED_B);
      httpMock.expectNone(RESYNC_B);
    });

    it('counts each of two replace rows whose REMOVE stays unknown after a failed re-read', () => {
      service.startImport(TARGET_B, CHANNEL_ORIGIN, {
        rows: [replaceRow(SOURCE_X, 'tgt-x'), replaceRow(SOURCE_Y, 'tgt-y')],
      });
      httpMock.expectOne(GQL_ENDPOINT).flush('boom', { status: 503, statusText: 'Unavailable' });
      vi.advanceTimersByTime(RUN_DELAY_MS);
      httpMock.expectOne(GQL_ENDPOINT).flush('boom', { status: 503, statusText: 'Unavailable' });
      vi.advanceTimersByTime(RUN_DELAY_MS);
      httpMock.expectOne(GQL_ENDPOINT).error(new ProgressEvent('error'));

      expect(service.run()).toMatchObject({
        settlement: 'settled',
        unknownCount: 2,
        unknownRemovalCount: 2,
      });

      httpMock.expectNone(SYNC_IMPORTED_B);
      httpMock.expectNone(SYNC_DELETED_B);
      httpMock.expectNone(RESYNC_B);
    });

    it('starts a fresh run at zero unconfirmed removals, in flight and once it is done', () => {
      service.startImport(TARGET_B, CHANNEL_ORIGIN, { rows: [addRow(SOURCE_X)] });
      // #256 issue point 4: zero while in flight, before the engine has produced any outcome at
      // all — a run without a single replace row never counts one either.
      expect(service.run()?.unknownRemovalCount).toBe(0);

      answerNext();

      expect(service.run()).toMatchObject({ settlement: 'settled', unknownRemovalCount: 0 });
      expect(httpMock.expectOne(SYNC_IMPORTED_B).request.body.sevenTvEmoteIds).toEqual(['src-x']);
      httpMock.expectOne(RESYNC_B).flush(null, { status: 202, statusText: 'Accepted' });
    });

    it('treats an incomplete re-read like a failed one: the unknown rows stay unknown', () => {
      service.startImport(TARGET_B, CHANNEL_ORIGIN, {
        rows: [replaceRow(SOURCE_X, 'tgt-x'), addRow(SOURCE_Y)],
      });
      answerNext();
      answerNext();
      httpMock.expectOne(GQL_ENDPOINT).flush('boom', { status: 500, statusText: 'Server Error' });
      vi.advanceTimersByTime(RUN_DELAY_MS);

      // The source id *is* under its alias — but the read only vouches for part of the set.
      const partial = setEntriesPage([{ id: 'src-y', alias: 'Pog' }]);
      partial.data.emoteSets.emoteSet.emotes.totalCount = 7;
      httpMock.expectOne(GQL_ENDPOINT).flush(partial);

      expect(service.run()).toMatchObject({ settlement: 'settled', unknownCount: 1 });
      expect(service.run()?.result?.items[1].status).toBe('unknown');
      // #256 issue point 4: the row left unknown here is the plain add, not a replace's REMOVE.
      expect(service.run()?.unknownRemovalCount).toBe(0);
      expect(httpMock.expectOne(SYNC_IMPORTED_B).request.body.sevenTvEmoteIds).toEqual(['src-x']);
      httpMock.expectOne(SYNC_DELETED_B).flush(deletedAnswer());
      httpMock.expectOne(RESYNC_B).flush(null, { status: 202, statusText: 'Accepted' });
    });

    it('settles a re-read that never answers like a failed one once its time budget runs out', () => {
      service.startImport(TARGET_B, CHANNEL_ORIGIN, {
        rows: [replaceRow(SOURCE_X, 'tgt-x'), addRow(SOURCE_Y)],
      });
      answerNext();
      answerNext();
      httpMock.expectOne(GQL_ENDPOINT).flush('boom', { status: 500, statusText: 'Server Error' });
      vi.advanceTimersByTime(RUN_DELAY_MS);
      const read = httpMock.expectOne(GQL_ENDPOINT);

      vi.advanceTimersByTime(19_999);
      expect(service.run()?.settlement).toBe('pending');
      vi.advanceTimersByTime(1);

      expect(read.cancelled).toBe(true);
      expect(service.run()).toMatchObject({ settlement: 'settled', unknownCount: 1 });
      expect(httpMock.expectOne(SYNC_IMPORTED_B).request.body.sevenTvEmoteIds).toEqual(['src-x']);
      httpMock.expectOne(SYNC_DELETED_B).flush(deletedAnswer());
      httpMock.expectOne(RESYNC_B).flush(null, { status: 202, statusText: 'Accepted' });
    });

    it.each([
      { live: 'Kappa', status: 'done' },
      { live: 'KappaOld', status: 'failed' },
    ])(
      'settles an unknown adopt whose target now sits under $live as $status',
      ({ live, status }) => {
        service.startImport(TARGET_B, CHANNEL_ORIGIN, {
          rows: [replaceRow(SOURCE_Y, 'tgt-y'), adoptRow(SOURCE_X, 'KappaOld')],
        });
        answerNext();
        answerNext();
        httpMock.expectOne(GQL_ENDPOINT).flush('boom', { status: 500, statusText: 'Server Error' });
        vi.advanceTimersByTime(RUN_DELAY_MS);

        httpMock.expectOne(GQL_ENDPOINT).flush(
          setEntriesPage([
            { id: 'src-y', alias: 'Pog' },
            { id: 'src-x', alias: live },
          ]),
        );

        const adopt = service.run()?.result?.items[1];
        expect(adopt?.status).toBe(status);
        if (status === 'failed') {
          expect(adopt?.errorMessage).toMatch(/^Laut Nachlesen nicht übernommen\./);
        }
        // An adopt reports nothing either way: the imported ids are the replace's alone.
        expect(httpMock.expectOne(SYNC_IMPORTED_B).request.body.sevenTvEmoteIds).toEqual(['src-y']);
        httpMock.expectOne(SYNC_DELETED_B).flush(deletedAnswer());
        httpMock.expectOne(RESYNC_B).flush(null, { status: 202, statusText: 'Accepted' });
      },
    );

    it('gives a replace cancelled between REMOVE and ADD the gap reason and reports the removal', () => {
      service.startImport(TARGET_B, CHANNEL_ORIGIN, {
        rows: [replaceRow(SOURCE_X, 'tgt-x'), addRow(SOURCE_Y)],
      });
      flushApplied(nextMutation());
      // In the pacing pause before the ADD.
      service.cancel();

      const [replace, add] = service.run()?.result?.items ?? [];
      expect(replace).toMatchObject({ status: 'failed', failedStep: 1, completedSteps: 1 });
      expect(replace.errorMessage).toBe('Entfernt, aber nicht hinzugefügt.');
      expect(replace.sevenTvErrorMessage).toBe('Mitten in der Zeile abgebrochen.');
      expect(add.status).toBe('cancelled');
      httpMock.expectNone(GQL_ENDPOINT);

      httpMock.expectNone(SYNC_IMPORTED_B);
      const removalReq = httpMock.expectOne(SYNC_DELETED_B);
      expect(removalReq.request.body.sevenTvEmoteIds).toEqual(['tgt-x']);
      removalReq.flush(deletedAnswer());
      httpMock.expectOne(RESYNC_B).flush(null, { status: 202, statusText: 'Accepted' });
    });

    // #256: destructive until *closed* — through the re-read and until the removal report has an
    // answer, since closing the tab before that could lose the report of a confirmed REMOVE.
    it('counts a replace run as destructive until it has closed, reports included', () => {
      service.startImport(TARGET_B, CHANNEL_ORIGIN, {
        rows: [replaceRow(SOURCE_X, 'tgt-x'), addRow(SOURCE_Y)],
      });
      answerNext();
      answerNext();
      httpMock.expectOne(GQL_ENDPOINT).flush('boom', { status: 500, statusText: 'Server Error' });
      vi.advanceTimersByTime(RUN_DELAY_MS);

      expect(service.isRunning()).toBe(false);
      expect(service.run()?.settlement).toBe('pending');
      expect(service.destructiveOpen()).toBe(true);

      httpMock.expectOne(GQL_ENDPOINT).flush({ errors: [{ message: 'unavailable' }] });

      expect(service.run()?.settlement).toBe('settled');
      expect(service.destructiveOpen()).toBe(true);
      httpMock.expectOne(SYNC_IMPORTED_B).flush(null, { status: 204, statusText: 'OK' });
      expect(service.destructiveOpen()).toBe(true);
      httpMock.expectOne(SYNC_DELETED_B).flush(deletedAnswer());
      expect(service.destructiveOpen()).toBe(false);
      httpMock.expectOne(RESYNC_B).flush(null, { status: 202, statusText: 'Accepted' });
    });
  });

  // Plan-284 (#284): after the user's own cancel(), the settle re-read waits CANCEL_SETTLE_GRACE_MS
  // first, inside `settling` — 7TV may still be applying the step that was in flight. A plain
  // transport loss reads at once, as before. Every branch still ends in the settle (P6).
  describe('cancel grace before the settle re-read (Plan-284)', () => {
    /** Starts a one-row replace, lets its REMOVE be confirmed and cancels while its ADD is out. */
    function cancelReplaceWithAddInFlight(): void {
      service.startImport(TARGET_B, CHANNEL_ORIGIN, { rows: [replaceRow(SOURCE_X, 'tgt-x')] });
      answerNext(); // REMOVE confirmed
      const add = nextMutation();
      expect(add.request.body.variables).toMatchObject({ emoteId: 'src-x', alias: 'Kappa' });
      service.cancel();
      expect(add.cancelled).toBe(true);
    }

    /** Lets the cancel's grace period run out — checking that nothing is read a moment before it
     *  ends — and returns the one re-read it then sends. */
    function readAfterGrace() {
      vi.advanceTimersByTime(CANCEL_SETTLE_GRACE_MS - 1);
      httpMock.expectNone(isSetRead);
      vi.advanceTimersByTime(1);
      return httpMock.expectOne(isSetRead);
    }

    function drainReplaceReports(importedIds: string[] | null): void {
      if (importedIds === null) {
        httpMock.expectNone(SYNC_IMPORTED_B);
      } else {
        const imported = httpMock.expectOne(SYNC_IMPORTED_B);
        expect(imported.request.body.sevenTvEmoteIds).toEqual(importedIds);
        imported.flush(null, { status: 204, statusText: 'OK' });
      }
      const removal = httpMock.expectOne(SYNC_DELETED_B);
      expect(removal.request.body.sevenTvEmoteIds).toEqual(['tgt-x']);
      removal.flush(deletedAnswer());
      httpMock.expectOne(RESYNC_B).flush(null, { status: 202, statusText: 'Accepted' });
    }

    it('settles an ADD cancelled in flight: settling, no read before the grace period, then one read that confirms it', () => {
      cancelReplaceWithAddInFlight();

      expect(service.isRunning()).toBe(false);
      expect(service.run()).toMatchObject({ phase: 'settling', settlement: 'pending' });
      expect(service.run()?.result?.items[0]).toMatchObject({
        status: 'unknown',
        completedSteps: 1,
        failedStep: 1,
      });
      expect(service.isSettling()).toBe(true);
      expect(service.destructiveOpen()).toBe(true);

      vi.advanceTimersByTime(CANCEL_SETTLE_GRACE_MS - 1);
      httpMock.expectNone(isSetRead);
      httpMock.expectNone(SYNC_IMPORTED_B);
      httpMock.expectNone(SYNC_DELETED_B);
      expect(service.run()?.phase).toBe('settling');

      vi.advanceTimersByTime(1);
      const read = httpMock.expectOne(isSetRead);
      expect(read.request.headers.has('Authorization')).toBe(false);
      expect(read.request.body.variables.id).toBe('set-b');
      read.flush(setEntriesPage([{ id: 'src-x', alias: 'Kappa' }]));

      expect(service.run()).toMatchObject({ settlement: 'settled', unknownCount: 0 });
      expect(service.run()?.result?.items[0]).toMatchObject({
        status: 'done',
        completedSteps: 2,
        failedStep: null,
      });
      drainReplaceReports(['src-x']);
      expect(service.run()?.phase).toBe('closed');
      expect(service.destructiveOpen()).toBe(false);
    });

    it('settles an ADD cancelled in flight that 7TV never applied with the gap reason, after the grace period', () => {
      cancelReplaceWithAddInFlight();

      readAfterGrace().flush(setEntriesPage([]));

      const [row] = service.run()?.result?.items ?? [];
      expect(row).toMatchObject({ status: 'failed', completedSteps: 1, failedStep: 1 });
      expect(row.errorMessage).toBe('Entfernt, aber nicht hinzugefügt.');
      drainReplaceReports(null);
    });

    it('settles a REMOVE cancelled in flight whose target is gone as a gap and reports the removal', () => {
      service.startImport(TARGET_B, CHANNEL_ORIGIN, { rows: [replaceRow(SOURCE_X, 'tgt-x')] });
      const remove = nextMutation();
      expect(remove.request.body.variables).toMatchObject({ emoteId: 'tgt-x' });
      service.cancel();
      expect(remove.cancelled).toBe(true);

      expect(service.run()?.phase).toBe('settling');
      expect(service.run()?.result?.items[0]).toMatchObject({ status: 'unknown', failedStep: 0 });
      expect(service.run()?.unknownRemovalCount).toBe(1);
      vi.advanceTimersByTime(CANCEL_SETTLE_GRACE_MS - 1);
      httpMock.expectNone(isSetRead);

      vi.advanceTimersByTime(1);
      httpMock.expectOne(isSetRead).flush(setEntriesPage([{ id: 'other', alias: 'Other' }]));

      const [row] = service.run()?.result?.items ?? [];
      expect(row).toMatchObject({ status: 'failed', completedSteps: 1, failedStep: 1 });
      expect(row.errorMessage).toBe('Entfernt, aber nicht hinzugefügt.');
      expect(service.run()).toMatchObject({ removedCount: 1, unknownRemovalCount: 0 });
      drainReplaceReports(null);
    });

    it('leaves the row unknown when the read after the grace period fails, and still settles and reports', () => {
      cancelReplaceWithAddInFlight();

      readAfterGrace().error(new ProgressEvent('error'));

      expect(service.run()).toMatchObject({ settlement: 'settled', unknownCount: 1 });
      expect(service.run()?.result?.items[0].status).toBe('unknown');
      drainReplaceReports(null);
    });

    it('leaves the row unknown when the read after the grace period comes back incomplete, and still settles and reports', () => {
      cancelReplaceWithAddInFlight();

      // The source id *is* under its alias — but the read only vouches for part of the set.
      const partial = setEntriesPage([{ id: 'src-x', alias: 'Kappa' }]);
      partial.data.emoteSets.emoteSet.emotes.totalCount = 7;
      readAfterGrace().flush(partial);

      expect(service.run()).toMatchObject({ settlement: 'settled', unknownCount: 1 });
      expect(service.run()?.result?.items[0].status).toBe('unknown');
      drainReplaceReports(null);
    });

    it('gives the read after the grace period SET_ENTRIES_READ_TIMEOUT_MS, then settles without it', () => {
      cancelReplaceWithAddInFlight();
      const read = readAfterGrace();

      vi.advanceTimersByTime(SET_ENTRIES_READ_TIMEOUT_MS - 1);
      expect(service.run()?.settlement).toBe('pending');
      vi.advanceTimersByTime(1);

      expect(read.cancelled).toBe(true);
      expect(service.run()).toMatchObject({ settlement: 'settled', unknownCount: 1 });
      drainReplaceReports(null);
    });

    it('reads at once, without a grace period, after a 5xx the user did not cancel', () => {
      service.startImport(TARGET_B, CHANNEL_ORIGIN, { rows: [replaceRow(SOURCE_X, 'tgt-x')] });
      answerNext();
      nextMutation().flush('boom', { status: 503, statusText: 'Unavailable' });

      // Well inside the grace period — and the read is already out.
      expect(RUN_DELAY_MS).toBeLessThan(CANCEL_SETTLE_GRACE_MS);
      vi.advanceTimersByTime(RUN_DELAY_MS);
      httpMock.expectOne(isSetRead).flush(setEntriesPage([{ id: 'src-x', alias: 'Kappa' }]));

      drainReplaceReports(['src-x']);
    });

    // Plan-284 Festlegung 1: an `abortOn` abort ends the run through the engine, not through this
    // service's `cancel()` — so a run it stops with an older transport-loss row reads at once.
    it('reads at once, without a grace period, when a privileges abort ends a run that has an unknown row', () => {
      service.startImport(TARGET_B, CHANNEL_ORIGIN, {
        rows: [replaceRow(SOURCE_X, 'tgt-x'), addRow(SOURCE_Y), addRow(SOURCE_Z)],
      });
      answerNext(); // the replace row's REMOVE
      nextMutation().flush('boom', { status: 500, statusText: 'Server Error' }); // its ADD: lost
      vi.advanceTimersByTime(RUN_DELAY_MS);
      nextMutation().flush({
        errors: [
          {
            message: 'LACKING_PRIVILEGES you are not an editor for this user',
            extensions: { code: 'LACKING_PRIVILEGES', status: 403 },
          },
        ],
      });

      expect(service.abortedForPrivileges()).toBe(true);
      expect(service.run()?.result?.items.map((item) => item.status)).toEqual([
        'unknown',
        'failed',
        'cancelled',
      ]);
      // No timer advanced at all — the read is already out.
      httpMock.expectOne(isSetRead).flush(setEntriesPage([{ id: 'src-x', alias: 'Kappa' }]));

      expect(service.run()?.result?.items[0].status).toBe('done');
      drainReplaceReports(['src-x']);
    });

    // Plan-284 Festlegung 1: the flag lives only for the synchronous span of `cancel()` — a later
    // run that ends on a plain transport loss must read at once, not inherit an earlier grace.
    it('does not carry a cancelled run’s grace period over to a later run that ends on a transport loss', () => {
      cancelReplaceWithAddInFlight();
      readAfterGrace().flush(setEntriesPage([{ id: 'src-x', alias: 'Kappa' }]));
      drainReplaceReports(['src-x']);

      service.startImport(TARGET_C, CHANNEL_ORIGIN, { rows: [replaceRow(SOURCE_Y, 'tgt-y')] });
      answerNext();
      nextMutation().flush('boom', { status: 502, statusText: 'Bad Gateway' });
      vi.advanceTimersByTime(RUN_DELAY_MS);

      httpMock.expectOne(isSetRead).flush(setEntriesPage([{ id: 'src-y', alias: 'Pog' }]));
      httpMock.expectOne(SYNC_IMPORTED_C).flush(null, { status: 204, statusText: 'OK' });
      httpMock.expectOne('/api/seventv/emote-sets/set-c/sync-deleted').flush(deletedAnswer());
      httpMock.expectOne(RESYNC_C).flush(null, { status: 202, statusText: 'Accepted' });
    });

    it('also waits out the grace period when a cancel between rows ends a run with an older transport loss', () => {
      service.startImport(TARGET_B, CHANNEL_ORIGIN, {
        rows: [replaceRow(SOURCE_X, 'tgt-x'), addRow(SOURCE_Y)],
      });
      answerNext();
      nextMutation().flush('boom', { status: 500, statusText: 'Server Error' });
      service.cancel(); // in the pacing pause before the add row: nothing in flight

      expect(service.run()?.result?.items.map((item) => item.status)).toEqual([
        'unknown',
        'cancelled',
      ]);
      vi.advanceTimersByTime(CANCEL_SETTLE_GRACE_MS - 1);
      httpMock.expectNone(isSetRead);

      vi.advanceTimersByTime(1);
      httpMock.expectOne(isSetRead).flush(setEntriesPage([{ id: 'src-x', alias: 'Kappa' }]));
      drainReplaceReports(['src-x']);
    });

    // Plan-275 Festlegung 19 / P6: reset() during the grace period only drops the display — the
    // timer, the read, the settle and both reports all still run on the run's own record.
    it('reset() during the grace period detaches the display; the run still reads, settles and reports', () => {
      cancelReplaceWithAddInFlight();

      service.reset();

      expect(service.run()).toBeNull();
      expect(service.queue()).toEqual([]);
      expect(service.isSettling()).toBe(true);
      expect(service.destructiveOpen()).toBe(true);

      vi.advanceTimersByTime(CANCEL_SETTLE_GRACE_MS - 1);
      httpMock.expectNone(isSetRead);
      readAfterGraceRemainder().flush(setEntriesPage([{ id: 'src-x', alias: 'Kappa' }]));

      drainReplaceReports(['src-x']);
      expect(service.run()).toBeNull();
      expect(service.isSettling()).toBe(false);
      expect(service.destructiveOpen()).toBe(false);

      function readAfterGraceRemainder() {
        vi.advanceTimersByTime(1);
        return httpMock.expectOne(isSetRead);
      }
    });

    // Plan-284 Festlegung 9: a `failed` row's reason does not hang on the read, so the settling
    // snapshot already carries it — its text is the same while settling and once closed, and 7TV's
    // own words stay in `sevenTvErrorMessage` rather than being overwritten by a second pass.
    it('publishes a failed row with its final reason already in the settling snapshot, unchanged once closed', () => {
      service.startImport(TARGET_B, CHANNEL_ORIGIN, {
        rows: [replaceRow(SOURCE_X, 'tgt-x'), addRow(SOURCE_Y)],
      });
      answerNext(); // the replace row's REMOVE
      answerNext(gqlRejection('BAD_REQUEST this emote has a conflicting name', 409)); // its ADD
      const add = nextMutation(); // the add row's ADD, in flight
      service.cancel();
      expect(add.cancelled).toBe(true);

      expect(service.run()?.phase).toBe('settling');
      const [failedWhileSettling, unknownWhileSettling] = service.items();
      expect(failedWhileSettling).toMatchObject({
        status: 'failed',
        completedSteps: 1,
        failedStep: 1,
        errorMessage: 'Entfernt, aber nicht hinzugefügt.',
        sevenTvErrorMessage: 'BAD_REQUEST this emote has a conflicting name',
      });
      // The unclear row is left exactly as the engine ended it until the read.
      expect(unknownWhileSettling.status).toBe('unknown');
      expect(unknownWhileSettling.sevenTvErrorMessage).toBeUndefined();

      readAfterGrace().flush(
        setEntriesPage([
          { id: 'src-y', alias: 'Pog' },
          { id: 'other', alias: 'Other' },
        ]),
      );

      expect(service.run()?.settlement).toBe('settled');
      const [failedOnceSettled, clearedUp] = service.items();
      expect(failedOnceSettled.errorMessage).toBe(failedWhileSettling.errorMessage);
      expect(failedOnceSettled.sevenTvErrorMessage).toBe(failedWhileSettling.sevenTvErrorMessage);
      expect(clearedUp.status).toBe('done');
      drainReplaceReports(['src-y']);
      expect(service.run()?.phase).toBe('closed');
      expect(service.items()[0].errorMessage).toBe('Entfernt, aber nicht hinzugefügt.');
    });
  });

  // #256 (contract P1/P6 of the #254 spec, 11.1): a run is a record with its own lifecycle —
  // running → settling → reporting → closed — and completes on that record whatever the dock shows.
  describe('run-bound completion (#256)', () => {
    const SYNC_DELETED_SET_U_OK = deletedAnswer();

    /** True when nothing of this service holds the arbiter any more. */
    function serviceIsFree(): boolean {
      return !service.isRunning() && !service.isSettling() && !service.destructiveOpen();
    }

    it('goes from running straight to reporting without a re-read, settling only while a report is out', () => {
      service.startImport(TARGET_UNTRACKED, CHANNEL_ORIGIN, addPlan([SOURCE_X]));
      expect(service.run()?.phase).toBe('running');
      expect(service.isSettling()).toBe(false);

      answerNext();

      expect(service.run()?.phase).toBe('reporting');
      expect(service.isSettling()).toBe(true);
      httpMock.expectOne(SYNC_IMPORTED_SET_U).flush(null, { status: 204, statusText: 'OK' });

      expect(service.run()?.phase).toBe('closed');
      expect(serviceIsFree()).toBe(true);
    });

    it('closes at once when nothing is to be reported, and a resync does not hold it open', () => {
      service.startImport(TARGET_B, CHANNEL_ORIGIN, { rows: [adoptRow(SOURCE_X, 'KappaOld')] });

      answerNext();

      // An adopt reports nothing; the resync it triggers is not a report (Festlegung 4).
      const resync = httpMock.expectOne(RESYNC_B);
      expect(service.resyncTrigger()).toBe('pending');
      expect(service.run()?.phase).toBe('closed');
      expect(serviceIsFree()).toBe(true);
      resync.flush(null, { status: 202, statusText: 'Accepted' });
      expect(service.resyncTrigger()).toBe('succeeded');
    });

    it('settles while the re-read runs and reports afterwards, settling across both phases', () => {
      service.startImport(TARGET_UNTRACKED, CHANNEL_ORIGIN, {
        rows: [replaceRow(SOURCE_X, 'tgt-x')],
      });
      answerNext();
      httpMock.expectOne(GQL_ENDPOINT).flush('boom', { status: 502, statusText: 'Bad Gateway' });
      vi.advanceTimersByTime(RUN_DELAY_MS);

      expect(service.run()?.phase).toBe('settling');
      expect(service.isSettling()).toBe(true);
      httpMock.expectOne(GQL_ENDPOINT).flush(setEntriesPage([{ id: 'src-x', alias: 'Kappa' }]));

      expect(service.run()?.phase).toBe('reporting');
      expect(service.isSettling()).toBe(true);
      httpMock.expectOne(SYNC_IMPORTED_SET_U).flush(null, { status: 204, statusText: 'OK' });
      expect(service.isSettling()).toBe(true);
      httpMock.expectOne(SYNC_DELETED_SET_U).flush(SYNC_DELETED_SET_U_OK);

      expect(service.run()?.phase).toBe('closed');
      expect(serviceIsFree()).toBe(true);
    });

    it('closes a run whose report ends failed after the retries, and frees the arbiter', () => {
      service.startImport(TARGET_UNTRACKED, CHANNEL_ORIGIN, addPlan([SOURCE_X]));
      answerNext();

      httpMock.expectOne(SYNC_IMPORTED_SET_U).flush(null, { status: 503, statusText: 'Down' });
      vi.advanceTimersByTime(2000);
      httpMock.expectOne(SYNC_IMPORTED_SET_U).flush(null, { status: 503, statusText: 'Down' });
      vi.advanceTimersByTime(4000);
      expect(service.isSettling()).toBe(true);
      httpMock.expectOne(SYNC_IMPORTED_SET_U).flush(null, { status: 503, statusText: 'Down' });

      expect(service.syncReport()).toBe('failed');
      expect(service.run()?.phase).toBe('closed');
      expect(serviceIsFree()).toBe(true);
    });

    it('never reopens a closed run for a manual retry', () => {
      service.startImport(TARGET_UNTRACKED, CHANNEL_ORIGIN, {
        rows: [replaceRow(SOURCE_X, 'tgt-x')],
      });
      answerNext();
      answerNext();
      httpMock.expectOne(SYNC_IMPORTED_SET_U).flush(null, { status: 204, statusText: 'OK' });
      httpMock.expectOne(SYNC_DELETED_SET_U).flush({}, { status: 403, statusText: 'Forbidden' });
      expect(service.run()?.phase).toBe('closed');

      service.retryRemovalReport();

      expect(service.removalReport()).toBe('pending');
      expect(service.run()?.phase).toBe('closed');
      expect(serviceIsFree()).toBe(true);
      httpMock.expectOne(SYNC_DELETED_SET_U).flush(SYNC_DELETED_SET_U_OK);
      expect(service.removalReport()).toBe('succeeded');
      expect(service.run()?.phase).toBe('closed');
    });

    it('keeps destructiveOpen for a replace plan across reset() and a newer run, never for an add-only one', () => {
      service.startImport(TARGET_UNTRACKED, CHANNEL_ORIGIN, {
        rows: [replaceRow(SOURCE_X, 'tgt-x')],
      });
      expect(service.destructiveOpen()).toBe(true);
      answerNext();
      answerNext();
      const imported = httpMock.expectOne(SYNC_IMPORTED_SET_U);
      const removed = httpMock.expectOne(SYNC_DELETED_SET_U);

      service.reset();
      expect(service.destructiveOpen()).toBe(true);

      service.startImport(TARGET_C, CHANNEL_ORIGIN, addPlan([SOURCE_Y]));
      expect(service.destructiveOpen()).toBe(true);

      imported.flush(null, { status: 204, statusText: 'OK' });
      removed.flush(SYNC_DELETED_SET_U_OK);
      // Only the add-only run is left, and it never counts.
      expect(service.destructiveOpen()).toBe(false);

      answerNext();
      httpMock.expectOne(SYNC_IMPORTED_C).flush(null, { status: 204, statusText: 'OK' });
      httpMock.expectOne(RESYNC_C).flush(null, { status: 202, statusText: 'Accepted' });
      expect(service.destructiveOpen()).toBe(false);
    });

    // Festlegung 3 and Codex finding 1: reset() during the run must not cancel it — a REMOVE in
    // flight may be applied by 7TV, and its answer must still make it into sync-deleted.
    it('lets reset() during running run to the end and reports the REMOVE that was in flight', () => {
      service.startImport(TARGET_B, CHANNEL_ORIGIN, {
        rows: [replaceRow(SOURCE_X, 'tgt-x'), addRow(SOURCE_Y)],
      });
      const remove = nextMutation();

      service.reset();

      expect(service.run()).toBeNull();
      expect(service.isRunning()).toBe(true);
      // The engine still builds its result from this queue — cleared only after finish().
      expect(service.queue()).toHaveLength(2);
      expect(remove.cancelled).toBe(false);

      flushApplied(remove);
      vi.advanceTimersByTime(RUN_DELAY_MS);
      answerNext(); // the replace row's ADD
      answerNext(); // the pending add row runs too

      expect(service.isRunning()).toBe(false);
      expect(service.queue()).toEqual([]);
      expect(service.isSettling()).toBe(true);
      const imported = httpMock.expectOne(SYNC_IMPORTED_B);
      expect(imported.request.body.sevenTvEmoteIds).toEqual(['src-x', 'src-y']);
      const removed = httpMock.expectOne(SYNC_DELETED_B);
      expect(removed.request.body.sevenTvEmoteIds).toEqual(['tgt-x']);
      imported.flush(null, { status: 204, statusText: 'OK' });
      removed.flush(deletedAnswer());
      httpMock.expectOne(RESYNC_B).flush(null, { status: 202, statusText: 'Accepted' });

      expect(service.run()).toBeNull();
      expect(service.syncReport()).toBe('idle');
      expect(service.removalReport()).toBe('idle');
      expect(service.resyncTrigger()).toBe('idle');
      expect(serviceIsFree()).toBe(true);
      httpMock.expectNone(SYNC_IMPORTED_B);
      httpMock.expectNone(SYNC_DELETED_B);
    });

    it('lets reset() during settling finish the re-read and send both reports exactly once', () => {
      service.startImport(TARGET_UNTRACKED, CHANNEL_ORIGIN, {
        rows: [replaceRow(SOURCE_X, 'tgt-x'), addRow(SOURCE_Y)],
      });
      answerNext();
      answerNext();
      httpMock.expectOne(GQL_ENDPOINT).flush('boom', { status: 500, statusText: 'Server Error' });
      vi.advanceTimersByTime(RUN_DELAY_MS);
      const read = httpMock.expectOne(GQL_ENDPOINT);

      service.reset();
      expect(service.isSettling()).toBe(true);
      expect(service.destructiveOpen()).toBe(true);
      read.flush(setEntriesPage([{ id: 'src-x', alias: 'Kappa' }]));

      httpMock.expectOne(SYNC_IMPORTED_SET_U).flush(null, { status: 204, statusText: 'OK' });
      httpMock.expectOne(SYNC_DELETED_SET_U).flush(SYNC_DELETED_SET_U_OK);

      expect(service.run()).toBeNull();
      expect(service.syncReport()).toBe('idle');
      expect(service.removalReport()).toBe('idle');
      expect(serviceIsFree()).toBe(true);
      httpMock.expectNone(SYNC_IMPORTED_SET_U);
      httpMock.expectNone(SYNC_DELETED_SET_U);
    });

    it('lets reset() during reporting land the answer on the record, and settles only after it', () => {
      service.startImport(TARGET_UNTRACKED, CHANNEL_ORIGIN, addPlan([SOURCE_X]));
      answerNext();
      const report = httpMock.expectOne(SYNC_IMPORTED_SET_U);

      service.reset();

      expect(service.run()).toBeNull();
      expect(service.syncReport()).toBe('idle');
      expect(service.isSettling()).toBe(true);
      report.flush(null, { status: 204, statusText: 'OK' });

      expect(service.run()).toBeNull();
      expect(serviceIsFree()).toBe(true);
      httpMock.expectNone(SYNC_IMPORTED_SET_U);
    });

    // Festlegung 13: a report that fails after the dock let go of its run needs a place with its
    // reason and a retry — the run comes back when nothing else is shown.
    it('shows a detached run again when its report fails, with the dock queue and a working retry', () => {
      service.startImport(TARGET_UNTRACKED, CHANNEL_ORIGIN, addPlan([SOURCE_X]));
      const runId = service.run()?.runId;
      answerNext();
      const report = httpMock.expectOne(SYNC_IMPORTED_SET_U);
      service.reset();
      expect(service.queue()).toEqual([]);

      // 403 is not retried automatically.
      report.flush({}, { status: 403, statusText: 'Forbidden' });

      expect(service.run()?.runId).toBe(runId);
      expect(service.run()?.phase).toBe('closed');
      expect(service.syncReport()).toBe('failed');
      // What keeps the dock mounted (`import-progress-section`, `dockVisible`).
      expect(service.queue().map((item) => item.key)).toEqual(['5:src-x#Kappa']);
      expect(service.items().map((item) => item.status)).toEqual(['done']);

      service.retrySyncReport();
      httpMock.expectOne(SYNC_IMPORTED_SET_U).flush(null, { status: 204, statusText: 'OK' });
      expect(service.syncReport()).toBe('succeeded');
    });

    it('shows a detached run again when its removal report ends partial, with its reason', () => {
      service.startImport(TARGET_UNTRACKED, CHANNEL_ORIGIN, {
        rows: [replaceRow(SOURCE_X, 'tgt-x')],
      });
      answerNext();
      answerNext();
      const imported = httpMock.expectOne(SYNC_IMPORTED_SET_U);
      const removed = httpMock.expectOne(SYNC_DELETED_SET_U);
      service.reset();

      imported.flush(null, { status: 204, statusText: 'OK' });
      expect(service.run()).toBeNull();
      removed.flush(
        deletedAnswer({
          channels: [{ channelName: 'kanal_b', archivedCount: 0, notFoundIds: ['tgt-x'] }],
        }),
      );

      expect(service.run()?.phase).toBe('closed');
      expect(service.removalReport()).toBe('partial');
      expect(service.removalReportReason()).toBe('shortfall');
      expect(service.syncReport()).toBe('succeeded');
    });

    // Festlegung 15: a report that never answers must not keep its run open for good.
    it('gives up a report without an answer after REPORT_TIMEOUT_MS per attempt and closes the run', () => {
      service.startImport(TARGET_UNTRACKED, CHANNEL_ORIGIN, {
        rows: [replaceRow(SOURCE_X, 'tgt-x')],
      });
      answerNext();
      answerNext();

      for (const pause of [2000, 4000, 0]) {
        const imported = httpMock.expectOne(SYNC_IMPORTED_SET_U);
        const removed = httpMock.expectOne(SYNC_DELETED_SET_U);
        vi.advanceTimersByTime(REPORT_TIMEOUT_MS - 1);
        expect(imported.cancelled).toBe(false);
        expect(service.run()?.phase).toBe('reporting');
        vi.advanceTimersByTime(1);
        expect(imported.cancelled).toBe(true);
        expect(removed.cancelled).toBe(true);
        vi.advanceTimersByTime(pause);
      }

      expect(service.syncReport()).toBe('failed');
      expect(service.removalReport()).toBe('failed');
      expect(service.removalReportReason()).toBe('unavailable');
      expect(service.run()?.phase).toBe('closed');
      expect(serviceIsFree()).toBe(true);
    });

    it('records the protocol download on the shown run, and drops it with the display', () => {
      service.startImport(TARGET_UNTRACKED, CHANNEL_ORIGIN, addPlan([SOURCE_X]));
      answerNext();
      httpMock.expectOne(SYNC_IMPORTED_SET_U).flush(null, { status: 204, statusText: 'OK' });
      expect(service.protocolSaved()).toBe(false);

      service.markProtocolSaved();

      expect(service.protocolSaved()).toBe(true);
      expect(service.run()?.protocolSaved).toBe(true);
      service.reset();
      expect(service.protocolSaved()).toBe(false);
    });
  });

  // #201 T-C, spec E14/7.1/8: a tag play-in's third report, next to sync-imported.
  describe('tag placement report', () => {
    const TAG = { tagId: 7, operationId: 'op-1' };
    const TARGET_TAG = {
      setId: 'set-b',
      channelName: 'kanal_b',
      targetOwnerTwitchId: 'tw-owner',
      tag: TAG,
    };
    const TAG_ORIGIN: ImportOrigin = {
      kind: 'tag',
      tagId: 7,
      tagName: 'Stronghold',
      channelName: 'kanal_b',
      alreadyInSetCount: 0,
    };
    const PLACEMENTS_B = '/api/channels/kanal_b/tags/7/placements';

    function placementsAnswer(overrides: Partial<TagPlacementsResult> = {}): TagPlacementsResult {
      return {
        replayed: false,
        recordedCount: 2,
        alreadyRecordedCount: 0,
        notTaggedIds: [],
        discardedStaleIds: [],
        ...overrides,
      };
    }

    it('stays idle without a tag, and the run closes without waiting for it', () => {
      service.startImport(TARGET_B, CHANNEL_ORIGIN, addPlan(ROWS));
      runTwoRowsToDone();

      httpMock.expectOne(SYNC_IMPORTED_B).flush(null, { status: 204, statusText: 'No Content' });
      httpMock.expectOne(RESYNC_B).flush(null, { status: 202, statusText: 'Accepted' });

      expect(service.tagPlacementReport()).toBe('idle');
      expect(service.run()?.phase).toBe('closed');
      httpMock.expectNone(PLACEMENTS_B);
    });

    it('holds the run open while pending and closes it once the report succeeds', () => {
      service.startImport(TARGET_TAG, TAG_ORIGIN, addPlan(ROWS));
      expect(service.run()?.tag).toEqual(TAG);
      runTwoRowsToDone();

      expect(service.tagPlacementReport()).toBe('pending');
      httpMock.expectOne(SYNC_IMPORTED_B).flush(null, { status: 204, statusText: 'No Content' });
      httpMock.expectOne(RESYNC_B).flush(null, { status: 202, statusText: 'Accepted' });
      expect(service.run()?.phase).toBe('reporting');
      expect(service.isSettling()).toBe(true);

      httpMock.expectOne(PLACEMENTS_B).flush(placementsAnswer());

      expect(service.tagPlacementReport()).toBe('succeeded');
      expect(service.run()?.phase).toBe('closed');
      expect(service.isSettling()).toBe(false);
    });

    it('sends the registered operation, the run set and owner, and exactly the done adds', () => {
      service.startImport(TARGET_TAG, TAG_ORIGIN, addPlan(ROWS));
      httpMock
        .expectOne(GQL_ENDPOINT)
        .flush({ errors: [{ message: 'BAD_REQUEST this emote has a conflicting name' }] });
      vi.advanceTimersByTime(RUN_DELAY_MS);
      flushApplied(httpMock.expectOne(GQL_ENDPOINT));
      vi.advanceTimersByTime(RUN_DELAY_MS);

      const report = httpMock.expectOne(PLACEMENTS_B);
      expect(report.request.method).toBe('POST');
      expect(report.request.body).toEqual({
        operationId: 'op-1',
        emoteSetId: 'set-b',
        targetOwnerTwitchId: 'tw-owner',
        sevenTvEmoteIds: ['7tv-2'],
      });
      // The audit report goes out beside it, with the same key and the tag vocabulary.
      const imported = httpMock.expectOne(SYNC_IMPORTED_B);
      expect(imported.request.body).toMatchObject({
        sevenTvEmoteIds: ['7tv-2'],
        sourceKind: 'tag',
      });
      report.flush(placementsAnswer());
      imported.flush(null, { status: 204, statusText: 'No Content' });
      httpMock.expectOne(RESYNC_B).flush(null, { status: 202, statusText: 'Accepted' });
    });

    it('leaves a done rename-in-place out of the reported placements — it added nothing', () => {
      service.startImport(TARGET_TAG, TAG_ORIGIN, {
        rows: [addRow(SOURCE_X), adoptRow(SOURCE_Y, 'PogOld')],
      });
      answerNext();
      answerNext();

      const report = httpMock.expectOne(PLACEMENTS_B);
      expect(report.request.body.sevenTvEmoteIds).toEqual(['src-x']);
      report.flush(placementsAnswer({ recordedCount: 1 }));
      httpMock.expectOne(SYNC_IMPORTED_B).flush(null, { status: 204, statusText: 'No Content' });
      httpMock.expectOne(RESYNC_B).flush(null, { status: 202, statusText: 'Accepted' });
    });

    it('still reports, with an empty list, after a cancel before the first row', () => {
      service.startImport(TARGET_TAG, TAG_ORIGIN, addPlan(ROWS));
      const first = httpMock.expectOne(GQL_ENDPOINT);

      service.cancel();

      expect(first.cancelled).toBe(true);
      expect(service.run()?.result?.doneKeys).toEqual([]);
      const report = httpMock.expectOne(PLACEMENTS_B);
      expect(report.request.body.sevenTvEmoteIds).toEqual([]);
      expect(service.run()?.phase).toBe('reporting');
      report.flush(placementsAnswer({ recordedCount: 0 }));
      expect(service.run()?.phase).toBe('closed');
      // Nothing was added: no sync-imported, no resync (afterEach's verify() proves it).
    });

    it('puts the number of discarded stale ids into its signal', () => {
      service.startImport(TARGET_TAG, TAG_ORIGIN, addPlan(ROWS));
      runTwoRowsToDone();
      httpMock.expectOne(SYNC_IMPORTED_B).flush(null, { status: 204, statusText: 'No Content' });
      httpMock.expectOne(RESYNC_B).flush(null, { status: 202, statusText: 'Accepted' });

      httpMock
        .expectOne(PLACEMENTS_B)
        .flush(placementsAnswer({ recordedCount: 1, discardedStaleIds: ['7tv-2'] }));

      expect(service.tagPlacementDiscardedStaleCount()).toBe(1);
    });

    it('reads a 404 tag_not_found as tagUnknown, never as a missing set', () => {
      service.startImport(TARGET_TAG, TAG_ORIGIN, addPlan(ROWS));
      runTwoRowsToDone();
      httpMock.expectOne(SYNC_IMPORTED_B).flush(null, { status: 204, statusText: 'No Content' });
      httpMock.expectOne(RESYNC_B).flush(null, { status: 202, statusText: 'Accepted' });

      // A 404 is retried like any transient failure; the last answer decides.
      for (let attempt = 0; attempt < 3; attempt++) {
        httpMock
          .expectOne(PLACEMENTS_B)
          .flush({ errorCode: 'tag_not_found' }, { status: 404, statusText: 'Not Found' });
        vi.advanceTimersByTime(10_000);
      }
      vi.advanceTimersByTime(60_000);

      httpMock.expectNone(PLACEMENTS_B);
      expect(service.tagPlacementReport()).toBe('failed');
      expect(service.tagPlacementReportReason()).toBe('tagUnknown');
    });

    it('fails a 403 as forbidden without an automatic retry', () => {
      service.startImport(TARGET_TAG, TAG_ORIGIN, addPlan(ROWS));
      runTwoRowsToDone();
      httpMock.expectOne(SYNC_IMPORTED_B).flush(null, { status: 204, statusText: 'No Content' });
      httpMock.expectOne(RESYNC_B).flush(null, { status: 202, statusText: 'Accepted' });

      httpMock.expectOne(PLACEMENTS_B).flush({}, { status: 403, statusText: 'Forbidden' });
      vi.advanceTimersByTime(60_000);

      httpMock.expectNone(PLACEMENTS_B);
      expect(service.tagPlacementReport()).toBe('failed');
      expect(service.tagPlacementReportReason()).toBe('forbidden');
      expect(service.run()?.phase).toBe('closed');
    });

    it('ends a placement report for a run without a tag as failed — never left pending', () => {
      // Both callers check the tag first; this pins the defensive branch should that ever break.
      service.startImport(TARGET_B, CHANNEL_ORIGIN, addPlan(ROWS));
      const runId = service.run()!.runId;

      (service as unknown as { reportTagPlacements(id: string): void }).reportTagPlacements(runId);

      httpMock.expectNone(PLACEMENTS_B);
      expect(service.tagPlacementReport()).toBe('failed');
      expect(service.tagPlacementReportReason()).toBe('other');
      service.cancel();
      expect(httpMock.expectOne(GQL_ENDPOINT).cancelled).toBe(true);
    });

    it('retries a failed report with the same body, and reads no counts from a replayed answer', () => {
      service.startImport(TARGET_TAG, TAG_ORIGIN, addPlan(ROWS));
      runTwoRowsToDone();
      httpMock.expectOne(SYNC_IMPORTED_B).flush(null, { status: 204, statusText: 'No Content' });
      httpMock.expectOne(RESYNC_B).flush(null, { status: 202, statusText: 'Accepted' });
      const first = httpMock.expectOne(PLACEMENTS_B);
      const firstBody: unknown = first.request.body;
      first.flush({}, { status: 403, statusText: 'Forbidden' });
      expect(service.tagPlacementReport()).toBe('failed');

      service.retryTagPlacementReport();

      expect(service.tagPlacementReport()).toBe('pending');
      const second = httpMock.expectOne(PLACEMENTS_B);
      expect(second.request.body).toEqual(firstBody);
      // A replay carries no outcome — its discarded list must not reach the signal.
      second.flush(
        placementsAnswer({ replayed: true, recordedCount: 0, discardedStaleIds: ['7tv-1'] }),
      );
      expect(service.tagPlacementReport()).toBe('succeeded');
      expect(service.tagPlacementReportReason()).toBeNull();
      expect(service.tagPlacementDiscardedStaleCount()).toBe(0);
    });

    it('offers no retry for a run without a tag', () => {
      service.startImport(TARGET_B, CHANNEL_ORIGIN, addPlan(ROWS));
      runTwoRowsToDone();
      httpMock.expectOne(SYNC_IMPORTED_B).flush(null, { status: 204, statusText: 'No Content' });
      httpMock.expectOne(RESYNC_B).flush(null, { status: 202, statusText: 'Accepted' });

      service.retryTagPlacementReport();

      httpMock.expectNone(PLACEMENTS_B);
      expect(service.tagPlacementReport()).toBe('idle');
    });
  });

  // The unload guard itself lives in the arbiter now (#256, contract P3) and is tested
  // there; this service only has to tell the truth about `destructiveOpen` — see also "counts a
  // replace run as destructive until it has closed" and the run-bound cases above.
  it('never reports destructiveOpen for an add-only run, in flight or reporting', () => {
    service.startImport(TARGET_B, CHANNEL_ORIGIN, addPlan(ROWS));
    expect(service.destructiveOpen()).toBe(false);

    runTwoRowsToDone();

    expect(service.isSettling()).toBe(true);
    expect(service.destructiveOpen()).toBe(false);
    httpMock.expectOne(SYNC_IMPORTED_B).flush(null, { status: 204, statusText: 'No Content' });
    httpMock.expectOne(RESYNC_B).flush(null, { status: 202, statusText: 'Accepted' });
    expect(service.destructiveOpen()).toBe(false);
  });
});
