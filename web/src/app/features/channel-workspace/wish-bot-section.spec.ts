import { Dialog } from '@angular/cdk/dialog';
import { HttpErrorResponse } from '@angular/common/http';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { TranslocoTestingModule } from '@jsverse/transloco';
import { Observable, of, Subject, throwError } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import en from '../../../../public/i18n/en.json';
import { EVENT_SOURCE_FACTORY } from '../../core/live/event-source.factory';
import type { WishBotChannel } from '../../core/wishes/wish.model';
import { WishService } from '../../core/wishes/wish.service';
import { ConfirmDialog } from '../../shared/ui/confirm-dialog';
import { WishBotActivateDialog } from '../wishes/wish-bot-activate-dialog';
import { WishBotSection, wishBotView } from './wish-bot-section';

class FakeEventSource {
  onmessage: ((event: MessageEvent) => void) | null = null;
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(readonly url: string) {}
  close(): void {
    /* no-op */
  }
}

const T = en.wishes.bot;
const STAMP = '2026-11-29T10:00:00Z';

function bot(over: Partial<WishBotChannel> = {}): WishBotChannel {
  return {
    available: true,
    listed: true,
    enabled: false,
    activationPending: false,
    activationRequestedAtUtc: null,
    activationError: null,
    canActivate: true,
    canDeactivate: false,
    suspendedReason: null,
    editorCheckedAtUtc: null,
    activatedByLogin: null,
    activatedAtUtc: null,
    botSevenTvUserId: null,
    mode: 'manual',
    twitchChannelId: '1',
    ownerSevenTvUserId: null,
    ownerLookup: 'skipped',
    ...over,
  };
}

const PENDING = { activationPending: true, activationRequestedAtUtc: STAMP };
const ACTIVE = { mode: 'bot', enabled: true, activatedByLogin: 'sensitron' };

function apiError(status: number, errorCode?: string): HttpErrorResponse {
  return new HttpErrorResponse({ status, error: errorCode ? { errorCode } : null });
}

describe('wishBotView', () => {
  it('lets a version mismatch win over everything', () => {
    expect(wishBotView(bot(ACTIVE), true, true)).toBe('stale');
  });

  it('is hidden before the first answer', () => {
    expect(wishBotView(null, false, true)).toBe('hidden');
  });
});

