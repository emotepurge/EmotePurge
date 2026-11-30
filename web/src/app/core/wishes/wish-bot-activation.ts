import { DOCUMENT } from '@angular/common';
import { HttpErrorResponse } from '@angular/common/http';
import { computed, DestroyRef, inject, Signal, signal, untracked } from '@angular/core';
import { catchError, concatMap, map, Observable, of, Subscription, timeout } from 'rxjs';

import { apiErrorCode, apiErrorTranslationKey, KNOWN_API_ERROR_CODES } from '../i18n/api-error';
import { channelLiveUrl, LIVE_EVENT_TYPES } from '../live/live-event.model';
import { liveReload } from '../live/live-reload';
import {
  SEVEN_TV_EDITOR_PREPARATION_MAX_MS,
  SEVEN_TV_EDITOR_SETTLEMENT_MAX_MS,
  SevenTvEditorEntryState,
  SevenTvEditorResult,
  SevenTvEditorService,
  SevenTvEditorTarget,
} from '../seven-tv/seven-tv-editor.service';
import { SevenTvRunArbiter } from '../seven-tv/seven-tv-run-arbiter';
import { SevenTvTokenService } from '../seven-tv/seven-tv-token.service';
import { WISH_BOT_READ_TIMEOUT_MS, WishBotStateReader } from './wish-bot-state-reader';
import { isWishVersionMismatch, wishBotReadLacksMode } from './wish-version-mismatch';
import type {
  WishBotActivationAccepted,
  WishBotChannel,
  WishBotMode,
  WishBotOwnerLookup,
} from './wish.model';
import { WishService } from './wish.service';

/** Longest the preparation (claim, fresh reads) may take before it ends as `notStarted(timeout)`. */
export const WISH_BOT_PREPARATION_MAX_MS = SEVEN_TV_EDITOR_PREPARATION_MAX_MS;
/** Longest the write (check before the send included) may take before the run is cancelled. */
export const WISH_BOT_WRITE_MAX_MS = 90_000;
/** Longest the settlement (activation request and its reconciling read) holds the arbiter. */
export const WISH_BOT_SETTLEMENT_MAX_MS = SEVEN_TV_EDITOR_SETTLEMENT_MAX_MS;
/** Time budget of the activation request itself. */
export const WISH_BOT_ACTIVATION_REQUEST_TIMEOUT_MS = 15_000;
/** One observation window for the Worker's confirmation. */
export const WISH_BOT_OBSERVE_WINDOW_MS = 60_000;
/** `wish.changed` is debounced before it triggers a read (plan 2.7). */
const LIVE_DEBOUNCE_MS = 500;

/** The state of the bot's editor entry a hint step last read; `reading` while that read is out. */
export type WishBotEditorReread = SevenTvEditorEntryState | 'reading';

/** What the reconciling read showed of the channel, as the channel's standing, not this attempt's. */
export type WishBotUnresolvedStanding = 'pending' | 'active' | 'none' | 'unreadable';

/** Why the flow did not get to a write or a request. */
export type WishBotNotStartedReason =
  | 'busy'
  | 'timeout'
  | 'botUnavailable'
  | 'forbidden'
  | 'ownerUnknown'
  /** The first read of the channel failed (not a version mismatch); nothing was pinned yet. */
  | 'unreadable'
  /** The Api answered the channel read with a domain 404 (`code`), e.g. `wishes_disabled`. */
  | 'channelRefused';

/**
 * Where the activation stands (plan 2.5). `consent` also stands for `targetChanged`: the attempt
 * ended without a write, the box is cleared and `notice` says why.
 */
