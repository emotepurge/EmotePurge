import {
  HttpInterceptorFn,
  HttpRequest,
  provideHttpClient,
  withInterceptors,
} from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
  TestRequest,
} from '@angular/common/http/testing';
import { signal, WritableSignal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { TranslocoService, TranslocoTestingModule } from '@jsverse/transloco';
import { firstValueFrom, NEVER, of } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { EVENT_SOURCE_FACTORY } from '../live/event-source.factory';
import { LIVE_EVENT_TYPES, LiveEvent } from '../live/live-event.model';
import { SevenTvEditorService } from '../seven-tv/seven-tv-editor.service';
import { SevenTvRunArbiter } from '../seven-tv/seven-tv-run-arbiter';
import { RUN_DELAY_MS } from '../seven-tv/seven-tv-run-engine';
import { SevenTvTokenService } from '../seven-tv/seven-tv-token.service';
import {
  createWishBotActivationFlow,
  WISH_BOT_ACTIVATION_REQUEST_TIMEOUT_MS,
  WISH_BOT_OBSERVE_WINDOW_MS,
  WISH_BOT_PREPARATION_MAX_MS,
  WISH_BOT_SETTLEMENT_MAX_MS,
  WISH_BOT_WRITE_MAX_MS,
  WishBotActivationFlow,
} from './wish-bot-activation';
import { WISH_BOT_OBSERVE_INTERVAL_MS } from './wish-bot-state-reader';
import { WishAddService, WishAddState } from './wish-add.service';
import { Wish, WISH_BOT_ACTIVATION_ERRORS, WishBotChannel } from './wish.model';

const GQL = 'https://7tv.io/v4/gql';
const CHANNEL = 'olaf';
const BOT_URL = `/api/channels/${CHANNEL}/wishes/bot`;
const ACTIVATION_URL = `${BOT_URL}/activation`;
const TOKEN = 'write-token-4711';
const OWNER = '01OWNER';
const BOT = '01BOT';
const TWITCH = '4711';
const STAMP = '2026-11-29T10:00:00.123456Z';

const READY_STATE_OPEN = 1;

/** jsdom ships no EventSource; the same stand-in as live-reload.spec.ts. */
class FakeEventSource {
  static instances: FakeEventSource[] = [];

  readyState = READY_STATE_OPEN;
  onopen: (() => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: (() => void) | null = null;

  constructor(readonly url: string) {
    FakeEventSource.instances.push(this);
  }

  close(): void {
    this.readyState = 2;
  }

  emit(event: LiveEvent): void {
    this.onmessage?.({ data: JSON.stringify(event) } as MessageEvent);
  }
}

function channel(over: Partial<WishBotChannel> = {}): WishBotChannel {
  return {
    available: true,
    listed: true,
    enabled: false,
    activationPending: false,
    activationRequestedAtUtc: null,
    activationError: null,
    canActivate: true,
    canDeactivate: false,
    suspendedReason: null,
    editorCheckedAtUtc: null,
    activatedByLogin: null,
    activatedAtUtc: null,
    botSevenTvUserId: BOT,
    mode: 'manual',
    twitchChannelId: TWITCH,
    ownerSevenTvUserId: OWNER,
    ownerLookup: 'ok',
    ...over,
  };
}

/** A read without `includeOwner`, as the check before the send and the observation make it. */
function plain(over: Partial<WishBotChannel> = {}): WishBotChannel {
  return channel({ ownerSevenTvUserId: null, ownerLookup: 'skipped', ...over });
}

function pending(stamp = STAMP): WishBotChannel {
  return plain({ activationPending: true, activationRequestedAtUtc: stamp });
}

function active(over: Partial<WishBotChannel> = {}): WishBotChannel {
  return plain({ enabled: true, activatedAtUtc: STAMP, mode: 'bot', ...over });
}

function editorFor(...entries: object[]) {
  return { data: { users: { user: { editorFor: entries } } } };
}

function entry(state: string, manage: boolean) {
  return { userId: OWNER, state, permissions: { emoteSet: { manage } } };
}

const ABSENT = editorFor();
const EDITOR = editorFor(entry('ACCEPTED', true));
const INVITED = editorFor(entry('PENDING', true));
const BROKEN = editorFor(entry('ACCEPTED', false));
const UNREADABLE = { errors: [{ message: 'boom' }] };

function rejection(message: string, code?: string, status = 400) {
  return {
    data: null,
    errors: [{ message, extensions: { ...(code ? { code } : {}), status } }],
  };
}

describe('WishBotActivationFlow', () => {
  let flow: WishBotActivationFlow;
  let httpMock: HttpTestingController;
  let arbiter: SevenTvRunArbiter;
  let tokenService: SevenTvTokenService;
  let busy: WritableSignal<boolean>;
  let coarse: boolean;
  let recorded: HttpRequest<unknown>[];

  const recorder: HttpInterceptorFn = (request, next) => {
    recorded.push(request);
    return next(request);
  };

  beforeEach(async () => {
    sessionStorage.clear();
    FakeEventSource.instances = [];
    recorded = [];
    coarse = false;
    vi.useFakeTimers();
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    TestBed.configureTestingModule({
      imports: [
        TranslocoTestingModule.forRoot({
          langs: { de: {} },
          translocoConfig: { availableLangs: ['de', 'en'], defaultLang: 'de' },
        }),
      ],
      providers: [
        provideHttpClient(withInterceptors([recorder])),
        provideHttpClientTesting(),
        {
          provide: EVENT_SOURCE_FACTORY,
          useValue: (url: string) => new FakeEventSource(url) as unknown as EventSource,
        },
      ],
    });
    await firstValueFrom(TestBed.inject(TranslocoService).load('de'));
    httpMock = TestBed.inject(HttpTestingController);
    arbiter = TestBed.inject(SevenTvRunArbiter);
    tokenService = TestBed.inject(SevenTvTokenService);
    tokenService.setToken(TOKEN);
    busy = signal(false);
    arbiter.register({
      kind: 'delete',
      isRunning: busy,
      isSettling: signal(false),
      destructiveOpen: signal(false),
    });
    flow = TestBed.runInInjectionContext(() =>
      createWishBotActivationFlow({
        channelName: CHANNEL,
        coarsePointer: () => coarse,
        hasToken: () => tokenService.hasToken(),
      }),
    );
  });

  // Cleanup runs even when `verify()` throws, `resetTestingModule()` included: the runner's own global
  // TestBed reset is a later after-hook that a rethrow skips (pattern of seven-tv-import.service.spec).
  afterEach(() => {
    try {
      flow.destroy();
      httpMock.verify();
      // AK99 / plan 2.12: no call ever hits the unguarded K4 route. AK100: no Api call carries the token.
      for (const request of recorded) {
        expect(request.url.endsWith('/bot/activate')).toBe(false);
        if (request.url.startsWith('/api/')) {
          expect(request.headers.has('Authorization')).toBe(false);
          expect(request.urlWithParams + JSON.stringify(request.body ?? null)).not.toContain(TOKEN);
        }
      }
    } finally {
      vi.useRealTimers();
      vi.restoreAllMocks();
      TestBed.resetTestingModule();
    }
  });

  // ---- requests --------------------------------------------------------------------------------

  function botRead(withOwner: boolean): TestRequest {
    return httpMock.expectOne(
      (request) =>
        request.method === 'GET' &&
        request.url === BOT_URL &&
        (request.params.get('includeOwner') === 'true') === withOwner,
    );
  }

  function editorRead(): TestRequest {
    return httpMock.expectOne(
      (request) => request.url === GQL && String(request.body?.query).includes('editorFor'),
    );
  }

  function mutation(): TestRequest {
    return httpMock.expectOne(
      (request) => request.url === GQL && String(request.body?.query).startsWith('mutation'),
    );
  }

  function activationRequest(): TestRequest {
    return httpMock.expectOne(
      (request) => request.method === 'POST' && request.url === ACTIVATION_URL,
    );
  }

  function activationPosts(): number {
    return recorded.filter((request) => request.url === ACTIVATION_URL).length;
  }

  function editorReads(): number {
    return recorded.filter(
      (request) =>
        request.url === GQL &&
        String((request.body as { query?: string })?.query).includes('editorFor'),
    ).length;
  }

  function mutations(): number {
    return recorded.filter(
      (request) =>
        request.url === GQL &&
        String((request.body as { query?: string })?.query).startsWith('mutation'),
    ).length;
  }

  function expectNothingOut(): void {
    expect(httpMock.match(() => true)).toEqual([]);
  }

  // ---- ways through the flow -------------------------------------------------------------------

  function confirmConsent(): void {
    flow.setConsent(true);
    flow.confirm();
  }

  /** One channel read with the owner and one editor read (targeting, preparing, reread). */
  function readTarget(editor: object, bot: WishBotChannel = channel()): void {
    botRead(true).flush(bot);
    editorRead().flush(editor);
  }

  /** Confirms and answers the targeting reads; the flow then stands in `preparing` (or `token`). */
  function toPreparing(editor: object = ABSENT): void {
    confirmConsent();
    readTarget(editor);
  }

  /** The write path up to the mutation on the wire. */
  function toMutation(): TestRequest {
    toPreparing();
    readTarget(ABSENT);
    // the check before the send (plan 2.2)
    botRead(false).flush(plain());
    editorRead().flush(ABSENT);
    return mutation();
  }

  function created(request: TestRequest): void {
    request.flush({
      data: { userEditors: { create: { userId: OWNER, editorId: BOT, state: 'PENDING' } } },
    });
    vi.advanceTimersByTime(RUN_DELAY_MS);
  }

  function endMutation(request: TestRequest, body: object): void {
    request.flush(body);
    vi.advanceTimersByTime(RUN_DELAY_MS);
  }

  /** The check path up to the activation request on the wire. */
  function toCheckRequest(editor: object = EDITOR): TestRequest {
    toPreparing(editor);
    readTarget(editor);
    return activationRequest();
  }

  function accept(request: TestRequest, stamp = STAMP): void {
    request.flush(
      { activationPending: true, activationRequestedAtUtc: stamp },
      { status: 202, statusText: 'Accepted' },
    );
  }

  function fail(request: TestRequest, status: number, errorCode?: string): void {
    request.flush(errorCode ? { errorCode } : null, { status, statusText: 'Error' });
  }

  /** Accepted, and the window's first read answered "still pending". */
  function toObserving(): void {
    accept(toCheckRequest());
    botRead(false).flush(pending());
  }

  /** Lets one 10-s read of the window go out and answers it. */
  function tickAnswered(body: WishBotChannel): void {
    vi.advanceTimersByTime(WISH_BOT_OBSERVE_INTERVAL_MS);
    botRead(false).flush(body);
  }

  function toUnconfirmed(): void {
    toObserving();
    for (let read = 1; read < WISH_BOT_OBSERVE_WINDOW_MS / WISH_BOT_OBSERVE_INTERVAL_MS; read++) {
      tickAnswered(pending());
    }
    vi.advanceTimersByTime(WISH_BOT_OBSERVE_INTERVAL_MS);
    expect(flow.step().kind).toBe('unconfirmed');
  }

  function emitWishChanged(): void {
    const source = FakeEventSource.instances.find(
      (instance) => instance.url === `/api/channels/${CHANNEL}/live`,
    );
    expect(source).toBeDefined();
    source?.emit({ type: LIVE_EVENT_TYPES.wishChanged, channel: CHANNEL });
    vi.advanceTimersByTime(500);
  }

  /** A real 7TV start point (the wish add, #485): whether it is refused as busy right now. */
  function wishAddRefused(): boolean {
    const ends: WishAddState[] = [];
    TestBed.inject(WishAddService).start({
      channelName: 'other',
      wish: {
        id: 7,
        status: 'approved',
        sevenTvEmoteId: '01EMOTE',
        alias: 'KEKW',
        slotId: null,
        slotAddedAtUtc: null,
      } as Wish,
      caller: { alive: () => true, channelName: () => 'other' },
      promptToken: () => of(true),
      onEnd: (state) => ends.push(state),
    });
    const refused = ends.some((state) => state.kind === 'notStarted' && state.reason === 'busy');
    if (!refused) {
      // It got past the busy check: fail its own start reads so nothing of it stays out.
      for (const request of httpMock.match((r) => r.url.includes('/other/'))) {
        request.flush(null, { status: 500, statusText: 'Error' });
      }
      expect(ends).toHaveLength(1);
    }
    return refused;
  }

  // ---- tests -----------------------------------------------------------------------------------

  describe('consent', () => {
    it('does nothing on confirm without the ticked box', () => {
      flow.confirm();

      expect(flow.step().kind).toBe('consent');
      expectNothingOut();
    });

    it('reads the channel with the owner first, then the editor entry, without a claim', () => {
      confirmConsent();
      expect(flow.step().kind).toBe('targeting');
      expect(arbiter.startLocked()).toBe(false);

      botRead(true).flush(channel());
      expect(arbiter.startLocked()).toBe(false);
      editorRead().flush(ABSENT);

      expect(flow.target()).toEqual({
        channelName: CHANNEL,
        twitchChannelId: TWITCH,
        ownerSevenTvUserId: OWNER,
        botSevenTvUserId: BOT,
      });
      expect(flow.step().kind).toBe('preparing');
      botRead(true).flush(channel());
      editorRead().flush(UNREADABLE);
    });
  });

  describe('AK99 with its amendment', () => {
    it('sends the activation request only after the mutation answered, never before', () => {
      const write = toMutation();
      expect(flow.step().kind).toBe('writing');
      vi.advanceTimersByTime(60_000);
      httpMock.expectNone(ACTIVATION_URL);

      created(write);

      const request = activationRequest();
      expect(request.request.body).toEqual({
        expectedBotSevenTvUserId: BOT,
        expectedTwitchChannelId: TWITCH,
      });
      expect(flow.step()).toEqual({ kind: 'requesting', path: 'write', editorState: null });
      accept(request);
      botRead(false).flush(pending());
    });

    it.each([
      ['usableEditor', EDITOR],
      ['usableInvitation', INVITED],
    ])('takes the check path for %s: no token, no write, the request', (state, editor) => {
      tokenService.clearToken();
      const request = toCheckRequest(editor);

      expect(flow.step()).toEqual({ kind: 'requesting', path: 'check', editorState: state });
      expect(mutations()).toBe(0);
      accept(request);
      botRead(false).flush(pending());
    });

    it.each([
      ['lackingPrivileges', rejection('LACKING_PRIVILEGES nope', 'LACKING_PRIVILEGES', 403)],
      ['rejected', rejection('already an editor')],
    ])(
      'after %s sends nothing to the Api without a click; a usable read offers Jetzt prüfen',
      (result, body) => {
        endMutation(toMutation(), body);
        expect(flow.step()).toMatchObject({ kind: 'writeFailed', result, reread: 'reading' });
        expect(flow.actions()).toEqual([]);

        readTarget(EDITOR);
        expect(flow.step()).toMatchObject({ kind: 'writeFailed', reread: 'usableEditor' });
        expect(flow.actions()).toEqual(['checkNow']);
        vi.advanceTimersByTime(120_000);
        expectNothingOut();
        expect(activationPosts()).toBe(0);

        flow.checkNow();
        expect(flow.step().kind).toBe('preparing');
        readTarget(EDITOR);
        accept(activationRequest());
        botRead(false).flush(pending());
        expect(activationPosts()).toBe(1);
      },
    );

    it('after a lost mutation answer (unknown) sends nothing without a click either', () => {
      toMutation().error(new ProgressEvent('error'));
      vi.advanceTimersByTime(RUN_DELAY_MS);
      expect(flow.step()).toMatchObject({ kind: 'writeFailed', result: 'unknown' });

      readTarget(INVITED);
      expect(flow.actions()).toEqual(['checkNow']);
      vi.advanceTimersByTime(120_000);
      expectNothingOut();
      expect(activationPosts()).toBe(0);
    });

    it.each([
      ['rejected', rejection('nope')],
      ['unknown', null],
    ])('after %s an absent read offers Erneut eintragen, never Jetzt prüfen', (_result, body) => {
      const write = toMutation();
      if (body === null) {
        write.error(new ProgressEvent('error'));
        vi.advanceTimersByTime(RUN_DELAY_MS);
      } else {
        endMutation(write, body);
      }
      readTarget(ABSENT);

      expect(flow.actions()).toEqual(['writeAgain']);
    });

    it('after lackingPrivileges an absent read offers no second write', () => {
      endMutation(toMutation(), rejection('x', 'LACKING_PRIVILEGES', 403));
      readTarget(ABSENT);

      expect(flow.step()).toMatchObject({ kind: 'writeFailed', reread: 'absent' });
      expect(flow.actions()).toEqual(['reread']);
    });

    it.each([
      ['needsRepair', BROKEN],
      ['unreadable', UNREADABLE],
    ])('%s after the confirmation never leads to the request', (reason, editor) => {
      toPreparing(editor);

      expect(flow.step()).toEqual({ kind: 'guidance', reason });
      expect(flow.actions()).toEqual(['reread']);
      expect(arbiter.startLocked()).toBe(false);
      vi.advanceTimersByTime(60_000);
      expectNothingOut();
    });

    it.each([
      ['needsRepair', BROKEN],
      ['unreadable', UNREADABLE],
    ])('%s after a failed write offers no Jetzt prüfen', (reread, editor) => {
      endMutation(toMutation(), rejection('nope'));
      readTarget(editor);

      expect(flow.step()).toMatchObject({ kind: 'writeFailed', reread });
      expect(flow.actions()).toEqual(['reread']);
    });

    it('guides instead of writing on a coarse pointer', () => {
      coarse = true;
      toPreparing(ABSENT);

      expect(flow.step()).toEqual({ kind: 'guidance', reason: 'absentCoarse' });
      expectNothingOut();
    });

    it('goes to the token step without a token, before any claim, and on afterwards', () => {
      tokenService.clearToken();
      toPreparing(ABSENT);
      expect(flow.step().kind).toBe('token');
      expect(arbiter.startLocked()).toBe(false);
      expect(wishAddRefused()).toBe(false);

      flow.tokenProvided();
      expect(flow.step().kind).toBe('token');

      tokenService.setToken(TOKEN);
      flow.tokenProvided();
      expect(flow.step().kind).toBe('preparing');
      readTarget(ABSENT);
      botRead(false).flush(plain());
      editorRead().flush(ABSENT);
      created(mutation());
      accept(activationRequest());
      botRead(false).flush(pending());
    });

    it('goes back to the consent from the token step with the box still ticked', () => {
      tokenService.clearToken();
      toPreparing(ABSENT);

      flow.cancelToken();

      expect(flow.step().kind).toBe('consent');
      expect(flow.consentChecked()).toBe(true);
    });
  });

  describe('target', () => {
    it.each([
      ['Twitch id', { twitchChannelId: '9999' }],
      ['owner id', { ownerSevenTvUserId: '01OTHEROWNER' }],
      ['bot id', { botSevenTvUserId: '01OTHERBOT' }],
    ])(
      'a changed %s after the token step returns to the consent, box cleared, no mutation',
      (_label, change) => {
        tokenService.clearToken();
        toPreparing(ABSENT);
        tokenService.setToken(TOKEN);
        flow.tokenProvided();

        botRead(true).flush(channel(change));

        expect(flow.step().kind).toBe('consent');
        expect(flow.consentChecked()).toBe(false);
        expect(flow.notice()).toEqual({ kind: 'targetChanged', invitationMayExist: false });
        expect(flow.target()).toBeNull();
        expect(arbiter.startLocked()).toBe(false);
        expectNothingOut();
        expect(mutations()).toBe(0);
      },
    );

    it('a changed bot id in the check before the send ends without a write', () => {
      toPreparing();
      readTarget(ABSENT);
      botRead(false).flush(plain({ botSevenTvUserId: '01OTHERBOT' }));
      vi.advanceTimersByTime(RUN_DELAY_MS);

      expect(flow.step().kind).toBe('consent');
      expect(flow.notice()).toEqual({ kind: 'targetChanged', invitationMayExist: false });
      expect(mutations()).toBe(0);
    });

    it('409 wish_bot_account_changed returns to the consent with the invitation note', () => {
      created(toMutation());
      fail(activationRequest(), 409, 'wish_bot_account_changed');

      expect(flow.step().kind).toBe('consent');
      expect(flow.consentChecked()).toBe(false);
      expect(flow.notice()).toEqual({ kind: 'targetChanged', invitationMayExist: true });
      expect(arbiter.startLocked()).toBe(false);
    });

    it('pins a new target only with a new consent', () => {
      created(toMutation());
      fail(activationRequest(), 409, 'wish_bot_account_changed');
      confirmConsent();
      readTarget(EDITOR, channel({ botSevenTvUserId: '01NEWBOT' }));

      expect(flow.target()?.botSevenTvUserId).toBe('01NEWBOT');
      readTarget(EDITOR, channel({ botSevenTvUserId: '01NEWBOT' }));
      expect(activationRequest().request.body.expectedBotSevenTvUserId).toBe('01NEWBOT');
    });
  });

  describe('Erneut prüfen', () => {
    it.each([
      ['withdrawn meanwhile', plain(), 'withdrawn'],
      [
        'ended with an activation error',
        plain({ activationError: 'not_editor' }),
        'activationFailed',
      ],
    ])('reads exactly once and never posts: %s', (_label, body, end) => {
      toUnconfirmed();
      expect(flow.actions()).toEqual(['recheck']);

      flow.recheck();

      botRead(false).flush(body);
      expectNothingOut();
      expect(flow.step().kind).toBe(end);
      expect(activationPosts()).toBe(1);
    });

    it('reads exactly once and never posts for a request older than ten minutes', () => {
      toUnconfirmed();
      vi.advanceTimersByTime(10 * 60_000);
      expectNothingOut();

      flow.recheck();

      botRead(false).flush(pending());
      expectNothingOut();
      expect(flow.step()).toEqual({ kind: 'observing', requestedAtUtc: STAMP });
      expect(activationPosts()).toBe(1);
      tickAnswered(active());
      expect(flow.step().kind).toBe('confirmed');
    });
  });

  describe('ambiguous answer (R2-P1a)', () => {
    it.each([
      ['status 0', (request: TestRequest) => request.error(new ProgressEvent('error'))],
      ['a timeout', () => vi.advanceTimersByTime(WISH_BOT_ACTIVATION_REQUEST_TIMEOUT_MS)],
      ['500 unexpected_error', (request: TestRequest) => fail(request, 500, 'unexpected_error')],
      ['503', (request: TestRequest) => fail(request, 503)],
    ])('%s reads exactly once and ends unresolved with the read standing', (_label, answer) => {
      const request = toCheckRequest();
      answer(request);
      expect(flow.step().kind).toBe('reconciling');
      expect(arbiter.activeRun()).toBe('editor');

      botRead(false).flush(pending());

      expect(flow.step()).toEqual({
        kind: 'unresolved',
        standing: 'pending',
        requestedAtUtc: STAMP,
      });
      expect(flow.actions()).toEqual(['restart']);
      expect(arbiter.startLocked()).toBe(false);
      vi.advanceTimersByTime(120_000);
      expectNothingOut();
      expect(activationPosts()).toBe(1);
    });

    it.each([
      [active(), 'active'],
      [plain(), 'none'],
    ])('shows the read channel standing', (body, standing) => {
      fail(toCheckRequest(), 502);
      botRead(false).flush(body);

      expect(flow.step()).toMatchObject({ kind: 'unresolved', standing });
    });

    it('a failed reconciling read ends unresolved as unreadable', () => {
      fail(toCheckRequest(), 500);
      fail(botRead(false), 500);

      expect(flow.step()).toMatchObject({ kind: 'unresolved', standing: 'unreadable' });
    });

    it('lost answer, withdrawn by someone else: no way to a second POST without new consent, editor read and claim', () => {
      toCheckRequest().error(new ProgressEvent('error'));
      botRead(false).flush(plain());
      expect(flow.step()).toMatchObject({ kind: 'unresolved', standing: 'none' });

      flow.checkNow();
      flow.writeAgain();
      flow.startAgain();
      flow.recheck();
      flow.reread();
      flow.confirm();
      flow.tokenProvided();
      vi.advanceTimersByTime(120_000);
      expectNothingOut();
      expect(activationPosts()).toBe(1);

      flow.restart();
      expect(flow.step().kind).toBe('consent');
      expect(flow.consentChecked()).toBe(false);
      flow.confirm();
      expectNothingOut();

      const readsBefore = editorReads();
      confirmConsent();
      readTarget(EDITOR);
      expect(flow.step().kind).toBe('preparing');
      expect(arbiter.startLocked()).toBe(true);
      readTarget(EDITOR);
      expect(editorReads()).toBe(readsBefore + 2);
      accept(activationRequest());
      botRead(false).flush(pending());
      expect(activationPosts()).toBe(2);
    });
  });

  describe('unambiguous answers', () => {
    it('403 wish_bot_activation_forbidden is apiRejected without Neu beginnen (AK105)', () => {
      fail(toCheckRequest(), 403, 'wish_bot_activation_forbidden');

      expect(flow.step()).toEqual({
        kind: 'apiRejected',
        status: 403,
        code: 'wish_bot_activation_forbidden',
        messageKey: 'errors.api.wish_bot_activation_forbidden',
        invitationMayExist: false,
      });
      expect(flow.actions()).toEqual([]);
      expect(arbiter.startLocked()).toBe(false);
    });

    it('404 channel_not_found after a created mutation notes that an invitation may stand', () => {
      created(toMutation());
      fail(activationRequest(), 404, 'channel_not_found');

      expect(flow.step()).toEqual({
        kind: 'apiRejected',
        status: 404,
        code: 'channel_not_found',
        messageKey: 'errors.api.channel_not_found',
        invitationMayExist: true,
      });
      expect(flow.actions()).toEqual(['restart']);
    });

    it.each(['wishes_disabled', 'channel_not_found'])(
      'a 404 %s on the first read ends the attempt with only Neu beginnen, no reread loop',
      (code) => {
        confirmConsent();
        fail(botRead(true), 404, code);

        expect(flow.step()).toEqual({
          kind: 'notStarted',
          reason: 'channelRefused',
          ownerLookup: null,
          code,
        });
        expect(flow.actions()).toEqual(['restart']);
        flow.reread();
        expectNothingOut();
        expect(recorded.some((request) => request.url === GQL)).toBe(false);
      },
    );

    it('a 404 wishes_disabled on the read in preparing ends the attempt as well', () => {
      toPreparing(ABSENT);
      fail(botRead(true), 404, 'wishes_disabled');

      expect(flow.step()).toMatchObject({ kind: 'notStarted', reason: 'channelRefused' });
      expect(flow.actions()).toEqual(['restart']);
      expect(arbiter.startLocked()).toBe(false);
      expectNothingOut();
    });

    it('a 500 on the first read still offers Erneut lesen', () => {
      confirmConsent();
      fail(botRead(true), 500, 'unexpected_error');

      expect(flow.step()).toMatchObject({ kind: 'notStarted', reason: 'unreadable' });
      expect(flow.actions()).toEqual(['reread']);
    });

    it('409 wish_bot_unavailable is apiRejected with Neu beginnen', () => {
      fail(toCheckRequest(), 409, 'wish_bot_unavailable');

      expect(flow.step()).toMatchObject({ kind: 'apiRejected', code: 'wish_bot_unavailable' });
      expect(flow.actions()).toEqual(['restart']);
    });

    it('409 wish_bot_already_active reads once and ends alreadyActive with the read mode', () => {
      fail(toCheckRequest(), 409, 'wish_bot_already_active');
      expect(arbiter.activeRun()).toBe('editor');

      botRead(false).flush(active({ mode: 'fallback', activatedAtUtc: '2026-11-01T00:00:00Z' }));

      expect(flow.step()).toEqual({ kind: 'alreadyActive', mode: 'fallback' });
      expect(flow.actions()).toEqual([]);
      expect(arbiter.startLocked()).toBe(false);
    });

    it.each([
      ['404 without a code', (r: TestRequest) => fail(r, 404)],
      ['405', (r: TestRequest) => fail(r, 405)],
      [
        'an HTML page',
        (r: TestRequest) => r.flush('<html>Not Found</html>', { status: 404, statusText: 'NF' }),
      ],
      [
        'a 2xx without the expected form',
        (r: TestRequest) => r.flush({ activationPending: true }, { status: 202, statusText: 'A' }),
      ],
    ])('%s is a version mismatch, never a fallback to the K4 route', (_label, answer) => {
      answer(toCheckRequest());

      expect(flow.step()).toEqual({ kind: 'versionMismatch', invitationMayExist: true });
      expect(arbiter.startLocked()).toBe(false);
      expectNothingOut();
    });

    it('a read without mode at targeting is a version mismatch before anything goes to 7TV', () => {
      confirmConsent();
      botRead(true).flush({ available: true, enabled: false, botSevenTvUserId: BOT });

      expect(flow.step()).toEqual({ kind: 'versionMismatch', invitationMayExist: false });
      expectNothingOut();
      expect(recorded.some((request) => request.url === GQL)).toBe(false);
    });

    it.each([
      ['unavailable', { available: false }, 'botUnavailable', ['restart']],
      ['without a bot', { botSevenTvUserId: null }, 'botUnavailable', ['restart']],
      ['forbidden', { canActivate: false }, 'forbidden', ['restart']],
      [
        'owner unknown',
        { ownerLookup: 'none', ownerSevenTvUserId: null },
        'ownerUnknown',
        ['restart'],
      ],
      [
        'owner unavailable',
        { ownerLookup: 'unavailable', ownerSevenTvUserId: null },
        'ownerUnknown',
        ['reread'],
      ],
    ] as const)('targeting %s ends notStarted', (_label, change, reason, actions) => {
      confirmConsent();
      botRead(true).flush(channel(change as Partial<WishBotChannel>));

      expect(flow.step()).toMatchObject({ kind: 'notStarted', reason });
      expect(flow.actions()).toEqual(actions);
      expectNothingOut();
    });

    it('targeting on an enabled channel ends alreadyActive', () => {
      confirmConsent();
      botRead(true).flush(channel({ enabled: true, mode: 'bot' }));

      expect(flow.step()).toEqual({ kind: 'alreadyActive', mode: 'bot' });
      expectNothingOut();
    });

    it('Erneut lesen after owner unavailable reads the target again', () => {
      confirmConsent();
      botRead(true).flush(channel({ ownerLookup: 'unavailable', ownerSevenTvUserId: null }));

      flow.reread();
      expect(flow.step().kind).toBe('targeting');
      readTarget(BROKEN);
      expect(flow.step()).toEqual({ kind: 'guidance', reason: 'needsRepair' });
    });
  });

  describe('observing (R2-P2a)', () => {
    it('holds no claim and confirms a matching stamp with mode bot', () => {
      toObserving();
      expect(arbiter.startLocked()).toBe(false);
      expect(wishAddRefused()).toBe(false);

      tickAnswered(active());

      expect(flow.step().kind).toBe('confirmed');
      expect(flow.confirmed()).toBe(true);
    });

    it('is confirmedFallback for a matching stamp with mode fallback', () => {
      toObserving();
      tickAnswered(active({ mode: 'fallback', suspendedReason: 'not_editor' }));

      expect(flow.step()).toEqual({ kind: 'confirmedFallback', reason: 'not_editor' });
      expect(flow.confirmed()).toBe(false);
    });

    it('is supersededActive for enabled with another activatedAtUtc', () => {
      toObserving();
      tickAnswered(active({ activatedAtUtc: '2026-11-29T10:00:00.999999Z' }));

      expect(flow.step().kind).toBe('supersededActive');
    });

    it('is supersededActive for enabled on another Twitch id', () => {
      toObserving();
      tickAnswered(active({ twitchChannelId: '9999' }));

      expect(flow.step().kind).toBe('supersededActive');
    });

    it('is confirmedFallback with bot_account_changed for a matching stamp and another bot', () => {
      toObserving();
      tickAnswered(active({ botSevenTvUserId: '01OTHERBOT' }));

      expect(flow.step()).toEqual({ kind: 'confirmedFallback', reason: 'bot_account_changed' });
    });

    it('is replaced for an open request with another stamp and watches no further', () => {
      toObserving();
      tickAnswered(pending('2026-11-29T10:05:00.000001Z'));

      expect(flow.step().kind).toBe('replaced');
      expect(flow.actions()).toEqual(['restart']);
      vi.advanceTimersByTime(120_000);
      emitWishChanged();
      expectNothingOut();
    });

    it.each(WISH_BOT_ACTIVATION_ERRORS.map((reason) => [reason]))(
      'ends activationFailed for %s',
      (reason) => {
        toObserving();
        tickAnswered(plain({ activationError: reason }));

        expect(flow.step()).toEqual({ kind: 'activationFailed', reason });
      },
    );

    it('ends withdrawn when neither open nor active', () => {
      toObserving();
      tickAnswered(plain());

      expect(flow.step().kind).toBe('withdrawn');
    });

    it('confirms over the 10-s tick without any event', () => {
      accept(toCheckRequest());
      botRead(false).flush(pending());
      vi.advanceTimersByTime(WISH_BOT_OBSERVE_INTERVAL_MS - 1);
      expectNothingOut();

      vi.advanceTimersByTime(1);
      botRead(false).flush(active());

      expect(flow.step().kind).toBe('confirmed');
    });

    it('reads on wish.changed', () => {
      toObserving();
      vi.advanceTimersByTime(2000);

      emitWishChanged();

      botRead(false).flush(active());
      expect(flow.step().kind).toBe('confirmed');
    });

    it('ends unconfirmed at the deadline with a read hanging; the late answer changes nothing', () => {
      toObserving();
      for (let read = 1; read <= 5; read++) {
        tickAnswered(pending());
      }
      vi.advanceTimersByTime(4000);
      emitWishChanged();
      const late = botRead(false);

      vi.advanceTimersByTime(WISH_BOT_OBSERVE_WINDOW_MS - 54_500);

      expect(flow.step()).toEqual({ kind: 'unconfirmed', requestedAtUtc: STAMP });
      expect(late.cancelled).toBe(true);
      expect(flow.confirmed()).toBe(false);
    });

    it('a read of an ended window cannot decide over the read of the new one (swapped answers)', () => {
      toObserving();
      for (let read = 1; read <= 5; read++) {
        tickAnswered(pending());
      }
      vi.advanceTimersByTime(4000);
      emitWishChanged();
      const stale = botRead(false);
      vi.advanceTimersByTime(WISH_BOT_OBSERVE_WINDOW_MS - 54_500);
      expect(flow.step().kind).toBe('unconfirmed');

      flow.recheck();
      const fresh = botRead(false);
      fresh.flush(active());

      expect(stale.cancelled).toBe(true);
      expect(flow.step().kind).toBe('confirmed');
    });

    it('keeps a request still open after 300 s unconfirmed and not active (AK101)', () => {
      toUnconfirmed();
      vi.advanceTimersByTime(300_000 - WISH_BOT_OBSERVE_WINDOW_MS);

      expect(flow.step()).toEqual({ kind: 'unconfirmed', requestedAtUtc: STAMP });
      expect(flow.confirmed()).toBe(false);
      expectNothingOut();
    });

    it('compares microsecond stamps as strings', () => {
      const stamp = '2026-11-29T10:00:00.123456Z';
      accept(toCheckRequest(), stamp);
      // the same millisecond, another microsecond: another request
      botRead(false).flush(pending('2026-11-29T10:00:00.123457Z'));

      expect(flow.step().kind).toBe('replaced');
    });

    it('confirms only the exact microsecond stamp', () => {
      accept(toCheckRequest(), '2026-11-29T10:00:00.123456Z');
      botRead(false).flush(active({ activatedAtUtc: '2026-11-29T10:00:00.123Z' }));

      expect(flow.step().kind).toBe('supersededActive');
    });

    it('a version mismatch while observing ends there', () => {
      toObserving();
      vi.advanceTimersByTime(WISH_BOT_OBSERVE_INTERVAL_MS);
      fail(botRead(false), 404);

      expect(flow.step()).toEqual({ kind: 'versionMismatch', invitationMayExist: true });
    });
  });

  describe('arbiter (AK106)', () => {
    it('refuses a real start point during a delayed mutation', () => {
      const write = toMutation();
      expect(wishAddRefused()).toBe(true);
      created(write);
      expect(wishAddRefused()).toBe(true);
      accept(activationRequest());
      botRead(false).flush(pending());
    });

    it('refuses a real start point during a delayed request and during reconciling', () => {
      const request = toCheckRequest();
      expect(wishAddRefused()).toBe(true);

      fail(request, 503);
      expect(flow.step().kind).toBe('reconciling');
      expect(wishAddRefused()).toBe(true);

      botRead(false).flush(plain());
      expect(wishAddRefused()).toBe(false);
    });

    it('does not refuse a real start point during targeting', () => {
      confirmConsent();
      expect(wishAddRefused()).toBe(false);
      botRead(true).flush(channel());
      expect(wishAddRefused()).toBe(false);
      editorRead().flush(BROKEN);
    });

    it('sends nothing while another run holds the arbiter', () => {
      busy.set(true);
      toPreparing(ABSENT);

      expect(flow.step()).toEqual({
        kind: 'notStarted',
        reason: 'busy',
        ownerLookup: null,
        code: null,
      });
      expect(arbiter.refusedStart()).toEqual({
        attempted: 'editor',
        blockedBy: { kind: 'delete', phase: 'running' },
      });
      vi.advanceTimersByTime(60_000);
      expectNothingOut();
      expect(mutations()).toBe(0);
    });

    it('gives way to a confirmed start of another kind that makes its last read', () => {
      confirmConsent();
      botRead(true).flush(channel());
      // a wish add is in its start phase (holds its startCheckPending)
      expect(wishAddStarting()).toBe(true);
      editorRead().flush(EDITOR);

      expect(flow.step()).toMatchObject({ kind: 'notStarted', reason: 'busy' });
      expect(activationPosts()).toBe(0);
      for (const request of httpMock.match((r) => r.url.includes('/other/'))) {
        request.flush(null, { status: 500, statusText: 'Error' });
      }
    });
  });

  /** Starts a wish add and leaves its start reads open; whether it got past the busy check. */
  function wishAddStarting(): boolean {
    const ends: WishAddState[] = [];
    TestBed.inject(WishAddService).start({
      channelName: 'other',
      wish: { id: 8, status: 'approved', sevenTvEmoteId: 'e', alias: 'a' } as Wish,
      caller: { alive: () => true, channelName: () => 'other' },
      promptToken: () => of(true),
      onEnd: (state) => ends.push(state),
    });
    return ends.length === 0;
  }

  describe('follow-up steps (K2)', () => {
    function toRejectedAbsent(): void {
      endMutation(toMutation(), rejection('nope'));
      readTarget(ABSENT);
      expect(flow.actions()).toEqual(['writeAgain']);
    }

    it('releases the claim on writeFailed and keeps it released for the read after it', () => {
      endMutation(toMutation(), rejection('nope'));
      expect(flow.step().kind).toBe('writeFailed');
      expect(arbiter.startLocked()).toBe(false);
      readTarget(ABSENT);
      expect(arbiter.startLocked()).toBe(false);
    });

    it('releases the claim on skipped', () => {
      toPreparing();
      readTarget(ABSENT);
      fail(botRead(false), 500);
      vi.advanceTimersByTime(RUN_DELAY_MS);

      expect(flow.step()).toEqual({
        kind: 'skipped',
        reason: 'stateUnreadable',
        reread: 'unreadable',
      });
      expect(flow.actions()).toEqual(['reread']);
      expect(arbiter.startLocked()).toBe(false);
    });

    it('releases the claim on a skip because the bot is unavailable, and offers Erneut lesen', () => {
      toPreparing();
      readTarget(ABSENT);
      botRead(false).flush(plain({ available: false }));
      vi.advanceTimersByTime(RUN_DELAY_MS);

      expect(flow.step()).toEqual({ kind: 'skipped', reason: 'botUnavailable', reread: null });
      expect(flow.actions()).toEqual(['reread']);
      expect(arbiter.startLocked()).toBe(false);
    });

    it('releases the claim on notStarted(timeout)', () => {
      toPreparing();
      const editor = TestBed.inject(SevenTvEditorService);
      vi.spyOn(editor, 'readBotEditorState').mockReturnValue(NEVER);
      botRead(true).flush(channel());
      expect(arbiter.startLocked()).toBe(true);

      vi.advanceTimersByTime(WISH_BOT_PREPARATION_MAX_MS);

      expect(flow.step()).toEqual({
        kind: 'notStarted',
        reason: 'timeout',
        ownerLookup: null,
        code: null,
      });
      expect(flow.actions()).toEqual(['startAgain']);
      expect(arbiter.startLocked()).toBe(false);
    });

    it('runs Erneut eintragen through preparing: busy is refused and sends nothing', () => {
      toRejectedAbsent();
      busy.set(true);

      flow.writeAgain();

      expect(flow.step()).toMatchObject({ kind: 'notStarted', reason: 'busy' });
      expectNothingOut();
      busy.set(false);
      flow.startAgain();
      expect(flow.step().kind).toBe('preparing');
      readTarget(ABSENT);
      botRead(false).flush(plain());
      editorRead().flush(ABSENT);
      created(mutation());
      expect(mutations()).toBe(2);
      accept(activationRequest());
      botRead(false).flush(pending());
    });

    it('Erneut eintragen with a usable fresh read ends skipped(editorPresent) and waits for a click', () => {
      toRejectedAbsent();
      flow.writeAgain();
      readTarget(INVITED);

      expect(flow.step()).toEqual({
        kind: 'skipped',
        reason: 'editorPresent',
        reread: 'usableInvitation',
      });
      expect(flow.actions()).toEqual(['checkNow']);
      expect(arbiter.startLocked()).toBe(false);
      vi.advanceTimersByTime(60_000);
      expectNothingOut();
    });

    it('a usable read in the check before a forced write waits for a click', () => {
      toRejectedAbsent();
      flow.writeAgain();
      readTarget(ABSENT);
      botRead(false).flush(plain());
      editorRead().flush(EDITOR);
      vi.advanceTimersByTime(RUN_DELAY_MS);

      expect(flow.step()).toEqual({
        kind: 'skipped',
        reason: 'editorPresent',
        reread: 'usableEditor',
      });
      expectNothingOut();
      expect(mutations()).toBe(1);
    });

    it('takes the check path at once when the check before the first send finds the bot entered', () => {
      toPreparing();
      readTarget(ABSENT);
      botRead(false).flush(plain());
      editorRead().flush(EDITOR);
      vi.advanceTimersByTime(RUN_DELAY_MS);

      expect(flow.step().kind).toBe('preparing');
      readTarget(EDITOR);
      expect(flow.step()).toMatchObject({ kind: 'requesting', path: 'check' });
      expect(mutations()).toBe(0);
      accept(activationRequest());
      botRead(false).flush(pending());
    });

    it('runs Jetzt prüfen through preparing: busy is refused and sends nothing', () => {
      endMutation(toMutation(), rejection('x', 'LACKING_PRIVILEGES', 403));
      readTarget(EDITOR);
      busy.set(true);

      flow.checkNow();

      expect(flow.step()).toMatchObject({ kind: 'notStarted', reason: 'busy' });
      expectNothingOut();
    });

    it('Jetzt prüfen whose fresh read is no longer usable returns to the hint', () => {
      endMutation(toMutation(), rejection('x', 'LACKING_PRIVILEGES', 403));
      readTarget(EDITOR);
      flow.checkNow();
      readTarget(ABSENT);

      expect(flow.step()).toMatchObject({
        kind: 'writeFailed',
        result: 'lackingPrivileges',
        reread: 'absent',
      });
      expect(arbiter.startLocked()).toBe(false);
      expect(activationPosts()).toBe(0);
    });

    it('Nochmal starten after busy sends only once the arbiter is free', () => {
      busy.set(true);
      toPreparing(EDITOR);
      expect(flow.step()).toMatchObject({ kind: 'notStarted', reason: 'busy' });

      flow.startAgain();
      expect(flow.step()).toMatchObject({ kind: 'notStarted', reason: 'busy' });
      expectNothingOut();

      busy.set(false);
      flow.startAgain();
      readTarget(EDITOR);
      accept(activationRequest());
      botRead(false).flush(pending());
      expect(activationPosts()).toBe(1);
    });

    it('Erneut lesen holds no claim and routes the fresh read', () => {
      toPreparing(UNREADABLE);
      expect(flow.step()).toEqual({ kind: 'guidance', reason: 'unreadable' });

      flow.reread();

      expect(flow.step().kind).toBe('rereading');
      expect(arbiter.startLocked()).toBe(false);
      readTarget(EDITOR);
      expect(flow.step().kind).toBe('preparing');
      readTarget(EDITOR);
      accept(activationRequest());
      botRead(false).flush(pending());
    });

    it('Erneut lesen on a failure step holds no claim and keeps the failure', () => {
      endMutation(toMutation(), rejection('nope'));
      readTarget(UNREADABLE);

      flow.reread();

      expect(flow.step()).toMatchObject({
        kind: 'writeFailed',
        result: 'rejected',
        reread: 'reading',
      });
      expect(arbiter.startLocked()).toBe(false);
      readTarget(EDITOR);
      expect(flow.step()).toEqual({
        kind: 'writeFailed',
        result: 'rejected',
        message: 'nope',
        reread: 'usableEditor',
      });
      expectNothingOut();
    });

    it('a token 7TV did not accept leads back to the token step, and the next read waits for a click', () => {
      toMutation().flush(null, { status: 401, statusText: 'Unauthorized' });
      vi.advanceTimersByTime(RUN_DELAY_MS);

      expect(flow.step().kind).toBe('token');
      expect(flow.notice()).toEqual({ kind: 'tokenInvalid' });
      expect(flow.consentChecked()).toBe(true);
      expect(arbiter.startLocked()).toBe(false);

      tokenService.setToken(TOKEN);
      flow.tokenProvided();
      readTarget(EDITOR);
      expect(flow.step()).toMatchObject({ kind: 'skipped', reason: 'editorPresent' });
      expect(flow.actions()).toEqual(['checkNow']);
      expect(activationPosts()).toBe(0);
    });
  });

  describe('429 (K3b)', () => {
    it('ends the pass as throttled with only Neu beginnen, and Neu beginnen clears the box', () => {
      endMutation(toMutation(), {
        errors: [
          {
            message: 'RATE_LIMIT_EXCEEDED',
            extensions: { code: 'RATE_LIMIT_EXCEEDED', status: 429, headers: {} },
          },
        ],
      });

      expect(flow.step().kind).toBe('throttled');
      expect(flow.actions()).toEqual(['restart']);
      expect(arbiter.startLocked()).toBe(false);
      vi.advanceTimersByTime(120_000);
      expectNothingOut();
      expect(mutations()).toBe(1);

      flow.restart();
      expect(flow.step().kind).toBe('consent');
      expect(flow.consentChecked()).toBe(false);
    });
  });

  describe('open request (K6)', () => {
    it('targeting on an open request ends requestOpen: neither mutation nor request', () => {
      confirmConsent();
      botRead(true).flush(channel({ activationPending: true, activationRequestedAtUtc: STAMP }));

      expect(flow.step()).toEqual({ kind: 'requestOpen', requestedAtUtc: STAMP });
      expect(flow.actions()).toEqual(['restart']);
      vi.advanceTimersByTime(60_000);
      expectNothingOut();
    });

    it('an open request first seen in preparing ends requestOpen as well', () => {
      toPreparing(ABSENT);
      botRead(true).flush(channel({ activationPending: true, activationRequestedAtUtc: STAMP }));

      expect(flow.step()).toEqual({ kind: 'requestOpen', requestedAtUtc: STAMP });
      expect(arbiter.startLocked()).toBe(false);
      expectNothingOut();
      expect(mutations()).toBe(0);
    });
  });

  describe('deadlines', () => {
    it('ends the write after 90 s as unknown, cancels the run and frees the arbiter', () => {
      const write = toMutation();
      expect(arbiter.activeRun()).toBe('editor');

      vi.advanceTimersByTime(WISH_BOT_WRITE_MAX_MS);

      expect(write.cancelled).toBe(true);
      expect(flow.step()).toMatchObject({
        kind: 'writeFailed',
        result: 'unknown',
        reread: 'reading',
      });
      expect(arbiter.startLocked()).toBe(false);
      readTarget(ABSENT);
      expect(flow.actions()).toEqual(['writeAgain']);
    });

    it('frees the arbiter after the settlement by 25 s at the latest, ending unresolved', () => {
      const request = toCheckRequest();
      vi.advanceTimersByTime(WISH_BOT_ACTIVATION_REQUEST_TIMEOUT_MS);
      expect(request.cancelled).toBe(true);
      const reconciling = botRead(false);

      vi.advanceTimersByTime(WISH_BOT_SETTLEMENT_MAX_MS - WISH_BOT_ACTIVATION_REQUEST_TIMEOUT_MS);

      expect(reconciling.cancelled).toBe(true);
      expect(flow.step()).toMatchObject({ kind: 'unresolved', standing: 'unreadable' });
      expect(arbiter.startLocked()).toBe(false);
    });

    it.each([
      ['preparing', () => toPreparing()],
      ['writing', () => void toMutation()],
      ['requesting', () => void toCheckRequest()],
      ['reconciling', () => fail(toCheckRequest(), 503)],
    ])('destroying the flow in %s frees the arbiter and cancels what is out', (step, reach) => {
      reach();
      expect(flow.step().kind).toBe(step);
      expect(arbiter.startLocked()).toBe(true);

      flow.destroy();

      expect(arbiter.startLocked()).toBe(false);
      expect(arbiter.activeRun()).toBeNull();
      expect(httpMock.match(() => true).every((request) => request.cancelled)).toBe(true);
      vi.advanceTimersByTime(120_000);
      expect(flow.step().kind).toBe(step);
    });

    it('destroying the flow while observing stops the reads', () => {
      toObserving();

      flow.destroy();
      vi.advanceTimersByTime(120_000);

      expectNothingOut();
    });
  });

  describe('token boundary (AK100)', () => {
    it('carries the token only in the mutation, never in an editor read or an Api call', () => {
      created(toMutation());
      accept(activationRequest());
      botRead(false).flush(pending());

      const withToken = recorded.filter((request) => request.headers.has('Authorization'));
      expect(withToken).toHaveLength(1);
      expect(String((withToken[0].body as { query: string }).query)).toMatch(/^mutation/);
      expect(withToken[0].headers.get('Authorization')).toBe(`Bearer ${TOKEN}`);
      expect(recorded.filter((request) => request.url.startsWith('/api/')).length).toBeGreaterThan(
        3,
      );
    });
  });
});
