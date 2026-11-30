import { DIALOG_DATA, Dialog, DialogRef } from '@angular/cdk/dialog';
import { Location } from '@angular/common';
import {
  Component,
  ElementRef,
  InjectionToken,
  Injector,
  afterNextRender,
  computed,
  effect,
  inject,
  DestroyRef,
  untracked,
  viewChild,
} from '@angular/core';
import { TranslocoPipe, TranslocoService } from '@jsverse/transloco';
import { Observable, map } from 'rxjs';

import { SevenTvTokenService } from '../../core/seven-tv/seven-tv-token.service';
import {
  WishBotActivationAction,
  WishBotActivationFlow,
  WishBotActivationNotice,
  WishBotActivationOptions,
  WishBotActivationStep,
  WishBotEditorReread,
  createWishBotActivationFlow,
} from '../../core/wishes/wish-bot-activation';
import {
  WISH_BOT_ACTIVATION_ERRORS,
  WISH_BOT_SUSPENDED_REASONS,
} from '../../core/wishes/wish.model';
import { PointerModeService } from '../../core/pointer/pointer-mode.service';
import { SevenTvTokenInput } from '../../shared/seven-tv/seven-tv-token-input';
import { Button, ButtonVariant } from '../../shared/ui/button';
import { openAppDialog } from '../../shared/ui/dialog';
import { DialogShell } from '../../shared/ui/dialog-shell';

export interface WishBotActivateDialogData {
  /** Normalised. */
  channelName: string;
}

/**
 * How the dialog gets its flow. The default builds the real one in the dialog's injection context
 * (it is destroyed with the dialog); a spec swaps in a stand-in with writable signals.
 */
export const WISH_BOT_ACTIVATION_FLOW = new InjectionToken<
  (options: WishBotActivationOptions) => WishBotActivationFlow
>('WISH_BOT_ACTIVATION_FLOW', {
  providedIn: 'root',
  factory: () => createWishBotActivationFlow,
});

interface StatusLine {
  key: string;
  params?: Record<string, string>;
}

type GuidanceKind = 'absentCoarse' | 'needsRepair';

const KEY = 'wishes.bot.dialog';

const ACTION_LABELS: Record<WishBotActivationAction, string> = {
  writeAgain: `${KEY}.actions.writeAgain`,
  checkNow: `${KEY}.actions.checkNow`,
  reread: `${KEY}.actions.reread`,
  startAgain: `${KEY}.actions.startAgain`,
  restart: `${KEY}.actions.restart`,
  recheck: `${KEY}.actions.recheck`,
};

const ACTION_VARIANTS: Record<WishBotActivationAction, ButtonVariant> = {
  writeAgain: 'primary',
  checkNow: 'primary',
  startAgain: 'primary',
  recheck: 'primary',
  reread: 'neutral',
  restart: 'neutral',
};

function noticeLine(notice: WishBotActivationNotice): StatusLine {
  switch (notice.kind) {
    case 'targetChanged':
      return { key: `${KEY}.notice.targetChanged` };
    case 'tokenInvalid':
      return { key: `${KEY}.notice.tokenInvalid` };
    case 'tokenChanged':
      return { key: `${KEY}.notice.tokenChanged` };
  }
}

