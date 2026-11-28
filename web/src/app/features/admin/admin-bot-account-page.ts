import { Dialog } from '@angular/cdk/dialog';
import { HttpErrorResponse } from '@angular/common/http';
import { Component, computed, inject, signal } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { TranslocoPipe, TranslocoService } from '@jsverse/transloco';
import { Observable } from 'rxjs';

import { AdminService } from '../../core/admin/admin.service';
import { apiErrorTranslationKey } from '../../core/i18n/api-error';
import { LanguageService } from '../../core/i18n/language.service';
import { toLocale } from '../../core/i18n/locale';
import { Button } from '../../shared/ui/button';
import { ConfirmDialogData, openConfirmDialog } from '../../shared/ui/confirm-dialog';
import { NoticeBanner } from '../../shared/ui/notice-banner';
import { SkeletonRows } from '../../shared/ui/skeleton-rows';
import { StateDot } from '../../shared/ui/state-dot';
import {
  TypedConfirmDialogData,
  openTypedConfirmDialog,
} from '../../shared/ui/typed-confirm-dialog';
import {
  BOT_RENEWER_SECRET_REVOKE_CONFIRM_TEXT,
  BOT_TOKEN_DELETE_CONFIRM_TEXT,
  botCredentialVerification,
  botTokenExpiryNotice,
  botTokenStatus,
  canRequestRenewal,
  canSubmitBotToken,
  canSubmitRenewerSecret,
} from './admin-bot-account-view';

/**
 * The wish bot's 7TV account (#487, spec K4): whether a token is stored and for how long, the kill
 * switch, and the bot's queue. The token is only ever typed in: the field is cleared the moment it
 * is sent (success or failure), nothing is stored in the component beyond the field's own value,
 * and no route returns the token, so there is nothing to show back. Text inputs are `type=password`
 * without autocomplete so a browser does not keep the value either.
 */
