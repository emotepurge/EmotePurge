import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { inject, Injectable, signal } from '@angular/core';
import { Router } from '@angular/router';
import { catchError, Observable, of, shareReplay, tap, throwError, timeout } from 'rxjs';

import { retryTransient } from '../http/retry-transient';
import { isUnknownOutcome } from '../http/unknown-outcome';
import { apiErrorCode, apiErrorTranslationKey } from '../i18n/api-error';
import { ChannelService } from '../channels/channel.service';
import { SevenTvTokenService } from '../seven-tv/seven-tv-token.service';
import { AuthUser } from './auth.model';

export type LoginNotice = 'deletionSessionEnded' | 'deletionUnknown' | 'deletionPending';

/**
 * Where an account deletion stands, owned here rather than by the account menu: the menu exists
 * once per page and is destroyed with it, while a request started from one page can finish after
 * the visitor has moved on. `failed` is a confirmed rejection (nothing was deleted); `unconfirmed`
 * means the outcome is unknown because the answer never (reliably) arrived; `mismatch` means the
 * session belongs to another account than the one the user confirmed (another tab signed in as
 * someone else) and nothing was deleted.
 */
export type DeletionState =
  | { status: 'idle' }
  | { status: 'pending' }
  | { status: 'failed'; errorKey: string }
  | { status: 'unconfirmed' }
  | { status: 'mismatch' };

/**
 * How long one /api/auth/me request may take. Without a deadline a stalled one would hold every later
 * navigation too, because they share it. The answer is a few hundred bytes from a server that needs
 * no third party for it, so 10 s leaves a slow mobile connection plenty of room. It is longer than
 * `retryTransient`'s window on purpose: a request that ran into it is never repeated on its own.
 */
export const ME_TIMEOUT_MS = 10_000;

const RETURN_URL_STORAGE_KEY = 'ep_return_url';

@Injectable({ providedIn: 'root' })
export class AuthService {
  private readonly http = inject(HttpClient);
  private readonly router = inject(Router);
  // Unrelated token (see seven-tv-token.service.ts), cleared here anyway as cheap hygiene —
  // no reason for a 7TV write-token to outlive the EmotePurge session that granted access to it.
  private readonly sevenTvTokenService = inject(SevenTvTokenService);
  // Same hygiene one step further: cached channel permissions describe what THIS session may do.
  // Today a login is always a full page load (login() sets window.location), so the cache could
  // not survive a user change anyway — but that is an accident of the OAuth redirect, not a
  // property of the cache, and an in-app login later would turn it into a real leak.
  private readonly channelService = inject(ChannelService);

  readonly currentUser = signal<AuthUser | null>(null);
  private readonly isLoaded = signal(false);
  private readonly loadFailure = signal<HttpErrorResponse | null>(null);
  /** The /api/auth/me request on its way, shared by every caller that asks meanwhile. */
  private pendingLoad: Observable<AuthUser | null> | null = null;
  private readonly loginNotice = signal<LoginNotice | null>(null);
  private readonly deletion = signal<DeletionState>({ status: 'idle' });
  /**
   * Set once a deletion was confirmed and the client reset to /welcome. Requests that were in
   * flight then (permission lookups, …) may still 401 and report an expiry; there is no session
   * left to expire, and acting on it would drag the user from /welcome to /login. Cleared by a new
   * sign-in or a /me that finds a user.
   */
  private deletionConfirmed = false;
  /**
   * An unconfirmed deletion that nothing has settled yet. Independent of the menu notice, which the
   * user may dismiss: the account may still be gone, and a later session reset must carry the
   * warning to the login page, where a sign-in would silently recreate an empty account. Cleared
   * when the outcome becomes known (a /me that finds a user, a 204/410, a sign-in) or when a reset
   * hands it over as a notice. A retry that does not establish the account state (401, 0, 5xx,
   * 409, another 4xx) leaves it set: the earlier attempt may have deleted the account.
   */
  private deletionUnresolved = false;

  /** Progress and outcome of the current account deletion; survives the account menu being destroyed. */
  readonly deletionState = this.deletion.asReadonly();

  /** A notice waiting for the login page — read by it, consumed through takeLoginNotice(). */
  readonly pendingLoginNotice = this.loginNotice.asReadonly();

  /**
   * False until /api/auth/me has answered once: with a user or with a 401. A failed request is not
   * an answer (see loadError). `currentUser()` alone
   * cannot express this: it is null both before the request and for a logged-out visitor, and the
   * account menu has to draw a different trigger for each — a gear appearing and then flipping to
   * an avatar is a visible swap in the middle of the header.
   */
  readonly isResolved = this.isLoaded.asReadonly();

  /**
   * Why the last attempt to load /api/auth/me ended without an answer, null when there is none to
   * report. It stands until an answer arrives, not merely until the next attempt starts, so what
   * depends on it does not flicker during a retry.
   */
  readonly loadError = this.loadFailure.asReadonly();