/** The one sentence the status line speaks for a step (the sr-only region and its visible twin). */
function statusLine(
  step: WishBotActivationStep,
  notice: WishBotActivationNotice | null,
  since: (stamp: string) => string,
): StatusLine | null {
  const line = (name: string, params?: Record<string, string>): StatusLine => ({
    key: `${KEY}.status.${name}`,
    params,
  });
  switch (step.kind) {
    case 'consent':
      return notice ? noticeLine(notice) : null;
    case 'token':
      return notice ? noticeLine(notice) : line('token');
    case 'targeting':
    case 'preparing':
    case 'writing':
    case 'requesting':
    case 'reconciling':
    case 'rereading':
    case 'observing':
    case 'throttled':
    case 'withdrawn':
    case 'replaced':
    case 'supersededActive':
    case 'confirmed':
    case 'versionMismatch':
      return line(step.kind);
    case 'guidance':
      return line(`guidance.${step.reason}`);
    case 'writeFailed':
      return step.result === 'rejected' && step.message
        ? line('writeFailed.rejected', { message: step.message })
        : line(`writeFailed.${step.result === 'rejected' ? 'rejectedNoText' : step.result}`);
    case 'skipped':
      return line(`skipped.${step.reason}`);
    case 'notStarted':
      if (step.reason === 'channelRefused') {
        // A known code of a current Api (`wishes_disabled`, `channel_not_found`), never a version skew.
        return step.code ? { key: `errors.api.${step.code}` } : line('notStarted.channelRefused');
      }
      if (step.reason === 'ownerUnknown') {
        return line(
          `notStarted.ownerUnknown.${step.ownerLookup === 'none' ? 'none' : 'unavailable'}`,
        );
      }
      return line(`notStarted.${step.reason}`);
    case 'alreadyActive':
      return line(
        `alreadyActive.${step.mode === 'bot' || step.mode === 'fallback' ? step.mode : 'other'}`,
      );
    case 'requestOpen':
      return step.requestedAtUtc
        ? line('requestOpenSince', { since: since(step.requestedAtUtc) })
        : line('requestOpen');
    case 'apiRejected':
      return { key: step.messageKey };
    case 'unresolved':
      return line(`unresolved.${step.standing}`);
    case 'confirmedFallback': {
      const known = (WISH_BOT_SUSPENDED_REASONS as readonly string[]).includes(step.reason ?? '');
      return line(
        `confirmedFallback.${step.reason === null ? 'none' : known ? step.reason : 'other'}`,
      );
    }
    case 'activationFailed': {
      const known = (WISH_BOT_ACTIVATION_ERRORS as readonly string[]).includes(step.reason);
      return line(`activationFailed.${known ? step.reason : 'other'}`);
    }
    case 'unconfirmed':
      return line('unconfirmed');
  }
}

function rereadOf(step: WishBotActivationStep): WishBotEditorReread | null {
  return step.kind === 'writeFailed' || step.kind === 'skipped' ? step.reread : null;
}

/**
 * "Bot-Modus aktivieren" (#488, plan 2.9): consent with the three statements, the 7TV token as a
 * step inside this one dialog, the progress, and the end states, all driven by
 * `WishBotActivationFlow`. The dialog renders the step and offers exactly the buttons the flow lists
 * (`actions`); every decision (what is sent, when, and what the answer means) is the flow's.
 *
 * One dialog, one heading: the token step is part of it, so the shell's fixed title id stays unique
 * and the accessible name is the same in every step. Closing is locked while the flow holds a
 * deadline step (`closeLocked`): Escape, the backdrop, the sheet drag and "Abbrechen" all give way.
 * The result is `true` only for `confirmed` (see `openWishBotActivateDialog`).
 */
