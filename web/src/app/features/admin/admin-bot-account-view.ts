import { BotAccountRenewal, BotAccountState } from '../../core/admin/admin.model';

/** From this many days before `exp` the page warns. Matches the server's own warning window: the
 *  warning stays while the renewal has not worked, so it must not depend on anything else. */
export const BOT_TOKEN_EXPIRY_WARNING_DAYS = 7;

/** The text a global admin retypes to remove the stored token. A fixed word: the account has no
 *  name worth retyping, and the 7TV user id may not be known yet. */
export const BOT_TOKEN_DELETE_CONFIRM_TEXT = 'bot-account';

export type BotTokenExpiryNotice = 'expired' | 'soon' | null;

/** The status to show: the server's, except that a token whose `expiresAtUtc` is at or before `now`
 *  reads as `expired` even while the server still says `valid` (the worker that flips the status
 *  does not run while wishes are off). */
export function botTokenStatus(state: BotAccountState, now: Date = new Date()): string {
  if (state.tokenPresent && isPastExpiry(state, now)) {
    return 'expired';
  }
  return state.status;
}

/** `expired` once the status says so, `expiresAtUtc` is at or before now, or no whole day is left;
 *  `soon` inside the warning window. */
export function botTokenExpiryNotice(
  state: BotAccountState,
  now: Date = new Date(),
): BotTokenExpiryNotice {
  if (!state.tokenPresent) {
    return null;
  }
  if (botTokenStatus(state, now) === 'expired') {
    return 'expired';
  }
  if (state.expiresInDays !== null && state.expiresInDays <= BOT_TOKEN_EXPIRY_WARNING_DAYS) {
    return 'soon';
  }
  return null;
}

/** The send button is locked while the field is empty (whitespace only counts as empty) or a
 *  request is in flight. */
export function canSubmitBotToken(token: string, busy: boolean): boolean {
  return !busy && token.trim().length > 0;
}

/** The text a global admin retypes to revoke the machine secret. */
export const BOT_RENEWER_SECRET_REVOKE_CONFIRM_TEXT = 'renewer-secret';

export type BotCredentialVerification = 'verified' | 'pending' | 'none';

/** Whether the worker has verified the credential that is current now. `pending` = a swap or a new
 *  token has not been verified yet (the server alarms 15 minutes after it). */
export function botCredentialVerification(
  state: BotAccountState,
  renewal: BotAccountRenewal,
): BotCredentialVerification {
  if (!state.tokenPresent) {
    return 'none';
  }
  return renewal.verifiedCredentialVersion === renewal.credentialVersion ? 'verified' : 'pending';
}

/** "Renew now" is offered only when the server says renewal is available, a token exists and no
 *  run is open. A pending request does not lock it: the server books a new request as "due now" and
 *  so skips the back-off, which is how the operator ends a long wait after a transient failure. */
export function canRequestRenewal(
  state: BotAccountState,
  renewal: BotAccountRenewal,
  busy: boolean,
): boolean {
  return (
    !busy &&
    renewal.available &&
    state.tokenPresent &&
    !renewal.runStartedAtUtc
  );
}

/** The send button of the machine secret: locked while empty (whitespace only counts as empty), a
 *  request is in flight, or renewal is not available (the route would answer 404). */
export function canSubmitRenewerSecret(secret: string, busy: boolean, available: boolean): boolean {
  return available && canSubmitBotToken(secret, busy);
}

function isPastExpiry(state: BotAccountState, now: Date): boolean {
  if (!state.expiresAtUtc) {
    return false;
  }
  const expires = Date.parse(state.expiresAtUtc);
  return !Number.isNaN(expires) && expires <= now.getTime();
}
