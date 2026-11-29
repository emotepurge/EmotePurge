import { HttpClient } from '@angular/common/http';
import { provideHttpClient } from '@angular/common/http';
import {
  HttpTestingController,
  TestRequest,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { TranslocoService, TranslocoTestingModule } from '@jsverse/transloco';
import { EMPTY, Subject, firstValueFrom, of, throwError } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  RUN_DELAY_MS,
  RunOperation,
  RunQueueEmote,
  RunResult,
  SevenTvRunEngine,
  StepGate,
} from './seven-tv-run-engine';
import { SevenTvTokenService } from './seven-tv-token.service';

const DE_TRANSLATIONS = {
  massDelete: {
    errors: {
      tokenInvalid: 'Token ungültig oder abgelaufen — bitte neues 7TV-Token eintragen.',
      rateLimited: 'Zu viele Anfragen an 7TV (Rate Limit) — später erneut versuchen.',
      networkError: 'Keine Verbindung zu 7TV möglich (Netzwerkfehler).',
      genericStatus: '7TV-Fehler (Status {{ status }}).',
      rateLimitedGaveUp:
        '7TV-Rate-Limit auch nach mehreren Wartezyklen aktiv — Emote übersprungen.',
      cancelledMidRow: 'Mittendrin abgebrochen — 7TV hatte einen Teil davon schon ausgeführt.',
      beforeStepFailed: 'Übersprungen — die Prüfung vor dem Schritt ist fehlgeschlagen.',
      unconfirmedAnswer: '7TV hat geantwortet, die Änderung aber nicht bestätigt.',
    },
  },
};

const GQL_ENDPOINT = 'https://7tv.io/v4/gql';

/** Where every test mutation's result sits in its answer — shared, so one confirmed answer
 *  (`CONFIRMED`) fits them all. The case that needs two different paths builds its own. */
const TEST_RESULT_PATH = ['testSet', 'mutate'];

/** The answer 7TV gives a mutation it applied: HTTP 200, no `errors`, the result at its path. */
const CONFIRMED = { data: { testSet: { mutate: { id: 'result' } } } };

const TEST_OPERATION: RunOperation = {
  label: 'test run',
  buildRequest: (setId, emote) => ({
    mutation: { query: 'mutation Test', resultPath: TEST_RESULT_PATH },
    variables: { setId, emoteId: emote.sevenTvEmoteId },
  }),
};

/** Stands in for a replace row's two-step operation: step 0 frees the name, step 1 takes it. The
 *  request names its step so an assertion can tell which of the two went out. */
const TWO_STEP_OPERATION: RunOperation = {
  label: 'two-step run',
  stepCount: () => 2,
  buildRequest: (setId, emote, step) => ({
    mutation: {
      query: step === 0 ? 'mutation Remove' : 'mutation Add',
      resultPath: TEST_RESULT_PATH,
    },
    variables: { setId, emoteId: emote.sevenTvEmoteId, step },
  }),
};

const UNKNOWN_AWARE_OPERATION: RunOperation = {
  ...TWO_STEP_OPERATION,
  transportLossIsUnknown: true,
};

/** 7TV's answer to a name conflict (live-measured on `updateEmoteAlias`): HTTP 200, the rejection
 *  inside `errors`, the HTTP-like status in `extensions.status`. */
const NAME_CONFLICT_RESPONSE = {
  errors: [{ message: 'emote name conflict', extensions: { code: 'BAD_REQUEST', status: 409 } }],
};

const EMOTES: RunQueueEmote[] = [
  { key: 'internal-1', emoteId: 'internal-1', sevenTvEmoteId: '7tv-1', name: 'PogU' },
  { key: 'internal-2', emoteId: 'internal-2', sevenTvEmoteId: '7tv-2', name: 'KEKW' },
];

/** Which step of its row a request sent — read off `TWO_STEP_OPERATION`'s own variables. */
function stepOf(testRequest: TestRequest): number {
  return testRequest.request.body.variables.step;
}

function rateLimitResponse(resetSeconds: number) {
  return {
    errors: [
      {
        message: 'RATE_LIMIT_EXCEEDED rate limit exceeded',
        extensions: {
          code: 'RATE_LIMIT_EXCEEDED',
          status: 429,
          headers: {
            'x-ratelimit-emote_set_change-remaining': '0',
            'x-ratelimit-emote_set_change-reset': String(resetSeconds),
            'x-ratelimit-emote_set_change-limit': '100',
          },
        },
      },
    ],
  };
}

