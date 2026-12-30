import { Location } from '@angular/common';
import { inject } from '@angular/core';
import { CanActivateFn, NavigationError, RedirectCommand, Router } from '@angular/router';

import { AuthService } from './auth.service';

export const UNAVAILABLE_PATH = 'unavailable';

/**
 * Router-wide navigation error handler. When a guard's `ensureLoaded()` failed, the retry page takes
 * the place of the requested one and the address bar keeps the requested URL, deep links included.
 * One handler instead of a branch in every guard: a guard that forgets it would leave a blank page.
 * Any other navigation error keeps the router's default behaviour.
 */
export function redirectToUnavailable(event: NavigationError): RedirectCommand | undefined {
  const loadError = inject(AuthService).loadError();
  if (!loadError || event.error !== loadError) {
    return undefined;
  }
  return new RedirectCommand(inject(Router).createUrlTree([`/${UNAVAILABLE_PATH}`]), {
    browserUrl: event.url,
  });
}

/**
 * The retry page exists only while there is a failure to show. The router keeps the internal route in
 * the history entry, so a reload or a step back would open this page again under the requested URL;
 * then the requested page gets its chance instead. Typed in by hand it leads to the overview.
 */
export const unavailableGuard: CanActivateFn = () => {
  if (inject(AuthService).loadError()) {
    return true;
  }
  const router = inject(Router);
  const requested = router.parseUrl(inject(Location).path(true));
  const isSelf = requested.root.children['primary']?.segments[0]?.path === UNAVAILABLE_PATH;
  return isSelf ? router.createUrlTree(['/']) : requested;
};