@Component({
  selector: 'app-wish-bot-activate-dialog',
  imports: [Button, DialogShell, SevenTvTokenInput, TranslocoPipe],
  template: `
    <app-dialog-shell [dialogTitle]="'wishes.bot.dialog.title' | transloco">
      <!-- Permanently mounted so a change is announced (§4.5); the visible twin is aria-hidden. -->
      <p #statusLine role="status" tabindex="-1" class="sr-only">
        @if (status(); as line) {
          {{ line.key | transloco: line.params }}
        }
        @if (rereadKey(); as key) {
          {{ key | transloco }}
        }
        @if (invitationNote()) {
          {{ 'wishes.bot.dialog.invitationMayExist' | transloco }}
        }
        @if (showReload()) {
          {{ 'wishes.bot.reload' | transloco }}
        }
      </p>

      @if (status(); as line) {
        <p aria-hidden="true" class="text-sm text-fg-body">
          {{ line.key | transloco: line.params }}
        </p>
      }

      @switch (step().kind) {
        @case ('consent') {
          <p class="text-sm font-medium text-fg-body" data-testid="wish-bot-dialog-channel">
            {{ 'wishes.bot.dialog.channel' | transloco: { name: data.channelName } }}
          </p>
          <p class="text-sm text-fg-secondary">{{ 'wishes.bot.dialog.intro' | transloco }}</p>
          <ul class="list-disc space-y-1 pl-5 text-sm text-fg-body">
            <li data-statement="removes">
              {{ 'wishes.bot.dialog.statement.removes' | transloco }}
            </li>
            <li data-statement="mods">{{ 'wishes.bot.dialog.statement.mods' | transloco }}</li>
            <li data-statement="off">{{ 'wishes.bot.dialog.statement.off' | transloco }}</li>
          </ul>
          <label class="flex items-start gap-2 text-sm text-fg-body">
            <input
              #consentBox
              type="checkbox"
              class="mt-0.5 h-4 w-4 accent-accent-solid"
              [checked]="flow.consentChecked()"
              (change)="flow.setConsent($any($event.target).checked)"
            />
            <span>{{ 'wishes.bot.dialog.consent.label' | transloco }}</span>
          </label>
        }
        @case ('token') {
          <h3 #stepHeading tabindex="-1" class="text-base font-semibold text-fg">
            {{ 'wishes.bot.dialog.token.heading' | transloco }}
          </h3>
          <p class="text-sm text-fg-secondary">{{ 'wishes.bot.dialog.token.hint' | transloco }}</p>
          <app-seven-tv-token-input />
        }
      }

      @if (rereadKey(); as key) {
        <p aria-hidden="true" class="text-sm text-fg-secondary">{{ key | transloco }}</p>
      }

      @if (guidance(); as kind) {
        <ol class="list-decimal space-y-1 pl-5 text-sm text-fg-body">
          @for (n of guidanceSteps(kind); track n) {
            <li>{{ 'wishes.bot.dialog.guidance.' + kind + '.step' + n | transloco }}</li>
          }
        </ol>
        @if (profileUrl(); as url) {
          <a
            [href]="url"
            target="_blank"
            rel="noopener"
            class="inline-flex min-h-6 items-center self-start text-sm text-fg-secondary underline decoration-border-strong underline-offset-2 transition hover:text-fg hover:decoration-accent"
            >{{ 'wishes.bot.dialog.guidance.openProfile' | transloco
            }}<span class="sr-only"> {{ 'common.opensInNewTab' | transloco }}</span></a
          >
        }
      }

      @if (showReload()) {
        <p aria-hidden="true" class="text-sm text-fg-secondary">
          {{ 'wishes.bot.reload' | transloco }}
        </p>
      }

      @if (invitationNote()) {
        <p aria-hidden="true" class="text-sm text-fg-secondary">
          {{ 'wishes.bot.dialog.invitationMayExist' | transloco }}
        </p>
      }

      @if (step().kind === 'consent' && !flow.consentChecked()) {
        <p dialog-actions id="wish-bot-consent-missing" class="mr-auto text-xs text-fg-muted">
          {{ 'wishes.bot.dialog.consent.missing' | transloco }}
        </p>
      }
      <button
        dialog-actions
        type="button"
        appButton="outline"
        buttonSize="lg"
        [disabled]="flow.closeLocked()"
        (click)="close()"
      >
        {{ (cancellable() ? 'common.cancel' : 'common.close') | transloco }}
      </button>
      @if (step().kind === 'token') {
        <button
          dialog-actions
          type="button"
          appButton="neutral"
          buttonSize="lg"
          (click)="flow.cancelToken()"
        >
          {{ 'wishes.bot.dialog.back' | transloco }}
        </button>
      }
      @if (step().kind === 'consent') {
        <button
          dialog-actions
          type="button"
          appButton="primary"
          buttonSize="lg"
          [attr.aria-disabled]="flow.consentChecked() ? null : 'true'"
          [attr.aria-describedby]="flow.consentChecked() ? null : 'wish-bot-consent-missing'"
          (click)="confirm()"
        >
          {{ 'wishes.bot.dialog.confirm' | transloco }}
        </button>
      }
      @for (action of flow.actions(); track action) {
        <button
          dialog-actions
          data-step-action
          type="button"
          buttonSize="lg"
          [appButton]="actionVariant(action)"
          (click)="run(action)"
        >
          {{ actionLabel(action) | transloco }}
        </button>
      }
    </app-dialog-shell>
  `,
})
export class WishBotActivateDialog {
  protected readonly data = inject<WishBotActivateDialogData>(DIALOG_DATA);
  protected readonly dialogRef = inject<DialogRef<boolean>>(DialogRef);

