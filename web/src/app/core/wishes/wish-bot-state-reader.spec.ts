import { HttpErrorResponse } from '@angular/common/http';
import { Subject, throwError } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  WISH_BOT_OBSERVE_INTERVAL_MS,
  WISH_BOT_READ_TIMEOUT_MS,
  WishBotStateReader,
} from './wish-bot-state-reader';
import { WishBotChannel, WishBotMode } from './wish.model';

function dto(over: Partial<WishBotChannel> = {}): WishBotChannel {
  return { enabled: false, mode: 'manual', activationPending: false, ...over } as WishBotChannel;
}

interface Call {
  channel: string;
  reply: Subject<WishBotChannel>;
}

describe('WishBotStateReader', () => {
  let calls: Call[];
  let modeChanges: [WishBotMode, WishBotMode][];
  let visible: boolean;
  let reader: WishBotStateReader;

  beforeEach(() => {
    vi.useFakeTimers();
    calls = [];
    modeChanges = [];
    visible = true;
    reader = new WishBotStateReader({
      read: (channel) => {
        const reply = new Subject<WishBotChannel>();
        calls.push({ channel, reply });
        return reply;
      },
      onModeChange: (previous, next) => modeChanges.push([previous, next]),
      visible: () => visible,
    });
  });

  afterEach(() => {
    reader.destroy();
    vi.useRealTimers();
  });

  function answer(index: number, body: WishBotChannel): void {
    calls[index].reply.next(body);
    calls[index].reply.complete();
  }

  it('runs one read at a time and follows three simultaneous triggers with exactly one more', () => {
    reader.watch('handofblood');
    reader.refresh();
    reader.refresh();
    reader.refresh();
    expect(calls).toHaveLength(1);

    answer(0, dto());
    expect(calls).toHaveLength(2);

    answer(1, dto());
    expect(calls).toHaveLength(2);
    expect(reader.state()).toEqual(dto());
  });

  it('drops the answer of a read that began before a command finished and reads afresh', () => {
    reader.watch('handofblood');
    answer(0, dto({ activationPending: false }));

    reader.refresh();
    expect(calls).toHaveLength(2);
    // the withdrawal completes while the second read is still out
    reader.commandSettled();
    answer(1, dto({ activationPending: true }));

    expect(reader.state()?.activationPending).toBe(false);
    expect(calls).toHaveLength(3);
    answer(2, dto({ activationPending: false, enabled: false }));
    expect(reader.state()?.activationPending).toBe(false);
  });

  it('keeps the shown state when a read fails or runs into the timeout', () => {
    reader.watch('handofblood');
    answer(0, dto({ botSevenTvUserId: 'bot-1' }));

    reader.refresh();
    vi.advanceTimersByTime(WISH_BOT_READ_TIMEOUT_MS + 1);
    expect(reader.state()?.botSevenTvUserId).toBe('bot-1');
    expect(reader.versionMismatch()).toBe(false);

    // the timed-out read was released, so the next trigger reads again
    expect(calls).toHaveLength(2);
    reader.refresh();
    expect(calls).toHaveLength(3);
  });

  it('refreshes on its interval only while the document is visible, and when it becomes visible', () => {
    reader.watch('handofblood');
    answer(0, dto());

    visible = false;
    vi.advanceTimersByTime(180_000);
    expect(calls).toHaveLength(1);

    visible = true;
    document.dispatchEvent(new Event('visibilitychange'));
    expect(calls).toHaveLength(2);
    answer(1, dto());

    vi.advanceTimersByTime(60_000);
    expect(calls).toHaveLength(3);
  });

  it('uses ten seconds while an activation is observed', () => {
    reader.watch('handofblood');
    answer(0, dto());
    reader.setObserving(true);

    vi.advanceTimersByTime(WISH_BOT_OBSERVE_INTERVAL_MS);
    expect(calls).toHaveLength(2);
  });

  it('drops state and the running read when the channel changes', () => {
    reader.watch('handofblood');
    answer(0, dto({ mode: 'bot' }));
    reader.watch('esembe');

    expect(reader.state()).toBeNull();
    expect(calls).toHaveLength(2);
    expect(calls[1].channel).toBe('esembe');

    // a late answer of the old channel can no longer arrive; the new one is applied alone
    answer(1, dto({ mode: 'manual' }));
    expect(reader.state()?.mode).toBe('manual');
    expect(modeChanges).toEqual([]);
  });

  it('ignores a late answer of the old channel and of a timed-out read', () => {
    reader.watch('handofblood');
    answer(0, dto({ mode: 'bot' }));
    reader.refresh();
    reader.watch('esembe');
    answer(2, dto({ mode: 'manual' }));
    calls[1].reply.next(dto({ mode: 'fallback' }));
    expect(reader.state()?.mode).toBe('manual');
    expect(modeChanges).toEqual([]);

    reader.refresh();
    vi.advanceTimersByTime(WISH_BOT_READ_TIMEOUT_MS + 1);
    calls[3].reply.next(dto({ mode: 'bot' }));
    expect(reader.state()?.mode).toBe('manual');
    expect(modeChanges).toEqual([]);
  });

  it('keeps the state and no mismatch when a read fails with 500 or channel_not_found', () => {
    reader.watch('handofblood');
    answer(0, dto({ botSevenTvUserId: 'bot-1' }));

    reader.refresh();
    calls[1].reply.error(new HttpErrorResponse({ status: 500 }));
    reader.refresh();
    calls[2].reply.error(
      new HttpErrorResponse({ status: 404, error: { errorCode: 'channel_not_found' } }),
    );

    expect(reader.state()?.botSevenTvUserId).toBe('bot-1');
    expect(reader.versionMismatch()).toBe(false);
  });

  it('does not restart its timer when the observing state is unchanged', () => {
    reader.watch('handofblood');
    answer(0, dto());
    vi.advanceTimersByTime(50_000);
    reader.setObserving(false);
    vi.advanceTimersByTime(10_000);
    expect(calls).toHaveLength(2);
  });

  it('reports a mode change once per change, never for the first state', () => {
    reader.watch('handofblood');
    answer(0, dto({ mode: 'bot' }));
    expect(modeChanges).toEqual([]);

    reader.refresh();
    answer(1, dto({ mode: 'bot' }));
    expect(modeChanges).toEqual([]);

    reader.refresh();
    answer(2, dto({ mode: 'fallback' }));
    expect(modeChanges).toEqual([['bot', 'fallback']]);

    reader.refresh();
    answer(3, dto({ mode: 'fallback' }));
    expect(modeChanges).toHaveLength(1);
  });

  it('clears a shown state when a later answer shows a version mismatch', () => {
    reader.watch('handofblood');
    answer(0, dto({ mode: 'bot' }));
    reader.refresh();
    calls[1].reply.error(new HttpErrorResponse({ status: 405 }));

    expect(reader.versionMismatch()).toBe(true);
    expect(reader.state()).toBeNull();
  });

  it('flags a version mismatch for a K4 body and for a missing route, and clears it on a good answer', () => {
    reader.watch('handofblood');
    answer(0, { available: true } as unknown as WishBotChannel);
    expect(reader.versionMismatch()).toBe(true);
    expect(reader.state()).toBeNull();

    reader.refresh();
    calls[1].reply.error(new HttpErrorResponse({ status: 404 }));
    expect(reader.versionMismatch()).toBe(true);

    reader.refresh();
    answer(2, dto());
    expect(reader.versionMismatch()).toBe(false);
    expect(reader.state()).toEqual(dto());
  });

  it('reads through a synchronously failing source without getting stuck', () => {
    let reads = 0;
    const failing = new WishBotStateReader({
      read: () => {
        reads++;
        return throwError(() => new HttpErrorResponse({ status: 500 }));
      },
      visible: () => true,
    });
    failing.watch('handofblood');
    expect(reads).toBe(1);
    failing.refresh();
    expect(reads).toBe(2);
    expect(failing.state()).toBeNull();
    failing.destroy();
  });
  it('reports each applied answer synchronously, never a dropped, failed or stale one', () => {
    const applied: (WishBotChannel | null)[] = [];
    const observed = new WishBotStateReader({
      read: (channel) => {
        const reply = new Subject<WishBotChannel>();
        calls.push({ channel, reply });
        return reply;
      },
      onApplied: () => applied.push(observed.state()),
      visible: () => true,
    });
    observed.watch('handofblood');
    answer(0, dto({ activationPending: true }));
    expect(applied).toEqual([dto({ activationPending: true })]);

    // a failed read changes nothing and reports nothing
    observed.refresh();
    calls[1].reply.error(new HttpErrorResponse({ status: 500 }));
    expect(applied).toHaveLength(1);

    // an answer from before a command boundary is dropped and not reported
    observed.refresh();
    observed.commandSettled();
    answer(2, dto({ enabled: true }));
    expect(applied).toHaveLength(1);

    answer(3, { available: true } as unknown as WishBotChannel);
    expect(applied).toEqual([dto({ activationPending: true }), null]);
    expect(observed.versionMismatch()).toBe(true);
    observed.destroy();
  });
});