  /**
   * Fetches /api/auth/me once and caches the answer in `currentUser` until logout/401. Concurrent
   * callers share one request.
   *
   * Only a 401 means "not signed in" (null). Every other failure errors, after a few short repeats
   * for a transient one: "signed out" would send a signed-in user to the landing or login page
   * because a proxy throttled a burst of reloads. The failure is not cached, the next call asks
   * again. Guards let the error through: auth-unavailable.ts turns it into the retry page.
   */
  ensureLoaded(): Observable<AuthUser | null> {
    if (this.isLoaded()) {
      return of(this.currentUser());
    }

    this.pendingLoad ??= this.http.get<AuthUser>('/api/auth/me').pipe(
      timeout({
        first: ME_TIMEOUT_MS,
        // Status 0, "the request never reached a server", as in timeoutReportAttempt.
        with: () =>
          throwError(
            () =>
              new HttpErrorResponse({
                status: 0,
                statusText: `No answer within ${ME_TIMEOUT_MS} ms`,
                url: '/api/auth/me',
              }),
          ),
      }),
      retryTransient(),
      catchError((error: HttpErrorResponse) =>
        error.status === 401 ? of(null) : throwError(() => error),
      ),
      tap({
        next: (user) => {
          this.pendingLoad = null;
          if (user) {
            this.deletionConfirmed = false;
            this.deletionUnresolved = false;
          }
          this.currentUser.set(user);
          this.loadFailure.set(null);
          this.isLoaded.set(true);
        },
        error: (error: HttpErrorResponse) => {
          this.pendingLoad = null;
          this.loadFailure.set(error);
        },
      }),
      // refCount off: a superseded navigation must not cancel the request others wait for.
      shareReplay({ bufferSize: 1, refCount: false }),
    );
    return this.pendingLoad;
  }

  /**
   * Full browser navigation, not an HttpClient call — Twitch OAuth needs a real redirect.
   * `returnUrl` is stashed so the visitor lands back where they started (e.g. a vote-session page
   * they were redirected away from by a guard) instead of the fixed post-login redirect the
   * backend always uses.
   */
  login(returnUrl?: string): void {
    if (this.deletion().status === 'pending') {
      // The DELETE may already have committed; an OAuth round trip now could recreate the account.
      return;
    }
    this.deletionConfirmed = false;
    this.deletionUnresolved = false;
    if (returnUrl) {
      this.stashReturnUrl(returnUrl);
    }
    window.location.href = '/api/auth/twitch/login';
  }

  /** Stashes a URL to return to after login — used by route guards before redirecting to /login. */
  stashReturnUrl(returnUrl: string): void {
    sessionStorage.setItem(RETURN_URL_STORAGE_KEY, returnUrl);
  }

  /** Reads and clears the stashed return URL, if any — consumed once by AppShell after login. */
  consumeReturnUrl(): string | null {
    const returnUrl = sessionStorage.getItem(RETURN_URL_STORAGE_KEY);
    if (returnUrl) {
      sessionStorage.removeItem(RETURN_URL_STORAGE_KEY);
    }
    return returnUrl;
  }

  /**
   * A failed server-side logout (network error, 5xx) must not leave the client believing the
   * session is still active — that would strand a mod's own session open on a shared/streamer
   * machine. Both outcomes reset the same client-side state; only the request itself may fail.
   */
  logout(): void {
    this.http.post('/api/auth/logout', {}).subscribe({
      next: () => this.resetClientSession(),
      error: () => this.resetClientSession(),
    });
  }

  /**
   * Self-service account deletion (GDPR Art. 17). Unlike logout, the client state is reset only once
   * the server confirmed: a failed deletion leaves the account, the session and the user's data
   * exactly where they were, so the caller must be able to show the error and let them retry. The
   * landing page rather than /login afterwards — there is no account left to log in to, and /welcome
   * is the public page that explains what the app is.
   *
   * Only 204 and 410 confirm the account is gone (410 is the server's answer to a retry or
   * double submit once the user row has vanished, scoped to this route). A 401 is **not** inferred
   * to mean "deleted": it can equally mean the session was revoked (logout in another tab, admin
   * revoke), the cookie expired, or it predates session tracking — in all of those the account
   * still exists. It propagates like any other error; the caller decides how to tell the user. The
   * interceptor exempts `/api/auth/me` from its expiry handling, so the error reaches here.
   */
  deleteAccount(expectedTwitchUserId: string): Observable<void> {
    return this.http.delete<void>('/api/auth/me', { params: { expectedTwitchUserId } }).pipe(
      catchError((error: unknown) =>
        error instanceof HttpErrorResponse && error.status === 410
          ? of(undefined as void)
          : throwError(() => error),
      ),
      tap(() => {
        this.deletionConfirmed = true;
        this.deletionUnresolved = false;
        this.clearPendingNotice();
        this.resetClientSession('/welcome');
      }),
    );
  }

