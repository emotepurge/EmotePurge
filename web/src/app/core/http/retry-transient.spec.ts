import { HttpErrorResponse, HttpHeaders } from '@angular/common/http';
import { defer, Observable, of, throwError } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { retryTransient } from './retry-transient';

describe('retryTransient', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  function failure(status: number, retryAfter?: string): HttpErrorResponse {
    return new HttpErrorResponse({
      status,
      headers: new HttpHeaders(retryAfter === undefined ? {} : { 'Retry-After': retryAfter }),
    });
  }

  /** Answers with `answers` in turn (an error or a value) and records what the caller saw. */
  function run(answers: (HttpErrorResponse | string)[]) {
    const seen = {
      attempts: 0,
      value: undefined as string | undefined,
      error: undefined as unknown,
    };
    const source: Observable<string> = defer(() => {
      const answer = answers[seen.attempts++];
      return typeof answer === 'string' ? of(answer) : throwError(() => answer);
    });
    source.pipe(retryTransient()).subscribe({
      next: (value) => (seen.value = value),
      error: (error: unknown) => (seen.error = error),
    });
    return seen;
  }

  it.each([0, 429, 500, 502, 503])(
    'repeats a %i with growing pauses until it succeeds',
    (status) => {
      const seen = run([failure(status), failure(status), 'ok']);

      expect(seen.attempts).toBe(1);
      vi.advanceTimersByTime(499);
      expect(seen.attempts).toBe(1);
      vi.advanceTimersByTime(1);
      expect(seen.attempts).toBe(2);
      vi.advanceTimersByTime(1499);
      expect(seen.attempts).toBe(2);
      vi.advanceTimersByTime(1);
      expect(seen.value).toBe('ok');
    },
  );

  it('gives up after three attempts and hands over the last error', () => {
    const last = failure(429);
    const seen = run([failure(503), failure(503), last, 'too late']);

    vi.advanceTimersByTime(60_000);

    expect(seen.attempts).toBe(3);
    expect(seen.error).toBe(last);
  });

  it.each([400, 401, 403, 404])('does not repeat a %i', (status) => {
    const seen = run([failure(status), 'ok']);

    vi.advanceTimersByTime(60_000);

    expect(seen.attempts).toBe(1);
    expect(seen.error).toBeInstanceOf(HttpErrorResponse);
  });

  it('waits as long as a short Retry-After asks', () => {
    const seen = run([failure(429, '2'), 'ok']);

    vi.advanceTimersByTime(1999);
    expect(seen.attempts).toBe(1);
    vi.advanceTimersByTime(1);
    expect(seen.value).toBe('ok');
  });

  it('gives up at once when Retry-After asks for longer than the whole budget', () => {
    const seen = run([failure(429, '30'), 'ok']);

    expect(seen.error).toBeInstanceOf(HttpErrorResponse);
    vi.advanceTimersByTime(60_000);
    expect(seen.attempts).toBe(1);
  });

  it('falls back to its own pause for a Retry-After it cannot read as seconds', () => {
    const seen = run([failure(503, 'Wed, 21 Oct 2026 07:28:00 GMT'), 'ok']);

    vi.advanceTimersByTime(500);

    expect(seen.value).toBe('ok');
  });
});