describe('WishBotSection', () => {
  let getBot: ReturnType<typeof vi.fn<(channel: string) => Observable<WishBotChannel>>>;
  let withdrawBotRequest: ReturnType<
    typeof vi.fn<(channel: string, stamp: string) => Observable<void>>
  >;
  let deactivateBot: ReturnType<typeof vi.fn<(channel: string) => Observable<void>>>;
  let opened: { component: unknown; data: unknown; closed: Subject<unknown> }[];
  let fixture: ComponentFixture<WishBotSection>;

  async function create(botModeAvailable = true): Promise<void> {
    TestBed.configureTestingModule({
      imports: [
        WishBotSection,
        TranslocoTestingModule.forRoot({
          langs: { en },
          translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
        }),
      ],
      providers: [
        { provide: WishService, useValue: { getBot, withdrawBotRequest, deactivateBot } },
        {
          provide: Dialog,
          useValue: {
            open: (component: unknown, config: { data: unknown }) => {
              const closed = new Subject<unknown>();
              opened.push({ component, data: config.data, closed });
              return { closed, close: (result?: unknown) => closed.next(result) };
            },
          },
        },
        {
          provide: EVENT_SOURCE_FACTORY,
          useValue: (url: string) => new FakeEventSource(url) as unknown as EventSource,
        },
      ],
    });
    fixture = TestBed.createComponent(WishBotSection);
    fixture.componentRef.setInput('channelName', 'sensitron');
    fixture.componentRef.setInput('botModeAvailable', botModeAvailable);
    await settle();
  }

  async function settle(): Promise<void> {
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  function el(): HTMLElement {
    return fixture.nativeElement as HTMLElement;
  }

  function button(label: string): HTMLButtonElement | undefined {
    return Array.from(el().querySelectorAll('button')).find(
      (candidate) => candidate.textContent?.trim() === label,
    );
  }

  function text(): string {
    return el().textContent ?? '';
  }

  function status(): string {
    return el().querySelector('[role="status"]')?.textContent?.trim() ?? '';
  }

  async function click(label: string): Promise<void> {
    button(label)!.click();
    await settle();
  }

  async function confirmDialog(result: boolean): Promise<void> {
    const entry = opened.at(-1)!;
    expect(entry.component).toBe(ConfirmDialog);
    entry.closed.next(result);
    await settle();
  }

  beforeEach(() => {
    vi.useFakeTimers({
      toFake: ['Date', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'],
    });
    vi.setSystemTime(new Date('2026-11-29T12:00:00Z'));
    opened = [];
    getBot = vi.fn(() => of(bot()));
    withdrawBotRequest = vi.fn(() => of(undefined));
    deactivateBot = vi.fn(() => of(undefined));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe('states', () => {
    it('shows no block for an operator without bot and a channel outside the list', async () => {
      getBot.mockReturnValue(of(bot({ listed: false, available: false })));
      await create(false);

      expect(el().querySelector('h4')).toBeNull();
      expect(el().querySelectorAll('button')).toHaveLength(0);
    });

    it('says "not available" without a button for a listed channel the bot cannot serve', async () => {
      getBot.mockReturnValue(of(bot({ listed: true, available: false })));
      await create(false);

      expect(text()).toContain(T.unavailable);
      expect(el().querySelectorAll('button')).toHaveLength(0);
    });

    it('says "not available" without a button when the bot cannot serve a channel, flag or list alone', async () => {
      getBot.mockReturnValue(of(bot({ listed: false, available: false })));
      await create(true);

      expect(text()).toContain(T.unavailable);
      expect(el().querySelectorAll('button')).toHaveLength(0);
    });

    it('offers the activation for a listed, available channel without the permissions flag', async () => {
      getBot.mockReturnValue(of(bot({ listed: true, available: true })));
      await create(false);

      expect(button(T.activate)).toBeDefined();
    });

    it('offers the activation to an admin by id on an unlisted channel through the flag', async () => {
      getBot.mockReturnValue(of(bot({ listed: false, available: true })));
      await create(true);

      expect(button(T.activate)).toBeDefined();
    });

    it('offers the activation while off, with a stored reason above it', async () => {
      getBot.mockReturnValue(of(bot({ activationError: 'invitation_accepted_after_abort' })));
      await create();

      expect(button(T.activate)).toBeDefined();
      expect(text()).toContain(T.activationError.invitation_accepted_after_abort);
    });

    it('treats an unknown right (canActivate null) as "may try"', async () => {
      getBot.mockReturnValue(of(bot({ canActivate: null })));
      await create();

      expect(button(T.activate)).toBeDefined();
    });

    it('shows the sentence naming who may activate, and no button, when the caller may not', async () => {
      getBot.mockReturnValue(of(bot({ canActivate: false })));
      await create();

      expect(text()).toContain(T.cannotActivate);
      expect(button(T.activate)).toBeUndefined();
    });

    it('shows an open request with its time and offers re-check and withdrawal', async () => {
      getBot.mockReturnValue(of(bot(PENDING)));
      await create();

      expect(text()).toContain(T.state.pending);
      expect(text()).toContain(
        new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeStyle: 'short' }).format(
          new Date(STAMP),
        ),
      );
      expect(button(T.recheck)).toBeDefined();
      expect(button(T.withdraw)).toBeDefined();
    });

    it('shows a reload hint and no buttons for an answer without mode', async () => {
      getBot.mockReturnValue(of({ ...bot(), mode: undefined } as unknown as WishBotChannel));
      await create();

      expect(text()).toContain(T.reload);
      expect(el().querySelectorAll('button')).toHaveLength(0);
    });

    it('shows the active state with who activated it', async () => {
      getBot.mockReturnValue(of(bot({ ...ACTIVE, activatedAtUtc: STAMP })));
      await create();

      expect(text()).toContain(T.state.active);
      expect(text()).toContain('Activated by sensitron.');
    });

    it('shows the fallback with its reason and the manual sentence', async () => {
      getBot.mockReturnValue(
        of(bot({ mode: 'fallback', enabled: true, suspendedReason: 'not_editor' })),
      );
      await create();

      expect(text()).toContain(T.suspended.not_editor);
      expect(text()).toContain(T.state.fallback);
    });

    it('names no reason as "unavailable or being checked"', async () => {
      getBot.mockReturnValue(of(bot({ mode: 'fallback', enabled: true })));
      await create();

      expect(text()).toContain(T.suspended.none);
    });

    it('shows the fallback although the permissions say bot mode is not available (AK103)', async () => {
      getBot.mockReturnValue(of(bot({ mode: 'fallback', enabled: true, canDeactivate: true })));
      await create(false);

      expect(text()).toContain(T.state.fallback);
      expect(button(T.deactivate)).toBeDefined();
    });

    it('shows a switch-off without a live event once the 60 s refresh finds the fallback', async () => {
      getBot.mockReturnValueOnce(of(bot(ACTIVE)));
      await create();
      expect(text()).toContain(T.state.active);

      getBot.mockReturnValue(of(bot({ mode: 'fallback', enabled: true })));
      await vi.advanceTimersByTimeAsync(60_000);
      await settle();

      expect(text()).toContain(T.state.fallback);
    });
  });

  describe('activation entry', () => {
    it('opens the activation dialog for the channel and reads again after it closes', async () => {
      await create();
      const reads = getBot.mock.calls.length;

      await click(T.activate);
      expect(opened.at(-1)!.component).toBe(WishBotActivateDialog);
      expect(opened.at(-1)!.data).toEqual({ channelName: 'sensitron' });

      getBot.mockReturnValue(of(bot(PENDING)));
      opened.at(-1)!.closed.next(false);
      await settle();

      expect(getBot.mock.calls.length).toBeGreaterThan(reads);
      expect(button(T.withdraw)).toBeDefined();
    });
  });

  describe('activation guard', () => {
    it('opens no second dialog on a double click and clears an old error', async () => {
      await create();
      button(T.activate)!.click();
      button(T.activate)!.click();
      await settle();

      expect(opened).toHaveLength(1);
      expect(button(T.activate)!.getAttribute('aria-disabled')).toBe('true');
      expect(button(T.activate)!.disabled).toBe(false);
      opened[0].closed.next(false);
      await settle();
      expect(button(T.activate)!.getAttribute('aria-disabled')).toBeNull();
    });
  });

  describe('re-check', () => {
    it('only reads', async () => {
      getBot.mockReturnValue(of(bot(PENDING)));
      await create();
      const reads = getBot.mock.calls.length;

      await click(T.recheck);

      expect(getBot.mock.calls.length).toBeGreaterThan(reads);
      expect(withdrawBotRequest).not.toHaveBeenCalled();
      expect(deactivateBot).not.toHaveBeenCalled();
    });
  });

  describe('withdrawing', () => {
    it('sends the shown stamp to the new route, reads again and acknowledges', async () => {
      getBot.mockReturnValueOnce(of(bot(PENDING)));
      await create();
      getBot.mockReturnValue(of(bot()));

      await click(T.withdraw);

      expect(withdrawBotRequest).toHaveBeenCalledWith('sensitron', STAMP);
      expect(deactivateBot).not.toHaveBeenCalled();
      expect(button(T.activate)).toBeDefined();
      expect(status()).toBe(T.saved.withdrawn);
    });

    it('is not undone by a late "open" answer that began before the withdrawal', async () => {
      const late = new Subject<WishBotChannel>();
      getBot.mockReturnValueOnce(of(bot(PENDING)));
      await create();
      getBot.mockReturnValueOnce(late);
      await click(T.recheck);

      getBot.mockReturnValue(of(bot()));
      await click(T.withdraw);
      late.next(bot(PENDING));
      late.complete();
      await settle();

      expect(button(T.withdraw)).toBeUndefined();
      expect(button(T.activate)).toBeDefined();
    });

    it('shows "active" for a plain mod after 409 wish_bot_already_active, with no switch-off and no further write', async () => {
      getBot.mockReturnValueOnce(of(bot(PENDING)));
      await create();
      getBot.mockReturnValue(of(bot({ ...ACTIVE, canDeactivate: false })));
      withdrawBotRequest.mockReturnValue(
        throwError(() => apiError(409, 'wish_bot_already_active')),
      );

      await click(T.withdraw);

      expect(text()).toContain(T.state.active);
      expect(status()).toBe(T.saved.alreadyActive);
      expect(button(T.deactivate)).toBeUndefined();
      expect(deactivateBot).not.toHaveBeenCalled();
      expect(withdrawBotRequest).toHaveBeenCalledTimes(1);
    });

    it('offers the full confirmation to the broadcaster after 409 wish_bot_already_active, and writes nothing before it', async () => {
      getBot.mockReturnValueOnce(of(bot(PENDING)));
      await create();
      getBot.mockReturnValue(of(bot({ ...ACTIVE, canDeactivate: true })));
      withdrawBotRequest.mockReturnValue(
        throwError(() => apiError(409, 'wish_bot_already_active')),
      );

      await click(T.withdraw);

      expect(deactivateBot).not.toHaveBeenCalled();
      await click(T.deactivate);
      expect(opened.at(-1)!.component).toBe(ConfirmDialog);
      expect(opened.at(-1)!.data).toMatchObject({ message: T.deactivateConfirm.message });
      expect(deactivateBot).not.toHaveBeenCalled();
    });

    it('reads again and says the request was renewed after 409 wish_state_conflict', async () => {
      getBot.mockReturnValueOnce(of(bot(PENDING)));
      await create();
      const renewed = '2026-11-29T11:00:00Z';
      getBot.mockReturnValue(
        of(bot({ activationPending: true, activationRequestedAtUtc: renewed })),
      );
      withdrawBotRequest.mockReturnValue(throwError(() => apiError(409, 'wish_state_conflict')));

      await click(T.withdraw);

      expect(status()).toBe(T.saved.conflict);
      expect(button(T.withdraw)).toBeDefined();
      withdrawBotRequest.mockReturnValue(of(undefined));
      await click(T.withdraw);
      expect(withdrawBotRequest).toHaveBeenLastCalledWith('sensitron', renewed);
    });

    it('hints at a reload on a 404 without code and never falls back to the K4 route', async () => {
      getBot.mockReturnValue(of(bot(PENDING)));
      await create();
      withdrawBotRequest.mockReturnValue(throwError(() => apiError(404)));

      await click(T.withdraw);

      expect(text()).toContain(T.reload);
      expect(el().querySelectorAll('button')).toHaveLength(0);
      expect(deactivateBot).not.toHaveBeenCalled();
    });
  });

  describe('switching off', () => {
    beforeEach(() => {
      getBot.mockReturnValue(of(bot({ ...ACTIVE, canDeactivate: true })));
    });

    it('offers no switch-off to someone who may not (AK102)', async () => {
      getBot.mockReturnValue(of(bot({ ...ACTIVE, canDeactivate: false })));
      await create();

      expect(button(T.deactivate)).toBeUndefined();
    });

    it('writes only after the confirmation, and reads again', async () => {
      await create();
      await click(T.deactivate);
      expect(deactivateBot).not.toHaveBeenCalled();

      getBot.mockReturnValue(of(bot()));
      await confirmDialog(true);

      expect(deactivateBot).toHaveBeenCalledWith('sensitron');
      expect(button(T.activate)).toBeDefined();
      expect(status()).toBe(T.saved.deactivated);
    });

    it('writes nothing when the confirmation is cancelled', async () => {
      await create();
      await click(T.deactivate);
      await confirmDialog(false);

      expect(deactivateBot).not.toHaveBeenCalled();
    });

    it('lifts the explanation once a different activation shows up', async () => {
      getBot.mockReturnValue(of(bot({ ...ACTIVE, canDeactivate: true, activatedAtUtc: STAMP })));
      await create();
      deactivateBot.mockReturnValue(throwError(() => apiError(403, 'wish_settings_restricted')));
      await click(T.deactivate);
      await confirmDialog(true);
      expect(button(T.deactivate)).toBeUndefined();

      getBot.mockReturnValue(
        of(bot({ ...ACTIVE, canDeactivate: true, activatedAtUtc: '2026-11-29T11:30:00Z' })),
      );
      await vi.advanceTimersByTimeAsync(60_000);
      await settle();

      expect(button(T.deactivate)).toBeDefined();
    });

    it('removes the control and explains after 403 wish_settings_restricted', async () => {
      await create();
      deactivateBot.mockReturnValue(throwError(() => apiError(403, 'wish_settings_restricted')));
      await click(T.deactivate);
      await confirmDialog(true);

      expect(button(T.deactivate)).toBeUndefined();
      expect(text()).toContain(T.state.restricted);
    });
  });
});