  private readonly location = inject(Location);
  private readonly pointerMode = inject(PointerModeService);
  private readonly tokenService = inject(SevenTvTokenService);

  protected readonly flow = inject(WISH_BOT_ACTIVATION_FLOW)({
    channelName: this.data.channelName,
    coarsePointer: () => this.pointerMode.isCoarse(),
    hasToken: () => this.tokenService.hasToken(),
  });
  private readonly transloco = inject(TranslocoService);
  private readonly injector = inject(Injector);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly statusElement = viewChild<ElementRef<HTMLElement>>('statusLine');
  private readonly stepHeading = viewChild<ElementRef<HTMLElement>>('stepHeading');
  private readonly consentBox = viewChild<ElementRef<HTMLInputElement>>('consentBox');

  protected readonly step = this.flow.step;

  protected readonly status = computed(() =>
    statusLine(this.flow.step(), this.flow.notice(), (stamp) => this.formatSince(stamp)),
  );

  /** "Abbrechen" before anything is sent (consent, token step); "Schließen" once there is an outcome. */
  protected readonly cancellable = computed(() => {
    const kind = this.flow.step().kind;
    return kind === 'consent' || kind === 'token';
  });

  /** What a hint step's re-read showed, as text; `needsRepair` is the repair guidance instead. */
  protected readonly rereadKey = computed(() => {
    const step = this.flow.step();
    const reread = rereadOf(step);
    if (reread === null || reread === 'needsRepair') {
      return null;
    }
    if (reread === 'absent' && step.kind === 'writeFailed' && step.result === 'lackingPrivileges') {
      return `${KEY}.reread.absentNoWrite`;
    }
    return `${KEY}.reread.${reread}`;
  });

  protected readonly guidance = computed<GuidanceKind | null>(() => {
    const step = this.flow.step();
    if (step.kind === 'guidance') {
      return step.reason === 'unreadable' ? null : step.reason;
    }
    return rereadOf(step) === 'needsRepair' ? 'needsRepair' : null;
  });

  protected readonly profileUrl = computed(() => {
    const id = this.flow.target()?.botSevenTvUserId;
    return id ? `https://7tv.app/users/${encodeURIComponent(id)}` : null;
  });

  protected readonly showReload = computed(() => this.flow.step().kind === 'versionMismatch');

  /** An invitation to the bot may stand in 7TV although nothing is activated (plan 2.5). */
  protected readonly invitationNote = computed(() => {
    const step = this.flow.step();
    const notice = this.flow.notice();
    if (step.kind === 'apiRejected' || step.kind === 'versionMismatch') {
      return step.invitationMayExist;
    }
    return notice?.kind === 'targetChanged' && notice.invitationMayExist;
  });

  constructor() {
    // Browser back (popstate) with `closeOnNavigation: false`: close at once when nothing is in
    // flight; in a locked step remember it and close as soon as the flow is back at consent or token.
    let leftWhileLocked = false;
    const unsubscribe = this.location.subscribe(() => {
      if (this.flow.closeLocked()) {
        leftWhileLocked = true;
        return;
      }
      this.dialogRef.close(false);
    });
    inject(DestroyRef).onDestroy(() => unsubscribe.unsubscribe());
    effect(() => {
      const kind = this.flow.step().kind;
      const locked = this.flow.closeLocked();
      if (leftWhileLocked && !locked && (kind === 'consent' || kind === 'token')) {
        leftWhileLocked = false;
        untracked(() => this.dialogRef.close(false));
      }
    });

    // Closing is locked while the flow holds a deadline step. Escape, the backdrop and the sheet drag
    // read `disableClose` at the moment they fire, so it is a live read of the flow's signal rather
    // than a copy an effect refreshes later: between a step entering a locked state and the next
    // change detection there is no window in which a close gets through.
    Object.defineProperty(this.dialogRef, 'disableClose', {
      configurable: true,
      get: () => this.flow.closeLocked(),
      set: () => undefined,
    });

    // The token step ends when a token is stored: the flow goes on through `preparing`.
    effect(() => {
      if (this.flow.step().kind === 'token' && this.tokenService.hasToken()) {
        untracked(() => this.flow.tokenProvided());
      }
    });

    // A step change moves focus (plan 2.9): to the heading or the box on the token and consent step;
    // otherwise only when the element that had it went with its step, then to the first follow-up
    // button, or to the status line when the step offers none.
    let lastKind = this.flow.step().kind;
    effect(() => {
      const kind = this.flow.step().kind;
      this.flow.actions();
      const entered = kind !== lastKind;
      lastKind = kind;
      afterNextRender(() => this.settleFocus(kind, entered), { injector: this.injector });
    });
  }