export type WishBotActivationStep =
  | { kind: 'consent' }
  /** The first read after the confirmation: channel state with the owner, then the editor read. */
  | { kind: 'targeting' }
  /** The token step of the write path, before any claim. */
  | { kind: 'token' }
  /** Claim held; fresh reads against the pinned target. */
  | { kind: 'preparing' }
  /** The editor mutation runs (the engine holds the arbiter). */
  | { kind: 'writing' }
  /** The one activation request of this pass is out. `editorState` is the read the check path rests on. */
  | {
      kind: 'requesting';
      path: 'write' | 'check';
      editorState: SevenTvEditorEntryState | null;
    }
  /** The request's answer was ambiguous; one read of the channel follows. */
  | { kind: 'reconciling' }
  /** Watching the Worker confirm exactly the request stamped `requestedAtUtc`. */
  | { kind: 'observing'; requestedAtUtc: string }
  /** "Erneut lesen" outside a hint step: one channel read and one editor read, no claim. */
  | { kind: 'rereading' }
  | { kind: 'guidance'; reason: 'absentCoarse' | 'needsRepair' | 'unreadable' }
  /**
   * A mutation failed or stayed unclear. `tokenInvalid` only stands here as the pass's failure while
   * later reads are shown (the token step itself is `token`).
   */
  | {
      kind: 'writeFailed';
      result: 'lackingPrivileges' | 'rejected' | 'unknown' | 'tokenInvalid';
      /** 7TV's text, for `rejected` only. */
      message: string | null;
      reread: WishBotEditorReread;
    }
  /** The check before the send (or a forced write's read) stopped it; nothing was sent. */
  | {
      kind: 'skipped';
      reason: 'editorPresent' | 'stateUnreadable' | 'botUnavailable';
      /** `null` for `botUnavailable`, which rests on no editor read. */
      reread: WishBotEditorReread | null;
    }
  /** 7TV throttled the mutation; nothing was entered, nothing is sent again (K3b). */
  | { kind: 'throttled' }
  | {
      kind: 'notStarted';
      reason: WishBotNotStartedReason;
      /** What the owner lookup said, for `ownerUnknown` only. */
      ownerLookup: WishBotOwnerLookup | null;
      /** The Api's error code, for `channelRefused` only. */
      code: string | null;
    }
  | { kind: 'alreadyActive'; mode: WishBotMode | null }
  /** A request is already open, possibly another manager's; neither written nor requested (K6). */
  | { kind: 'requestOpen'; requestedAtUtc: string | null }
  /** Tab and Api are different versions (plan 2.12); an invitation to the bot may already exist. */
  | { kind: 'versionMismatch'; invitationMayExist: boolean }
  /**
   * An unambiguous refusal of the request: 4xx with a known code. `invitationMayExist` once a
   * mutation of this pass was created or may have been (an invitation to the bot may stand in 7TV).
   */
  | {
      kind: 'apiRejected';
      status: number;
      code: string;
      messageKey: string;
      invitationMayExist: boolean;
    }
  | {
      kind: 'unresolved';
      standing: WishBotUnresolvedStanding;
      /** The open request's stamp when `standing` is `pending`. */
      requestedAtUtc: string | null;
    }
  | { kind: 'confirmed' }
  /** This request was confirmed, but the bot does not write right now; `reason` says why. */
  | { kind: 'confirmedFallback'; reason: string | null }
  /** The channel shows an activation error; a standing of the channel, not tied to the stamp. */
  | { kind: 'activationFailed'; reason: string }
  | { kind: 'withdrawn' }
  | { kind: 'replaced' }
  | { kind: 'supersededActive' }
  /** The window ended without an answer; the mode does not count as active (AK101). */
  | { kind: 'unconfirmed'; requestedAtUtc: string };

export type WishBotActivationStepKind = WishBotActivationStep['kind'];

/** A note to show with the current step. */
export type WishBotActivationNotice =
  /** The pinned target changed; with `invitationMayExist` an invitation to the former bot may stand. */
  | { kind: 'targetChanged'; invitationMayExist: boolean }
  /** 7TV did not accept the token; the consent stands. */
  | { kind: 'tokenInvalid' }
  /** The token changed between the confirmation and the send. */
  | { kind: 'tokenChanged' };

/** The follow-up buttons of plan 2.4 and 2.5 ("Folgeschritte"); "Schließen" is the dialog's own. */
export type WishBotActivationAction =
  /** "Erneut eintragen": a second mutation, through `preparing`. */
  | 'writeAgain'
  /** "Jetzt prüfen": the activation request after a usable read, through `preparing`. */
  | 'checkNow'
  /** "Erneut lesen": reads only, no claim. */
  | 'reread'
  /** "Nochmal starten": the same consent through `preparing`; nothing went out. */
  | 'startAgain'
  /** "Neu beginnen": back to the consent with the box cleared; a new pass. */
  | 'restart'
  /** "Erneut prüfen": one read, a new window for the same stamp; never a request. */
  | 'recheck';

export interface WishBotActivationOptions {
  /** The page's channel, already normalized. */
  channelName: string;
  /** Whether the pointer is coarse; no 7TV write on a phone (house rule K3). */
  coarsePointer: () => boolean;
  /** Whether a 7TV token is in the session. */
  hasToken: () => boolean;
}

export interface WishBotActivationDeps {
  wishService: WishService;
  editorService: SevenTvEditorService;
  arbiter: SevenTvRunArbiter;
  tokenService: SevenTvTokenService;
  document: Document;
  /** Emits once per debounced burst of the channel's `wish.changed`. */
  wishChanges: Observable<unknown>;
}

type HintStep = Extract<WishBotActivationStep, { kind: 'writeFailed' | 'skipped' }>;

/** What a prepared step is for: a mutation (`write`) or the request after a usable read (`check`). */
interface Intent {
  path: 'write' | 'check';
}

type ChannelRead =
  | { kind: 'ok'; channel: WishBotChannel }
  | { kind: 'mismatch' }
  /** A domain 404 of a current Api (`wishes_disabled`, `channel_not_found`): reading again won't help. */
  | { kind: 'refused'; code: string }
  | { kind: 'failed' };

type TargetRead =
  | { kind: 'end'; step: WishBotActivationStep }
  | { kind: 'targetChanged' }
  | { kind: 'ok'; target: SevenTvEditorTarget; editorState: SevenTvEditorEntryState };

const CLOSE_LOCKED: ReadonlySet<WishBotActivationStepKind> = new Set([
  'preparing',
  'writing',
  'requesting',
  'reconciling',
]);