  /**
   * Runs the deletion of the account the user confirmed (`expectedTwitchUserId` is that account's
   * immutable id, captured when the dialog opened — the server refuses when the session belongs to
   * someone else by now) and records the outcome in `deletionState`, so it is not lost when the
   * account menu that started it is gone by the time the answer arrives. Success and 410 reset the
   * client (see deleteAccount); 401 goes to the login page with a notice; a lost answer or any 5xx
   * is `unconfirmed` and leaves the session alone; a mismatch refreshes the cached account and says
   * so; any other 4xx is a confirmed rejection (`failed`). A session reset by some other request
   * while this one is pending does not clear it, and an outcome that arrives with nobody signed in
   * any more cannot be shown by the menu — it goes to the login page as a notice instead.
   */
  startAccountDeletion(expectedTwitchUserId: string): void {
    if (this.deletion().status === 'pending') {
      return;
    }
    this.deletion.set({ status: 'pending' });
    this.deleteAccount(expectedTwitchUserId).subscribe({
      complete: () => this.deletion.set({ status: 'idle' }),
      error: (error: unknown) => this.settleFailedDeletion(error),
    });
  }

  /** Clears a shown `failed`/`unconfirmed` outcome; a running request is left alone. */
  dismissDeletionOutcome(): void {
    if (this.deletion().status !== 'pending') {
      this.deletion.set({ status: 'idle' });
    }
  }

  /**
   * The deletion could not be confirmed because the session had already ended: resets the client
   * like an expired session and leaves a one-shot notice for the login page, which is where the
   * user lands — the account menu that asked is unmounted by the reset.
   */
  handleDeletionSessionEnded(): void {
    // "Nothing was deleted, sign in and repeat" is only true when no earlier attempt is unresolved;
    // otherwise that attempt may have deleted the account, and a sign-in would recreate it.
    this.loginNotice.set(this.deletionUnresolved ? 'deletionUnknown' : 'deletionSessionEnded');
    this.deletionUnresolved = false;
    this.deletion.set({ status: 'idle' });
    this.resetClientSession('/login');
  }

  /** Returns the pending login-page notice and clears it, so a reload or later visit shows none. */
  takeLoginNotice(): LoginNotice | null {
    const notice = this.loginNotice();
    this.loginNotice.set(null);
    return notice;
  }

  /** Called when a request 401s mid-session (cookie expired) — resets state and sends the user back to /login. */
  handleSessionExpired(): void {
    if (this.deletionConfirmed) {
      return;
    }
    this.resetClientSession();
  }

  private clearPendingNotice(): void {
    if (this.loginNotice() === 'deletionPending') {
      this.loginNotice.set(null);
    }
  }

  private settleFailedDeletion(error: unknown): void {
    this.clearPendingNotice();
    const status = error instanceof HttpErrorResponse ? error.status : 0;
    if (status === 401) {
      this.handleDeletionSessionEnded();
      return;
    }
    const mismatch =
      error instanceof HttpErrorResponse &&
      status === 409 &&
      apiErrorCode(error) === 'account_mismatch';
    const unknown = isUnknownOutcome(status);

    if (!this.currentUser()) {
      // Nobody is signed in any more (a concurrent 401 reset the client), so the menu is not there
      // to say it. An unknown outcome gets its own notice; a rejection says the session had ended.
      this.deletion.set({ status: 'idle' });
      this.loginNotice.set(
        unknown || this.deletionUnresolved ? 'deletionUnknown' : 'deletionSessionEnded',
      );
      this.deletionUnresolved = false;
      return;
    }
    if (unknown) {
      this.deletionUnresolved = true;
      this.deletion.set({ status: 'unconfirmed' });
    } else if (mismatch) {
      // No in-place switch to the other account: account-scoped client state (7TV token, cached
      // permissions, …) would carry over. The notice asks for a reload, which rebuilds all of it.
      this.deletion.set({ status: 'mismatch' });
    } else {
      this.deletion.set({
        status: 'failed',
        errorKey: apiErrorTranslationKey(error as HttpErrorResponse),
      });
    }
  }

  private resetClientSession(target = '/login'): void {
    // A running deletion keeps its state: it settles it (or its outcome is routed to the login page).
    // An unresolved one (see deletionUnresolved) leaves with the session as a login notice, whether
    // or not the menu still shows it; a pending one is handled by its own late answer.
    if (this.deletion().status === 'pending' && target === '/login') {
      // The DELETE may already have committed while Twitch revocation still runs. Without this the
      // visitor lands on an enabled sign-in button, and the OAuth login would recreate the account
      // before the answer arrives; the late outcome replaces this notice.
      this.loginNotice.set('deletionPending');
    } else if (this.deletionUnresolved && target === '/login') {
      this.deletionUnresolved = false;
      this.deletion.set({ status: 'idle' });
      this.loginNotice.set('deletionUnknown');
    }
    this.currentUser.set(null);
    this.loadFailure.set(null);
    this.isLoaded.set(true);
    this.sevenTvTokenService.clearToken();
    this.channelService.invalidatePermissions();
    // Fire-and-forget on purpose: nothing here depends on the navigation having finished, and a
    // rejected navigation (guard cancel) is not an error worth surfacing.
    void this.router.navigateByUrl(target);
  }
}
