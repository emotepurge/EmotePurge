import { HttpClient } from '@angular/common/http';
import { DestroyRef, inject, Service, signal } from '@angular/core';
import { TranslocoService } from '@jsverse/transloco';
import { catchError, concatMap, defer, map, Observable, of, timeout } from 'rxjs';

import type { WishBotChannel } from '../wishes/wish.model';
import { WishService } from '../wishes/wish.service';
import { SevenTvRunArbiter } from './seven-tv-run-arbiter';
import {
  RunFailure,
  RunOperation,
  RunResult,
  SevenTvMutation,
  SevenTvRunEngine,
  SkipReasonKey,
  StepGate,
} from './seven-tv-run-engine';
import { SevenTvTokenService } from './seven-tv-token.service';

const SEVEN_TV_GQL_ENDPOINT = 'https://7tv.io/v4/gql';

/** Time budget of every read before the send (plan 2.2): a hung read is a failed read. */
export const SEVEN_TV_EDITOR_READ_TIMEOUT_MS = 8000;
/** Longest the preparation claim (`holdPreparation`) stays on without being released. */
export const SEVEN_TV_EDITOR_PREPARATION_MAX_MS = 30_000;
/** Longest the settlement claim (`holdSettlement`) stays on without being released. */
export const SEVEN_TV_EDITOR_SETTLEMENT_MAX_MS = 25_000;

/** 7TV's structured code for a caller who may not manage editors (probe AK108). */
const LACKING_PRIVILEGES = 'LACKING_PRIVILEGES';

/**
 * `userEditors.create` as the website sends it (probe AK97, operation `AddEditor`); all three
 * `permissions` fields are required by the schema. The selection is what K5 reads back.
 */
const ADD_EDITOR_MUTATION: SevenTvMutation = {
  query:
    'mutation AddEditor($userId: Id!, $editorId: Id!, $permissions: UserEditorPermissionsInput!) { userEditors { create(userId: $userId, editorId: $editorId, permissions: $permissions) { userId editorId state } } }',
  resultPath: ['userEditors', 'create'],
};

/** The editor read of the Worker (`SevenTvApiClient`, `editorFor`), public, without a token. */
const EDITOR_FOR_QUERY =
  'query($id: Id!) { users { user(id: $id) { editorFor { userId state permissions { emoteSet { manage } } } } } }';

/** Minimum principle: the bot may manage emote sets and nothing else. */
const BOT_PERMISSIONS = {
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
};

/** What 7TV's editor list shows for the bot at one owner (plan 2.3). */
export type SevenTvEditorEntryState =
  'absent' | 'usableInvitation' | 'usableEditor' | 'needsRepair' | 'unreadable';

/** The pinned target of one activation attempt (plan 2.5, "Ziel"); the service keeps none of it. */
export interface SevenTvEditorTarget {
  /** The page's channel, already normalized. */
  channelName: string;
  twitchChannelId: string;
  ownerSevenTvUserId: string;
  botSevenTvUserId: string;
}

export type SevenTvEditorSkipReason =
  'tokenChanged' | 'targetChanged' | 'botUnavailable' | 'editorPresent' | 'stateUnreadable';

/** How one editor mutation ended (plan 2.2). */
export type SevenTvEditorResult =
  /** 7TV created the entry (in the probe `state = PENDING`). */
  | { kind: 'created' }
  /** The caller may not manage editors in 7TV (AK108). */
  | { kind: 'lackingPrivileges' }
  /** 7TV did not accept the token; the engine has cleared it. */
  | { kind: 'tokenInvalid' }
  /** 7TV throttled; nothing was entered and nothing is sent again on its own. */
  | { kind: 'throttled' }
  /** Any other GraphQL rejection, with 7TV's text. */
  | { kind: 'rejected'; message: string }
  /** The answer got lost or the run was cancelled: whether the entry exists is open. */
  | { kind: 'unknown' }
  /** The check before the send stopped it; nothing was sent. `editorState` only for `editorPresent`. */
  | { kind: 'skipped'; reason: SevenTvEditorSkipReason; editorState?: SevenTvEditorEntryState }
  /** The engine did not start (no token, already running); nothing was sent. */
  | { kind: 'notStarted' };