/**
 * The activation of the bot mode as a state machine (#488, plan 2.4 and 2.5), one instance per
 * dialog. It has no template: the dialog binds to `step`, `notice`, `actions` and `closeLocked`,
 * and hands in the pointer kind and whether a token is there.
 *
 * **Target.** The first read after the confirmation (`targeting`) pins the three ids (Twitch channel,
 * owner, bot) for the whole attempt. Any later read that shows another one, and a 409
 * `wish_bot_account_changed`, ends the attempt without a write: back to the consent, box cleared.
 *
 * **AK99.** The activation request goes out after a mutation 7TV confirmed (`created`), or without a
 * mutation after an editor read of this pass shows the bot as a usable editor or invitation. Once a
 * mutation of the pass failed or stayed unclear, nothing goes to the Api on its own: the flow reads
 * again and only a usable read offers "Jetzt prüfen". At most one request per pass; after an
 * ambiguous answer (status 0, timeout, any 5xx, any 4xx without a known code) it only reads (GET),
 * never sends again. A further request needs "Neu beginnen": new consent, new target, new editor
 * read, new claim.
 *
 * **Arbiter (AK106).** One claim of the run kind `editor` from `preparing` to the end of
 * `requesting`/`reconciling`, each phase with its deadline: the preparation claim, then the engine's
 * own `isRunning`, then the settlement claim. Every step that writes to 7TV or sends the request
 * runs through `preparing` again (busy check, deadline, fresh reads); every exit from that chain
 * releases the claim. `targeting`, the token step, the reads after a failure and the observation
 * hold none. Destroying the flow cancels the run and releases every claim.
 *
 * **Generations.** Every transition ends the current step's work (`stop`): its requests are
 * unsubscribed, its deadline cleared, the observation reader destroyed and a pending engine answer
 * dropped. An answer can therefore only ever act on the step that asked for it.
 *
 * **AK100.** The token goes to the editor service only; no call of the wish service carries it.
 */
export class WishBotActivationFlow {
  private readonly stepSignal = signal<WishBotActivationStep>({ kind: 'consent' });
  private readonly consentSignal = signal(false);
  private readonly noticeSignal = signal<WishBotActivationNotice | null>(null);
  private readonly targetSignal = signal<SevenTvEditorTarget | null>(null);

  private work = new Subscription();
  private deadline: ReturnType<typeof setTimeout> | undefined;
  private writeGeneration = 0;
  private engineRunning = false;
  private holdingPreparation = false;
  private holdingSettlement = false;
  private reader: WishBotStateReader | null = null;
  private wishChangeSubscription: Subscription | null = null;
  private windowTimer: ReturnType<typeof setTimeout> | undefined;
  private destroyed = false;

  /** The pass's last failure step once a mutation failed or stayed unclear; `null` before that. */
  private failure: HintStep | null = null;
  private requestSent = false;
  private invitationMayExist = false;
  private retryIntent: Intent = { path: 'write' };

  /** Where the activation stands. */
  readonly step: Signal<WishBotActivationStep> = this.stepSignal.asReadonly();
  /** Whether the consent box is ticked. */
  readonly consentChecked: Signal<boolean> = this.consentSignal.asReadonly();
  /** A note to show with the current step, `null` when there is none. */
  readonly notice: Signal<WishBotActivationNotice | null> = this.noticeSignal.asReadonly();
  /** The pinned target of this attempt, `null` before `targeting` pinned it. */
  readonly target: Signal<SevenTvEditorTarget | null> = this.targetSignal.asReadonly();
  /** The follow-up buttons the current step offers. */
  readonly actions: Signal<readonly WishBotActivationAction[]> = computed(() =>
    actionsOf(this.stepSignal()),
  );
  /** Closing is locked in the four steps that have a deadline. */
  readonly closeLocked: Signal<boolean> = computed(() => CLOSE_LOCKED.has(this.stepSignal().kind));
  /** The dialog's result: `true` only for `confirmed`. */
  readonly confirmed: Signal<boolean> = computed(() => this.stepSignal().kind === 'confirmed');

  constructor(
    private readonly options: WishBotActivationOptions,
    private readonly deps: WishBotActivationDeps,
  ) {}

  /** Ticks or clears the consent box; only on the consent step. */
  setConsent(checked: boolean): void {
    untracked(() => {
      if (this.destroyed || this.stepSignal().kind !== 'consent') {
        return;
      }
      this.consentSignal.set(checked);
    });
  }

  /** "Bestätigen": starts a pass. Checks the box itself: without it, nothing happens. */
  confirm(): void {
    untracked(() => {
      if (this.destroyed || this.stepSignal().kind !== 'consent' || !this.consentSignal()) {
        return;
      }
      this.failure = null;
      this.requestSent = false;
      this.invitationMayExist = false;
      this.retryIntent = { path: 'write' };
      this.noticeSignal.set(null);
      this.beginTargeting();
    });
  }

  /** The token step got a token: the write goes on through `preparing`. */
  tokenProvided(): void {
    untracked(() => {
      if (this.destroyed || this.stepSignal().kind !== 'token' || !this.options.hasToken()) {
        return;
      }
      this.noticeSignal.set(null);
      this.prepare({ path: 'write' });
    });
  }

  /** "Zurück" from the token step: back to the consent, the box stays ticked. */
  cancelToken(): void {
    untracked(() => {
      if (this.destroyed || this.stepSignal().kind !== 'token') {
        return;
      }
      this.stop();
      this.noticeSignal.set(null);
      this.targetSignal.set(null);
      this.stepSignal.set({ kind: 'consent' });
    });
  }

  /** "Erneut eintragen". */
  writeAgain(): void {
    this.act('writeAgain', () => this.prepare({ path: 'write' }));
  }

  /** "Jetzt prüfen". */
  checkNow(): void {
    this.act('checkNow', () => this.prepare({ path: 'check' }));
  }

