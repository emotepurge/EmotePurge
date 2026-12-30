import { HttpErrorResponse } from '@angular/common/http';
import { defer, MonoTypeOperatorFunction, retry, throwError, timer } from 'rxjs';

/** One entry per repeat: three attempts in total. */
const RETRY_DELAYS_MS = [500, 1500];

/** Ceiling for all pauses together; a `Retry-After` that does not fit ends the retries at once. */
const MAX_TOTAL_WAIT_MS = 4000;

/**
 * Repeats a **read** whose failure says nothing about the answer: no connection (0), throttled
 * (429, ours or a proxy's) or a server error (5xx). Every other status is an answer and passes
 * straight through. After the last attempt the last error reaches the caller.
 */
export function retryTransient<T>(): MonoTypeOperatorFunction<T> {
  return (source) =>
    // defer: the budget belongs to one subscription, not to the operator.
    defer(() => {
      let waitedMs = 0;
      return source.pipe(
        retry({
          count: RETRY_DELAYS_MS.length,
          delay: (error: unknown, attempt) => {
            if (!isTransient(error)) {
              return throwError(() => error);
            }
            const delayMs = Math.max(RETRY_DELAYS_MS[attempt - 1], retryAfterMs(error));
            waitedMs += delayMs;
            return waitedMs > MAX_TOTAL_WAIT_MS ? throwError(() => error) : timer(delayMs);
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

/** The header in milliseconds; 0 when it is absent or uses the date form, which nothing here sends. */
function retryAfterMs(error: HttpErrorResponse): number {
  const seconds = Number(error.headers.get('Retry-After') ?? 0);
  return Number.isFinite(seconds) ? seconds * 1000 : 0;
}