export interface SevenTvEditorStart {
  target: SevenTvEditorTarget;
  /** The token the confirmation was given with; any other token at the send skips the mutation. */
  token: string;
  /** Called exactly once with the end state, including `notStarted`. */
  onEnd(result: SevenTvEditorResult): void;
}

const SKIP_KEY: Record<SevenTvEditorSkipReason, SkipReasonKey> = {
  tokenChanged: 'wishes.bot.write.skipped.tokenChanged',
  targetChanged: 'wishes.bot.write.skipped.targetChanged',
  botUnavailable: 'wishes.bot.write.skipped.botUnavailable',
  editorPresent: 'wishes.bot.write.skipped.editorPresent',
  stateUnreadable: 'wishes.bot.write.skipped.stateUnreadable',
};

interface EditorForResponse {
  data?: {
    users?: {
      user?: {
        editorFor?: unknown;
      } | null;
    } | null;
  } | null;
  errors?: unknown[];
}

/**
 * The bot account as an editor of a channel's 7TV account (#488, plan 2.2 and 2.3): the mutation
 * `userEditors.create` with the manager's own token, and the public editor read.
 *
 * The mutation runs through the existing `SevenTvRunEngine` as a run of exactly one row on an engine of
 * its own, registered with the arbiter as the run kind `editor`; the set id and the row's emote fields
 * are placeholders that `buildRequest` never reads. It is **never resent after a 429** (disguised or
 * real): `rateLimitRetries = 0` ends it at once as `throttled`. Before the send, once per run, the
 * hook checks the token, the bot channel read and a fresh editor read against the pinned target.
 *
 * The service holds no activation state. The arbiter's two phase signals around the run
 * (`startCheckPending` for the preparation, `isSettling` for the settlement) belong to the activation
 * flow, which sets them through `holdPreparation` / `holdSettlement`; each lapses on its own after its
 * maximum so a stuck flow cannot lock every 7TV start trigger.
 */
@Service()
export class SevenTvEditorService {
  private readonly http = inject(HttpClient);
  private readonly tokenService = inject(SevenTvTokenService);
  private readonly translocoService = inject(TranslocoService);
  private readonly wishService = inject(WishService);
  private readonly arbiter = inject(SevenTvRunArbiter);

  private readonly engine = new SevenTvRunEngine(
    this.http,
    this.tokenService,
    this.translocoService,
  );

  private readonly preparing = signal(false);
  private readonly settling = signal(false);
  private preparationTimeout: ReturnType<typeof setTimeout> | undefined;
  private settlementTimeout: ReturnType<typeof setTimeout> | undefined;

  readonly isRunning = this.engine.isRunning;

  constructor() {
    this.arbiter.register({
      kind: 'editor',
      isRunning: this.engine.isRunning,
      isSettling: this.settling.asReadonly(),
      destructiveOpen: signal(false).asReadonly(),
      startCheckPending: this.preparing.asReadonly(),
    });
    inject(DestroyRef).onDestroy(() => {
      clearTimeout(this.preparationTimeout);
      clearTimeout(this.settlementTimeout);
    });
  }

  /** Claims the arbiter for the preparation (reads before the run); lapses after 30 s. */
  holdPreparation(): void {
    this.preparing.set(true);
    clearTimeout(this.preparationTimeout);
    this.preparationTimeout = setTimeout(
      () => this.releasePreparation(),
      SEVEN_TV_EDITOR_PREPARATION_MAX_MS,
    );
  }

  releasePreparation(): void {
    clearTimeout(this.preparationTimeout);
    this.preparationTimeout = undefined;
    this.preparing.set(false);
  }