  /** "Erneut lesen". */
  reread(): void {
    this.act('reread', () => {
      const step = this.stepSignal();
      if (this.targetSignal() === null) {
        this.beginTargeting();
        return;
      }
      if (this.failure !== null && (step.kind === 'writeFailed' || step.kind === 'skipped')) {
        this.readIntoFailure();
        return;
      }
      this.stop();
      this.stepSignal.set({ kind: 'rereading' });
      this.readAfterward();
    });
  }

  /** "Nochmal starten". */
  startAgain(): void {
    this.act('startAgain', () => this.prepare(this.retryIntent));
  }

  /** "Neu beginnen". */
  restart(): void {
    this.act('restart', () => {
      this.stop();
      this.consentSignal.set(false);
      this.noticeSignal.set(null);
      this.targetSignal.set(null);
      this.stepSignal.set({ kind: 'consent' });
    });
  }

  /** "Erneut prüfen": one read and a new window for the same stamp. */
  recheck(): void {
    this.act('recheck', () => {
      const step = this.stepSignal();
      if (step.kind !== 'unconfirmed') {
        return;
      }
      this.stepSignal.set({ kind: 'observing', requestedAtUtc: step.requestedAtUtc });
      this.openWindow(step.requestedAtUtc);
    });
  }

  /** Cancels the run, releases every claim and drops every answer still out. */
  destroy(): void {
    if (this.destroyed) {
      return;
    }
    this.destroyed = true;
    this.stop();
  }

  private act(action: WishBotActivationAction, run: () => void): void {
    untracked(() => {
      if (this.destroyed || !actionsOf(this.stepSignal()).includes(action)) {
        return;
      }
      run();
    });
  }

  // ---- targeting and reads without a claim -------------------------------------------------

  private beginTargeting(): void {
    this.stop();
    this.targetSignal.set(null);
    this.stepSignal.set({ kind: 'targeting' });
    this.work.add(
      this.readTarget(null).subscribe((read) => {
        if (read.kind === 'ok') {
          this.stop();
          this.targetSignal.set(read.target);
          this.route(read.editorState);
          return;
        }
        // `targetChanged` cannot arise without a pinned target.
        this.end(read.kind === 'end' ? read.step : notStarted('unreadable'));
      }),
    );
  }

  /** The automatic read after a failed mutation, and "Erneut lesen" on a failure step. */
  private readIntoFailure(): void {
    this.stop();
    this.failure = { ...(this.failure as HintStep), reread: 'reading' };
    this.stepSignal.set(this.failure);
    this.readAfterward();
  }

  /** One channel read and one editor read against the pinned target, no claim; then `route`. */
  private readAfterward(): void {
    this.work.add(
      this.readTarget(this.targetSignal()).subscribe((read) => {
        this.stop();
        if (read.kind === 'end') {
          this.stepSignal.set(read.step);
        } else if (read.kind === 'targetChanged') {
          this.toTargetChanged(false);
        } else {
          this.route(read.editorState);
        }
      }),
    );
  }

  /**
   * The way after a read without a claim (plan 2.4). Before any failure of the pass a usable read
   * takes the check path and an absent entry the write path, both through `preparing`; after one,
   * the read is only shown on the failure step, and only a click goes on.
   */
  private route(editorState: SevenTvEditorEntryState): void {
    if (this.failure !== null) {
      this.stepSignal.set(this.failureWith(editorState));
      return;
    }
    if (isUsable(editorState)) {
      this.prepare({ path: 'check' });
    } else if (editorState === 'absent') {
      if (this.options.coarsePointer()) {
        this.stepSignal.set({ kind: 'guidance', reason: 'absentCoarse' });
      } else if (this.options.hasToken()) {
        this.prepare({ path: 'write' });
      } else {
        this.stepSignal.set({ kind: 'token' });
      }
    } else {
      this.stepSignal.set({ kind: 'guidance', reason: editorState });
    }
  }

  // ---- preparing, writing ------------------------------------------------------------------

  /** Every write and every request starts here: busy check, claim, deadline, fresh reads. */
  private prepare(intent: Intent): void {
    // At most one request per pass, and never a target without consent: every way here comes after
    // `targeting` pinned one and before the request (both guards are unreachable otherwise).
    if (this.requestSent || this.targetSignal() === null) {
      return;
    }
    this.stop();
    this.retryIntent = intent;
    const arbiter = this.deps.arbiter;
    if (arbiter.activeRun() !== null || arbiter.foreignStartPending('editor')) {
      arbiter.noteRefusedStart('editor');
      this.stepSignal.set(notStarted('busy'));
      return;
    }
    this.holdingPreparation = true;
    this.deps.editorService.holdPreparation();
    this.stepSignal.set({ kind: 'preparing' });
    this.deadline = setTimeout(() => this.end(notStarted('timeout')), WISH_BOT_PREPARATION_MAX_MS);
    this.work.add(
      this.readTarget(this.targetSignal()).subscribe((read) => {
        if (read.kind === 'end') {
          this.end(read.step);
        } else if (read.kind === 'targetChanged') {
          this.toTargetChanged(false);
        } else {
          this.decidePrepared(read.editorState, intent);
        }
      }),
    );
  }

