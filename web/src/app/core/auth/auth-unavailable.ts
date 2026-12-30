import { Location } from '@angular/common';
import { inject } from '@angular/core';
import { CanActivateFn, NavigationError, RedirectCommand, Router } from '@angular/router';

import { AuthService } from './auth.service';

export const UNAVAILABLE_PATH = 'unavailable';

/**
 * Router-wide navigation error handler. When a guard's `ensureLoaded()` failed, the retry page takes
 * the place of the requested one and the address bar keeps the requested URL, deep links included.
 * One handler instead of a branch in every guard: a guard that forgets it would leave a blank page.
 *
 * On the retry page itself every navigation error ends here, e.g. a lazy chunk that does not load
 * once /me answers again. The router's default would roll the address bar back to the internal route,
 * and with it the URL that a retry and a reload depend on. Anywhere else an unrelated error keeps the
 * router's default behaviour.
 */
export function redirectToUnavailable(event: NavigationError): RedirectCommand | undefined {
  const router = inject(Router);
  const loadError = inject(AuthService).loadError();
  if (!loadError || event.error !== loadError) {
    if (router.url !== `/${UNAVAILABLE_PATH}`) {
      return undefined;
    }
    // The page can only show a general sentence; redirecting keeps the router from reporting it.
    console.error(event.error);
  }
  return new RedirectCommand(router.createUrlTree([`/${UNAVAILABLE_PATH}`]), {
    browserUrl: event.url,
  });
}

/**
 * The retry page exists only while there is a failure to show. The router keeps the internal route in
 * the history entry, so a reload or a step back would open this page again under the requested URL;
 * then the requested page gets its chance instead. Typed in by hand it leads to the overview.
 *
 * The router hands the current navigation's `browserUrl` on to a redirect. It has to go here: from
 * this point on the navigation is an ordinary one, and a 401 must end on /login in the address bar.
 */
export const unavailableGuard: CanActivateFn = () => {
  if (inject(AuthService).loadError()) {
    return true;
  }
  const router = inject(Router);
  const requested = router.parseUrl(inject(Location).path(true));
  const isSelf = requested.root.children['primary']?.segments[0]?.path === UNAVAILABLE_PATH;
  return new RedirectCommand(isSelf ? router.createUrlTree(['/']) : requested, {
    browserUrl: undefined,
  });
};