  /** Claims the arbiter for the settlement (the activation is observed after the run); lapses after 25 s. */
  holdSettlement(): void {
    this.settling.set(true);
    clearTimeout(this.settlementTimeout);
    this.settlementTimeout = setTimeout(
      () => this.releaseSettlement(),
      SEVEN_TV_EDITOR_SETTLEMENT_MAX_MS,
    );
  }

  releaseSettlement(): void {
    clearTimeout(this.settlementTimeout);
    this.settlementTimeout = undefined;
    this.settling.set(false);
  }

  /** Stops the run from outside (the deadline of plan 2.5); the row ends as `unknown`. */
  cancel(): void {
    this.engine.cancel();
  }

  /** Sends the mutation for the pinned target. Every outcome, `notStarted` included, goes to `onEnd`. */
  start(request: SevenTvEditorStart): void {
    const { target, token } = request;
    let skip: { reason: SevenTvEditorSkipReason; editorState?: SevenTvEditorEntryState } | null =
      null;
    let failure: RunFailure | null = null;

    const operation: RunOperation = {
      label: 'bot editor',
      rateLimitRetries: 0,
      transportLossIsUnknown: true,
      buildRequest: () => ({
        mutation: ADD_EDITOR_MUTATION,
        variables: {
          userId: target.ownerSevenTvUserId,
          editorId: target.botSevenTvUserId,
          permissions: BOT_PERMISSIONS,
        },
      }),
      abortOn: (failed) => {
        failure = failed;
        return false;
      },
      beforeStep: () =>
        this.checkBeforeSend(target, token).pipe(
          map((verdict): StepGate => {
            if (verdict === null) {
              return { kind: 'proceed' };
            }
            skip = verdict;
            return {
              kind: 'skip',
              errorMessage: this.translocoService.translate(SKIP_KEY[verdict.reason]),
              reason: { key: SKIP_KEY[verdict.reason] },
            };
          }),
        ),
    };

    const started = this.engine.start(
      'editor',
      [{ key: `editor-${target.twitchChannelId}`, sevenTvEmoteId: '', name: target.channelName }],
      operation,
      (result) => request.onEnd(outcomeOf(result, skip, failure)),
    );
    if (!started) {
      request.onEnd({ kind: 'notStarted' });
    }
  }

  /**
   * The editor entry of `botSevenTvUserId` at `ownerSevenTvUserId` (plan 2.3), public and without
   * `Authorization`. Anything but a clean, unambiguous answer is `unreadable`.
   */
  readBotEditorState(
    botSevenTvUserId: string,
    ownerSevenTvUserId: string,
  ): Observable<SevenTvEditorEntryState> {
    return this.http
      .post<EditorForResponse>(SEVEN_TV_GQL_ENDPOINT, {
        query: EDITOR_FOR_QUERY,
        variables: { id: botSevenTvUserId },
      })
      .pipe(
        timeout(SEVEN_TV_EDITOR_READ_TIMEOUT_MS),
        map((response) => stateOf(response, ownerSevenTvUserId)),
        // A failure, the deadline and a real 429 alike: nothing to go on.
        catchError(() => of<SevenTvEditorEntryState>('unreadable')),
      );
  }