  private decidePrepared(editorState: SevenTvEditorEntryState, intent: Intent): void {
    const usable = isUsable(editorState);
    if (this.failure === null) {
      if (usable) {
        this.request('check', editorState);
      } else if (editorState === 'absent') {
        this.writeOrGuide();
      } else {
        this.end({ kind: 'guidance', reason: editorState });
      }
      return;
    }
    if (intent.path === 'check') {
      // "Jetzt prüfen" after a failure: only a usable fresh read sends; otherwise back to the hint.
      if (usable) {
        this.request('check', editorState);
      } else {
        this.end(this.failureWith(editorState));
      }
      return;
    }
    // "Erneut eintragen": the write path is forced; a present entry ends it without a write.
    if (editorState === 'absent') {
      this.writeOrGuide();
    } else if (editorState === 'unreadable') {
      this.end(
        this.newFailure({ kind: 'skipped', reason: 'stateUnreadable', reread: editorState }),
      );
    } else {
      this.end(this.newFailure({ kind: 'skipped', reason: 'editorPresent', reread: editorState }));
    }
  }

  private writeOrGuide(): void {
    if (this.options.coarsePointer()) {
      this.end({ kind: 'guidance', reason: 'absentCoarse' });
      return;
    }
    const target = this.targetSignal();
    const token = this.deps.tokenService.getToken();
    if (target === null || token === null || !this.options.hasToken()) {
      this.end({ kind: 'token' });
      return;
    }
    // The preparation's reads are done; its claim stays until the run holds the arbiter.
    this.endWork();
    const generation = ++this.writeGeneration;
    this.engineRunning = true;
    this.stepSignal.set({ kind: 'writing' });
    this.deadline = setTimeout(() => {
      if (generation === this.writeGeneration) {
        // `stop` cancels the run; the run's own `unknown` is dropped, this one stands in for it.
        this.onWriteEnd({ kind: 'unknown' });
      }
    }, WISH_BOT_WRITE_MAX_MS);
    this.deps.editorService.start({
      target,
      token,
      onEnd: (result) => {
        if (generation === this.writeGeneration) {
          this.onWriteEnd(result);
        }
      },
    });
    if (generation === this.writeGeneration) {
      // No gap: the engine's `isRunning` holds the arbiter from here.
      this.releasePreparation();
    }
  }

  private onWriteEnd(result: SevenTvEditorResult): void {
    this.stop();
    this.engineRunning = false;
    switch (result.kind) {
      case 'created':
        this.invitationMayExist = true;
        this.request('write', null);
        return;
      case 'lackingPrivileges':
      case 'unknown':
        this.invitationMayExist ||= result.kind === 'unknown';
        this.failure = {
          kind: 'writeFailed',
          result: result.kind,
          message: null,
          reread: 'reading',
        };
        this.readIntoFailure();
        return;
      case 'rejected':
        this.invitationMayExist = true;
        this.failure = {
          kind: 'writeFailed',
          result: 'rejected',
          message: result.message,
          reread: 'reading',
        };
        this.readIntoFailure();
        return;
      case 'tokenInvalid':
        this.failure = {
          kind: 'writeFailed',
          result: 'tokenInvalid',
          message: null,
          reread: 'reading',
        };
        this.noticeSignal.set({ kind: 'tokenInvalid' });
        this.stepSignal.set({ kind: 'token' });
        return;
      case 'throttled':
        this.stepSignal.set({ kind: 'throttled' });
        return;
      case 'notStarted':
        this.stepSignal.set(notStarted('busy'));
        return;
      case 'skipped':
        this.onWriteSkipped(result.reason, result.editorState);
        return;
    }
  }

  private onWriteSkipped(
    reason: Extract<SevenTvEditorResult, { kind: 'skipped' }>['reason'],
    editorState: SevenTvEditorEntryState | undefined,
  ): void {
    switch (reason) {
      case 'targetChanged':
        this.toTargetChanged(false);
        return;
      case 'tokenChanged':
        this.noticeSignal.set({ kind: 'tokenChanged' });
        this.stepSignal.set({ kind: 'token' });
        return;
      case 'botUnavailable':
        this.stepSignal.set({ kind: 'skipped', reason: 'botUnavailable', reread: null });
        return;
      case 'stateUnreadable':
        this.stepSignal.set(
          this.hintStep({ kind: 'skipped', reason: 'stateUnreadable', reread: 'unreadable' }),
        );
        return;
      case 'editorPresent': {
        const state = editorState ?? 'unreadable';
        if (this.failure === null && isUsable(state)) {
          // Nothing failed in this pass: the check path, as after the read after the confirmation.
          this.prepare({ path: 'check' });
          return;
        }
        this.stepSignal.set(
          this.hintStep({ kind: 'skipped', reason: 'editorPresent', reread: state }),
        );
        return;
      }
    }
  }

  // ---- requesting, reconciling -------------------------------------------------------------