@Component({
  selector: 'app-admin-bot-account-page',
  imports: [Button, NoticeBanner, SkeletonRows, StateDot, TranslocoPipe],
  template: `
    <div class="flex flex-col gap-6">
      <header class="flex flex-wrap items-center justify-between gap-3">
        <h2 class="text-lg font-semibold">{{ 'admin.botAccount.title' | transloco }}</h2>
        <button type="button" appButton="outline" [disabled]="isLoading()" (click)="reload()">
          {{ 'admin.botAccount.refresh' | transloco }}
        </button>
      </header>

      @if (errorMessage(); as error) {
        <app-notice-banner variant="error">{{ error | transloco }}</app-notice-banner>
      }
      <!-- Permanently mounted: a live region that appears together with its text announces nothing
           (UI-Designsprache 4.5). The visible banner is the aria-hidden twin. -->
      <span class="sr-only" role="status">{{
        saved() ? ('admin.botAccount.tokenSaved' | transloco) : ''
      }}</span>
      <span class="sr-only" role="status">{{ notice() ? (notice()! | transloco) : '' }}</span>
      @if (notice(); as noticeKey) {
        <app-notice-banner variant="info" aria-hidden="true">{{
          noticeKey | transloco
        }}</app-notice-banner>
      }
      @if (saved()) {
        <app-notice-banner variant="info" aria-hidden="true">{{
          'admin.botAccount.tokenSaved' | transloco
        }}</app-notice-banner>
      }

      @if (state(); as account) {
        @switch (expiryNotice()) {
          @case ('expired') {
            <app-notice-banner variant="error">{{
              'admin.botAccount.expiredNotice' | transloco
            }}</app-notice-banner>
          }
          @case ('soon') {
            <app-notice-banner variant="warning">{{
              'admin.botAccount.expiresSoonNotice' | transloco: { days: account.expiresInDays }
            }}</app-notice-banner>
          }
        }
        @if (account.killSwitch) {
          <app-notice-banner variant="warning">{{
            'admin.botAccount.killSwitchOnNotice' | transloco
          }}</app-notice-banner>
        }

        @if (account.alertReasons.length > 0) {
          <app-notice-banner variant="warning">
            <p class="font-semibold">{{ 'admin.botAccount.alertReasons.heading' | transloco }}</p>
            <ul class="list-disc pl-5">
              @for (reason of account.alertReasons; track reason) {
                <li>{{ 'admin.botAccount.alertReasons.' + reason | transloco }}</li>
              }
            </ul>
          </app-notice-banner>
        }

        <section class="flex flex-col gap-3" aria-labelledby="bot-account-state">
          <h3 id="bot-account-state" class="text-base font-semibold">
            {{ 'admin.botAccount.stateHeading' | transloco }}
          </h3>
          <dl class="grid grid-cols-[max-content_1fr] gap-x-6 gap-y-2 text-sm">
            <dt class="text-fg-muted">{{ 'admin.botAccount.status.label' | transloco }}</dt>
            <dd>
              <app-state-dot [tone]="status() === 'valid' ? 'on' : 'off'">
                {{ 'admin.botAccount.status.' + status() | transloco }}
              </app-state-dot>
            </dd>
            <dt class="text-fg-muted">{{ 'admin.botAccount.expires' | transloco }}</dt>
            <dd>{{ expiresText() }}</dd>
            <dt class="text-fg-muted">{{ 'admin.botAccount.botUserId' | transloco }}</dt>
            <dd class="break-all">{{ account.botSevenTvUserId ?? '–' }}</dd>
            <dt class="text-fg-muted">{{ 'admin.botAccount.lastVerified' | transloco }}</dt>
            <dd>{{ lastVerifiedText() }}</dd>
            @if (account.lastErrorCode) {
              <dt class="text-fg-muted">{{ 'admin.botAccount.lastError' | transloco }}</dt>
              <dd class="font-mono break-all">{{ account.lastErrorCode }}</dd>
            }
            @if (pausedText(); as paused) {
              <dt class="text-fg-muted">{{ 'admin.botAccount.pausedUntil' | transloco }}</dt>
              <dd>{{ paused }}</dd>
            }
          </dl>
        </section>

        <section class="flex flex-col gap-3" aria-labelledby="bot-account-token">
          <h3 id="bot-account-token" class="text-base font-semibold">
            {{ 'admin.botAccount.tokenHeading' | transloco }}
          </h3>
          <p class="text-sm text-fg-secondary">{{ 'admin.botAccount.tokenHelp' | transloco }}</p>
          @if (account.tokenPresent) {
            <p class="text-sm text-fg-secondary">
              {{ 'admin.botAccount.changedBotHint' | transloco }}
            </p>
          }
          <form class="flex flex-col gap-2" (submit)="submitToken($event)">
            <label class="text-sm text-fg-secondary" for="bot-account-token-input">
              {{ 'admin.botAccount.tokenLabel' | transloco }}
            </label>
            <input
              id="bot-account-token-input"
              type="password"
              class="app-input w-full"
              autocomplete="off"
              autocapitalize="off"
              autocorrect="off"
              spellcheck="false"
              [value]="tokenInput()"
              (input)="onTokenInput($event)"
            />
            <div class="flex flex-wrap gap-2">
              <button type="submit" appButton="primary" [disabled]="!canSubmit()">
                {{
                  (account.tokenPresent
                    ? 'admin.botAccount.replaceToken'
                    : 'admin.botAccount.setToken'
                  ) | transloco
                }}
              </button>
              @if (account.tokenPresent) {
                <button
                  type="button"
                  appButton="danger-quiet"
                  [disabled]="busy()"
                  (click)="confirmDeleteToken()"
                >
                  {{ 'admin.botAccount.deleteToken.button' | transloco }}
                </button>
              }
            </div>
          </form>
        </section>

        <section class="flex flex-col gap-3" aria-labelledby="bot-account-renewal">
          <h3 id="bot-account-renewal" class="text-base font-semibold">
            {{ 'admin.botAccount.renewal.heading' | transloco }}
          </h3>
          <dl class="grid grid-cols-[max-content_1fr] gap-x-6 gap-y-2 text-sm">
            <dt class="text-fg-muted">{{ 'admin.botAccount.renewal.lastRun' | transloco }}</dt>
            <dd>{{ lastRunText() }}</dd>
            <dt class="text-fg-muted">{{ 'admin.botAccount.renewal.nextAttempt' | transloco }}</dt>
            <dd>{{ nextAttemptText() }}</dd>
            <dt class="text-fg-muted">{{ 'admin.botAccount.renewal.session' | transloco }}</dt>
            <dd>{{ sessionText() }}</dd>
            <dt class="text-fg-muted">{{ 'admin.botAccount.renewal.renewerSeen' | transloco }}</dt>
            <dd>{{ renewerSeenText() }}</dd>
            <dt class="text-fg-muted">{{ 'admin.botAccount.renewal.verified' | transloco }}</dt>
            <dd>
              {{
                'admin.botAccount.renewal.verification.' + verification()
                  | transloco
                    : {
                        verified: account.renewal.verifiedCredentialVersion ?? '–',
                        current: account.renewal.credentialVersion,
                      }
              }}
            </dd>
          </dl>
          @if (account.renewal.available) {
            <p class="text-sm text-fg-secondary">
              {{
                (account.renewal.requestedAtUtc || account.renewal.runStartedAtUtc
                  ? 'admin.botAccount.renewal.pending'
                  : 'admin.botAccount.renewal.help'
                ) | transloco
              }}
            </p>
            <div class="flex flex-wrap gap-2">
              <button
                type="button"
                appButton="outline"
                [disabled]="!canRenew()"
                (click)="renewNow()"
              >
                {{ 'admin.botAccount.renewal.renewNow' | transloco }}
              </button>
            </div>
          } @else {
            <p class="text-sm text-fg-secondary">
              {{ 'admin.botAccount.renewal.unavailable' | transloco }}
            </p>
          }
        </section>

        <section class="flex flex-col gap-3" aria-labelledby="bot-account-secret">
          <h3 id="bot-account-secret" class="text-base font-semibold">
            {{ 'admin.botAccount.renewerSecret.heading' | transloco }}
          </h3>
          <p class="text-sm text-fg-secondary">
            {{ 'admin.botAccount.renewerSecret.help' | transloco }}
          </p>
          <dl class="grid grid-cols-[max-content_1fr] gap-x-6 gap-y-2 text-sm">
            <dt class="text-fg-muted">
              {{ 'admin.botAccount.renewerSecret.setSince' | transloco }}
            </dt>
            <dd>{{ secretSetText() }}</dd>
          </dl>
          @if (account.renewal.available) {
            <form class="flex flex-col gap-2" (submit)="submitSecret($event)">
              <label class="text-sm text-fg-secondary" for="bot-account-secret-input">
                {{ 'admin.botAccount.renewerSecret.label' | transloco }}
              </label>
              <input
                id="bot-account-secret-input"
                type="password"
                class="app-input w-full"
                autocomplete="off"
                autocapitalize="off"
                autocorrect="off"
                spellcheck="false"
                [value]="secretInput()"
                (input)="onSecretInput($event)"
              />
              <div class="flex flex-wrap gap-2">
                <button type="submit" appButton="primary" [disabled]="!canSubmitSecret()">
                  {{
                    (account.renewal.secretSetAtUtc
                      ? 'admin.botAccount.renewerSecret.replace'
                      : 'admin.botAccount.renewerSecret.set'
                    ) | transloco
                  }}
                </button>
              </div>
            </form>
          }
          @if (account.renewal.secretSetAtUtc) {
            <div class="flex flex-wrap gap-2">
              <button
                type="button"
                appButton="danger-quiet"
                [disabled]="busy()"
                (click)="confirmRevokeSecret()"
              >
                {{ 'admin.botAccount.renewerSecret.revoke.button' | transloco }}
              </button>
            </div>
          }
        </section>

        <section class="flex flex-col gap-3" aria-labelledby="bot-account-kill">
          <h3 id="bot-account-kill" class="text-base font-semibold">
            {{ 'admin.botAccount.killSwitch.heading' | transloco }}
          </h3>
          <p class="text-sm text-fg-secondary">
            {{ 'admin.botAccount.killSwitch.help' | transloco }}
          </p>
          <div class="flex flex-wrap items-center gap-3">
            <app-state-dot [tone]="account.killSwitch ? 'off' : 'on'">
              {{
                (account.killSwitch
                  ? 'admin.botAccount.killSwitch.on'
                  : 'admin.botAccount.killSwitch.off'
                ) | transloco
              }}
            </app-state-dot>
            <button
              type="button"
              [appButton]="account.killSwitch ? 'outline' : 'danger-quiet'"
              [disabled]="busy()"
              (click)="confirmKillSwitch(!account.killSwitch)"
            >
              {{
                (account.killSwitch
                  ? 'admin.botAccount.killSwitch.release'
                  : 'admin.botAccount.killSwitch.engage'
                ) | transloco
              }}
            </button>
          </div>
        </section>

        <section class="flex flex-col gap-3" aria-labelledby="bot-account-wishes">
          <h3 id="bot-account-wishes" class="text-base font-semibold">
            {{ 'admin.botAccount.wishes.heading' | transloco }}
          </h3>
          <dl class="grid grid-cols-[max-content_1fr] gap-x-6 gap-y-2 text-sm">
            <dt class="text-fg-muted">{{ 'admin.botAccount.wishes.botChannels' | transloco }}</dt>
            <dd>{{ account.wishes.botChannels }}</dd>
            <dt class="text-fg-muted">
              {{ 'admin.botAccount.wishes.suspendedChannels' | transloco }}
            </dt>
            <dd>{{ account.wishes.suspendedChannels }}</dd>
            <dt class="text-fg-muted">{{ 'admin.botAccount.wishes.queueAdds' | transloco }}</dt>
            <dd>{{ account.wishes.queue.adds }}</dd>
            <dt class="text-fg-muted">{{ 'admin.botAccount.wishes.queueConfirms' | transloco }}</dt>
            <dd>{{ account.wishes.queue.confirms }}</dd>
            <dt class="text-fg-muted">
              {{ 'admin.botAccount.wishes.queueRemovals' | transloco }}
            </dt>
            <dd>{{ account.wishes.queue.removals }}</dd>
            <dt class="text-fg-muted">
              {{ 'admin.botAccount.wishes.openRepairChecks' | transloco }}
            </dt>
            <dd>{{ account.wishes.openRepairChecks }}</dd>
          </dl>
        </section>
      } @else if (isLoading()) {
        <app-skeleton-rows [count]="5" />
      }
    </div>
  `,
})
export class AdminBotAccountPage {
  private readonly adminService = inject(AdminService);
  private readonly dialog = inject(Dialog);
  private readonly languageService = inject(LanguageService);
  private readonly translocoService = inject(TranslocoService);

