import { Location, NgOptimizedImage } from '@angular/common';
import { Component, computed, inject, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { TranslocoPipe } from '@jsverse/transloco';

import { AuthService } from '../../core/auth/auth.service';
import { apiErrorTranslationKey, GENERIC_ERROR_TRANSLATION_KEY } from '../../core/i18n/api-error';
import { LegalService } from '../../core/legal/legal.service';
import { LOGO_SRC } from '../../shared/branding/logo';
import { Button } from '../../shared/ui/button';
import { LegalFooterLinks } from '../../shared/ui/legal-footer-links';
import { NoticeBanner } from '../../shared/ui/notice-banner';

/**
 * Stands in for a page whose guard could not find out who is asking (see auth-unavailable.ts). It
 * claims nothing about the session, so there is no login button. Outside the app shell and without
 * the account menu on purpose: both load /api/auth/me themselves, which would start the next round
 * of requests the moment the last one was refused.
 */
@Component({
  selector: 'app-unavailable-page',
  imports: [Button, LegalFooterLinks, NgOptimizedImage, NoticeBanner, RouterLink, TranslocoPipe],
  template: `
    <!-- Same frame as the login page (login-page.ts), the other page outside the shell that holds a
         single short statement. -->
    <div class="flex min-h-dvh flex-col bg-page text-fg">
      <header class="flex items-center px-4 py-3">
        <a routerLink="/" class="flex min-h-11 items-center gap-2 text-lg font-semibold">
          <img
            [ngSrc]="logoSrc"
            width="24"
            height="24"
            disableOptimizedSrcset
            alt=""
            class="h-6 w-6"
          />
          Emote Purge
        </a>
      </header>

      <main class="flex flex-1 items-center justify-center px-4 py-12">
        <div class="flex w-full max-w-md flex-col gap-6">
          <h1 class="text-3xl font-bold tracking-tight">
            {{ 'errors.unavailable.title' | transloco }}
          </h1>

          <!-- Tracked by attempt: a repeat that fails the same way changes no text, and an alert
               whose text does not change is not announced. A new element is. -->
          @for (attempt of [failedAttempts()]; track attempt) {
            <app-notice-banner variant="error">{{ messageKey() | transloco }}</app-notice-banner>
          }

          <!-- aria-disabled rather than disabled, so the focus stays here for the next try. -->
          <button
            type="button"
            appButton="primary"
            buttonSize="lg"
            class="self-start aria-disabled:cursor-progress aria-disabled:border-transparent aria-disabled:bg-surface-inset aria-disabled:text-fg-disabled"
            [attr.aria-disabled]="retrying() ? 'true' : null"
            (click)="retry()"
          >
            {{ 'errors.unavailable.retry' | transloco }}
          </button>
        </div>
      </main>

      @if (hasLegalLinks()) {
        <footer class="border-t border-border px-4 py-2">
          <div class="mx-auto flex max-w-7xl flex-wrap gap-5 text-xs text-fg-muted">
            <app-legal-footer-links />
          </div>
        </footer>
      }
    </div>
  `,
})
export class UnavailablePage {
  private readonly authService = inject(AuthService);
  private readonly legalService = inject(LegalService);
  private readonly location = inject(Location);
  private readonly router = inject(Router);

  protected readonly logoSrc = LOGO_SRC;
  protected readonly hasLegalLinks = this.legalService.hasAnyDocument;
  protected readonly retrying = signal(false);
  protected readonly failedAttempts = signal(1);
  protected readonly messageKey = computed(() => {
    const error = this.authService.loadError();
    return error ? apiErrorTranslationKey(error) : GENERIC_ERROR_TRANSLATION_KEY;
  });

  /**
   * Opens the requested page again. The address bar always holds its URL, never this route's:
   * redirectToUnavailable puts it back after every failed attempt, whatever the failure was.
   */
  protected async retry(): Promise<void> {
    if (this.retrying()) {
      return;
    }
    this.retrying.set(true);
    try {
      await this.router.navigateByUrl(this.location.path(true), { replaceUrl: true });
    } finally {
      // Still here only if it failed again; on success the page is already gone.
      this.retrying.set(false);
      this.failedAttempts.update((count) => count + 1);
    }
  }
}