  private request(path: 'write' | 'check', editorState: SevenTvEditorEntryState | null): void {
    const target = this.targetSignal() as SevenTvEditorTarget;
    this.endWork();
    this.holdingSettlement = true;
    this.deps.editorService.holdSettlement();
    this.releasePreparation();
    this.requestSent = true;
    this.stepSignal.set({ kind: 'requesting', path, editorState });
    this.deadline = setTimeout(
      () => this.end({ kind: 'unresolved', standing: 'unreadable', requestedAtUtc: null }),
      WISH_BOT_SETTLEMENT_MAX_MS,
    );
    this.work.add(
      this.deps.wishService
        .requestBotActivation(this.options.channelName, {
          expectedBotSevenTvUserId: target.botSevenTvUserId,
          expectedTwitchChannelId: target.twitchChannelId,
        })
        .pipe(timeout(WISH_BOT_ACTIVATION_REQUEST_TIMEOUT_MS))
        .subscribe({
          next: (body) => this.onAccepted(body),
          error: (error: unknown) => this.onRequestFailed(error),
        }),
    );
  }

  private onAccepted(body: unknown): void {
    if (!isAccepted(body)) {
      this.end({ kind: 'versionMismatch', invitationMayExist: true });
      return;
    }
    this.stop();
    this.stepSignal.set({ kind: 'observing', requestedAtUtc: body.activationRequestedAtUtc });
    this.openWindow(body.activationRequestedAtUtc);
  }

  private onRequestFailed(error: unknown): void {
    if (error instanceof HttpErrorResponse) {
      if (isWishVersionMismatch(error)) {
        this.end({ kind: 'versionMismatch', invitationMayExist: true });
        return;
      }
      const code = apiErrorCode(error);
      if (error.status === 409 && code === 'wish_bot_account_changed') {
        this.toTargetChanged(true);
        return;
      }
      if (error.status === 409 && code === 'wish_bot_already_active') {
        this.settleWithRead((read) => ({
          kind: 'alreadyActive',
          mode: read.kind === 'ok' ? read.channel.mode : null,
        }));
        return;
      }
      if (
        error.status >= 400 &&
        error.status < 500 &&
        code !== undefined &&
        KNOWN_API_ERROR_CODES.has(code)
      ) {
        this.end({
          kind: 'apiRejected',
          status: error.status,
          code,
          messageKey: apiErrorTranslationKey(error),
          invitationMayExist: this.invitationMayExist,
        });
        return;
      }
    }
    // Status 0, a timeout, any 5xx (with a code or not), any other 4xx: whether it landed is open.
    this.stepSignal.set({ kind: 'reconciling' });
    this.settleWithRead(unresolvedOf);
  }

  /** One read of the channel under the settlement claim and its deadline, then the end step. */
  private settleWithRead(endOf: (read: ChannelRead) => WishBotActivationStep): void {
    // The settlement deadline set at the request keeps running through this read.
    this.replaceWork();
    this.work.add(this.readChannel(false).subscribe((read) => this.end(endOf(read))));
  }

  // ---- observing ---------------------------------------------------------------------------

  private openWindow(requestedAtUtc: string): void {
    const reader: WishBotStateReader = new WishBotStateReader({
      read: (channel) => this.deps.wishService.getBot(channel),
      document: this.deps.document,
      onApplied: () => this.onObserved(reader, requestedAtUtc),
    });
    this.reader = reader;
    reader.setObserving(true);
    this.wishChangeSubscription = this.deps.wishChanges.subscribe(() => reader.refresh());
    this.windowTimer = setTimeout(() => {
      // An answer of a read still out belongs to an ended window: the reader is gone with it.
      this.endWindow();
      this.stepSignal.set({ kind: 'unconfirmed', requestedAtUtc });
    }, WISH_BOT_OBSERVE_WINDOW_MS);
    reader.watch(this.options.channelName);
  }

  private onObserved(reader: WishBotStateReader, requestedAtUtc: string): void {
    if (this.reader !== reader) {
      return;
    }
    if (reader.versionMismatch()) {
      this.end({ kind: 'versionMismatch', invitationMayExist: true });
      return;
    }
    const channel = reader.state();
    const target = this.targetSignal();
    if (channel === null || target === null) {
      return;
    }
    const decided = observedEnd(channel, requestedAtUtc, target);
    if (decided !== null) {
      this.end(decided);
    }
  }

  private endWindow(): void {
    clearTimeout(this.windowTimer);
    this.windowTimer = undefined;
    this.wishChangeSubscription?.unsubscribe();
    this.wishChangeSubscription = null;
    this.reader?.destroy();
    this.reader = null;
  }

  // ---- reads -------------------------------------------------------------------------------

  private readChannel(includeOwner: boolean): Observable<ChannelRead> {
    return this.deps.wishService.getBot(this.options.channelName, { includeOwner }).pipe(
      timeout(WISH_BOT_READ_TIMEOUT_MS),
      map((body): ChannelRead =>
        wishBotReadLacksMode(body) ? { kind: 'mismatch' } : { kind: 'ok', channel: body },
      ),
      catchError((error: unknown) => of(channelReadFailure(error))),
    );
  }

