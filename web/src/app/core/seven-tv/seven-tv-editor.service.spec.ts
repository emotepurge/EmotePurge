import { HttpErrorResponse, provideHttpClient } from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
  TestRequest,
} from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { TranslocoService, TranslocoTestingModule } from '@jsverse/transloco';
import { firstValueFrom, NEVER, Observable, of, throwError } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { WishBotChannel } from '../wishes/wish.model';
import { WishService } from '../wishes/wish.service';
import {
  SEVEN_TV_EDITOR_PREPARATION_MAX_MS,
  SEVEN_TV_EDITOR_READ_TIMEOUT_MS,
  SEVEN_TV_EDITOR_SETTLEMENT_MAX_MS,
  SevenTvEditorEntryState,
  SevenTvEditorResult,
  SevenTvEditorService,
  SevenTvEditorTarget,
} from './seven-tv-editor.service';
import { SevenTvRunArbiter } from './seven-tv-run-arbiter';
import { RUN_DELAY_MS } from './seven-tv-run-engine';
import { SevenTvTokenService } from './seven-tv-token.service';

const GQL_ENDPOINT = 'https://7tv.io/v4/gql';
const OWNER = '01OWNER';
const BOT = '01BOT';
const TWITCH = '4711';

const TARGET: SevenTvEditorTarget = {
  channelName: 'olaf',
  twitchChannelId: TWITCH,
  ownerSevenTvUserId: OWNER,
  botSevenTvUserId: BOT,
};

function bot(over: Partial<WishBotChannel> = {}): WishBotChannel {
  return {
    available: true,
    botSevenTvUserId: BOT,
    twitchChannelId: TWITCH,
    ...over,
  } as WishBotChannel;
}

function editorFor(...entries: object[]) {
  return { data: { users: { user: { editorFor: entries } } } };
}

function entry(state: string | null, manage: boolean | null, userId: string | null = OWNER) {
  return {
    ...(userId === null ? {} : { userId }),
    state,
    permissions: { emoteSet: { manage } },
  };
}

function rateLimitResponse() {
  return {
    errors: [
      {
        message: 'RATE_LIMIT_EXCEEDED rate limit exceeded',
        extensions: { code: 'RATE_LIMIT_EXCEEDED', status: 429, headers: {} },
      },
    ],
  };
}

