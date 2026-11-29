import { HttpErrorResponse } from '@angular/common/http';
import { describe, expect, it } from 'vitest';

import { isWishVersionMismatch, wishBotReadLacksMode } from './wish-version-mismatch';

function failure(status: number, body?: unknown): HttpErrorResponse {
  return new HttpErrorResponse({ status, error: body });
}

describe('isWishVersionMismatch', () => {
  it.each([
    ['404 without a body', failure(404)],
    ['405 without a body', failure(405)],
    ['404 with an unknown code', failure(404, { errorCode: 'a_code_of_the_future' })],
    ['404 with an HTML page', failure(404, '<html>Not Found</html>')],
    ['200 that did not parse as JSON', failure(200, new SyntaxError('Unexpected token <'))],
  ])('counts %s', (_label, error) => {
    expect(isWishVersionMismatch(error)).toBe(true);
  });

  it.each([
    ['404 channel_not_found', failure(404, { errorCode: 'channel_not_found' })],
    ['404 wishes_disabled', failure(404, { errorCode: 'wishes_disabled' })],
    ['409 wish_bot_account_changed', failure(409, { errorCode: 'wish_bot_account_changed' })],
    ['400 without a code', failure(400)],
    ['500', failure(500)],
    ['offline', failure(0)],
  ])('does not count %s', (_label, error) => {
    expect(isWishVersionMismatch(error)).toBe(false);
  });
});

describe('wishBotReadLacksMode', () => {
  it('counts a K4 body without mode, and anything that is no object', () => {
    expect(wishBotReadLacksMode({ available: true, enabled: false })).toBe(true);
    expect(wishBotReadLacksMode({ mode: 3 })).toBe(true);
    expect(wishBotReadLacksMode(null)).toBe(true);
    expect(wishBotReadLacksMode('<html>')).toBe(true);
  });

  it('accepts a body with a mode', () => {
    expect(wishBotReadLacksMode({ mode: 'manual' })).toBe(false);
  });
});