  private readonly stateResource = rxResource({
    stream: () => this.adminService.getBotAccount(),
  });

  protected readonly state = computed(() =>
    this.stateResource.hasValue() ? this.stateResource.value() : null,
  );
  protected readonly isLoading = computed(() => this.stateResource.isLoading());
  protected readonly expiryNotice = computed(() => {
    const state = this.state();
    return state ? botTokenExpiryNotice(state) : null;
  });
  protected readonly status = computed(() => {
    const state = this.state();
    return state ? botTokenStatus(state) : 'none';
  });

  /** The token field's value — the only place the token lives, emptied on every send. */
  protected readonly tokenInput = signal('');
  protected readonly busy = signal(false);
  protected readonly saved = signal(false);
  /** Translation key of a success notice for the secret and renewal actions. */
  protected readonly notice = signal<string | null>(null);
  protected readonly canSubmit = computed(() => canSubmitBotToken(this.tokenInput(), this.busy()));

  /** The machine secret field: like the token field, emptied on every send, never echoed. */
  protected readonly secretInput = signal('');
  protected readonly canSubmitSecret = computed(() =>
    canSubmitRenewerSecret(
      this.secretInput(),
      this.busy(),
      this.state()?.renewal.available ?? false,
    ),
  );
  protected readonly canRenew = computed(() => {
    const state = this.state();
    return state ? canRequestRenewal(state, state.renewal, this.busy()) : false;
  });
  protected readonly verification = computed(() => {
    const state = this.state();
    return state ? botCredentialVerification(state, state.renewal) : 'none';
  });

