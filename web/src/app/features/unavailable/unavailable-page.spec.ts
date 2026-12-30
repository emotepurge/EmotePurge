import { Location } from '@angular/common';
import { HttpErrorResponse, provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { TranslocoTestingModule } from '@jsverse/transloco';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AuthService } from '../../core/auth/auth.service';
import { UnavailablePage } from './unavailable-page';

const TRANSLATIONS = {
  errors: {
    generic: 'generic',
    status: { offline: 'offline', rateLimited: 'rateLimited', server: 'server' },
    unavailable: { title: 'title', retry: 'retry' },
  },
};

describe('UnavailablePage', () => {
  const loadError = signal<HttpErrorResponse | null>(null);
  let fixture: ComponentFixture<UnavailablePage>;
  let host: HTMLElement;

  beforeEach(() => {
    loadError.set(new HttpErrorResponse({ status: 503 }));
    TestBed.configureTestingModule({
      imports: [
        TranslocoTestingModule.forRoot({
          langs: { de: TRANSLATIONS },
          translocoConfig: { availableLangs: ['de'], defaultLang: 'de' },
        }),
      ],
      providers: [
        provideRouter([]),
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: AuthService, useValue: { loadError } },
      ],
    });
    fixture = TestBed.createComponent(UnavailablePage);
    fixture.detectChanges();
    host = fixture.nativeElement as HTMLElement;
  });

  const alert = () => host.querySelector('[role="alert"]');
  const button = () => host.querySelector('button')!;

  it.each([
    [0, 'offline'],
    [429, 'rateLimited'],
    [503, 'server'],
    [418, 'generic'],
  ])('names the reason of a %i', (status, message) => {
    loadError.set(new HttpErrorResponse({ status }));
    fixture.detectChanges();

    expect(alert()?.textContent?.trim()).toBe(message);
  });

  it('opens the URL in the address bar again, once per attempt, and announces a repeated failure', async () => {
    let settle!: (value: boolean) => void;
    const navigate = vi
      .spyOn(TestBed.inject(Router), 'navigateByUrl')
      .mockReturnValue(new Promise((resolve) => (settle = resolve)));
    TestBed.inject(Location).go('/channels/someone/tags?q=a');
    const firstAlert = alert();

    button().click();
    button().click();
    fixture.detectChanges();

    expect(navigate).toHaveBeenCalledExactlyOnceWith('/channels/someone/tags?q=a', {
      replaceUrl: true,
    });
    expect(button().getAttribute('aria-disabled')).toBe('true');
    expect(alert()).toBe(firstAlert); // the message stands while the attempt runs

    settle(true);
    await fixture.whenStable();
    fixture.detectChanges();

    expect(button().getAttribute('aria-disabled')).toBeNull();
    // A new alert element: one whose text stays the same would not be read out again.
    expect(alert()).not.toBe(firstAlert);
  });
});