describe('SevenTvEditorService', () => {
  let service: SevenTvEditorService;
  let tokenService: SevenTvTokenService;
  let arbiter: SevenTvRunArbiter;
  let httpMock: HttpTestingController;
  let getBot: ReturnType<typeof vi.fn<(channel: string) => Observable<WishBotChannel>>>;
  let ended: SevenTvEditorResult[];

  beforeEach(async () => {
    sessionStorage.clear();
    vi.useFakeTimers();
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    getBot = vi.fn((): Observable<WishBotChannel> => of(bot()));
    TestBed.configureTestingModule({
      imports: [
        TranslocoTestingModule.forRoot({
          langs: { de: {} },
          translocoConfig: { availableLangs: ['de', 'en'], defaultLang: 'de' },
        }),
      ],
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: WishService, useValue: { getBot } },
      ],
    });
    await firstValueFrom(TestBed.inject(TranslocoService).load('de'));
    service = TestBed.inject(SevenTvEditorService);
    tokenService = TestBed.inject(SevenTvTokenService);
    arbiter = TestBed.inject(SevenTvRunArbiter);
    httpMock = TestBed.inject(HttpTestingController);
    tokenService.setToken('write-token');
    ended = [];
  });

  afterEach(() => {
    httpMock.verify();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  function start(over: { token?: string; target?: SevenTvEditorTarget } = {}): void {
    service.start({
      target: over.target ?? TARGET,
      token: over.token ?? 'write-token',
      onEnd: (result) => ended.push(result),
    });
  }

  function editorRead(): TestRequest {
    return httpMock.expectOne(
      (request) =>
        request.url === GQL_ENDPOINT && String(request.body?.query).includes('editorFor'),
    );
  }

  function mutation(): TestRequest {
    return httpMock.expectOne(
      (request) =>
        request.url === GQL_ENDPOINT && String(request.body?.query).startsWith('mutation'),
    );
  }

  /** Runs the checks to the point where the mutation is out. */
  function startToMutation(): TestRequest {
    start();
    editorRead().flush(editorFor());
    return mutation();
  }

  function created(request: TestRequest, state = 'PENDING'): void {
    request.flush({
      data: { userEditors: { create: { userId: OWNER, editorId: BOT, state } } },
    });
    vi.advanceTimersByTime(RUN_DELAY_MS);
  }

  describe('the mutation', () => {
    it('ends created when 7TV answers the new entry with state PENDING', () => {
      created(startToMutation());

      expect(ended).toEqual([{ kind: 'created' }]);
    });

    it('sends exactly one true permission, all required fields and no placeholder, under the token', () => {
      const request = startToMutation();

      expect(request.request.headers.get('Authorization')).toBe('Bearer write-token');
      expect(request.request.body.variables).toEqual({
        userId: OWNER,
        editorId: BOT,
        permissions: {
          superAdmin: false,
          emoteSet: { admin: false, manage: true, create: false },
          emote: { admin: false, manage: false, create: false, transfer: false },
          user: {
            admin: false,
            manageBilling: false,
            manageProfile: false,
            manageEditors: false,
            managePersonalEmoteSet: false,
          },
        },
      });
      const trues = JSON.stringify(request.request.body.variables).match(/true/g) ?? [];
      expect(trues).toHaveLength(1);
      expect(JSON.stringify(request.request.body)).not.toContain('"editor"');
      created(request);
    });

    it('ends lackingPrivileges on LACKING_PRIVILEGES as HTTP 200 with data null', () => {
      startToMutation().flush({
        data: null,
        errors: [
          {
            message: 'LACKING_PRIVILEGES you do not have permission to modify editors',
            path: ['userEditors', 'create'],
            extensions: { code: 'LACKING_PRIVILEGES', status: 403 },
          },
        ],
      });
      vi.advanceTimersByTime(RUN_DELAY_MS);

      expect(ended).toEqual([{ kind: 'lackingPrivileges' }]);
      expect(tokenService.getToken()).toBe('write-token');
    });

    it('ends throttled at once on a disguised 429: one mutation, no pause, no second send', () => {
      startToMutation().flush(rateLimitResponse());
      vi.advanceTimersByTime(RUN_DELAY_MS);

      expect(ended).toEqual([{ kind: 'throttled' }]);
      vi.advanceTimersByTime(120_000);
      httpMock.expectNone(GQL_ENDPOINT);
    });

    it('ends throttled at once on a real HTTP 429 as well', () => {
      startToMutation().flush(null, { status: 429, statusText: 'Too Many Requests' });
      vi.advanceTimersByTime(RUN_DELAY_MS);

      expect(ended).toEqual([{ kind: 'throttled' }]);
      vi.advanceTimersByTime(120_000);
      httpMock.expectNone(GQL_ENDPOINT);
    });

    it('ends tokenInvalid on HTTP 401 and clears the token', () => {
      startToMutation().flush(null, { status: 401, statusText: 'Unauthorized' });
      vi.advanceTimersByTime(RUN_DELAY_MS);

      expect(ended).toEqual([{ kind: 'tokenInvalid' }]);
      expect(tokenService.getToken()).toBeNull();
    });

    it('ends rejected with 7TV text for an unknown rejection', () => {
      startToMutation().flush({
        errors: [{ message: 'something else', extensions: { status: 409 } }],
      });
      vi.advanceTimersByTime(RUN_DELAY_MS);

      expect(ended).toEqual([{ kind: 'rejected', message: 'something else' }]);
    });

    it('ends unknown when the answer is lost', () => {
      startToMutation().error(new ProgressEvent('error'), { status: 0, statusText: '' });
      vi.advanceTimersByTime(RUN_DELAY_MS);

      expect(ended).toEqual([{ kind: 'unknown' }]);
    });

    it('ends unknown when the engine is cancelled from outside with the request in flight', () => {
      startToMutation();

      service.cancel();

      expect(ended).toEqual([{ kind: 'unknown' }]);
      httpMock.expectNone(GQL_ENDPOINT);
    });

    it.each([
      ['a null result', { data: { userEditors: { create: null } } }],
      ['a missing result', { data: { userEditors: {} } }],
    ])('does not end created for a 200 with %s', (_name, body) => {
      startToMutation().flush(body);
      vi.advanceTimersByTime(RUN_DELAY_MS);

      expect(ended).toHaveLength(1);
      expect(ended[0].kind).not.toBe('created');
    });

    it('ends unknown on a cancel while the bot channel read is pending: nothing sent', () => {
      getBot.mockReturnValue(NEVER);
      start();

      service.cancel();

      expect(ended).toEqual([{ kind: 'unknown' }]);
      vi.advanceTimersByTime(SEVEN_TV_EDITOR_READ_TIMEOUT_MS);
      httpMock.expectNone(GQL_ENDPOINT);
    });

    it('ends unknown on a cancel while the editor read is pending: read cancelled, nothing sent', () => {
      start();
      const read = editorRead();

      service.cancel();

      expect(ended).toEqual([{ kind: 'unknown' }]);
      expect(read.cancelled).toBe(true);
      httpMock.expectNone(GQL_ENDPOINT);
    });

    it('ends notStarted without a request when there is no token', () => {
      tokenService.clearToken();

      start({ token: 'write-token' });

      expect(ended).toEqual([{ kind: 'notStarted' }]);
      httpMock.expectNone(GQL_ENDPOINT);
    });

    it('sends Authorization to 7tv.io only, and only on the mutation', () => {
      start();
      const read = editorRead();
      expect(read.request.headers.has('Authorization')).toBe(false);
      read.flush(editorFor());
      const request = mutation();
      expect(request.request.url).toBe(GQL_ENDPOINT);
      expect(request.request.headers.get('Authorization')).toBe('Bearer write-token');
      created(request);
    });
  });

  describe('the check before the send', () => {
    function expectSkipped(reason: string, editorState?: SevenTvEditorEntryState): void {
      vi.advanceTimersByTime(RUN_DELAY_MS);
      expect(ended).toEqual([
        { kind: 'skipped', reason, ...(editorState === undefined ? {} : { editorState }) },
      ]);
      httpMock.expectNone(GQL_ENDPOINT);
    }

    it('skips when the token is not the one the start was confirmed with', () => {
      start({ token: 'other-token' });

      expectSkipped('tokenChanged');
      expect(getBot).not.toHaveBeenCalled();
    });

    it('skips when the token changes while the reads are out', () => {
      start();
      tokenService.setToken('replaced');
      editorRead().flush(editorFor());

      expectSkipped('tokenChanged');
    });

    it('skips when the bot id changed', () => {
      getBot.mockReturnValue(of(bot({ botSevenTvUserId: '01OTHERBOT' })));

      start();

      expectSkipped('targetChanged');
    });

    it('skips when the twitch id changed', () => {
      getBot.mockReturnValue(of(bot({ twitchChannelId: '999' })));

      start();

      expectSkipped('targetChanged');
    });

    it('skips when the bot is not available', () => {
      getBot.mockReturnValue(of(bot({ available: false })));

      start();

      expectSkipped('botUnavailable');
    });

    it.each<[string, SevenTvEditorEntryState, object[]]>([
      ['an accepted usable editor', 'usableEditor', [entry('ACCEPTED', true)]],
      ['a usable invitation', 'usableInvitation', [entry('PENDING', true)]],
      ['an entry that needs repair', 'needsRepair', [entry('ACCEPTED', false)]],
    ])('skips with the state read for %s and sends nothing', (_name, state, entries) => {
      start();
      editorRead().flush(editorFor(...entries));

      expectSkipped('editorPresent', state);
    });

    it('skips as unreadable when the bot channel read fails, with no retry', () => {
      getBot.mockReturnValue(throwError(() => new HttpErrorResponse({ status: 500 })));

      start();

      expectSkipped('stateUnreadable');
      expect(getBot).toHaveBeenCalledTimes(1);
    });

    it('skips as unreadable when the bot channel read hangs past 8 s', () => {
      getBot.mockReturnValue(NEVER);

      start();
      vi.advanceTimersByTime(SEVEN_TV_EDITOR_READ_TIMEOUT_MS);

      expectSkipped('stateUnreadable');
    });

    it('skips as unreadable when the editor read fails', () => {
      start();
      editorRead().flush(null, { status: 500, statusText: 'Server Error' });

      expectSkipped('stateUnreadable');
    });

    it('skips as unreadable when the editor read is throttled, with no new attempt', () => {
      start();
      editorRead().flush(rateLimitResponse());
      expectSkipped('stateUnreadable');

      vi.advanceTimersByTime(120_000);
      httpMock.expectNone(GQL_ENDPOINT);
    });

    it('skips as unreadable on a real HTTP 429 of the editor read', () => {
      start();
      editorRead().flush(null, { status: 429, statusText: 'Too Many Requests' });

      expectSkipped('stateUnreadable');
    });
  });

  describe('readBotEditorState', () => {
    function read(): { result: SevenTvEditorEntryState | null; request: TestRequest } {
      let result: SevenTvEditorEntryState | null = null;
      service.readBotEditorState(BOT, OWNER).subscribe((state) => (result = state));
      return {
        get result() {
          return result;
        },
        request: editorRead(),
      };
    }

    // Exactly the value pairs of K4's `BotAccountEditorEntry.Of` test
    // (WishBotChannelReviewTests), refined for the browser: NotEditor becomes needsRepair here.
    it.each<[string | null, boolean, SevenTvEditorEntryState]>([
      ['ACCEPTED', true, 'usableEditor'],
      ['ACCEPTED', false, 'needsRepair'],
      ['PENDING', true, 'usableInvitation'],
      ['PENDING', false, 'needsRepair'],
      ['REJECTED', true, 'needsRepair'],
      ['SOMETHING_NEW', true, 'needsRepair'],
      [null, true, 'needsRepair'],
      ['accepted', true, 'needsRepair'],
    ])('maps state %s with manage %s to %s', (state, manage, expected) => {
      const probe = read();
      probe.request.flush(editorFor(entry(state, manage)));

      expect(probe.result).toBe(expected);
    });

    // Not in K4's table: a pair of this suite's own.
    it('treats a rejected entry without manage as needing repair too', () => {
      const probe = read();
      probe.request.flush(editorFor(entry('REJECTED', false)));

      expect(probe.result).toBe('needsRepair');
    });

    it('is absent without an entry for this owner, whatever other owners show', () => {
      const probe = read();
      probe.request.flush(editorFor(entry('ACCEPTED', true, '01SOMEONEELSE')));

      expect(probe.result).toBe('absent');
    });

    it('is absent for an empty list', () => {
      const probe = read();
      probe.request.flush(editorFor());

      expect(probe.result).toBe('absent');
    });

    it('is unreadable for two entries of the same owner', () => {
      const probe = read();
      probe.request.flush(editorFor(entry('ACCEPTED', true), entry('PENDING', true)));

      expect(probe.result).toBe('unreadable');
    });

    it('is unreadable for an entry without userId, even next to a good one', () => {
      const probe = read();
      probe.request.flush(editorFor(entry('ACCEPTED', true), entry('ACCEPTED', true, null)));

      expect(probe.result).toBe('unreadable');
    });

    it.each([
      ['no editorFor list', { data: { users: { user: {} } } }],
      ['a null user', { data: { users: { user: null } } }],
      ['no data', {}],
      ['a GraphQL error', { errors: [{ message: 'boom' }] }],
    ])('is unreadable for %s', (_name, body) => {
      const probe = read();
      probe.request.flush(body);

      expect(probe.result).toBe('unreadable');
    });

    it('is unreadable after the 8 s deadline, and sends no Authorization', () => {
      const probe = read();
      expect(probe.request.request.headers.has('Authorization')).toBe(false);

      vi.advanceTimersByTime(SEVEN_TV_EDITOR_READ_TIMEOUT_MS);

      expect(probe.result).toBe('unreadable');
      expect(probe.request.cancelled).toBe(true);
    });
  });

  describe('the arbiter', () => {
    it('registers as the run kind editor and holds the arbiter while the mutation is out', () => {
      expect(arbiter.activeRun()).toBeNull();

      const request = startToMutation();

      expect(arbiter.activeRun()).toBe('editor');
      expect(arbiter.destructiveOpen()).toBe(false);
      created(request);
      expect(arbiter.activeRun()).toBeNull();
    });

    it('keeps startLocked true from preparation through the run into the settlement, without a gap', () => {
      const locked: boolean[] = [];
      const sample = () => locked.push(arbiter.startLocked());

      service.holdPreparation();
      sample();
      service.start({
        target: TARGET,
        token: 'write-token',
        onEnd: () => {
          // The flow takes the settlement before it lets go of anything else.
          service.holdSettlement();
          sample();
        },
      });
      service.releasePreparation();
      sample();
      editorRead().flush(editorFor());
      sample();
      created(mutation());
      sample();
      expect(arbiter.activeRun()).toBe('editor');
      expect(arbiter.activeClaim()).toEqual({ kind: 'editor', phase: 'settling' });

      service.releaseSettlement();

      expect(locked.every(Boolean)).toBe(true);
      expect(locked.length).toBeGreaterThanOrEqual(5);
      expect(arbiter.startLocked()).toBe(false);
    });

    it('holds the start pending during preparation without claiming a run', () => {
      service.holdPreparation();

      expect(arbiter.startPending()).toBe(true);
      expect(arbiter.activeRun()).toBeNull();
      expect(arbiter.startLocked()).toBe(true);
    });

    it('lets the preparation claim lapse on its own after 30 s', () => {
      service.holdPreparation();
      vi.advanceTimersByTime(SEVEN_TV_EDITOR_PREPARATION_MAX_MS - 1);
      expect(arbiter.startLocked()).toBe(true);

      vi.advanceTimersByTime(1);

      expect(arbiter.startLocked()).toBe(false);
    });

    it('lets the settlement claim lapse on its own after 25 s', () => {
      service.holdSettlement();
      vi.advanceTimersByTime(SEVEN_TV_EDITOR_SETTLEMENT_MAX_MS - 1);
      expect(arbiter.activeClaim()).toEqual({ kind: 'editor', phase: 'settling' });

      vi.advanceTimersByTime(1);

      expect(arbiter.startLocked()).toBe(false);
    });

    it('restarts the maximum when a claim is taken again, and a release cancels the timer', () => {
      service.holdSettlement();
      vi.advanceTimersByTime(SEVEN_TV_EDITOR_SETTLEMENT_MAX_MS - 1000);
      service.holdSettlement();
      vi.advanceTimersByTime(SEVEN_TV_EDITOR_SETTLEMENT_MAX_MS - 1000);
      expect(arbiter.startLocked()).toBe(true);

      service.releaseSettlement();
      service.holdPreparation();
      service.releasePreparation();
      vi.advanceTimersByTime(SEVEN_TV_EDITOR_PREPARATION_MAX_MS * 2);

      expect(arbiter.startLocked()).toBe(false);
    });
  });
});