  // Separate from the resource's error so a failed action survives the reload after it.
  private readonly actionError = signal<string | null>(null);
  protected readonly errorMessage = computed(() => {
    const actionError = this.actionError();
    if (actionError) {
      return actionError;
    }
    const loadError = this.stateResource.error();
    return loadError instanceof HttpErrorResponse ? apiErrorTranslationKey(loadError) : null;
  });

  // Reads `lang()` so a language switch re-formats the dates.
  private readonly formatDate = computed(() => {
    const locale = toLocale(this.languageService.lang());
    return (iso: string) =>
      new Date(iso).toLocaleString(locale, { dateStyle: 'short', timeStyle: 'short' });
  });

  protected readonly expiresText = computed(() => {
    const iso = this.state()?.expiresAtUtc;
    return iso ? this.formatDate()(iso) : '–';
  });
  protected readonly lastVerifiedText = computed(() => {
    const iso = this.state()?.lastVerifiedAtUtc;
    return iso ? this.formatDate()(iso) : '–';
  });
  protected readonly pausedText = computed(() => {
    const iso = this.state()?.pausedUntilUtc;
    return iso ? this.formatDate()(iso) : null;
  });

  private readonly dateOrDash = computed(() => {
    const format = this.formatDate();
    return (iso: string | null | undefined) => (iso ? format(iso) : '–');
  });