  /** `null` lets the mutation go out; anything else names why not. Never throws, never rate-limits. */
  private checkBeforeSend(
    target: SevenTvEditorTarget,
    token: string,
  ): Observable<{ reason: SevenTvEditorSkipReason; editorState?: SevenTvEditorEntryState } | null> {
    type Verdict = {
      reason: SevenTvEditorSkipReason;
      editorState?: SevenTvEditorEntryState;
    } | null;
    const tokenChanged = (): Verdict =>
      this.tokenService.getToken() === token ? null : { reason: 'tokenChanged' };
    return defer((): Observable<Verdict> => {
      const early = tokenChanged();
      if (early !== null) {
        return of(early);
      }
      return this.wishService.getBot(target.channelName).pipe(
        timeout(SEVEN_TV_EDITOR_READ_TIMEOUT_MS),
        map((bot): WishBotChannel | null => bot),
        catchError(() => of<WishBotChannel | null>(null)),
        concatMap((bot): Observable<Verdict> => {
          if (bot === null) {
            return of({ reason: 'stateUnreadable' });
          }
          if (!bot.available || bot.botSevenTvUserId === null) {
            return of({ reason: 'botUnavailable' });
          }
          if (
            bot.botSevenTvUserId !== target.botSevenTvUserId ||
            bot.twitchChannelId !== target.twitchChannelId
          ) {
            return of({ reason: 'targetChanged' });
          }
          return this.readBotEditorState(target.botSevenTvUserId, target.ownerSevenTvUserId).pipe(
            map((state): Verdict => {
              if (state === 'unreadable') {
                return { reason: 'stateUnreadable' };
              }
              if (state !== 'absent') {
                return { reason: 'editorPresent', editorState: state };
              }
              return tokenChanged();
            }),
          );
        }),
      );
    });
  }
}

function outcomeOf(
  result: RunResult,
  skip: { reason: SevenTvEditorSkipReason; editorState?: SevenTvEditorEntryState } | null,
  failure: RunFailure | null,
): SevenTvEditorResult {
  const row = result.items[0];
  switch (row?.status) {
    case 'done':
      return { kind: 'created' };
    case 'failed':
      return rejection(row.errorMessage ?? '', failure);
    case 'cancelled':
      // Only the check before the send ends a row so on its own; a cancel from outside does not
      // say whether anything went out, and is `unknown` (plan 2.2).
      return skip === null
        ? { kind: 'unknown' }
        : {
            kind: 'skipped',
            reason: skip.reason,
            ...(skip.editorState === undefined ? {} : { editorState: skip.editorState }),
          };
    default:
      return { kind: 'unknown' };
  }
}

function rejection(message: string, failure: RunFailure | null): SevenTvEditorResult {
  if (failure?.rateLimited === true) {
    return { kind: 'throttled' };
  }
  if (failure?.errorCode === LACKING_PRIVILEGES) {
    return { kind: 'lackingPrivileges' };
  }
  if (failure?.httpStatus === 401 || failure?.httpStatus === 403) {
    return { kind: 'tokenInvalid' };
  }
  return { kind: 'rejected', message };
}

/** The mapping of K4's `BotAccountEditorEntry.Of`, refined for the browser (plan 2.3). */
function stateOf(response: EditorForResponse, ownerSevenTvUserId: string): SevenTvEditorEntryState {
  // Any GraphQL error, 7TV's disguised rate limit included, is no statement about the entry.
  if (response.errors !== undefined && response.errors !== null && response.errors.length > 0) {
    return 'unreadable';
  }
  const list = response.data?.users?.user?.editorFor;
  if (!Array.isArray(list)) {
    return 'unreadable';
  }
  const entries = list as unknown[];
  if (entries.some((entry) => typeof entry !== 'object' || entry === null)) {
    return 'unreadable';
  }
  const rows = entries as {
    userId?: unknown;
    state?: unknown;
    permissions?: { emoteSet?: { manage?: unknown } | null } | null;
  }[];
  if (rows.some((row) => typeof row.userId !== 'string' || row.userId === '')) {
    return 'unreadable';
  }
  const mine = rows.filter((row) => row.userId === ownerSevenTvUserId);
  if (mine.length === 0) {
    return 'absent';
  }
  if (mine.length > 1) {
    return 'unreadable';
  }
  const manages = mine[0].permissions?.emoteSet?.manage === true;
  if (!manages) {
    return 'needsRepair';
  }
  if (mine[0].state === 'ACCEPTED') {
    return 'usableEditor';
  }
  return mine[0].state === 'PENDING' ? 'usableInvitation' : 'needsRepair';
}
