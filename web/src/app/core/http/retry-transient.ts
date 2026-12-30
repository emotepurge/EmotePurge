import { HttpErrorResponse } from '@angular/common/http';
import { defer, MonoTypeOperatorFunction, retry, throwError, timer } from 'rxjs';

/** One entry per repeat: three attempts in total. */
const RETRY_DELAYS_MS = [500, 1500];

/**
 * No repeat starts later than this after the first attempt did, the attempts' own duration included.
 * A `Retry-After` that does not fit, or an attempt that took too long, ends the retries at once.
 */
const RETRY_WINDOW_MS = 4000;

/**
 * Repeats a **read** whose failure says nothing about the answer: no connection (0), throttled
 * (429, ours or a proxy's) or a server error (5xx). Every other status is an answer and passes
 * straight through. After the last attempt the last error reaches the caller.
 */
export function retryTransient<T>(): MonoTypeOperatorFunction<T> {
  return (source) =>
    // defer: the window belongs to one subscription, not to the operator.
    defer(() => {
      const startedAt = Date.now();
      return source.pipe(
        retry({
          count: RETRY_DELAYS_MS.length,
          delay: (error: unknown, attempt) => {
            if (!isTransient(error)) {
              return throwError(() => error);
            }
            const delayMs = Math.max(RETRY_DELAYS_MS[attempt - 1], retryAfterMs(error));
            return Date.now() - startedAt + delayMs > RETRY_WINDOW_MS
              ? throwError(() => error)
              : timer(delayMs);
          },
        }),
      );
    });
}

function isTransient(error: unknown): error is HttpErrorResponse {
  return (
    error instanceof HttpErrorResponse &&
    (error.status === 0 || error.status === 429 || error.status >= 500)
  );
}

/** The header (seconds or an HTTP date) in milliseconds from now; 0 when absent or unreadable. */
function retryAfterMs(error: HttpErrorResponse): number {
  const value = error.headers.get('Retry-After') ?? '0';
  const seconds = Number(value);
  const ms = Number.isNaN(seconds) ? Date.parse(value) - Date.now() : seconds * 1000;
  return Number.isNaN(ms) ? 0 : ms;
}