  protected readonly nextAttemptText = computed(() =>
    this.dateOrDash()(this.state()?.renewal.nextAttemptAtUtc),
  );
  protected readonly renewerSeenText = computed(() =>
    this.dateOrDash()(this.state()?.renewal.renewerSeenAtUtc),
  );
  protected readonly secretSetText = computed(() =>
    this.dateOrDash()(this.state()?.renewal.secretSetAtUtc),
  );
  protected readonly lastRunText = computed(() => {
    const renewal = this.state()?.renewal;
    if (!renewal?.lastRunOutcome) {
      return '–';
    }
    // Reads `lang()` so a language switch re-translates the label, not only the date.
    const outcome = this.translocoService.translate(
      `admin.botAccount.renewal.outcome.${renewal.lastRunOutcome}`,
      {},
      this.languageService.lang(),
    );
    const at = renewal.lastSucceededAtUtc;
    return renewal.lastRunOutcome === 'succeeded' && at
      ? `${outcome} (${this.formatDate()(at)})`
      : outcome;
  });
  protected readonly sessionText = computed(() => {
    const renewal = this.state()?.renewal;
    if (!renewal?.sessionState) {
      return '–';
    }
    const label = this.translocoService.translate(
      `admin.botAccount.renewal.sessionState.${renewal.sessionState}`,
      {},
      this.languageService.lang(),
    );
    return renewal.sessionExpiresAtUtc
      ? `${label} (${this.formatDate()(renewal.sessionExpiresAtUtc)})`
      : label;
  });

  protected reload(): void {
    // A success notice or an action error describes the state before this refresh.
    this.saved.set(false);
    this.notice.set(null);
    this.actionError.set(null);
    this.stateResource.reload();
  }

  protected onTokenInput(event: Event): void {
    this.tokenInput.set((event.target as HTMLInputElement).value);
  }

