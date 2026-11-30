import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ApplicationRef } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { TranslocoTestingModule } from '@jsverse/transloco';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { BotAccountState } from '../../core/admin/admin.model';
import { LanguageService } from '../../core/i18n/language.service';
import { AdminBotAccountPage } from './admin-bot-account-page';

const STATE: BotAccountState = {
  tokenPresent: false,
  status: 'none',
  expiresAtUtc: null,
  expiresInDays: null,
  botSevenTvUserId: null,
  lastVerifiedAtUtc: null,
  lastErrorCode: null,
  killSwitch: false,
  pausedUntilUtc: null,
  renewal: {
    available: true,
    requestedAtUtc: null,
    runStartedAtUtc: null,
    lastRunOutcome: null,
    lastSucceededAtUtc: null,
    lastErrorCode: null,
    failureCount: 0,
    nextAttemptAtUtc: null,
    sessionState: null,
    sessionExpiresAtUtc: null,
    renewerSeenAtUtc: null,
    secretSetAtUtc: null,
    verifiedCredentialVersion: 1,
    credentialVersion: 1,
  },
  alertReasons: [],
  wishes: {
    queue: { adds: 0, confirms: 0, removals: 0 },
    botChannels: 0,
    suspendedChannels: 0,
    openRepairChecks: 0,
  },
};

