import { HttpErrorResponse } from '@angular/common/http';

import { apiErrorCode, KNOWN_API_ERROR_CODES } from '../i18n/api-error';

/**
 * Whether a failed bot request says the tab and the Api are of different versions (plan 2.12): a 404 or
 * 405 without a known `errorCode` (a route the image does not have), or a 200 that did not parse (a
 * fallback page instead of JSON). A 404 with `channel_not_found` or `wishes_disabled` is a domain answer
 * from a current Api, not a mismatch.
 */
export function isWishVersionMismatch(error: HttpErrorResponse): boolean {
  if (error.status === 200) {
    return true;
  }
  if (error.status !== 404 && error.status !== 405) {
    return false;
  }
  const code = apiErrorCode(error);
  return code === undefined || !KNOWN_API_ERROR_CODES.has(code);
}

/** Whether a `GET …/wishes/bot` body predates K5: no `mode`, so the Api is an older image. */
export function wishBotReadLacksMode(body: unknown): boolean {
  return (
    typeof body !== 'object' || body === null || !('mode' in body) || typeof body.mode !== 'string'
  );
}