  protected submitToken(event: Event): void {
    event.preventDefault();
    if (!this.canSubmit()) {
      return;
    }
    // Taken and cleared before the request: the field is empty whatever the answer is.
    const token = this.tokenInput().trim();
    this.tokenInput.set('');
    this.run(this.adminService.setBotAccountToken(token), true);
  }

  protected onSecretInput(event: Event): void {
    this.secretInput.set((event.target as HTMLInputElement).value);
  }

  protected submitSecret(event: Event): void {
    event.preventDefault();
    if (!this.canSubmitSecret()) {
      return;
    }
    // Taken and cleared before the request: the field is empty whatever the answer is. The value
    // goes nowhere but the request body: not into a notice, not into a log.
    const secret = this.secretInput().trim();
    this.secretInput.set('');
    this.run(
      this.adminService.setBotAccountRenewerSecret(secret),
      'admin.botAccount.renewerSecret.saved',
    );
  }

  protected renewNow(): void {
    if (this.canRenew()) {
      this.run(this.adminService.renewBotAccount(), 'admin.botAccount.renewal.requested');
    }
  }

  protected confirmRevokeSecret(): void {
    const data: TypedConfirmDialogData = {
      title: this.translocoService.translate('admin.botAccount.renewerSecret.revoke.title'),
      message: this.translocoService.translate('admin.botAccount.renewerSecret.revoke.message'),
      requiredText: BOT_RENEWER_SECRET_REVOKE_CONFIRM_TEXT,
      inputLabel: this.translocoService.translate(
        'admin.botAccount.renewerSecret.revoke.inputLabel',
        { text: BOT_RENEWER_SECRET_REVOKE_CONFIRM_TEXT },
      ),
      confirmLabel: this.translocoService.translate(
        'admin.botAccount.renewerSecret.revoke.confirm',
      ),
    };
    openTypedConfirmDialog(this.dialog, data).closed.subscribe((confirmed) => {
      if (confirmed) {
        this.run(this.adminService.deleteBotAccountRenewerSecret(), false);
      }
    });
  }

  protected confirmDeleteToken(): void {
    const data: TypedConfirmDialogData = {
      title: this.translocoService.translate('admin.botAccount.deleteToken.title'),
      message: this.translocoService.translate('admin.botAccount.deleteToken.message'),
      requiredText: BOT_TOKEN_DELETE_CONFIRM_TEXT,
      inputLabel: this.translocoService.translate('admin.botAccount.deleteToken.inputLabel', {
        text: BOT_TOKEN_DELETE_CONFIRM_TEXT,
      }),
      confirmLabel: this.translocoService.translate('admin.botAccount.deleteToken.confirm'),
    };
    openTypedConfirmDialog(this.dialog, data).closed.subscribe((confirmed) => {
      if (confirmed) {
        this.run(this.adminService.deleteBotAccountToken(), false);
      }
    });
  }

  protected confirmKillSwitch(enabled: boolean): void {
    const key = enabled ? 'engage' : 'release';
    const data: ConfirmDialogData = {
      message: this.translocoService.translate(`admin.botAccount.killSwitch.${key}Message`),
      confirmLabel: this.translocoService.translate(`admin.botAccount.killSwitch.${key}Confirm`),
    };
    openConfirmDialog(this.dialog, data).closed.subscribe((confirmed) => {
      if (confirmed) {
        this.run(this.adminService.setBotAccountKillSwitch(enabled), false);
      }
    });
  }

  /** `announce`: `true` = the token notice, a string = the translation key of another notice. */
  private run(request: Observable<void>, announce: boolean | string): void {
    this.actionError.set(null);
    this.saved.set(false);
    this.notice.set(null);
    this.busy.set(true);
    request.subscribe({
      next: () => {
        this.busy.set(false);
        this.saved.set(announce === true);
        this.notice.set(typeof announce === 'string' ? announce : null);
        this.stateResource.reload();
      },
      error: (error: HttpErrorResponse) => {
        this.busy.set(false);
        this.actionError.set(apiErrorTranslationKey(error));
      },
    });
  }
}