describe('SevenTvRunEngine', () => {
  let engine: SevenTvRunEngine;
  let tokenService: SevenTvTokenService;
  let httpMock: HttpTestingController;
  let results: RunResult[];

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
    tokenService = TestBed.inject(SevenTvTokenService);
    engine = new SevenTvRunEngine(
      TestBed.inject(HttpClient),
      tokenService,
      TestBed.inject(TranslocoService),
    );
    httpMock = TestBed.inject(HttpTestingController);
    tokenService.setToken('write-token');
    results = [];
  });

  afterEach(() => {
    httpMock.verify();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  function start(
    emotes: RunQueueEmote[] = EMOTES,
    operation: RunOperation = TEST_OPERATION,
  ): boolean {
    return engine.start('set-1', emotes, operation, (result) => results.push(result));
  }

  it('refuses to start without a token and reports it to the caller', () => {
    tokenService.clearToken();
    expect(start()).toBe(false);
    expect(engine.isRunning()).toBe(false);
    expect(engine.queue()).toEqual([]);
  });

  it('refuses to start on an empty list', () => {
    expect(start([])).toBe(false);
  });

  it('runs the queue sequentially through the operation and completes with the done ids', () => {
    expect(start()).toBe(true);
    expect(engine.queue().map((item) => item.status)).toEqual(['in-progress', 'pending']);

    const req1 = httpMock.expectOne(GQL_ENDPOINT);
    expect(req1.request.headers.get('Authorization')).toBe('Bearer write-token');
    expect(req1.request.body).toEqual({
      query: 'mutation Test',
      variables: { setId: 'set-1', emoteId: '7tv-1' },
    });
    req1.flush(CONFIRMED);
    vi.advanceTimersByTime(RUN_DELAY_MS);

    httpMock.expectOne(GQL_ENDPOINT).flush({ errors: [{ message: 'boom' }] });
    vi.advanceTimersByTime(RUN_DELAY_MS);

    expect(engine.isRunning()).toBe(false);
    expect(results).toHaveLength(1);
    expect(results[0].doneKeys).toEqual(['internal-1']);
    expect(results[0].items.map((item) => item.status)).toEqual(['done', 'failed']);
    expect(results[0].finishedAt).toBeGreaterThanOrEqual(results[0].startedAt);
  });

  it('carries a row without an emoteId through the queue and reports its key', () => {
    const emote: RunQueueEmote = { key: 'import-1', sevenTvEmoteId: '7tv-9', name: 'PogU' };
    expect(start([emote])).toBe(true);

    httpMock.expectOne(GQL_ENDPOINT).flush(CONFIRMED);
    vi.advanceTimersByTime(RUN_DELAY_MS);

    expect(engine.isRunning()).toBe(false);
    expect(results[0].doneKeys).toEqual(['import-1']);
  });

  it('matches a queue key exactly, never as a prefix', () => {
    const emotes: RunQueueEmote[] = [
      { key: 'abc', emoteId: 'internal-abc', sevenTvEmoteId: '7tv-1', name: 'PogU' },
      { key: 'abcd', emoteId: 'internal-abcd', sevenTvEmoteId: '7tv-2', name: 'KEKW' },
    ];
    expect(start(emotes)).toBe(true);

    httpMock.expectOne(GQL_ENDPOINT).flush(CONFIRMED);

    expect(engine.queue()[0].status).toBe('done');
    expect(engine.queue()[1].status).toBe('pending');

    // Drain the rest so httpMock.verify() stays green.
    vi.advanceTimersByTime(RUN_DELAY_MS);
    httpMock.expectOne(GQL_ENDPOINT).flush(CONFIRMED);
    vi.advanceTimersByTime(RUN_DELAY_MS);
  });

  it('lists every finished row in doneKeys, whether or not it carries an emoteId', () => {
    const emotes: RunQueueEmote[] = [
      { key: 'k1', emoteId: 'internal-1', sevenTvEmoteId: '7tv-1', name: 'PogU' },
      { key: 'k2', sevenTvEmoteId: '7tv-2', name: 'KEKW' },
    ];
    expect(start(emotes)).toBe(true);

    httpMock.expectOne(GQL_ENDPOINT).flush(CONFIRMED);
    vi.advanceTimersByTime(RUN_DELAY_MS);
    httpMock.expectOne(GQL_ENDPOINT).flush(CONFIRMED);
    vi.advanceTimersByTime(RUN_DELAY_MS);

    expect(results[0].doneKeys).toEqual(['k1', 'k2']);
  });

  // Spec #200, E2/AK 67–68: the Guid list beside doneKeys is gone — keys are the one identity a
  // finished run reports, and they are whatever the calling service minted (7TV ids for a delete).
  it('reports doneKeys as the only identity of a finished run — no Guid list beside it', () => {
    const emotes: RunQueueEmote[] = [
      { key: '7tv-1', emoteId: 'internal-1', sevenTvEmoteId: '7tv-1', name: 'PogU' },
      { key: '7tv-2', emoteId: 'internal-2', sevenTvEmoteId: '7tv-2', name: 'KEKW' },
    ];
    expect(start(emotes)).toBe(true);

    httpMock.expectOne(GQL_ENDPOINT).flush({ errors: [{ message: 'boom' }] });
    vi.advanceTimersByTime(RUN_DELAY_MS);
    httpMock.expectOne(GQL_ENDPOINT).flush(CONFIRMED);
    vi.advanceTimersByTime(RUN_DELAY_MS);

    expect(results[0].doneKeys).toEqual(['7tv-2']);
    expect(Object.keys(results[0]).sort()).toEqual([
      'doneKeys',
      'finishedAt',
      'items',
      'startedAt',
    ]);
  });

  it('runs a delete-shaped row without an emoteId like any other and keeps its aliases on the item', () => {
    const emote: RunQueueEmote = {
      key: '7tv-9',
      sevenTvEmoteId: '7tv-9',
      name: 'PogU',
      aliases: ['PogU', 'PogU2'],
    };
    expect(start([emote])).toBe(true);

    httpMock.expectOne(GQL_ENDPOINT).flush(CONFIRMED);
    vi.advanceTimersByTime(RUN_DELAY_MS);

    expect(results[0].doneKeys).toEqual(['7tv-9']);
    expect(results[0].items[0].emoteId).toBeUndefined();
    expect(results[0].items[0].aliases).toEqual(['PogU', 'PogU2']);
    expect(results[0].items[0].status).toBe('done');
  });

  it('waits out a GQL rate limit and retries instead of failing the emote', () => {
    start([EMOTES[0]]);
    httpMock.expectOne(GQL_ENDPOINT).flush(rateLimitResponse(30));

    expect(engine.queue()[0].status).toBe('in-progress');
    expect(engine.rateLimitPauseSeconds()).toBe(31);

    vi.advanceTimersByTime(30_500);
    httpMock.expectOne(GQL_ENDPOINT).flush(CONFIRMED);
    // Generously past the re-paced inter-request delay (~330ms after the 100-per-30s answer).
    vi.advanceTimersByTime(1000);

    expect(engine.queue()[0].status).toBe('done');
    expect(results[0].doneKeys).toEqual(['internal-1']);
  });

  it('backs off a bare HTTP 429 for a full window', () => {
    start([EMOTES[0]]);
    httpMock.expectOne(GQL_ENDPOINT).flush(null, { status: 429, statusText: 'Too Many Requests' });

    expect(engine.rateLimitPauseSeconds()).toBe(60);
    vi.advanceTimersByTime(60_000);
    httpMock.expectOne(GQL_ENDPOINT).flush(CONFIRMED);
    vi.advanceTimersByTime(RUN_DELAY_MS);

    expect(engine.queue()[0].status).toBe('done');
  });

  it('backs off a degenerate rate-limit answer for a full window when extensions.headers is missing', () => {
    // Safety net for the plan-149 §0.3 parity claim: v4 uses the same ApiError serializer as v3, but
    // nothing guarantees every rejection carries the header mirror. isRateLimitError only looks at
    // extensions.code/status, so this must still be recognised as a rate limit and fall back to the
    // blind 60s wait — never fall through to readRateLimitInfo silently defaulting everything to
    // null and being (mis-)treated as an ordinary row failure.
    start([EMOTES[0]]);
    httpMock.expectOne(GQL_ENDPOINT).flush({
      errors: [
        {
          message: 'RATE_LIMIT_EXCEEDED rate limit exceeded',
          extensions: { code: 'RATE_LIMIT_EXCEEDED' },
        },
      ],
    });

    expect(engine.queue()[0].status).toBe('in-progress');
    expect(engine.rateLimitPauseSeconds()).toBe(60);

    vi.advanceTimersByTime(60_000);
    httpMock.expectOne(GQL_ENDPOINT).flush(CONFIRMED);
    vi.advanceTimersByTime(RUN_DELAY_MS);

    expect(engine.queue()[0].status).toBe('done');
  });

  it('clears the token on 401 so the UI falls back to the prompt', () => {
    start([EMOTES[0]]);
    httpMock.expectOne(GQL_ENDPOINT).flush(null, { status: 401, statusText: 'Unauthorized' });
    vi.advanceTimersByTime(RUN_DELAY_MS);

    expect(tokenService.hasToken()).toBe(false);
    expect(engine.queue()[0].status).toBe('failed');
    expect(engine.queue()[0].errorMessage).toContain('Token ungültig');
  });

  it('cancel() marks the rest cancelled, keeps terminal states and still completes the run', () => {
    start();
    httpMock.expectOne(GQL_ENDPOINT).flush(CONFIRMED);

    engine.cancel();

    expect(engine.isRunning()).toBe(false);
    expect(engine.queue().map((item) => item.status)).toEqual(['done', 'cancelled']);
    expect(results).toHaveLength(1);
    expect(results[0].doneKeys).toEqual(['internal-1']);

    vi.advanceTimersByTime(RUN_DELAY_MS);
    httpMock.expectNone(GQL_ENDPOINT);
  });

  it('cancel() outside a run does nothing', () => {
    engine.cancel();
    expect(results).toEqual([]);
  });

  // #256: a detached run whose report did not succeed is shown again after its queue was cleared —
  // its own finished rows go back on the queue, and never over a run in flight.
  it('puts finished rows back on the queue only while no run is in flight', () => {
    start([EMOTES[0]]);
    const shownRows = [
      { ...EMOTES[1], status: 'done' as const, completedSteps: 1, failedStep: null },
    ];

    expect(engine.showFinishedRows(shownRows)).toBe(false);
    expect(engine.queue().map((item) => item.key)).toEqual(['internal-1']);

    httpMock.expectOne(GQL_ENDPOINT).flush(CONFIRMED);
    vi.advanceTimersByTime(RUN_DELAY_MS);
    engine.reset();

    expect(engine.showFinishedRows(shownRows)).toBe(true);
    expect(engine.queue()).toEqual(shownRows);
    expect(engine.isRunning()).toBe(false);
  });

  it('logs the closing measurement under the operation label', () => {
    start([EMOTES[0]]);
    httpMock.expectOne(GQL_ENDPOINT).flush(CONFIRMED);
    vi.advanceTimersByTime(RUN_DELAY_MS);

    expect(console.info).toHaveBeenCalledWith(
      '[EmotePurge] 7TV test run finished',
      expect.objectContaining({ requested: 1, succeeded: 1 }),
    );
  });

  describe('what a finished run leaves behind (#485, plan 2.5)', () => {
    /** The engine's hold on the run's closures — a wish run's confirmed token lives in them. */
    function held(): { operation: unknown; onComplete: unknown } {
      const internals = engine as unknown as { operation: unknown; onComplete: unknown };
      return { operation: internals.operation, onComplete: internals.onComplete };
    }

    const gated: RunOperation = {
      ...TEST_OPERATION,
      beforeStep: () => of<StepGate>({ kind: 'proceed' }),
    };

    it('holds neither the operation nor the completion callback once the run has ended', () => {
      start([EMOTES[0]], gated);
      expect(held().operation).not.toBeNull();

      httpMock.expectOne(GQL_ENDPOINT).flush(CONFIRMED);
      vi.advanceTimersByTime(RUN_DELAY_MS);

      expect(results).toHaveLength(1);
      expect(held()).toEqual({ operation: null, onComplete: null });
    });

    it('lets go of them after a cancel too', () => {
      start(EMOTES, gated);
      httpMock.expectOne(GQL_ENDPOINT);
      engine.cancel();

      expect(results).toHaveLength(1);
      expect(held()).toEqual({ operation: null, onComplete: null });
    });

    it('keeps the next run intact when the completion callback starts it', () => {
      const second: RunResult[] = [];
      engine.start('set-1', [EMOTES[0]], TEST_OPERATION, () =>
        engine.start('set-2', [EMOTES[1]], gated, (result) => second.push(result)),
      );
      httpMock.expectOne(GQL_ENDPOINT).flush(CONFIRMED);
      vi.advanceTimersByTime(RUN_DELAY_MS);

      expect(engine.isRunning()).toBe(true);
      expect(held().operation).toBe(gated);
      const next = httpMock.expectOne(GQL_ENDPOINT);
      expect(next.request.body.variables).toEqual({
        setId: 'set-2',
        emoteId: EMOTES[1].sevenTvEmoteId,
      });
      next.flush(CONFIRMED);
      vi.advanceTimersByTime(RUN_DELAY_MS);

      expect(second.map((result) => result.doneKeys)).toEqual([[EMOTES[1].key]]);
      expect(held()).toEqual({ operation: null, onComplete: null });
    });
  });

  describe('rateLimitRetries (#488)', () => {
    it('keeps retrying after a 429 on an operation without the field, as before', () => {
      const abortOn = vi.fn().mockReturnValue(false);
      expect(start([EMOTES[0]], { ...TEST_OPERATION, abortOn })).toBe(true);

      httpMock.expectOne(GQL_ENDPOINT).flush(rateLimitResponse(1));
      expect(engine.rateLimitPauseSeconds()).toBe(2);
      vi.advanceTimersByTime(2000);

      httpMock.expectOne(GQL_ENDPOINT).flush(CONFIRMED);
      vi.advanceTimersByTime(RUN_DELAY_MS);
      expect(engine.queue()[0].status).toBe('done');
      expect(abortOn).not.toHaveBeenCalled();
    });

    it('ends the row at the first disguised 429 with rateLimited, without a pause or a second send', () => {
      const abortOn = vi.fn().mockReturnValue(false);
      expect(start([EMOTES[0]], { ...TEST_OPERATION, rateLimitRetries: 0, abortOn })).toBe(true);

      httpMock.expectOne(GQL_ENDPOINT).flush(rateLimitResponse(30));

      expect(engine.rateLimitPauseSeconds()).toBeNull();
      expect(engine.queue()[0].status).toBe('failed');
      expect(abortOn).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ rateLimited: true, httpStatus: null, errorCode: null }),
      );
      vi.advanceTimersByTime(60_000);
      httpMock.expectNone(GQL_ENDPOINT);
    });

    it('ends the row at a real HTTP 429 the same way', () => {
      const abortOn = vi.fn().mockReturnValue(false);
      expect(start([EMOTES[0]], { ...TEST_OPERATION, rateLimitRetries: 0, abortOn })).toBe(true);

      httpMock
        .expectOne(GQL_ENDPOINT)
        .flush(null, { status: 429, statusText: 'Too Many Requests' });

      expect(engine.rateLimitPauseSeconds()).toBeNull();
      expect(engine.queue()[0].status).toBe('failed');
      expect(abortOn).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ rateLimited: true }),
      );
      vi.advanceTimersByTime(60_000);
      httpMock.expectNone(GQL_ENDPOINT);
    });

    it('does not mark a failure that is no throttling', () => {
      const abortOn = vi.fn().mockReturnValue(false);
      expect(start([EMOTES[0]], { ...TEST_OPERATION, rateLimitRetries: 0, abortOn })).toBe(true);

      httpMock.expectOne(GQL_ENDPOINT).flush({ errors: [{ message: 'boom' }] });

      expect(abortOn.mock.calls[0][0].rateLimited).toBeUndefined();
    });
  });

  describe('abortOn', () => {
    it('aborts synchronously when the hook returns true, cancelling the rest without waiting', () => {
      const emotes: RunQueueEmote[] = [
        { key: 'k1', emoteId: 'internal-1', sevenTvEmoteId: '7tv-1', name: 'PogU' },
        { key: 'k2', emoteId: 'internal-2', sevenTvEmoteId: '7tv-2', name: 'KEKW' },
        { key: 'k3', emoteId: 'internal-3', sevenTvEmoteId: '7tv-3', name: 'FeelsBadMan' },
      ];
      const operation: RunOperation = { ...TEST_OPERATION, abortOn: () => true };
      expect(start(emotes, operation)).toBe(true);

      httpMock.expectOne(GQL_ENDPOINT).flush(CONFIRMED);
      vi.advanceTimersByTime(RUN_DELAY_MS);
      httpMock.expectOne(GQL_ENDPOINT).flush({ errors: [{ message: 'boom' }] });

      // Abort lands synchronously on the failing row — no RUN_DELAY_MS wait, not even for the
      // finish() that follows.
      expect(engine.queue().map((item) => item.status)).toEqual(['done', 'failed', 'cancelled']);
      expect(engine.isRunning()).toBe(false);
      expect(results).toHaveLength(1);
      expect(results[0].doneKeys).toEqual(['k1']);
      expect(engine.rateLimitPauseSeconds()).toBeNull();

      // No further request even after the queue's own pacing delay would otherwise have elapsed.
      vi.advanceTimersByTime(RUN_DELAY_MS);
      httpMock.expectNone(GQL_ENDPOINT);
    });

    it('hook returning false leaves the run identical to one without a hook', () => {
      const operation: RunOperation = { ...TEST_OPERATION, abortOn: () => false };
      expect(start(EMOTES, operation)).toBe(true);

      httpMock.expectOne(GQL_ENDPOINT).flush(CONFIRMED);
      vi.advanceTimersByTime(RUN_DELAY_MS);
      httpMock.expectOne(GQL_ENDPOINT).flush({ errors: [{ message: 'boom' }] });
      vi.advanceTimersByTime(RUN_DELAY_MS);

      expect(engine.isRunning()).toBe(false);
      expect(engine.queue().map((item) => item.status)).toEqual(['done', 'failed']);
      expect(results).toHaveLength(1);
      expect(results[0].doneKeys).toEqual(['internal-1']);
    });

    it('gives the hook the raw GQL message, a null httpStatus and a null errorCode for a GQL-level rejection without extensions', () => {
      const abortOn = vi.fn().mockReturnValue(false);
      const operation: RunOperation = { ...TEST_OPERATION, abortOn };
      expect(start([EMOTES[0]], operation)).toBe(true);

      httpMock.expectOne(GQL_ENDPOINT).flush({ errors: [{ message: 'insufficient privileges' }] });

      expect(abortOn).toHaveBeenCalledExactlyOnceWith({
        message: 'insufficient privileges',
        httpStatus: null,
        errorCode: null,
        gqlStatus: null,
      });
    });

    it('passes extensions.code through to the hook for a structured GQL rejection', () => {
      // The v4 shape the migration exists for: a missing-permission mutation answers with HTTP 200
      // and extensions.code = LACKING_PRIVILEGES, no httpStatus to match on at all — the caller's
      // abortsForMissingPrivileges (a different task) reads this field, not the message text.
      const abortOn = vi.fn().mockReturnValue(false);
      const operation: RunOperation = { ...TEST_OPERATION, abortOn };
      expect(start([EMOTES[0]], operation)).toBe(true);

      httpMock.expectOne(GQL_ENDPOINT).flush({
        errors: [
          {
            message: 'LACKING_PRIVILEGES you are not an editor for this user',
            extensions: { code: 'LACKING_PRIVILEGES' },
          },
        ],
      });

      expect(abortOn).toHaveBeenCalledExactlyOnceWith({
        message: 'LACKING_PRIVILEGES you are not an editor for this user',
        httpStatus: null,
        errorCode: 'LACKING_PRIVILEGES',
        gqlStatus: null,
      });
    });

    it('gives the hook the translated text, the HTTP status and a null errorCode for a transport failure, after the token is cleared', () => {
      const abortOn = vi.fn().mockReturnValue(false);
      const operation: RunOperation = { ...TEST_OPERATION, abortOn };
      expect(start([EMOTES[0]], operation)).toBe(true);

      httpMock.expectOne(GQL_ENDPOINT).flush(null, { status: 403, statusText: 'Forbidden' });

      expect(tokenService.hasToken()).toBe(false);
      expect(abortOn).toHaveBeenCalledExactlyOnceWith({
        message: 'Token ungültig oder abgelaufen — bitte neues 7TV-Token eintragen.',
        httpStatus: 403,
        errorCode: null,
        gqlStatus: null,
      });
    });

    it('passes httpStatus 0 and a null errorCode for a network error', () => {
      const abortOn = vi.fn().mockReturnValue(false);
      const operation: RunOperation = { ...TEST_OPERATION, abortOn };
      expect(start([EMOTES[0]], operation)).toBe(true);

      httpMock.expectOne(GQL_ENDPOINT).flush(null, { status: 0, statusText: 'Unknown Error' });

      expect(abortOn).toHaveBeenCalledExactlyOnceWith({
        message: 'Keine Verbindung zu 7TV möglich (Netzwerkfehler).',
        httpStatus: 0,
        errorCode: null,
        gqlStatus: null,
      });
    });

    it('skips the hook for a successful row and for a rate-limit retry, calling it once after the give-up', () => {
      const abortOn = vi.fn().mockReturnValue(false);
      const operation: RunOperation = { ...TEST_OPERATION, abortOn };
      expect(start([EMOTES[0], EMOTES[1]], operation)).toBe(true);

      httpMock.expectOne(GQL_ENDPOINT).flush(CONFIRMED);
      vi.advanceTimersByTime(RUN_DELAY_MS);
      expect(abortOn).not.toHaveBeenCalled();

      // Keep rate-limiting the second row until runWithBackoff exhausts its retries and gives up.
      for (let attempt = 0; engine.queue()[1].status !== 'failed'; attempt++) {
        if (attempt > 10) {
          throw new Error('rate-limit retries did not exhaust within 10 attempts');
        }
        httpMock.expectOne(GQL_ENDPOINT).flush(rateLimitResponse(1));
        vi.advanceTimersByTime(2000);
      }

      expect(abortOn).toHaveBeenCalledExactlyOnceWith({
        message: '7TV-Rate-Limit auch nach mehreren Wartezyklen aktiv — Emote übersprungen.',
        httpStatus: null,
        errorCode: null,
        gqlStatus: null,
      });
    });

    it("calls onComplete exactly once when the abort happens on the run's last row", () => {
      const operation: RunOperation = { ...TEST_OPERATION, abortOn: () => true };
      expect(start([EMOTES[0]], operation)).toBe(true);

      httpMock.expectOne(GQL_ENDPOINT).flush({ errors: [{ message: 'boom' }] });

      expect(engine.isRunning()).toBe(false);
      expect(engine.queue()[0].status).toBe('failed');
      expect(results).toHaveLength(1);

      // If the abort and the chain's own end-of-queue completion both fired finish(), this would
      // be 2 — the trap this test exists to catch.
      vi.advanceTimersByTime(RUN_DELAY_MS);
      httpMock.expectNone(GQL_ENDPOINT);
      expect(results).toHaveLength(1);
    });

    it('treats a throwing hook as false and reports it via console.error, letting the run continue', () => {
      vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const abortOn = vi.fn().mockImplementation(() => {
        throw new Error('boom from abortOn');
      });
      const operation: RunOperation = { ...TEST_OPERATION, abortOn };
      expect(start(EMOTES, operation)).toBe(true);

      httpMock.expectOne(GQL_ENDPOINT).flush(CONFIRMED);
      vi.advanceTimersByTime(RUN_DELAY_MS);
      httpMock.expectOne(GQL_ENDPOINT).flush({ errors: [{ message: 'boom' }] });
      vi.advanceTimersByTime(RUN_DELAY_MS);

      expect(engine.isRunning()).toBe(false);
      expect(engine.queue().map((item) => item.status)).toEqual(['done', 'failed']);
      expect(console.error).toHaveBeenCalledTimes(1);
      expect(results).toHaveLength(1);
    });
  });

  // Plan #254 §T3 (Festlegung Nr. 4, spec E19/AK 26/27/38): an optional per-attempt gate the undo
  // run (T4) uses for its per-REMOVE freshness read. Delete, restore and import never set it.
  describe('beforeStep', () => {
    it('sends the request when the hook returns proceed, exactly as without one', () => {
      const beforeStep = vi.fn().mockReturnValue(of<StepGate>({ kind: 'proceed' }));
      const operation: RunOperation = { ...TEST_OPERATION, beforeStep };
      expect(start([EMOTES[0]], operation)).toBe(true);

      expect(beforeStep).toHaveBeenCalledExactlyOnceWith('set-1', EMOTES[0], 0);
      httpMock.expectOne(GQL_ENDPOINT).flush(CONFIRMED);
      vi.advanceTimersByTime(RUN_DELAY_MS);

      expect(engine.queue()[0].status).toBe('done');
      expect(results[0].doneKeys).toEqual(['internal-1']);
    });

    it('carries the reason code of a skip onto the row, and none for a skip without one', () => {
      const reason = { key: 'usageStats.delete.noAlias', params: { name: 'a' } } as const;
      const beforeStep = vi
        .fn()
        .mockReturnValueOnce(of<StepGate>({ kind: 'skip', errorMessage: 'no alias', reason }))
        .mockReturnValue(of<StepGate>({ kind: 'skip', errorMessage: 'plain' }));
      expect(start(EMOTES, { ...TEST_OPERATION, beforeStep })).toBe(true);

      expect(engine.queue()[0].skipReason).toEqual(reason);
      vi.advanceTimersByTime(RUN_DELAY_MS);
      expect(engine.queue()[1].skipReason).toBeUndefined();
    });

    it('gives the engine-owned fallback code to a hook that completes without a value', () => {
      const beforeStep = vi.fn().mockReturnValue(EMPTY);
      expect(start(EMOTES, { ...TEST_OPERATION, beforeStep })).toBe(true);

      expect(engine.queue()[0].skipReason).toEqual({ key: 'massDelete.errors.beforeStepFailed' });
    });

    it('cancels the row without a request when the hook skips the first step, and paces the next row as usual', () => {
      const beforeStep = vi
        .fn()
        .mockReturnValue(of<StepGate>({ kind: 'skip', errorMessage: 'not fresh enough' }));
      const operation: RunOperation = { ...TEST_OPERATION, beforeStep };
      expect(start(EMOTES, operation)).toBe(true);

      httpMock.expectNone(GQL_ENDPOINT);
      expect(engine.queue()[0]).toMatchObject({
        status: 'cancelled',
        errorMessage: 'not fresh enough',
        completedSteps: 0,
        failedStep: null,
      });
      expect(engine.queue()[1].status).toBe('pending');

      vi.advanceTimersByTime(RUN_DELAY_MS);
      httpMock.expectNone(GQL_ENDPOINT);
      expect(engine.queue()[1]).toMatchObject({
        status: 'cancelled',
        errorMessage: 'not fresh enough',
      });
      // The second (and last) row still paces itself for RUN_DELAY_MS before the run completes —
      // a skip is a settled row like any other, not an early exit.
      vi.advanceTimersByTime(RUN_DELAY_MS);
      expect(engine.isRunning()).toBe(false);
      expect(beforeStep).toHaveBeenCalledTimes(2);
    });

    it('cancels a multi-step row at step 1 without lowering its confirmed step count — a named gap, not cancel()', () => {
      const beforeStep = vi.fn((_setId: string, _emote: RunQueueEmote, step: number) =>
        step === 0
          ? of<StepGate>({ kind: 'proceed' })
          : of<StepGate>({ kind: 'skip', errorMessage: 'drifted' }),
      );
      const operation: RunOperation = { ...TWO_STEP_OPERATION, beforeStep };
      expect(start([EMOTES[0]], operation)).toBe(true);

      httpMock.expectOne(GQL_ENDPOINT).flush(CONFIRMED);
      vi.advanceTimersByTime(RUN_DELAY_MS);

      httpMock.expectNone(GQL_ENDPOINT);
      expect(engine.queue()[0]).toMatchObject({
        status: 'cancelled',
        errorMessage: 'drifted',
        completedSteps: 1,
        failedStep: null,
      });
      expect(beforeStep).toHaveBeenCalledTimes(2);
    });

    it('asks the hook again before a rate-limit retry of the same step', () => {
      const beforeStep = vi.fn().mockReturnValue(of<StepGate>({ kind: 'proceed' }));
      const operation: RunOperation = { ...TEST_OPERATION, beforeStep };
      expect(start([EMOTES[0]], operation)).toBe(true);

      expect(beforeStep).toHaveBeenCalledTimes(1);
      httpMock.expectOne(GQL_ENDPOINT).flush(rateLimitResponse(30));
      expect(engine.rateLimitPauseSeconds()).toBe(31);

      vi.advanceTimersByTime(30_500);
      expect(beforeStep).toHaveBeenCalledTimes(2);
      httpMock.expectOne(GQL_ENDPOINT).flush(CONFIRMED);
      vi.advanceTimersByTime(1000);

      expect(engine.queue()[0].status).toBe('done');
    });

    it('treats a throwing hook as skip and reports it via console.error, letting the run continue', () => {
      vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const beforeStep = vi.fn().mockImplementation(() => {
        throw new Error('boom from beforeStep');
      });
      const operation: RunOperation = { ...TEST_OPERATION, beforeStep };
      expect(start(EMOTES, operation)).toBe(true);

      httpMock.expectNone(GQL_ENDPOINT);
      expect(engine.queue()[0].status).toBe('cancelled');
      expect(engine.queue()[0].errorMessage).toBe(
        DE_TRANSLATIONS.massDelete.errors.beforeStepFailed,
      );
      expect(console.error).toHaveBeenCalledTimes(1);

      vi.advanceTimersByTime(RUN_DELAY_MS);
      httpMock.expectNone(GQL_ENDPOINT);
      // The second (and last) row still paces itself for RUN_DELAY_MS before the run completes.
      vi.advanceTimersByTime(RUN_DELAY_MS);
      expect(engine.isRunning()).toBe(false);
      expect(engine.queue().map((item) => item.status)).toEqual(['cancelled', 'cancelled']);
      expect(console.error).toHaveBeenCalledTimes(2);
    });

    it('treats an erroring hook observable as skip and reports it via console.error, letting the run continue', () => {
      vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const beforeStep = vi.fn().mockReturnValue(throwError(() => new Error('boom')));
      const operation: RunOperation = { ...TEST_OPERATION, beforeStep };
      expect(start([EMOTES[0]], operation)).toBe(true);

      httpMock.expectNone(GQL_ENDPOINT);
      expect(engine.queue()[0].status).toBe('cancelled');
      expect(engine.queue()[0].errorMessage).toBe(
        DE_TRANSLATIONS.massDelete.errors.beforeStepFailed,
      );
      expect(console.error).toHaveBeenCalledTimes(1);

      vi.advanceTimersByTime(RUN_DELAY_MS);
      expect(engine.isRunning()).toBe(false);
    });

    it("cancel() while the hook is still pending cancels the row and ignores the hook's later answer", () => {
      const gate = new Subject<StepGate>();
      const beforeStep = vi.fn().mockReturnValue(gate);
      const operation: RunOperation = { ...TEST_OPERATION, beforeStep };
      expect(start([EMOTES[0]], operation)).toBe(true);

      expect(engine.queue()[0].status).toBe('in-progress');
      engine.cancel();

      expect(engine.isRunning()).toBe(false);
      expect(engine.queue()[0].status).toBe('cancelled');
      expect(results).toHaveLength(1);

      // The hook's answer arrives after teardown — it must change nothing, the chain is gone.
      gate.next({ kind: 'proceed' });
      httpMock.expectNone(GQL_ENDPOINT);
      expect(engine.queue()[0].status).toBe('cancelled');
    });

    it('skips the retry after a 429 without ever sending it, ending the row cancelled with the pause already cleared', () => {
      const beforeStep = vi
        .fn()
        .mockReturnValueOnce(of<StepGate>({ kind: 'proceed' }))
        .mockReturnValueOnce(of<StepGate>({ kind: 'skip', errorMessage: 'drifted mid-retry' }));
      const operation: RunOperation = { ...TEST_OPERATION, beforeStep };
      expect(start([EMOTES[0]], operation)).toBe(true);

      httpMock.expectOne(GQL_ENDPOINT).flush(rateLimitResponse(30));
      expect(engine.rateLimitPauseSeconds()).toBe(31);

      vi.advanceTimersByTime(30_500);
      expect(beforeStep).toHaveBeenCalledTimes(2);
      httpMock.expectNone(GQL_ENDPOINT);
      expect(engine.rateLimitPauseSeconds()).toBeNull();
      expect(engine.queue()[0]).toMatchObject({
        status: 'cancelled',
        errorMessage: 'drifted mid-retry',
      });

      // The 429 answer re-paced the run from 7TV's own numbers, so the post-row pacing delay is no
      // longer RUN_DELAY_MS — generously past whatever it became now, as the rate-limit tests above do.
      vi.advanceTimersByTime(1000);
      expect(engine.isRunning()).toBe(false);
    });

    it('cancel() during a pending hook ends the row cancelled, not unknown, even on an operation with transportLossIsUnknown — after a 429 retry', () => {
      const gate = new Subject<StepGate>();
      const beforeStep = vi
        .fn()
        .mockReturnValueOnce(of<StepGate>({ kind: 'proceed' }))
        .mockReturnValueOnce(gate);
      const operation: RunOperation = {
        ...TEST_OPERATION,
        transportLossIsUnknown: true,
        beforeStep,
      };
      expect(start([EMOTES[0]], operation)).toBe(true);

      httpMock.expectOne(GQL_ENDPOINT).flush(rateLimitResponse(30));
      vi.advanceTimersByTime(30_500);
      expect(beforeStep).toHaveBeenCalledTimes(2);
      // The retry's hook is pending — no request is out, so `inFlight` is null even though this
      // operation asks for `unknown` on a request in flight.
      httpMock.expectNone(GQL_ENDPOINT);

      engine.cancel();

      expect(engine.isRunning()).toBe(false);
      expect(engine.queue()[0].status).toBe('cancelled');

      // Late, ignored — the chain is already torn down.
      gate.next({ kind: 'proceed' });
      httpMock.expectNone(GQL_ENDPOINT);
    });

    it('sends no request while an async hook is still pending, then exactly one once it resolves proceed', () => {
      const gate = new Subject<StepGate>();
      const beforeStep = vi.fn().mockReturnValue(gate);
      const operation: RunOperation = { ...TEST_OPERATION, beforeStep };
      expect(start([EMOTES[0]], operation)).toBe(true);

      httpMock.expectNone(GQL_ENDPOINT);
      expect(engine.queue()[0].status).toBe('in-progress');

      gate.next({ kind: 'proceed' });
      gate.complete();

      httpMock.expectOne(GQL_ENDPOINT).flush(CONFIRMED);
      vi.advanceTimersByTime(RUN_DELAY_MS);

      expect(engine.queue()[0].status).toBe('done');
    });

    it('treats an EMPTY hook observable as skip with the fallback message, and the run continues', () => {
      const beforeStep = vi.fn().mockReturnValue(EMPTY);
      const operation: RunOperation = { ...TEST_OPERATION, beforeStep };
      expect(start([EMOTES[0]], operation)).toBe(true);

      httpMock.expectNone(GQL_ENDPOINT);
      expect(engine.queue()[0].status).toBe('cancelled');
      expect(engine.queue()[0].errorMessage).toBe(
        DE_TRANSLATIONS.massDelete.errors.beforeStepFailed,
      );

      vi.advanceTimersByTime(RUN_DELAY_MS);
      expect(engine.isRunning()).toBe(false);
    });

    it('sends exactly one request when the hook observable emits proceed twice synchronously', () => {
      const proceed: StepGate = { kind: 'proceed' };
      const beforeStep = vi.fn().mockReturnValue(of(proceed, proceed));
      const operation: RunOperation = { ...TEST_OPERATION, beforeStep };
      expect(start([EMOTES[0]], operation)).toBe(true);

      // `concatMap` inside runGatedOne serialises rather than duplicates outright, so an
      // `expectOne` taken right after `start()` would pass even without take(1): the second
      // `proceed` would just be queued behind the first request, not sent alongside it. The actual
      // proof is that no *second* request follows once the first one's answer lets the chain move
      // on — that is where an un-gated double emission would send its duplicate REMOVE.
      httpMock.expectOne(GQL_ENDPOINT).flush(CONFIRMED);
      httpMock.expectNone(GQL_ENDPOINT);
      vi.advanceTimersByTime(RUN_DELAY_MS);
      httpMock.expectNone(GQL_ENDPOINT);

      expect(engine.queue()[0].status).toBe('done');
    });

    it('finishes the row on the first emission even when the hook observable never completes', () => {
      const gate = new Subject<StepGate>();
      const beforeStep = vi.fn().mockReturnValue(gate);
      const operation: RunOperation = { ...TEST_OPERATION, beforeStep };
      expect(start([EMOTES[0]], operation)).toBe(true);

      gate.next({ kind: 'proceed' });
      // Deliberately never completed or errored — take(1) must still let the row (and the run)
      // finish instead of hanging on a source that stays open forever.

      httpMock.expectOne(GQL_ENDPOINT).flush(CONFIRMED);
      vi.advanceTimersByTime(RUN_DELAY_MS);

      expect(engine.queue()[0].status).toBe('done');
      expect(engine.isRunning()).toBe(false);
    });

    it('sends the request immediately with no detour when the operation does not set beforeStep', () => {
      expect(start(EMOTES, TEST_OPERATION)).toBe(true);

      const req1 = httpMock.expectOne(GQL_ENDPOINT);
      req1.flush(CONFIRMED);
      vi.advanceTimersByTime(RUN_DELAY_MS);
      httpMock.expectOne(GQL_ENDPOINT).flush(CONFIRMED);
      vi.advanceTimersByTime(RUN_DELAY_MS);

      expect(engine.queue().map((item) => item.status)).toEqual(['done', 'done']);
    });

    /*
     * #454: a hook whose own read ran into 7TV's rate limit answers `rateLimited`.
     * protects: A3 step 2 and edge 18c — the answer enters the existing rate-limit retry (pause with
     *   countdown, hook asked again, give-up after MAX_RATE_LIMIT_RETRIES) and never re-paces the
     *   mutations.
     * fails_when: the gate is turned into a `beforeStepFailed` skip, no pause or countdown happens,
     *   the hook is not asked again, the retries are unbounded, or a read's hit changes the pace of
     *   the next row.
     * no_claim: the delete run's run-wide bound on such answers (its own spec); a mutation's own
     *   rate limit (the cases above, unmodified).
     */
    describe('a rateLimited answer', () => {
      const READ_RATE_LIMIT = { limit: 100, remaining: 0, reset: 7, used: 101 };

      it('waits reset + 500 ms with the countdown, asks the hook again and sends the request then', () => {
        const beforeStep = vi
          .fn()
          .mockReturnValueOnce(of<StepGate>({ kind: 'rateLimited', info: READ_RATE_LIMIT }))
          .mockReturnValue(of<StepGate>({ kind: 'proceed' }));
        expect(start([EMOTES[0]], { ...TEST_OPERATION, beforeStep })).toBe(true);

        httpMock.expectNone(GQL_ENDPOINT);
        expect(engine.rateLimitPauseSeconds()).toBe(8);
        vi.advanceTimersByTime(7_499);
        expect(beforeStep).toHaveBeenCalledTimes(1);
        vi.advanceTimersByTime(1);

        expect(beforeStep).toHaveBeenCalledTimes(2);
        expect(engine.rateLimitPauseSeconds()).toBeNull();
        httpMock.expectOne(GQL_ENDPOINT).flush(CONFIRMED);
        vi.advanceTimersByTime(RUN_DELAY_MS);
        expect(engine.queue()[0].status).toBe('done');
      });

      it('does not re-pace the run from a read that hit the limit', () => {
        const beforeStep = vi
          .fn()
          .mockReturnValueOnce(of<StepGate>({ kind: 'rateLimited', info: READ_RATE_LIMIT }))
          .mockReturnValue(of<StepGate>({ kind: 'proceed' }));
        expect(start(EMOTES, { ...TEST_OPERATION, beforeStep })).toBe(true);

        vi.advanceTimersByTime(7_500);
        httpMock.expectOne(GQL_ENDPOINT).flush(CONFIRMED);
        // Re-paced from limit 100 per ~7 s the next row would go out after ~77 ms; unpaced it
        // waits the starting RUN_DELAY_MS.
        vi.advanceTimersByTime(RUN_DELAY_MS - 1);
        httpMock.expectNone(GQL_ENDPOINT);
        vi.advanceTimersByTime(1);
        httpMock.expectOne(GQL_ENDPOINT).flush(CONFIRMED);
        vi.advanceTimersByTime(RUN_DELAY_MS);
        expect(engine.queue().map((item) => item.status)).toEqual(['done', 'done']);
      });

      // #454 review: the pause of a read hit must not open a fresh mutation window — a later
      // mutation 429 would derive its pace from a window that started at the end of that pause.
      it("keeps the run's mutation window across the pause of a read hit", () => {
        const beforeStep = vi
          .fn()
          .mockReturnValueOnce(of<StepGate>({ kind: 'rateLimited', info: READ_RATE_LIMIT }))
          .mockReturnValue(of<StepGate>({ kind: 'proceed' }));
        const third = { ...EMOTES[0], key: 'internal-3', sevenTvEmoteId: '7tv-3' };
        expect(start([...EMOTES, third], { ...TEST_OPERATION, beforeStep })).toBe(true);

        vi.advanceTimersByTime(7_500);
        httpMock.expectOne(GQL_ENDPOINT).flush(CONFIRMED);
        vi.advanceTimersByTime(RUN_DELAY_MS);
        httpMock.expectOne(GQL_ENDPOINT).flush(CONFIRMED);
        vi.advanceTimersByTime(RUN_DELAY_MS);
        httpMock.expectOne(GQL_ENDPOINT).flush(rateLimitResponse(30));

        const reached = vi
          .mocked(console.info)
          .mock.calls.filter(([message]) => message === '[EmotePurge] 7TV rate limit reached');
        expect(reached.at(-1)?.[1]).toMatchObject({
          requestsSentThisWindow: 3,
          msSinceWindowStart: 7_500 + 2 * RUN_DELAY_MS,
        });
        vi.advanceTimersByTime(30_500);
        httpMock.expectOne(GQL_ENDPOINT).flush(CONFIRMED);
        vi.advanceTimersByTime(5_000);
      });

      it('gives the row up as rateLimitedGaveUp after five blind waits, without a request', () => {
        const beforeStep = vi.fn().mockReturnValue(
          of<StepGate>({
            kind: 'rateLimited',
            info: { limit: null, remaining: null, reset: null, used: null },
          }),
        );
        expect(start([EMOTES[0]], { ...TEST_OPERATION, beforeStep })).toBe(true);

        for (let wait = 1; wait <= 5; wait++) {
          expect(engine.rateLimitPauseSeconds()).toBe(60);
          vi.advanceTimersByTime(60_000);
        }

        httpMock.expectNone(GQL_ENDPOINT);
        expect(beforeStep).toHaveBeenCalledTimes(6);
        expect(engine.queue()[0]).toMatchObject({
          status: 'failed',
          errorMessage: DE_TRANSLATIONS.massDelete.errors.rateLimitedGaveUp,
        });
        vi.advanceTimersByTime(RUN_DELAY_MS);
        expect(engine.isRunning()).toBe(false);
      });
    });
  });

  describe('multi-step rows', () => {
    it('sends the steps of one row in order, with the row pacing between them', () => {
      expect(start([EMOTES[0]], TWO_STEP_OPERATION)).toBe(true);

      const remove = httpMock.expectOne(GQL_ENDPOINT);
      expect(remove.request.body.query).toBe('mutation Remove');
      remove.flush(CONFIRMED);

      // Still one decision open: the row stays in progress and the bar does not move yet.
      expect(engine.queue()[0].status).toBe('in-progress');
      expect(engine.queue()[0].completedSteps).toBe(1);
      expect(engine.progress()).toEqual({ finished: 0, total: 1 });

      vi.advanceTimersByTime(RUN_DELAY_MS - 1);
      httpMock.expectNone(GQL_ENDPOINT);
      vi.advanceTimersByTime(1);

      const add = httpMock.expectOne(GQL_ENDPOINT);
      expect(add.request.body.query).toBe('mutation Add');
      add.flush(CONFIRMED);
      vi.advanceTimersByTime(RUN_DELAY_MS);

      expect(engine.queue()[0]).toMatchObject({ status: 'done', completedSteps: 2 });
      expect(engine.queue()[0].failedStep).toBeNull();
      expect(engine.progress()).toEqual({ finished: 1, total: 1 });
      expect(results[0].doneKeys).toEqual(['internal-1']);
      // The closing measurement counts every step: one row, two requests.
      expect(console.info).toHaveBeenCalledWith(
        '[EmotePurge] 7TV two-step run finished',
        expect.objectContaining({ requested: 1, succeeded: 1, requestsSent: 2 }),
      );
    });

    it('fails the row on a failed first step and never sends the second', () => {
      expect(start([EMOTES[0]], TWO_STEP_OPERATION)).toBe(true);

      httpMock.expectOne(GQL_ENDPOINT).flush({ errors: [{ message: 'boom' }] });
      vi.advanceTimersByTime(RUN_DELAY_MS);

      httpMock.expectNone(GQL_ENDPOINT);
      expect(engine.queue()[0]).toMatchObject({
        status: 'failed',
        failedStep: 0,
        completedSteps: 0,
        errorMessage: 'boom',
      });
      expect(results).toHaveLength(1);
    });

    it('fails the row at step 1 on a failed second step and carries on with the next row', () => {
      expect(start(EMOTES, TWO_STEP_OPERATION)).toBe(true);

      httpMock.expectOne(GQL_ENDPOINT).flush(CONFIRMED);
      vi.advanceTimersByTime(RUN_DELAY_MS);
      httpMock.expectOne(GQL_ENDPOINT).flush({ errors: [{ message: 'boom' }] });

      expect(engine.queue()[0]).toMatchObject({
        status: 'failed',
        failedStep: 1,
        completedSteps: 1,
        errorMessage: 'boom',
      });

      vi.advanceTimersByTime(RUN_DELAY_MS);
      const nextRow = httpMock.expectOne(GQL_ENDPOINT);
      expect(nextRow.request.body.variables).toEqual({ setId: 'set-1', emoteId: '7tv-2', step: 0 });
      nextRow.flush(CONFIRMED);
      vi.advanceTimersByTime(RUN_DELAY_MS);
      httpMock.expectOne(GQL_ENDPOINT).flush(CONFIRMED);
      vi.advanceTimersByTime(RUN_DELAY_MS);

      expect(engine.queue().map((item) => item.status)).toEqual(['failed', 'done']);
      expect(results[0].doneKeys).toEqual(['internal-2']);
    });

    it('retries only the second step after a rate limit between the steps', () => {
      expect(start([EMOTES[0]], TWO_STEP_OPERATION)).toBe(true);

      httpMock.expectOne(GQL_ENDPOINT).flush(CONFIRMED);
      vi.advanceTimersByTime(RUN_DELAY_MS);
      const firstAdd = httpMock.expectOne(GQL_ENDPOINT);
      expect(stepOf(firstAdd)).toBe(1);
      firstAdd.flush(rateLimitResponse(30));

      expect(engine.queue()[0].status).toBe('in-progress');
      expect(engine.rateLimitPauseSeconds()).toBe(31);

      vi.advanceTimersByTime(30_500);
      const retriedAdd = httpMock.expectOne(GQL_ENDPOINT);
      expect(stepOf(retriedAdd)).toBe(1);
      retriedAdd.flush(CONFIRMED);
      vi.advanceTimersByTime(1000);

      expect(engine.queue()[0]).toMatchObject({ status: 'done', completedSteps: 2 });
    });

    it('cancel() between the steps fails the row at step 1, sends no second step and cancels the rest', () => {
      expect(start(EMOTES, TWO_STEP_OPERATION)).toBe(true);

      httpMock.expectOne(GQL_ENDPOINT).flush(CONFIRMED);
      engine.cancel();

      expect(engine.isRunning()).toBe(false);
      expect(engine.queue().map((item) => item.status)).toEqual(['failed', 'cancelled']);
      expect(engine.queue()[0]).toMatchObject({
        failedStep: 1,
        completedSteps: 1,
        errorMessage: DE_TRANSLATIONS.massDelete.errors.cancelledMidRow,
      });
      expect(engine.queue()[1].failedStep).toBeNull();
      expect(results).toHaveLength(1);

      vi.advanceTimersByTime(RUN_DELAY_MS);
      httpMock.expectNone(GQL_ENDPOINT);
    });

    it('hands extensions.status to abortOn as gqlStatus and aborts at step 1 when told to', () => {
      const abortOn = vi.fn().mockReturnValue(true);
      const operation: RunOperation = { ...TWO_STEP_OPERATION, abortOn };
      expect(start(EMOTES, operation)).toBe(true);

      httpMock.expectOne(GQL_ENDPOINT).flush(CONFIRMED);
      vi.advanceTimersByTime(RUN_DELAY_MS);
      httpMock.expectOne(GQL_ENDPOINT).flush(NAME_CONFLICT_RESPONSE);

      expect(abortOn).toHaveBeenCalledExactlyOnceWith({
        message: 'emote name conflict',
        httpStatus: null,
        errorCode: 'BAD_REQUEST',
        gqlStatus: 409,
      });
      expect(engine.queue().map((item) => item.status)).toEqual(['failed', 'cancelled']);
      expect(engine.queue()[0].failedStep).toBe(1);
      expect(engine.isRunning()).toBe(false);

      vi.advanceTimersByTime(RUN_DELAY_MS);
      httpMock.expectNone(GQL_ENDPOINT);
    });
  });

  describe('the unknown outcome', () => {
    it.each([
      { status: 0, statusText: 'Unknown Error' },
      { status: 500, statusText: 'Internal Server Error' },
    ])(
      'ends the row unknown on HTTP $status for an operation that asks for it — no second step, no abortOn, the run goes on',
      ({ status, statusText }) => {
        const abortOn = vi.fn().mockReturnValue(true);
        const operation: RunOperation = { ...UNKNOWN_AWARE_OPERATION, abortOn };
        expect(start(EMOTES, operation)).toBe(true);

        httpMock.expectOne(GQL_ENDPOINT).flush(null, { status, statusText });

        expect(engine.queue()[0]).toMatchObject({
          status: 'unknown',
          failedStep: 0,
          completedSteps: 0,
        });
        expect(abortOn).not.toHaveBeenCalled();
        expect(engine.progress()).toEqual({ finished: 1, total: 2 });

        vi.advanceTimersByTime(RUN_DELAY_MS);
        // The next request is the next row's first step — the unknown row's second never goes out.
        const nextRow = httpMock.expectOne(GQL_ENDPOINT);
        expect(nextRow.request.body.variables.emoteId).toBe('7tv-2');
        expect(stepOf(nextRow)).toBe(0);
        nextRow.flush(CONFIRMED);
        vi.advanceTimersByTime(RUN_DELAY_MS);
        httpMock.expectOne(GQL_ENDPOINT).flush(CONFIRMED);
        vi.advanceTimersByTime(RUN_DELAY_MS);

        expect(engine.queue().map((item) => item.status)).toEqual(['unknown', 'done']);
        expect(results[0].doneKeys).toEqual(['internal-2']);
      },
    );

    it('ends a row unknown when cancel() aborts its request in flight on an operation that asks for it', () => {
      const abortOn = vi.fn().mockReturnValue(true);
      const operation: RunOperation = { ...UNKNOWN_AWARE_OPERATION, abortOn };
      expect(start(EMOTES, operation)).toBe(true);

      httpMock.expectOne(GQL_ENDPOINT).flush(CONFIRMED);
      vi.advanceTimersByTime(RUN_DELAY_MS);
      const add = httpMock.expectOne(GQL_ENDPOINT);
      expect(stepOf(add)).toBe(1);

      engine.cancel();

      // HttpClient aborts the request on teardown — its answer can never arrive.
      expect(add.cancelled).toBe(true);
      expect(engine.queue()[0]).toMatchObject({
        status: 'unknown',
        failedStep: 1,
        completedSteps: 1,
      });
      expect(engine.queue()[1]).toMatchObject({ status: 'cancelled', failedStep: null });
      expect(abortOn).not.toHaveBeenCalled();
      expect(results).toHaveLength(1);

      vi.advanceTimersByTime(RUN_DELAY_MS);
      httpMock.expectNone(GQL_ENDPOINT);
    });

    it('keeps a network error failed, as today, on an operation that does not ask for unknown', () => {
      expect(start([EMOTES[0]], TWO_STEP_OPERATION)).toBe(true);

      httpMock.expectOne(GQL_ENDPOINT).flush(null, { status: 0, statusText: 'Unknown Error' });
      vi.advanceTimersByTime(RUN_DELAY_MS);

      httpMock.expectNone(GQL_ENDPOINT);
      expect(engine.queue()[0]).toMatchObject({
        status: 'failed',
        failedStep: 0,
        errorMessage: DE_TRANSLATIONS.massDelete.errors.networkError,
      });
    });

    it('keeps a 401 failed on an operation that asks for unknown — token cleared, abortOn called', () => {
      const abortOn = vi.fn().mockReturnValue(false);
      const operation: RunOperation = { ...UNKNOWN_AWARE_OPERATION, abortOn };
      expect(start([EMOTES[0]], operation)).toBe(true);

      httpMock.expectOne(GQL_ENDPOINT).flush(null, { status: 401, statusText: 'Unauthorized' });
      vi.advanceTimersByTime(RUN_DELAY_MS);

      httpMock.expectNone(GQL_ENDPOINT);
      expect(engine.queue()[0]).toMatchObject({ status: 'failed', failedStep: 0 });
      expect(tokenService.hasToken()).toBe(false);
      expect(abortOn).toHaveBeenCalledExactlyOnceWith({
        message: DE_TRANSLATIONS.massDelete.errors.tokenInvalid,
        httpStatus: 401,
        errorCode: null,
        gqlStatus: null,
      });
    });

    it('counts confirmed steps whatever the row ends as: 1 when the second step stayed unknown, 0 when the first did', () => {
      expect(start(EMOTES, UNKNOWN_AWARE_OPERATION)).toBe(true);

      httpMock.expectOne(GQL_ENDPOINT).flush(CONFIRMED);
      vi.advanceTimersByTime(RUN_DELAY_MS);
      httpMock.expectOne(GQL_ENDPOINT).flush(null, { status: 0, statusText: 'Unknown Error' });
      vi.advanceTimersByTime(RUN_DELAY_MS);
      httpMock
        .expectOne(GQL_ENDPOINT)
        .flush(null, { status: 503, statusText: 'Service Unavailable' });
      vi.advanceTimersByTime(RUN_DELAY_MS);

      expect(results).toHaveLength(1);
      expect(
        results[0].items.map(({ status, completedSteps, failedStep }) => ({
          status,
          completedSteps,
          failedStep,
        })),
      ).toEqual([
        { status: 'unknown', completedSteps: 1, failedStep: 1 },
        { status: 'unknown', completedSteps: 0, failedStep: 0 },
      ]);
    });
  });

  // #285: an HTTP 200 is a confirmation only when it carries the mutation's result.
  describe('a 200 that does not confirm the mutation', () => {
    // What a proxy or an edge page may serve under HTTP 200 instead of 7TV's GraphQL answer — none
    // of them rejects the mutation, none of them confirms it. `''` stands in for an empty body the
    // way HttpTestingController hands it over; a real empty body arrives as `null`.
    const UNCONFIRMED_BODIES: { label: string; body: string | object | null }[] = [
      { label: 'an empty body', body: '' },
      { label: 'null', body: null },
      { label: 'a body with neither data nor errors', body: {} },
      { label: 'data: null without errors', body: { data: null } },
      { label: 'an empty errors list', body: { errors: [] } },
      { label: 'data without the mutation field', body: { data: {} } },
      { label: 'a null mutation result', body: { data: { testSet: { mutate: null } } } },
      { label: 'a scalar where the result belongs', body: { data: { testSet: 'mutate' } } },
    ];

    it.each(UNCONFIRMED_BODIES)(
      'ends the row unknown on $label for an operation that asks for it — no second step, no abortOn, the run goes on',
      ({ body }) => {
        const abortOn = vi.fn().mockReturnValue(true);
        const operation: RunOperation = { ...UNKNOWN_AWARE_OPERATION, abortOn };
        expect(start(EMOTES, operation)).toBe(true);

        httpMock.expectOne(GQL_ENDPOINT).flush(body);

        expect(engine.queue()[0]).toMatchObject({
          status: 'unknown',
          failedStep: 0,
          completedSteps: 0,
          errorMessage: DE_TRANSLATIONS.massDelete.errors.unconfirmedAnswer,
        });
        expect(abortOn).not.toHaveBeenCalled();

        vi.advanceTimersByTime(RUN_DELAY_MS);
        const nextRow = httpMock.expectOne(GQL_ENDPOINT);
        expect(nextRow.request.body.variables.emoteId).toBe('7tv-2');
        expect(stepOf(nextRow)).toBe(0);
        nextRow.flush(CONFIRMED);
        vi.advanceTimersByTime(RUN_DELAY_MS);
        httpMock.expectOne(GQL_ENDPOINT).flush(CONFIRMED);
        vi.advanceTimersByTime(RUN_DELAY_MS);

        expect(results[0].items.map((item) => item.status)).toEqual(['unknown', 'done']);
        expect(results[0].doneKeys).toEqual(['internal-2']);
      },
    );

    it.each(UNCONFIRMED_BODIES)(
      'ends the row failed on $label for an operation that does not ask for unknown, and asks abortOn',
      ({ body }) => {
        const abortOn = vi.fn().mockReturnValue(false);
        const operation: RunOperation = { ...TEST_OPERATION, abortOn };
        expect(start([EMOTES[0]], operation)).toBe(true);

        httpMock.expectOne(GQL_ENDPOINT).flush(body);
        vi.advanceTimersByTime(RUN_DELAY_MS);

        expect(results[0].items[0]).toMatchObject({
          status: 'failed',
          failedStep: 0,
          errorMessage: DE_TRANSLATIONS.massDelete.errors.unconfirmedAnswer,
        });
        expect(results[0].doneKeys).toEqual([]);
        expect(abortOn).toHaveBeenCalledExactlyOnceWith({
          message: DE_TRANSLATIONS.massDelete.errors.unconfirmedAnswer,
          httpStatus: 200,
          errorCode: null,
          gqlStatus: null,
        });
      },
    );

    it('reads each step by its own result path — a second step answered with the first step’s result stays unknown', () => {
      const operation: RunOperation = {
        label: 'two-path run',
        stepCount: () => 2,
        transportLossIsUnknown: true,
        buildRequest: (setId, emote, step) => ({
          mutation: {
            query: step === 0 ? 'mutation Remove' : 'mutation Add',
            resultPath: step === 0 ? ['set', 'removeEmote'] : ['set', 'addEmote'],
          },
          variables: { setId, emoteId: emote.sevenTvEmoteId, step },
        }),
      };
      const removed = { data: { set: { removeEmote: { id: 'set-1' } } } };
      expect(start([EMOTES[0]], operation)).toBe(true);

      httpMock.expectOne(GQL_ENDPOINT).flush(removed);
      vi.advanceTimersByTime(RUN_DELAY_MS);
      httpMock.expectOne(GQL_ENDPOINT).flush(removed);
      vi.advanceTimersByTime(RUN_DELAY_MS);

      expect(results[0].items[0]).toMatchObject({
        status: 'unknown',
        completedSteps: 1,
        failedStep: 1,
      });
    });

    it('sends only the query and the variables — the result path stays with the engine', () => {
      expect(start([EMOTES[0]])).toBe(true);

      const request = httpMock.expectOne(GQL_ENDPOINT);
      expect(request.request.body).toEqual({
        query: 'mutation Test',
        variables: { setId: 'set-1', emoteId: '7tv-1' },
      });
      request.flush(CONFIRMED);
      vi.advanceTimersByTime(RUN_DELAY_MS);
    });

    it('confirms a 200 whose errors list is empty and whose data holds the result', () => {
      expect(start([EMOTES[0]], TEST_OPERATION)).toBe(true);

      httpMock.expectOne(GQL_ENDPOINT).flush({ errors: [], ...CONFIRMED });
      vi.advanceTimersByTime(RUN_DELAY_MS);

      expect(results[0].items[0]).toMatchObject({ status: 'done', completedSteps: 1 });
      expect(results[0].doneKeys).toEqual(['internal-1']);
    });

    it('keeps a 200 that carries errors a rejection, not unknown, even with data beside it', () => {
      const abortOn = vi.fn().mockReturnValue(false);
      const operation: RunOperation = { ...UNKNOWN_AWARE_OPERATION, abortOn };
      expect(start([EMOTES[0]], operation)).toBe(true);

      httpMock.expectOne(GQL_ENDPOINT).flush({ data: null, ...NAME_CONFLICT_RESPONSE });
      vi.advanceTimersByTime(RUN_DELAY_MS);

      expect(results[0].items[0]).toMatchObject({ status: 'failed', failedStep: 0 });
      expect(abortOn).toHaveBeenCalledExactlyOnceWith({
        message: 'emote name conflict',
        httpStatus: null,
        errorCode: 'BAD_REQUEST',
        gqlStatus: 409,
      });
    });

    it('keeps a rate-limited 200 a backoff and retry, not unknown', () => {
      expect(start([EMOTES[0]], UNKNOWN_AWARE_OPERATION)).toBe(true);

      httpMock.expectOne(GQL_ENDPOINT).flush({ data: null, ...rateLimitResponse(1) });
      expect(engine.queue()[0].status).toBe('in-progress');
      expect(engine.rateLimitPauseSeconds()).not.toBeNull();

      vi.advanceTimersByTime(1500);
      httpMock.expectOne(GQL_ENDPOINT).flush(CONFIRMED);
      vi.advanceTimersByTime(RUN_DELAY_MS);
      httpMock.expectOne(GQL_ENDPOINT).flush(CONFIRMED);
      vi.advanceTimersByTime(RUN_DELAY_MS);

      expect(results[0].items[0]).toMatchObject({ status: 'done', completedSteps: 2 });
    });
  });

  // Wire contract, not template: a single-step operation sends exactly what it sent before rows
  // could take several steps — same requests, same order, same pacing.
  it('sends a single-step two-row run exactly as before', () => {
    const sent: unknown[] = [];
    const nextRequest = () => {
      const testRequest = httpMock.expectOne(GQL_ENDPOINT);
      sent.push({
        method: testRequest.request.method,
        url: testRequest.request.url,
        authorization: testRequest.request.headers.get('Authorization'),
        body: testRequest.request.body,
      });
      return testRequest;
    };
    expect(start()).toBe(true);

    nextRequest().flush(CONFIRMED);
    vi.advanceTimersByTime(RUN_DELAY_MS - 1);
    httpMock.expectNone(GQL_ENDPOINT);
    vi.advanceTimersByTime(1);
    nextRequest().flush(CONFIRMED);
    vi.advanceTimersByTime(RUN_DELAY_MS);

    expect(sent).toEqual([
      {
        method: 'POST',
        url: GQL_ENDPOINT,
        authorization: 'Bearer write-token',
        body: { query: 'mutation Test', variables: { setId: 'set-1', emoteId: '7tv-1' } },
      },
      {
        method: 'POST',
        url: GQL_ENDPOINT,
        authorization: 'Bearer write-token',
        body: { query: 'mutation Test', variables: { setId: 'set-1', emoteId: '7tv-2' } },
      },
    ]);
    expect(engine.queue().map((item) => item.status)).toEqual(['done', 'done']);
    expect(console.info).toHaveBeenCalledWith(
      '[EmotePurge] 7TV test run finished',
      expect.objectContaining({ requested: 2, succeeded: 2, requestsSent: 2 }),
    );
  });
});
