import { Dialog } from '@angular/cdk/dialog';
import { NgTemplateOutlet } from '@angular/common';
import { HttpErrorResponse } from '@angular/common/http';
import { Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { TranslocoPipe, TranslocoService } from '@jsverse/transloco';

import { apiErrorCode, GENERIC_ERROR_TRANSLATION_KEY } from '../../core/i18n/api-error';
import { channelLiveUrl, LIVE_EVENT_TYPES } from '../../core/live/live-event.model';
import { liveReload } from '../../core/live/live-reload';
import { createWishBotStateReader } from '../../core/wishes/wish-bot-state-reader';
import { wishErrorKey } from '../../core/wishes/wish-error';
import { isWishVersionMismatch } from '../../core/wishes/wish-version-mismatch';
import {
  WISH_BOT_ACTIVATION_ERRORS,
  WISH_BOT_SUSPENDED_REASONS,
  type WishBotChannel,
} from '../../core/wishes/wish.model';
import { WishService } from '../../core/wishes/wish.service';
import { Button } from '../../shared/ui/button';
import { openConfirmDialog } from '../../shared/ui/confirm-dialog';
import { NoticeBanner } from '../../shared/ui/notice-banner';
import { openWishBotActivateDialog } from '../wishes/wish-bot-activate-dialog';

/** Same burst window the other live-reloading sections use. */
const RELOAD_DEBOUNCE_MS = 500;
/** UI-Designsprache §4.5: an acknowledgement fades after this long. */
const FEEDBACK_MS = 4000;

/** What the block shows (plan 2.6). */
export type WishBotView =
  'hidden' | 'stale' | 'unavailable' | 'off' | 'notAllowed' | 'pending' | 'active' | 'fallback';

/** The view of a read, from the answer and the permissions' `wishBotModeAvailable` (plan 2.6 table). */
export function wishBotView(
  state: WishBotChannel | null,
  versionMismatch: boolean,
  botModeAvailable: boolean,
): WishBotView {
  if (versionMismatch) {
    return 'stale';
  }
  if (state === null) {
    return 'hidden';
  }
  if (state.mode === 'bot') {
    return 'active';
  }
  if (state.mode === 'fallback') {
    return 'fallback';
  }
  if (state.activationPending) {
    return 'pending';
  }
  if (!state.available && (state.listed || botModeAvailable)) {
    return 'unavailable';
  }
  if (state.listed || botModeAvailable) {
    return state.canActivate === false ? 'notAllowed' : 'off';
  }
  // A stored reason still deserves its sentence, without a button.
  return state.activationError !== null ? 'unavailable' : 'hidden';
}

/**
 * "Bot-Modus" inside the wishes block of the settings tab (K5 #488, plan 2.6): the state of the
 * channel's bot mode, the entry to the activation dialog, withdrawing a pending request through the
 * new route only, and the switch-off after a confirmation (only for whoever `canDeactivate`). The
 * state comes from a sequenced reader, so a late "pending" answer cannot undo a withdrawal.
 */
@Component({
  selector: 'app-wish-bot-section',
  imports: [Button, NgTemplateOutlet, NoticeBanner, TranslocoPipe],
  host: { class: 'flex flex-col gap-2' },
  template: `
    <!-- Permanently mounted (§4.5): the acknowledgements arrive while the block stays; the visible
         twin is aria-hidden. -->
    <p class="sr-only" role="status">
      @if (notice(); as said) {
        {{ said | transloco }}
      }
    </p>

    @if (view() !== 'hidden') {
      <h4 class="text-[11px] font-semibold tracking-[0.13em] text-fg-secondary uppercase">
        {{ 'wishes.bot.title' | transloco }}
      </h4>

      @if (view() === 'stale') {
        <p class="text-sm text-fg-muted">{{ 'wishes.bot.reload' | transloco }}</p>
      } @else {
        @if (notice(); as said) {
          <p class="text-sm text-fg-secondary" aria-hidden="true">{{ said | transloco }}</p>
        }
        @if (errorKey(); as key) {
          <app-notice-banner variant="error">{{ key | transloco }}</app-notice-banner>
        }

        @switch (view()) {
          @case ('unavailable') {
            @if (activationErrorKey(); as key) {
              <p class="text-sm text-fg-secondary">{{ key | transloco }}</p>
            }
            <p class="text-sm text-fg-muted">{{ 'wishes.bot.unavailable' | transloco }}</p>
          }
          @case ('off') {
            @if (activationErrorKey(); as key) {
              <p class="text-sm text-fg-secondary">{{ key | transloco }}</p>
            }
            <p class="text-sm text-fg-secondary">{{ 'wishes.bot.intro' | transloco }}</p>
            <div>
              <button
                type="button"
                appButton="outline"
                [attr.aria-disabled]="busy() ? 'true' : null"
                (click)="activate()"
              >
                {{ 'wishes.bot.activate' | transloco }}
              </button>
            </div>
          }
          @case ('notAllowed') {
            @if (activationErrorKey(); as key) {
              <p class="text-sm text-fg-secondary">{{ key | transloco }}</p>
            }
            <p class="text-sm text-fg-secondary">{{ 'wishes.bot.state.off' | transloco }}</p>
            <p class="text-sm text-fg-muted">{{ 'wishes.bot.cannotActivate' | transloco }}</p>
          }
          @case ('pending') {
            <p class="text-sm text-fg-secondary">{{ 'wishes.bot.state.pending' | transloco }}</p>
            @if (requestedSince(); as since) {
              <p class="text-sm text-fg-muted">
                {{ 'wishes.bot.state.pendingSince' | transloco: { since: since } }}
              </p>
            }
            <div class="flex flex-wrap items-center gap-3">
              <button type="button" appButton="outline" [disabled]="busy()" (click)="recheck()">
                {{ 'wishes.bot.recheck' | transloco }}
              </button>
              <button type="button" appButton="outline" [disabled]="busy()" (click)="withdraw()">
                {{ 'wishes.bot.withdraw' | transloco }}
              </button>
            </div>
          }
          @case ('active') {
            <p class="text-sm text-fg-secondary">{{ 'wishes.bot.state.active' | transloco }}</p>
            <ng-container *ngTemplateOutlet="meta" />
            <ng-container *ngTemplateOutlet="deactivation" />
          }
          @case ('fallback') {
            <p class="text-sm text-fg-secondary">{{ suspendedKey() | transloco }}</p>
            <p class="text-sm text-fg-muted">{{ 'wishes.bot.state.fallback' | transloco }}</p>
            <ng-container *ngTemplateOutlet="meta" />
            <ng-container *ngTemplateOutlet="deactivation" />
          }
        }
      }
    }

    <ng-template #meta>
      @if (activatedSince(); as since) {
        <p class="text-sm text-fg-muted">
          {{ 'wishes.bot.state.activeSince' | transloco: { since: since } }}
        </p>
      }
      @if (state()?.activatedByLogin; as login) {
        <p class="text-sm text-fg-muted">
          {{ 'wishes.bot.activatedBy' | transloco: { login: login } }}
        </p>
      }
    </ng-template>

    <ng-template #deactivation>
      @if (restricted()) {
        <p class="text-sm text-fg-muted">{{ 'wishes.bot.state.restricted' | transloco }}</p>
      } @else if (state()?.canDeactivate) {
        <div>
          <button type="button" appButton="danger" [disabled]="busy()" (click)="deactivate()">
            {{ 'wishes.bot.deactivate' | transloco }}
          </button>
        </div>
      }
    </ng-template>
  `,
})
export class WishBotSection {
  readonly channelName = input.required<string>();
  /** `wishBotModeAvailable` of `/permissions`. */
  readonly botModeAvailable = input(false);

  private readonly wishService = inject(WishService);
  private readonly dialog = inject(Dialog);
  private readonly transloco = inject(TranslocoService);

  private readonly reader = createWishBotStateReader({
    read: (channel) => this.wishService.getBot(channel),
  });

  protected readonly state = this.reader.state;
  /** A write answered 404/405 without a domain code: the Api is another version (plan 2.12). */
  private readonly staleWrite = signal(false);
  protected readonly busy = signal(false);
  protected readonly notice = signal<string | null>(null);
  protected readonly errorKey = signal<string | null>(null);
  /** A switch-off answered 403: the control stays away whatever the next read says. */
  private readonly restrictedAt = signal<string | null | undefined>(undefined);
  /** Sticky only for the activation it answered about: a new activation or leaving bot/fallback clears it. */
  protected readonly restricted = computed(() => {
    const at = this.restrictedAt();
    const state = this.state();
    return (
      at !== undefined &&
      state !== null &&
      (state.mode === 'bot' || state.mode === 'fallback') &&
      state.activatedAtUtc === at
    );
  });

  protected readonly view = computed(() =>
    wishBotView(
      this.state(),
      this.reader.versionMismatch() || this.staleWrite(),
      this.botModeAvailable(),
    ),
  );

  protected readonly requestedSince = computed(() =>
    this.formatStamp(this.state()?.activationRequestedAtUtc ?? null),
  );
  protected readonly activatedSince = computed(() =>
    this.formatStamp(this.state()?.activatedAtUtc ?? null),
  );

  protected readonly activationErrorKey = computed(() => {
    const error = this.state()?.activationError ?? null;
    if (error === null) {
      return null;
    }
    return `wishes.bot.activationError.${(WISH_BOT_ACTIVATION_ERRORS as readonly string[]).includes(error) ? error : 'other'}`;
  });

  protected readonly suspendedKey = computed(() => {
    const reason = this.state()?.suspendedReason ?? null;
    if (reason === null) {
      return 'wishes.bot.suspended.none';
    }
    return `wishes.bot.suspended.${(WISH_BOT_SUSPENDED_REASONS as readonly string[]).includes(reason) ? reason : 'other'}`;
  });

  private noticeTimer: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    effect((onCleanup) => {
      const channel = this.channelName();
      untracked(() => {
        this.staleWrite.set(false);
        this.busy.set(false);
        this.notice.set(null);
        this.errorKey.set(null);
        this.restrictedAt.set(undefined);
        this.reader.watch(channel);
      });
      onCleanup(() => this.clearNoticeTimer());
    });

    liveReload(
      computed(() => channelLiveUrl(this.channelName())),
      { accept: [LIVE_EVENT_TYPES.wishChanged], debounceMs: RELOAD_DEBOUNCE_MS },
    ).subscribe(() => this.reader.refresh());
  }

  /** Reads only; nothing is written. */
  protected recheck(): void {
    this.reader.refresh();
  }

  protected activate(): void {
    if (this.busy()) {
      return;
    }
    const channel = this.channelName();
    this.begin();
    openWishBotActivateDialog(this.dialog, { channelName: channel }).subscribe(() => {
      if (channel === this.channelName()) {
        this.busy.set(false);
        this.reader.commandSettled();
      }
    });
  }

  /** The new route with the stamp that is shown; never the K4 `DELETE …/wishes/bot`. */
  protected withdraw(): void {
    const stamp = this.state()?.activationRequestedAtUtc ?? null;
    if (this.busy() || this.view() !== 'pending' || stamp === null) {
      return;
    }
    const channel = this.channelName();
    this.begin();
    this.wishService.withdrawBotRequest(channel, stamp).subscribe({
      next: () => this.finish(channel, 'wishes.bot.saved.withdrawn'),
      error: (error: HttpErrorResponse) => {
        if (channel !== this.channelName()) {
          return;
        }
        const code = apiErrorCode(error);
        if (code === 'wish_bot_already_active') {
          this.finish(channel, 'wishes.bot.saved.alreadyActive');
        } else if (code === 'wish_state_conflict') {
          this.finish(channel, 'wishes.bot.saved.conflict');
        } else if (isWishVersionMismatch(error)) {
          this.staleWrite.set(true);
          this.busy.set(false);
        } else {
          this.fail(error);
        }
      },
    });
  }

  protected deactivate(): void {
    if (this.busy() || !this.state()?.canDeactivate) {
      return;
    }
    const channel = this.channelName();
    openConfirmDialog(this.dialog, {
      message: this.transloco.translate('wishes.bot.deactivateConfirm.message'),
      confirmLabel: this.transloco.translate('wishes.bot.deactivate'),
    }).closed.subscribe((confirmed) => {
      if (confirmed !== true || channel !== this.channelName() || this.busy()) {
        return;
      }
      this.begin();
      this.wishService.deactivateBot(channel).subscribe({
        next: () => this.finish(channel, 'wishes.bot.saved.deactivated'),
        error: (error: HttpErrorResponse) => {
          if (channel !== this.channelName()) {
            return;
          }
          if (apiErrorCode(error) === 'wish_settings_restricted') {
            this.restrictedAt.set(this.state()?.activatedAtUtc ?? null);
            this.busy.set(false);
            this.reader.commandSettled();
          } else if (isWishVersionMismatch(error)) {
            this.staleWrite.set(true);
            this.busy.set(false);
          } else {
            this.fail(error);
          }
        },
      });
    });
  }

  private begin(): void {
    this.busy.set(true);
    this.errorKey.set(null);
    this.clearNoticeTimer();
    this.notice.set(null);
  }

  private finish(channel: string, noticeKey: string): void {
    if (channel !== this.channelName()) {
      return;
    }
    this.busy.set(false);
    this.reader.commandSettled();
    this.notice.set(noticeKey);
    this.clearNoticeTimer();
    this.noticeTimer = setTimeout(() => this.notice.set(null), FEEDBACK_MS);
  }

  /** Any other failure: say so and read again, so the buttons follow the real rights. */
  private fail(error: HttpErrorResponse): void {
    this.busy.set(false);
    this.errorKey.set(
      error.status === 0 ? GENERIC_ERROR_TRANSLATION_KEY : wishErrorKey(error, 'action'),
    );
    this.reader.commandSettled();
  }

  private formatStamp(stamp: string | null): string | null {
    if (stamp === null) {
      return null;
    }
    const date = new Date(stamp);
    if (Number.isNaN(date.getTime())) {
      return stamp;
    }
    return new Intl.DateTimeFormat(this.transloco.getActiveLang(), {
      dateStyle: 'medium',
      timeStyle: 'short',
    }).format(date);
  }

  private clearNoticeTimer(): void {
    if (this.noticeTimer !== null) {
      clearTimeout(this.noticeTimer);
      this.noticeTimer = null;
    }
  }
}
