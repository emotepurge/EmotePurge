import { Dialog, DialogRef } from '@angular/cdk/dialog';
import { signal, WritableSignal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { TranslocoService, TranslocoTestingModule } from '@jsverse/transloco';
import { firstValueFrom } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import de from '../../../../public/i18n/de.json';
import en from '../../../../public/i18n/en.json';
import { SevenTvTokenService } from '../../core/seven-tv/seven-tv-token.service';
import type {
  WishBotActivationAction,
  WishBotActivationNotice,
  WishBotActivationStep,
} from '../../core/wishes/wish-bot-activation';
import { DIALOG_TITLE_ID } from '../../shared/ui/dialog';
import {
  openWishBotActivateDialog,
  WISH_BOT_ACTIVATION_FLOW,
  WishBotActivateDialog,
} from './wish-bot-activate-dialog';

/** A stand-in for the flow: writable signals, recorded calls. The flow's own rules are its spec's. */
class FakeFlow {
  readonly step: WritableSignal<WishBotActivationStep> = signal({ kind: 'consent' });
  readonly consentChecked = signal(false);
  readonly notice = signal<WishBotActivationNotice | null>(null);
  readonly target = signal<{ botSevenTvUserId: string } | null>(null);
  readonly actions = signal<readonly WishBotActivationAction[]>([]);
  readonly closeLocked = signal(false);
  readonly confirmed = signal(false);

  readonly calls: string[] = [];

  setConsent = vi.fn((checked: boolean) => {
    this.calls.push(`setConsent:${checked}`);
    this.consentChecked.set(checked);
  });
  confirm = vi.fn(() => this.calls.push('confirm'));
  cancelToken = vi.fn(() => this.calls.push('cancelToken'));
  tokenProvided = vi.fn(() => this.calls.push('tokenProvided'));
  writeAgain = vi.fn(() => this.calls.push('writeAgain'));
  checkNow = vi.fn(() => this.calls.push('checkNow'));
  reread = vi.fn(() => this.calls.push('reread'));
  startAgain = vi.fn(() => this.calls.push('startAgain'));
  restart = vi.fn(() => this.calls.push('restart'));
  recheck = vi.fn(() => this.calls.push('recheck'));

  show(
    step: WishBotActivationStep,
    actions: readonly WishBotActivationAction[] = [],
    locked = false,
  ): void {
    this.step.set(step);
    this.actions.set(actions);
    this.closeLocked.set(locked);
  }
}

describe('WishBotActivateDialog', () => {
  let flow: FakeFlow;
  let ref: DialogRef<boolean>;
  let result: { value: boolean | undefined; closed: boolean };
  let translate: (key: string) => string;

  beforeEach(async () => {
    sessionStorage.clear();
    flow = new FakeFlow();
    TestBed.configureTestingModule({
      imports: [
        TranslocoTestingModule.forRoot({
          langs: { de, en },
          translocoConfig: { availableLangs: ['de', 'en'], defaultLang: 'de' },
        }),
      ],
      providers: [{ provide: WISH_BOT_ACTIVATION_FLOW, useValue: () => flow }],
    });
    const transloco = TestBed.inject(TranslocoService);
    await firstValueFrom(transloco.load('de'));
    translate = (key) => transloco.translate(key);
    result = { value: undefined, closed: false };
    openWishBotActivateDialog(TestBed.inject(Dialog), { channelName: 'olaf' }).subscribe(
      (value) => {
        result = { value, closed: true };
      },
    );
    ref = TestBed.inject(Dialog).openDialogs[0] as DialogRef<boolean>;
    detect();
  });

  afterEach(() => {
    ref.close();
    TestBed.inject(Dialog).closeAll();
  });

  function detect(): void {
    TestBed.tick();
  }

  function dialog(): HTMLElement {
    return document.querySelector('[role="dialog"]') as HTMLElement;
  }

  function buttons(): HTMLButtonElement[] {
    return [...dialog().querySelectorAll('button')];
  }

  function button(key: string): HTMLButtonElement | undefined {
    const label = translate(key);
    return buttons().find((candidate) => candidate.textContent?.trim() === label);
  }

  function labels(): string[] {
    return buttons().map((candidate) => candidate.textContent?.trim() ?? '');
  }

  function escape(): void {
    document.body.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, bubbles: true }),
    );
    detect();
  }

  function statusText(): string {
    return (dialog().querySelector('[role="status"]') as HTMLElement).textContent?.trim() ?? '';
  }

  function tick(box: HTMLInputElement): void {
    box.click();
    detect();
  }

  it('stays open on browser back, so a locked step cannot be left that way', () => {
    expect(ref.config.closeOnNavigation).toBe(false);
  });

  describe('browser back', () => {
    function back(): void {
      window.dispatchEvent(new PopStateEvent('popstate'));
      detect();
    }

    it('closes the dialog in the consent step', () => {
      back();

      expect(result).toEqual({ value: false, closed: true });
    });

    it('stays open in a locked step and closes once the flow is back at the consent', () => {
      flow.show({ kind: 'preparing' } as WishBotActivationStep, [], true);
      detect();

      back();
      expect(result.closed).toBe(false);

      flow.show({ kind: 'consent' });
      detect();
      expect(result).toEqual({ value: false, closed: true });
    });

    it('names the channel in the consent step', () => {
      expect(dialog().textContent).toContain('olaf');
    });
  });

  describe('consent', () => {
    it('does not start a pass without the box', () => {
      const confirm = button('wishes.bot.dialog.confirm') as HTMLButtonElement;
      expect(confirm.getAttribute('aria-disabled')).toBe('true');
      expect(confirm.getAttribute('aria-describedby')).toBeTruthy();
      expect(
        document.getElementById(confirm.getAttribute('aria-describedby') as string),
      ).not.toBeNull();

      // Enter and Space on a button arrive as this very click; the handler is what holds it back.
      confirm.click();
      detect();

      expect(flow.confirm).not.toHaveBeenCalled();
    });

    it('starts exactly one pass once the box is ticked', () => {
      tick(dialog().querySelector('input[type="checkbox"]') as HTMLInputElement);
      const confirm = button('wishes.bot.dialog.confirm') as HTMLButtonElement;
      expect(confirm.getAttribute('aria-disabled')).toBeNull();

      confirm.click();

      expect(flow.confirm).toHaveBeenCalledTimes(1);
    });

    it('shows the three statements, found by their keys', () => {
      for (const name of ['removes', 'mods', 'off']) {
        const item = dialog().querySelector(`[data-statement="${name}"]`);
        expect(item?.textContent?.trim()).toBe(translate(`wishes.bot.dialog.statement.${name}`));
      }
    });

    it('shows the cleared box with the notice after a changed target', () => {
      flow.consentChecked.set(false);
      flow.notice.set({ kind: 'targetChanged', invitationMayExist: true });
      detect();

      const box = dialog().querySelector('input[type="checkbox"]') as HTMLInputElement;
      expect(box.checked).toBe(false);
      expect(statusText()).toContain(translate('wishes.bot.dialog.notice.targetChanged'));
      expect(dialog().textContent).toContain(translate('wishes.bot.dialog.invitationMayExist'));
    });
  });

  describe('as one dialog', () => {
    const steps: WishBotActivationStep[] = [
      { kind: 'consent' },
      { kind: 'token' },
      { kind: 'preparing' },
      { kind: 'writing' },
      { kind: 'confirmed' },
    ];

    it('has the role, one heading with the title id and the same accessible name in every step', () => {
      let name: string | null = null;
      for (const step of steps) {
        flow.show(step);
        detect();
        const labelledBy = dialog().getAttribute('aria-labelledby');
        expect(labelledBy).toBe(DIALOG_TITLE_ID);
        expect(document.querySelectorAll(`#${DIALOG_TITLE_ID}`)).toHaveLength(1);
        const heading = document.getElementById(DIALOG_TITLE_ID) as HTMLElement;
        name ??= heading.textContent;
        expect(heading.textContent).toBe(name);
      }
      expect(name?.trim()).toBe(translate('wishes.bot.dialog.title'));
    });

    it('keeps the status line mounted across every step', () => {
      const line = dialog().querySelector('[role="status"]');
      for (const step of steps) {
        flow.show(step);
        detect();
        expect(dialog().querySelector('[role="status"]')).toBe(line);
      }
    });
  });

  describe('token step', () => {
    beforeEach(() => {
      flow.consentChecked.set(true);
      flow.show({ kind: 'token' });
      detect();
    });

    it('goes back to the consent through the flow, which keeps the box', () => {
      (button('wishes.bot.dialog.back') as HTMLButtonElement).click();

      expect(flow.cancelToken).toHaveBeenCalledTimes(1);
    });

    it('goes on once a token is stored', () => {
      expect(flow.tokenProvided).not.toHaveBeenCalled();

      TestBed.inject(SevenTvTokenService).setToken('t-123');
      detect();

      expect(flow.tokenProvided).toHaveBeenCalledTimes(1);
    });

    it('can still be cancelled', () => {
      (button('common.cancel') as HTMLButtonElement).click();
      expect(result.closed).toBe(true);
    });
  });

  describe('closing', () => {
    const locked: WishBotActivationStep[] = [
      { kind: 'preparing' },
      { kind: 'writing' },
      { kind: 'requesting', path: 'write', editorState: null },
      { kind: 'reconciling' },
    ];

    it('is without effect in the four locked steps, Escape and the button alike, and works after', () => {
      for (const step of locked) {
        flow.show(step, [], true);
        detect();

        escape();
        const close = button('common.close') as HTMLButtonElement;
        close.click();
        detect();

        expect(close.disabled).toBe(true);
        expect(result.closed).toBe(false);
        expect(ref.disableClose).toBe(true);
      }

      flow.show({ kind: 'throttled' }, ['restart'], false);
      detect();
      expect(ref.disableClose).toBe(false);
      escape();
      expect(result.closed).toBe(true);
    });

    it('closes by the button once unlocked', () => {
      flow.show({ kind: 'throttled' }, ['restart'], false);
      detect();

      (button('common.close') as HTMLButtonElement).click();
      expect(result.closed).toBe(true);
    });

    it('answers true only for a confirmed activation', () => {
      flow.show({ kind: 'confirmed' });
      flow.confirmed.set(true);
      detect();
      (button('common.close') as HTMLButtonElement).click();

      expect(result.value).toBe(true);
    });

    it.each<[string, WishBotActivationStep]>([
      ['confirmedFallback', { kind: 'confirmedFallback', reason: null }],
      ['supersededActive', { kind: 'supersededActive' }],
      ['alreadyActive', { kind: 'alreadyActive', mode: 'bot' }],
      ['unresolved', { kind: 'unresolved', standing: 'pending', requestedAtUtc: null }],
    ])('answers false for %s', (_name, step) => {
      flow.show(step, ['restart']);
      detect();
      (button('common.close') as HTMLButtonElement).click();

      expect(result.value).toBe(false);
    });
  });

  describe('closing without a change detection in between', () => {
    it('refuses Escape the moment the flow locks, before anything renders', () => {
      flow.show({ kind: 'preparing' }, [], true);

      document.body.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, bubbles: true }),
      );

      expect(result.closed).toBe(false);
    });

    it('answers false for Escape before the activation is confirmed', () => {
      escape();
      expect(result).toEqual({ value: false, closed: true });
    });

    it('answers true for Escape once the activation is confirmed', () => {
      flow.show({ kind: 'confirmed' });
      flow.confirmed.set(true);
      detect();
      escape();
      expect(result).toEqual({ value: true, closed: true });
    });
  });

  describe('focus', () => {
    it('lands inside the dialog, not on the body, when the confirm button is replaced by progress', () => {
      tick(dialog().querySelector('input[type="checkbox"]') as HTMLInputElement);
      (button('wishes.bot.dialog.confirm') as HTMLButtonElement).focus();

      flow.show({ kind: 'preparing' }, [], true);
      detect();
      detect();

      expect(document.activeElement).not.toBe(document.body);
      expect(dialog().contains(document.activeElement)).toBe(true);
    });

    it('moves to the first follow-up button when the focused one is gone with its step', () => {
      flow.show({ kind: 'throttled' }, ['restart']);
      detect();
      (button('wishes.bot.dialog.actions.restart') as HTMLButtonElement).focus();

      flow.show({ kind: 'notStarted', reason: 'busy', ownerLookup: null, code: null }, [
        'startAgain',
      ]);
      detect();
      detect();

      expect(document.activeElement).toBe(button('wishes.bot.dialog.actions.startAgain'));
    });

    it('moves into the token step heading and back to the box', () => {
      flow.show({ kind: 'token' });
      detect();
      detect();
      expect(document.activeElement?.tagName).toBe('H3');

      flow.show({ kind: 'consent' });
      detect();
      detect();
      expect(document.activeElement?.getAttribute('type')).toBe('checkbox');
    });
  });

  describe('follow-up buttons', () => {
    const cases: [string, WishBotActivationStep, WishBotActivationAction[], string[]][] = [
      [
        'writeFailed after an absent re-read',
        { kind: 'writeFailed', result: 'unknown', message: null, reread: 'absent' },
        ['writeAgain'],
        ['wishes.bot.dialog.actions.writeAgain'],
      ],
      [
        'writeFailed after a usable re-read',
        { kind: 'writeFailed', result: 'rejected', message: 'nope', reread: 'usableEditor' },
        ['checkNow'],
        ['wishes.bot.dialog.actions.checkNow'],
      ],
      [
        'writeFailed lacking privileges after an unusable read',
        { kind: 'writeFailed', result: 'lackingPrivileges', message: null, reread: 'absent' },
        ['reread'],
        ['wishes.bot.dialog.actions.reread'],
      ],
      [
        'skipped for an unavailable bot',
        { kind: 'skipped', reason: 'botUnavailable', reread: null },
        ['reread'],
        ['wishes.bot.dialog.actions.reread'],
      ],
      ['throttled', { kind: 'throttled' }, ['restart'], ['wishes.bot.dialog.actions.restart']],
      [
        'notStarted busy',
        { kind: 'notStarted', reason: 'busy', ownerLookup: null, code: null },
        ['startAgain'],
        ['wishes.bot.dialog.actions.startAgain'],
      ],
      [
        'unconfirmed',
        { kind: 'unconfirmed', requestedAtUtc: '2026-11-29T10:00:00Z' },
        ['recheck'],
        ['wishes.bot.dialog.actions.recheck'],
      ],
      ['apiRejected 403', rejected(403), [], []],
    ];

    function rejected(status: number): WishBotActivationStep {
      return {
        kind: 'apiRejected',
        status,
        code: 'wish_bot_activation_forbidden',
        messageKey: 'errors.api.wish_bot_activation_forbidden',
        invitationMayExist: false,
      };
    }

    it.each(cases)('offers exactly the listed buttons for %s', (_name, step, actions, keys) => {
      flow.show(step, actions);
      detect();

      expect(labels()).toEqual([translate('common.close'), ...keys.map((key) => translate(key))]);
    });

    it('runs the action it is named for', () => {
      const all: WishBotActivationAction[] = [
        'writeAgain',
        'checkNow',
        'reread',
        'startAgain',
        'restart',
        'recheck',
      ];
      flow.show({ kind: 'throttled' }, all);
      detect();
      for (const action of all) {
        (button(`wishes.bot.dialog.actions.${action}`) as HTMLButtonElement).click();
      }

      expect(flow.calls).toEqual(all);
    });

    it('shows no button that sends for an unresolved request, only start over and close', () => {
      flow.show({ kind: 'unresolved', standing: 'none', requestedAtUtc: null }, ['restart']);
      detect();

      expect(labels()).toEqual([
        translate('common.close'),
        translate('wishes.bot.dialog.actions.restart'),
      ]);
    });

    it('has no trailing ellipsis on any button label', () => {
      flow.show({ kind: 'throttled' }, [
        'writeAgain',
        'checkNow',
        'reread',
        'startAgain',
        'restart',
        'recheck',
      ]);
      detect();

      for (const label of labels()) {
        expect(label).not.toMatch(/(…|\.\.\.)$/);
      }
    });
  });

  describe('states the hand-off named', () => {
    it.each<[string, WishBotActivationStep]>([
      [
        'unreadable first read',
        { kind: 'notStarted', reason: 'unreadable', ownerLookup: null, code: null },
      ],
      [
        'channel refused with its code',
        {
          kind: 'notStarted',
          reason: 'channelRefused',
          ownerLookup: null,
          code: 'wishes_disabled',
        },
      ],
      ['rereading', { kind: 'rereading' }],
      ['version mismatch while observing', { kind: 'versionMismatch', invitationMayExist: true }],
    ])('speaks %s in words, not as a key', (_name, step) => {
      flow.show(step);
      detect();

      expect(statusText()).not.toBe('');
      expect(statusText()).not.toMatch(/^(wishes|errors)\./);
    });

    it('has the same dialog keys in both locales', () => {
      const keys = (tree: unknown, prefix = ''): string[] =>
        Object.entries(tree as Record<string, unknown>).flatMap(([name, value]) =>
          typeof value === 'object' && value !== null
            ? keys(value, `${prefix}${name}.`)
            : [`${prefix}${name}`],
        );
      const german = keys(de.wishes.bot).sort();
      const english = keys(en.wishes.bot).sort();

      expect(german.length).toBeGreaterThan(40);
      expect(english).toEqual(german);
    });

    it('notes a possible invitation on a refusal, a changed target and a version mismatch', () => {
      const note = translate('wishes.bot.dialog.invitationMayExist');
      flow.show({
        kind: 'apiRejected',
        status: 409,
        code: 'wish_bot_unavailable',
        messageKey: 'errors.api.wish_bot_unavailable',
        invitationMayExist: true,
      });
      detect();
      expect(dialog().textContent).toContain(note);

      flow.show({ kind: 'versionMismatch', invitationMayExist: true });
      detect();
      expect(dialog().textContent).toContain(note);

      flow.show({ kind: 'versionMismatch', invitationMayExist: false });
      detect();
      expect(dialog().textContent).not.toContain(note);
      expect(dialog().textContent).toContain(translate('wishes.bot.reload'));
    });

    it('shows the repair guidance with the bot profile link after an unusable read', () => {
      flow.target.set({ botSevenTvUserId: '01BOT' });
      flow.show({ kind: 'writeFailed', result: 'unknown', message: null, reread: 'needsRepair' }, [
        'reread',
      ]);
      detect();

      const link = dialog().querySelector('a') as HTMLAnchorElement;
      expect(link.href).toBe('https://7tv.app/users/01BOT');
      expect(link.target).toBe('_blank');
    });

    it('announces what a re-read found, not just that one runs', () => {
      const failed = (reread: 'reading' | 'absent' | 'usableEditor' | 'unreadable') =>
        flow.show({ kind: 'writeFailed', result: 'unknown', message: null, reread }, []);
      const seen: string[] = [];
      for (const reread of ['reading', 'absent', 'usableEditor', 'unreadable'] as const) {
        failed(reread);
        detect();
        seen.push(statusText());
      }

      expect(new Set(seen).size).toBe(4);
      expect(seen[0]).toContain(translate('wishes.bot.dialog.reread.reading'));
      expect(seen[1]).toContain(translate('wishes.bot.dialog.reread.absent'));
      expect(seen[2]).toContain(translate('wishes.bot.dialog.reread.usableEditor'));
      expect(seen[3]).toContain(translate('wishes.bot.dialog.reread.unreadable'));
    });

    it('speaks the possible invitation and the reload hint in the live region', () => {
      flow.show({ kind: 'versionMismatch', invitationMayExist: true });
      detect();

      expect(statusText()).toContain(translate('wishes.bot.dialog.invitationMayExist'));
      expect(statusText()).toContain(translate('wishes.bot.reload'));
    });

    it('shows 7TV text on a rejection', () => {
      flow.show(
        { kind: 'writeFailed', result: 'rejected', message: 'Too many editors', reread: 'reading' },
        [],
      );
      detect();

      expect(statusText()).toContain('Too many editors');
    });
  });
});

describe('WishBotActivateDialog selector', () => {
  it('is exported for the section', () => {
    expect(WishBotActivateDialog).toBeDefined();
  });
});