  /**
   * `GET …/wishes/bot?includeOwner=true`, then the editor read for the target (plan 2.5, "Ziel").
   * With `pinned` the ids are compared first; without it the answer's ids become the target. A
   * failed channel read counts as an unreadable editor state; a missing `mode` is a version
   * mismatch before anything goes to 7TV; a domain 404 ends the attempt (`channelRefused`).
   */
  private readTarget(pinned: SevenTvEditorTarget | null): Observable<TargetRead> {
    return this.readChannel(true).pipe(
      concatMap((read): Observable<TargetRead> => {
        if (read.kind === 'mismatch') {
          return of({
            kind: 'end',
            step: { kind: 'versionMismatch', invitationMayExist: this.invitationMayExist },
          });
        }
        if (read.kind === 'refused') {
          return of({ kind: 'end', step: notStarted('channelRefused', null, read.code) });
        }
        if (read.kind === 'failed') {
          return pinned === null
            ? of({ kind: 'end', step: notStarted('unreadable') })
            : of({ kind: 'ok', target: pinned, editorState: 'unreadable' });
        }
        const verdict = gate(read.channel, pinned, this.options.channelName);
        if (verdict.kind !== 'pass') {
          return of(verdict);
        }
        const { target } = verdict;
        return this.deps.editorService
          .readBotEditorState(target.botSevenTvUserId, target.ownerSevenTvUserId)
          .pipe(map((editorState): TargetRead => ({ kind: 'ok', target, editorState })));
      }),
    );
  }

  // ---- transitions -------------------------------------------------------------------------

  /** Ends the current step's work and claims, then shows `step`. */
  private end(step: WishBotActivationStep): void {
    this.stop();
    this.stepSignal.set(step);
  }

  private toTargetChanged(invitationMayExist: boolean): void {
    this.stop();
    this.consentSignal.set(false);
    this.targetSignal.set(null);
    this.noticeSignal.set({ kind: 'targetChanged', invitationMayExist });
    this.stepSignal.set({ kind: 'consent' });
  }

  /** The pass's failure step, showing `editorState` as what the last read found. */
  private failureWith(editorState: WishBotEditorReread): HintStep {
    this.failure = { ...(this.failure as HintStep), reread: editorState };
    return this.failure;
  }

  /** A skip of a forced write becomes the pass's failure step from now on. */
  private newFailure(step: HintStep): HintStep {
    this.failure = step;
    return step;
  }

  /** After a failure, every hint step is the failure step the next reads update. */
  private hintStep(step: HintStep): HintStep {
    return this.failure === null ? step : this.newFailure(step);
  }

  /** Unsubscribes the step's requests; deadline, claims and run stay. */
  private replaceWork(): void {
    this.work.unsubscribe();
    this.work = new Subscription();
  }

  /** Unsubscribes the step's requests and clears its deadline; claims and run stay. */
  private endWork(): void {
    this.replaceWork();
    clearTimeout(this.deadline);
    this.deadline = undefined;
  }

  /** Ends everything the current step has running: requests, deadline, run, claims, window. */
  private stop(): void {
    this.endWork();
    this.writeGeneration++;
    if (this.engineRunning) {
      this.engineRunning = false;
      this.deps.editorService.cancel();
    }
    this.releasePreparation();
    if (this.holdingSettlement) {
      this.holdingSettlement = false;
      this.deps.editorService.releaseSettlement();
    }
    this.endWindow();
  }

  private releasePreparation(): void {
    if (this.holdingPreparation) {
      this.holdingPreparation = false;
      this.deps.editorService.releasePreparation();
    }
  }
}

/** Creates a flow that is destroyed with the injecting scope; call from an injection context. */
export function createWishBotActivationFlow(
  options: WishBotActivationOptions,
): WishBotActivationFlow {
  const flow = new WishBotActivationFlow(options, {
    wishService: inject(WishService),
    editorService: inject(SevenTvEditorService),
    arbiter: inject(SevenTvRunArbiter),
    tokenService: inject(SevenTvTokenService),
    document: inject(DOCUMENT),
    wishChanges: liveReload(channelLiveUrl(options.channelName), {
      accept: [LIVE_EVENT_TYPES.wishChanged],
      debounceMs: LIVE_DEBOUNCE_MS,
    }),
  });
  inject(DestroyRef).onDestroy(() => flow.destroy());
  return flow;
}

function notStarted(
  reason: WishBotNotStartedReason,
  ownerLookup: WishBotOwnerLookup | null = null,
  code: string | null = null,
): WishBotActivationStep {
  return { kind: 'notStarted', reason, ownerLookup, code };
}

/** A failed channel read: another version, a domain 404 of this one, or just not readable. */
function channelReadFailure(error: unknown): ChannelRead {
  if (!(error instanceof HttpErrorResponse)) {
    return { kind: 'failed' };
  }
  if (isWishVersionMismatch(error)) {
    return { kind: 'mismatch' };
  }
  // `isWishVersionMismatch` took every 404 without a known code, so a code here is a known one.
  const code = apiErrorCode(error);
  return error.status === 404 && code !== undefined
    ? { kind: 'refused', code }
    : { kind: 'failed' };
}

function isUsable(state: SevenTvEditorEntryState): state is 'usableEditor' | 'usableInvitation' {
  return state === 'usableEditor' || state === 'usableInvitation';
}

/**
 * The decisions on a channel read before anything is written or requested (plan 2.5, `targeting`
 * and `preparing` step 2). With a pinned target a changed id comes first: a deviation never becomes
 * any other answer. An id the read cannot state (no bot, owner not looked up) is not a deviation;
 * the decisions below name it.
 */