describe('AdminBotAccountPage — the token field', () => {
  let httpMock: HttpTestingController;
  let page: AdminBotAccountPage;
  let fixture: ComponentFixture<AdminBotAccountPage>;
  // The protected members are the page's behaviour; reach them without widening the class.
  type Internals = {
    tokenInput: { set(v: string): void; (): string };
    secretInput: { set(v: string): void; (): string };
    canSubmitSecret: () => boolean;
    submitSecret(event: Event): void;
    canSubmit: () => boolean;
    submitToken(event: Event): void;
    errorMessage: () => string | null;
    saved: () => boolean;
    reload(): void;
  };
  const internals = () => page as unknown as Internals;

  beforeEach(async () => {
    TestBed.configureTestingModule({
      imports: [
        TranslocoTestingModule.forRoot({
          langs: { de: {} },
          translocoConfig: { availableLangs: ['de'], defaultLang: 'de' },
        }),
      ],
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    httpMock = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(AdminBotAccountPage);
    page = fixture.componentInstance;
    fixture.detectChanges();
    httpMock.expectOne('/api/admin/bot-account').flush(STATE);
    await fixture.whenStable();
  });

  afterEach(() => {
    httpMock.verify();
  });

  it('keeps the send button locked while the field is empty', () => {
    expect(internals().canSubmit()).toBe(false);
    internals().tokenInput.set('a.b.c');
    expect(internals().canSubmit()).toBe(true);
  });

  it('empties the field after a successful send', () => {
    internals().tokenInput.set('a.b.c');
    internals().submitToken(new Event('submit'));
    expect(internals().tokenInput()).toBe('');
    const req = httpMock.expectOne('/api/admin/bot-account/token');
    expect(req.request.body).toEqual({ token: 'a.b.c' });
    req.flush(null, { status: 204, statusText: 'No Content' });
    TestBed.tick();
    httpMock.expectOne('/api/admin/bot-account').flush(STATE);
  });

  it('empties the field after a failed send and names the error code', () => {
    internals().tokenInput.set('nonsense');
    internals().submitToken(new Event('submit'));
    expect(internals().tokenInput()).toBe('');
    httpMock
      .expectOne('/api/admin/bot-account/token')
      .flush({ errorCode: 'bot_account_token_malformed' }, { status: 400, statusText: 'Bad' });
    expect(internals().errorMessage()).toBe('errors.api.bot_account_token_malformed');
  });

  it('drops the saved notice on a manual refresh', async () => {
    internals().tokenInput.set('a.b.c');
    internals().submitToken(new Event('submit'));
    httpMock
      .expectOne('/api/admin/bot-account/token')
      .flush(null, { status: 204, statusText: 'No Content' });
    TestBed.tick();
    httpMock.expectOne('/api/admin/bot-account').flush(STATE);
    await TestBed.inject(ApplicationRef).whenStable();
    expect(internals().saved()).toBe(true);

    internals().reload();
    TestBed.tick();
    httpMock.expectOne('/api/admin/bot-account').flush(STATE);

    expect(internals().saved()).toBe(false);
  });

  it('announces the success through a status region that was mounted before the text', async () => {
    const region = () =>
      fixture.nativeElement.querySelector('span[role="status"]') as HTMLElement | null;
    const before = region();
    expect(before).not.toBeNull();
    expect(before?.textContent?.trim()).toBe('');

    internals().tokenInput.set('a.b.c');
    internals().submitToken(new Event('submit'));
    httpMock
      .expectOne('/api/admin/bot-account/token')
      .flush(null, { status: 204, statusText: 'No Content' });
    TestBed.tick();
    httpMock.expectOne('/api/admin/bot-account').flush(STATE);
    await fixture.whenStable();

    expect(region()).toBe(before);
    expect(region()?.textContent?.trim()).toBe('admin.botAccount.tokenSaved');
    expect(
      fixture.nativeElement.querySelector('app-notice-banner[aria-hidden="true"]'),
    ).not.toBeNull();
  });

  it('drops a failed action error on a manual refresh', async () => {
    internals().tokenInput.set('nonsense');
    internals().submitToken(new Event('submit'));
    httpMock
      .expectOne('/api/admin/bot-account/token')
      .flush({ errorCode: 'bot_account_token_malformed' }, { status: 400, statusText: 'Bad' });
    expect(internals().errorMessage()).not.toBeNull();

    internals().reload();
    TestBed.tick();
    httpMock.expectOne('/api/admin/bot-account').flush(STATE);

    expect(internals().errorMessage()).toBeNull();
  });

  it('keeps the secret button locked while its field is empty', () => {
    expect(internals().canSubmitSecret()).toBe(false);
    internals().secretInput.set('x'.repeat(43));
    expect(internals().canSubmitSecret()).toBe(true);
  });

  it('empties the secret field after a successful send and sends it only in the body', () => {
    internals().secretInput.set('s3cret');
    internals().submitSecret(new Event('submit'));
    expect(internals().secretInput()).toBe('');
    const req = httpMock.expectOne('/api/admin/bot-account/renewer-secret');
    expect(req.request.body).toEqual({ secret: 's3cret' });
    req.flush(null, { status: 204, statusText: 'No Content' });
    TestBed.tick();
    httpMock.expectOne('/api/admin/bot-account').flush(STATE);
    expect(internals().errorMessage()).toBeNull();
  });

  it('empties the secret field after a failed send and names the error code only', () => {
    internals().secretInput.set('s3cret');
    internals().submitSecret(new Event('submit'));
    expect(internals().secretInput()).toBe('');
    httpMock
      .expectOne('/api/admin/bot-account/renewer-secret')
      .flush(
        { errorCode: 'bot_account_renewer_secret_malformed' },
        { status: 400, statusText: 'Bad' },
      );
    expect(internals().errorMessage()).toBe('errors.api.bot_account_renewer_secret_malformed');
  });
});

describe('AdminBotAccountPage — alarm reasons and availability', () => {
  let httpMock: HttpTestingController;

  function mount(state: BotAccountState): ComponentFixture<AdminBotAccountPage> {
    TestBed.configureTestingModule({
      imports: [
        TranslocoTestingModule.forRoot({
          langs: { de: {} },
          translocoConfig: { availableLangs: ['de'], defaultLang: 'de' },
        }),
      ],
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    httpMock = TestBed.inject(HttpTestingController);
    const fixture = TestBed.createComponent(AdminBotAccountPage);
    fixture.detectChanges();
    httpMock.expectOne('/api/admin/bot-account').flush(state);
    return fixture;
  }

  afterEach(() => {
    httpMock.verify();
  });

  it('lists every alarm reason as its own list item', async () => {
    const fixture = mount({ ...STATE, alertReasons: ['renewal_failed', 'renewer_silent'] });
    await fixture.whenStable();
    fixture.detectChanges();
    const items = Array.from(
      (fixture.nativeElement as HTMLElement).querySelectorAll('app-notice-banner li'),
    ).map((li) => li.textContent?.trim());
    expect(items).toEqual([
      'admin.botAccount.alertReasons.renewal_failed',
      'admin.botAccount.alertReasons.renewer_silent',
    ]);
  });

  it('offers neither renew nor the secret field when renewal is not available', async () => {
    const fixture = mount({ ...STATE, renewal: { ...STATE.renewal, available: false } });
    await fixture.whenStable();
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    expect(root.querySelector('#bot-account-secret-input')).toBeNull();
    const page = fixture.componentInstance as unknown as { canRenew: () => boolean };
    expect(page.canRenew()).toBe(false);
  });
});

describe('AdminBotAccountPage — renewal labels follow the language', () => {
  let httpMock: HttpTestingController;

  afterEach(() => {
    httpMock.verify();
    localStorage.removeItem('ep_lang');
  });

  it('re-translates the last run and the session label on a language switch without a reload', async () => {
    TestBed.configureTestingModule({
      imports: [
        TranslocoTestingModule.forRoot({
          langs: {
            de: {
              admin: {
                botAccount: {
                  renewal: {
                    outcome: { unavailable: 'Nicht erreichbar' },
                    sessionState: { malformed: 'Unlesbar' },
                  },
                },
              },
            },
            en: {
              admin: {
                botAccount: {
                  renewal: {
                    outcome: { unavailable: 'Unavailable' },
                    sessionState: { malformed: 'Unreadable' },
                  },
                },
              },
            },
          },
          translocoConfig: { availableLangs: ['de', 'en'], defaultLang: 'de' },
          preloadLangs: true,
        }),
      ],
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    httpMock = TestBed.inject(HttpTestingController);
    const languageService = TestBed.inject(LanguageService);
    languageService.setLang('de');
    const fixture = TestBed.createComponent(AdminBotAccountPage);
    fixture.detectChanges();
    httpMock.expectOne('/api/admin/bot-account').flush({
      ...STATE,
      renewal: { ...STATE.renewal, lastRunOutcome: 'unavailable', sessionState: 'malformed' },
    });
    await fixture.whenStable();
    const page = fixture.componentInstance as unknown as {
      lastRunText: () => string;
      sessionText: () => string;
    };
    expect([page.lastRunText(), page.sessionText()]).toEqual(['Nicht erreichbar', 'Unlesbar']);

    languageService.setLang('en');
    await fixture.whenStable();

    expect(languageService.lang()).toBe('en');
    expect([page.lastRunText(), page.sessionText()]).toEqual(['Unavailable', 'Unreadable']);
  });
});