  /** Whether the activation was confirmed; the opener's answer for every way of closing. */
  isConfirmed(): boolean {
    return this.flow.confirmed();
  }

  protected actionLabel(action: WishBotActivationAction): string {
    return ACTION_LABELS[action];
  }

  protected actionVariant(action: WishBotActivationAction): ButtonVariant {
    return ACTION_VARIANTS[action];
  }

  protected guidanceSteps(kind: GuidanceKind): number[] {
    return kind === 'absentCoarse' ? [1, 2, 3] : [1, 2];
  }

  /** `aria-disabled` alone stops neither a click nor Enter or Space, so the handler checks the box itself. */
  protected confirm(): void {
    if (!this.flow.consentChecked()) {
      return;
    }
    this.flow.confirm();
  }

  protected run(action: WishBotActivationAction): void {
    switch (action) {
      case 'writeAgain':
        this.flow.writeAgain();
        return;
      case 'checkNow':
        this.flow.checkNow();
        return;
      case 'reread':
        this.flow.reread();
        return;
      case 'startAgain':
        this.flow.startAgain();
        return;
      case 'restart':
        this.flow.restart();
        return;
      case 'recheck':
        this.flow.recheck();
        return;
    }
  }

  protected close(): void {
    if (this.flow.closeLocked()) {
      return;
    }
    this.dialogRef.close(this.flow.confirmed());
  }

  private settleFocus(kind: string, entered: boolean): void {
    if (entered && (kind === 'token' || kind === 'consent')) {
      (kind === 'token' ? this.stepHeading() : this.consentBox())?.nativeElement.focus();
      return;
    }
    const host = this.host.nativeElement;
    const active = document.activeElement;
    const kept =
      active instanceof HTMLElement &&
      active !== document.body &&
      host.contains(active) &&
      !(active instanceof HTMLButtonElement && active.disabled);
    if (kept) {
      return;
    }
    const next =
      host.querySelector<HTMLElement>('[data-step-action]') ?? this.statusElement()?.nativeElement;
    next?.focus();
  }

  private formatSince(stamp: string): string {
    const date = new Date(stamp);
    if (Number.isNaN(date.getTime())) {
      return stamp;
    }
    return new Intl.DateTimeFormat(this.transloco.getActiveLang(), {
      dateStyle: 'medium',
      timeStyle: 'short',
    }).format(date);
  }
}

/**
 * Opens the dialog; the answer is `true` once the flow reached `confirmed`, however the dialog is
 * closed (button, Escape, backdrop), and `false` for every other way out. The section reads the
 * channel again after any close, whatever this says.
 */
export function openWishBotActivateDialog(
  dialog: Dialog,
  data: WishBotActivateDialogData,
): Observable<boolean> {
  const ref = openAppDialog<boolean, WishBotActivateDialogData>(dialog, WishBotActivateDialog, {
    data,
    // Browser back must not close the dialog in a locked step.
    closeOnNavigation: false,
  });
  // The CDK clears `componentInstance` on close, so keep the instance from now.
  const instance = ref.componentInstance as WishBotActivateDialog | null;
  return ref.closed.pipe(map((result) => result === true || instance?.isConfirmed() === true));
}