function gate(
  channel: WishBotChannel,
  pinned: SevenTvEditorTarget | null,
  channelName: string,
):
  | { kind: 'pass'; target: SevenTvEditorTarget }
  | { kind: 'end'; step: WishBotActivationStep }
  | { kind: 'targetChanged' } {
  if (
    pinned !== null &&
    (channel.twitchChannelId !== pinned.twitchChannelId ||
      (channel.botSevenTvUserId !== null && channel.botSevenTvUserId !== pinned.botSevenTvUserId) ||
      (channel.ownerLookup === 'ok' && channel.ownerSevenTvUserId !== pinned.ownerSevenTvUserId))
  ) {
    return { kind: 'targetChanged' };
  }
  if (channel.enabled) {
    return { kind: 'end', step: { kind: 'alreadyActive', mode: channel.mode } };
  }
  if (channel.activationPending) {
    return {
      kind: 'end',
      step: { kind: 'requestOpen', requestedAtUtc: channel.activationRequestedAtUtc },
    };
  }
  if (!channel.available || channel.botSevenTvUserId === null) {
    return { kind: 'end', step: notStarted('botUnavailable') };
  }
  if (channel.canActivate === false) {
    return { kind: 'end', step: notStarted('forbidden') };
  }
  if (
    channel.ownerLookup !== 'ok' ||
    channel.ownerSevenTvUserId === null ||
    channel.twitchChannelId === null
  ) {
    return { kind: 'end', step: notStarted('ownerUnknown', channel.ownerLookup) };
  }
  return {
    kind: 'pass',
    target: pinned ?? {
      channelName,
      twitchChannelId: channel.twitchChannelId,
      ownerSevenTvUserId: channel.ownerSevenTvUserId,
      botSevenTvUserId: channel.botSevenTvUserId,
    },
  };
}

/** The 202 in the form this version expects; anything else is another version's answer. */
function isAccepted(body: unknown): body is WishBotActivationAccepted {
  return (
    typeof body === 'object' &&
    body !== null &&
    'activationPending' in body &&
    body.activationPending === true &&
    'activationRequestedAtUtc' in body &&
    typeof body.activationRequestedAtUtc === 'string' &&
    body.activationRequestedAtUtc !== ''
  );
}

function unresolvedOf(read: ChannelRead): WishBotActivationStep {
  if (read.kind !== 'ok') {
    return { kind: 'unresolved', standing: 'unreadable', requestedAtUtc: null };
  }
  const { channel } = read;
  if (channel.enabled) {
    return { kind: 'unresolved', standing: 'active', requestedAtUtc: null };
  }
  if (channel.activationPending) {
    return {
      kind: 'unresolved',
      standing: 'pending',
      requestedAtUtc: channel.activationRequestedAtUtc,
    };
  }
  return { kind: 'unresolved', standing: 'none', requestedAtUtc: null };
}

/**
 * The decision on one applied answer while the request stamped `requestedAtUtc` is observed (plan
 * 2.5, `observing`, in this order); `null` keeps watching. Stamps are compared as strings, never as
 * dates: Postgres keeps microseconds, a `Date` only milliseconds.
 */
function observedEnd(
  channel: WishBotChannel,
  requestedAtUtc: string,
  target: SevenTvEditorTarget,
): WishBotActivationStep | null {
  if (channel.activationPending) {
    return channel.activationRequestedAtUtc === requestedAtUtc ? null : { kind: 'replaced' };
  }
  if (channel.enabled) {
    if (
      channel.activatedAtUtc !== requestedAtUtc ||
      channel.twitchChannelId !== target.twitchChannelId
    ) {
      return { kind: 'supersededActive' };
    }
    if (channel.botSevenTvUserId !== target.botSevenTvUserId) {
      return { kind: 'confirmedFallback', reason: 'bot_account_changed' };
    }
    return channel.mode === 'bot'
      ? { kind: 'confirmed' }
      : { kind: 'confirmedFallback', reason: channel.suspendedReason };
  }
  if (channel.activationError !== null) {
    return { kind: 'activationFailed', reason: channel.activationError };
  }
  return { kind: 'withdrawn' };
}

/** The follow-up buttons of a step (plan 2.4 and the table "Folgeschritte" in 2.5). */
function actionsOf(step: WishBotActivationStep): readonly WishBotActivationAction[] {
  switch (step.kind) {
    case 'writeFailed':
    case 'skipped':
      return hintActions(step);
    case 'guidance':
      return ['reread'];
    case 'notStarted':
      if (step.reason === 'busy' || step.reason === 'timeout') {
        return ['startAgain'];
      }
      if (
        step.reason === 'unreadable' ||
        (step.reason === 'ownerUnknown' && step.ownerLookup === 'unavailable')
      ) {
        return ['reread'];
      }
      return ['restart'];
    case 'apiRejected':
      // The same request would get the same 403.
      return step.status === 403 ? [] : ['restart'];
    case 'throttled':
    case 'unresolved':
    case 'requestOpen':
    case 'supersededActive':
    case 'replaced':
    case 'withdrawn':
    case 'activationFailed':
      return ['restart'];
    case 'unconfirmed':
      return ['recheck'];
    default:
      return [];
  }
}

function hintActions(step: HintStep): readonly WishBotActivationAction[] {
  if (step.reread === 'reading') {
    return [];
  }
  if (step.reread !== null && isUsable(step.reread)) {
    return ['checkNow'];
  }
  if (step.reread === 'absent') {
    // After 7TV said the caller may not manage editors, a second write gets the same answer.
    return step.kind === 'writeFailed' && step.result === 'lackingPrivileges'
      ? ['reread']
      : ['writeAgain'];
  }
  return ['reread'];
}
