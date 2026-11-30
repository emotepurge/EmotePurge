import { HttpErrorResponse } from '@angular/common/http';
import { DOCUMENT } from '@angular/common';
import { DestroyRef, inject, signal, Signal } from '@angular/core';
import { Observable, Subscription, timeout } from 'rxjs';

import { WishBotChannel, WishBotMode } from './wish.model';
import { isWishVersionMismatch, wishBotReadLacksMode } from './wish-version-mismatch';

/** Per-read timeout; a read that fails or times out changes nothing on screen (plan 2.7). */
export const WISH_BOT_READ_TIMEOUT_MS = 8000;
/** Refresh without an event, for a section that only watches: a switch-off raises no `wish.changed`. */
export const WISH_BOT_IDLE_INTERVAL_MS = 60_000;
/** Refresh while an activation is being observed. */
export const WISH_BOT_OBSERVE_INTERVAL_MS = 10_000;

export interface WishBotStateReaderOptions {
  /** One read of the channel state, without `includeOwner`. */
  read: (channelName: string) => Observable<WishBotChannel>;
  /** Reported once per change of `mode` between two applied answers, never for the first answer. */
  onModeChange?: (previous: WishBotMode, next: WishBotMode) => void;
  /**
   * Called synchronously after every answer that was applied to `state()` or that set
   * `versionMismatch()`, never for a dropped one. For a consumer that decides on each answer (the
   * activation flow, plan 2.5), without waiting for an effect to run.
   */
  onApplied?: () => void;
  /** Defaults to the document's visibility. */
  visible?: () => boolean;
  /** The document whose visibility is followed; defaults to the global one. */
  document?: Document;
}

/**
 * The channel's bot state, read one request at a time (plan 2.7). A trigger while a read runs only notes
 * "once more"; after the answer exactly one further read follows. Every read has a running number and
 * only an answer newer than the last applied one is applied. A command of the owner (`activate`,
 * withdraw, switch off) draws a boundary at its **completion** with `commandSettled()`: answers of reads
 * that began before it are dropped and a fresh read starts, so an old "request open" state cannot bring
 * the display back after a withdrawal. The running number is a safeguard on top of one-read-at-a-time.
 * On a version mismatch `state()` is cleared and `versionMismatch()` wins: no consumer may render buttons
 * from a state of the other version. One instance per user; `watch` switches channel and drops
 * everything.
 */
export class WishBotStateReader {
  private readonly stateSignal = signal<WishBotChannel | null>(null);
  private readonly mismatchSignal = signal(false);
  private readonly visible: () => boolean;
  private readonly doc: Document;
  private readonly onVisibilityChange: () => void;

  private channel: string | null = null;
  private epoch = 0;
  private issued = 0;
  private applied = 0;
  private boundary = 0;
  private running = false;
  private again = false;
  private subscription: Subscription | null = null;
  private intervalMs = WISH_BOT_IDLE_INTERVAL_MS;
  private timer: ReturnType<typeof setInterval> | null = null;

  /** The last applied state of the watched channel; `null` before the first answer. */
  readonly state: Signal<WishBotChannel | null> = this.stateSignal.asReadonly();
  /** The Api is another version than the tab (plan 2.12); cleared by the next good answer. */
  readonly versionMismatch: Signal<boolean> = this.mismatchSignal.asReadonly();

  constructor(private readonly options: WishBotStateReaderOptions) {
    this.doc = options.document ?? document;
    this.visible = options.visible ?? (() => this.doc.visibilityState !== 'hidden');
    this.onVisibilityChange = () => {
      if (this.visible()) {
        this.refresh();
      }
    };
    this.doc.addEventListener('visibilitychange', this.onVisibilityChange);
  }

  /** Starts (or continues) watching a channel; another channel drops state and in-flight read. */
  watch(channelName: string): void {
    if (channelName === this.channel) {
      return;
    }
    this.cancel();
    this.channel = channelName;
    this.epoch++;
    this.boundary = this.issued;
    this.stateSignal.set(null);
    this.mismatchSignal.set(false);
    this.restartTimer();
    this.refresh();
  }

  /** An explicit or event trigger (`wish.changed`). */
  refresh(): void {
    if (this.channel === null) {
      return;
    }
    this.again = true;
    this.pump();
  }

  /** The owner's own write command finished: drop reads begun before it, read afresh. */
  commandSettled(): void {
    this.boundary = this.issued;
    this.refresh();
  }

  /** 10 s while an activation is observed, the idle 60 s otherwise. */
  setObserving(observing: boolean): void {
    const intervalMs = observing ? WISH_BOT_OBSERVE_INTERVAL_MS : WISH_BOT_IDLE_INTERVAL_MS;
    if (intervalMs === this.intervalMs) {
      return;
    }
    this.intervalMs = intervalMs;
    this.restartTimer();
  }

  destroy(): void {
    this.cancel();
    this.channel = null;
    this.epoch++;
    this.stopTimer();
    this.doc.removeEventListener('visibilitychange', this.onVisibilityChange);
  }

  private pump(): void {
    if (this.running || this.channel === null || !this.again) {
      return;
    }
    this.again = false;
    this.running = true;
    const seq = ++this.issued;
    const epoch = this.epoch;
    const finish = () => {
      if (epoch !== this.epoch) {
        return;
      }
      this.running = false;
      this.subscription = null;
      this.pump();
    };
    const subscription = this.options
      .read(this.channel)
      .pipe(timeout(WISH_BOT_READ_TIMEOUT_MS))
      .subscribe({
        next: (dto) => this.apply(dto, seq, epoch),
        error: (error: unknown) => {
          if (epoch === this.epoch && seq > this.boundary && isMismatch(error)) {
            this.stateSignal.set(null);
            this.mismatchSignal.set(true);
            this.options.onApplied?.();
          }
          finish();
        },
        complete: finish,
      });
    // a source that completed synchronously already finished: do not keep its closed subscription
    if (this.running && epoch === this.epoch) {
      this.subscription = subscription;
    }
  }

  private apply(dto: WishBotChannel, seq: number, epoch: number): void {
    if (epoch !== this.epoch || seq <= this.boundary || seq <= this.applied) {
      return;
    }
    if (wishBotReadLacksMode(dto)) {
      this.stateSignal.set(null);
      this.mismatchSignal.set(true);
      this.options.onApplied?.();
      return;
    }
    this.applied = seq;
    this.mismatchSignal.set(false);
    const previous = this.stateSignal();
    this.stateSignal.set(dto);
    if (previous !== null && previous.mode !== dto.mode) {
      this.options.onModeChange?.(previous.mode, dto.mode);
    }
    this.options.onApplied?.();
  }

  private cancel(): void {
    this.subscription?.unsubscribe();
    this.subscription = null;
    this.running = false;
    this.again = false;
  }

  private restartTimer(): void {
    this.stopTimer();
    if (this.channel === null) {
      return;
    }
    this.timer = setInterval(() => {
      if (this.visible()) {
        this.refresh();
      }
    }, this.intervalMs);
  }

  private stopTimer(): void {
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }
}

function isMismatch(error: unknown): boolean {
  return error instanceof HttpErrorResponse && isWishVersionMismatch(error);
}

/** Creates a reader that is destroyed with the injecting scope; call from an injection context. */
export function createWishBotStateReader(options: WishBotStateReaderOptions): WishBotStateReader {
  const reader = new WishBotStateReader({ document: inject(DOCUMENT), ...options });
  inject(DestroyRef).onDestroy(() => reader.destroy());
  return reader;
}
