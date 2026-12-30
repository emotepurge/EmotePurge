import { Location } from '@angular/common';
import { provideHttpClient } from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
  TestRequest,
} from '@angular/common/http/testing';
import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router, withNavigationErrorHandler } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { redirectToUnavailable, UNAVAILABLE_PATH, unavailableGuard } from './auth-unavailable';
import { authGuard } from './auth.guard';
import { AuthService } from './auth.service';

@Component({ selector: 'app-overview-stub', template: 'overview' })
class OverviewStub {}

@Component({ selector: 'app-login-stub', template: 'login' })
class LoginStub {}

@Component({ selector: 'app-requested-stub', template: 'requested page' })
class RequestedStub {}

@Component({ selector: 'app-unavailable-stub', template: 'retry page' })
class UnavailableStub {}

const USER = { twitchUserId: '1', login: 'someone', displayName: 'Someone' };
const DEEP_LINK = '/channels/somechannel?range=30d#top';

describe('auth unavailable', () => {
  let httpMock: HttpTestingController;
  let harness: RouterTestingHarness;

  beforeEach(async () => {
    sessionStorage.clear();
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideRouter(
          [
            { path: '', pathMatch: 'full', component: OverviewStub },
            { path: 'login', component: LoginStub },
            { path: 'channels/:name', component: RequestedStub, canActivate: [authGuard] },
            {
              path: 'broken',
              component: RequestedStub,
              canActivate: [
                () => {
                  throw new Error('unrelated');
                },
              ],
            },
            {
              path: UNAVAILABLE_PATH,
              component: UnavailableStub,
              canActivate: [unavailableGuard],
            },
          ],
          withNavigationErrorHandler(redirectToUnavailable),
        ),
      ],
    });
    httpMock = TestBed.inject(HttpTestingController);
    harness = await RouterTestingHarness.create();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    httpMock.verify();
  });

  function text(): string {
    return harness.routeNativeElement?.textContent ?? '';
  }

  /** The router reaches the guards a few microtasks after the navigation was asked for. */
  function meRequest(): Promise<TestRequest> {
    return vi.waitFor(() => httpMock.expectOne('/api/auth/me'));
  }

  /** 403: a failure that is not a 401 and is not repeated, so no timers are involved. */
  async function openDeepLinkWhileMeFails(): Promise<void> {
    const navigation = harness.navigateByUrl(DEEP_LINK);
    (await meRequest()).flush(null, { status: 403, statusText: 'Forbidden' });
    await navigation;
  }

  it('shows the retry page under the requested URL, not the login page', async () => {
    await openDeepLinkWhileMeFails();

    expect(text()).toBe('retry page');
    expect(TestBed.inject(Location).path(true)).toBe(DEEP_LINK);
    expect(sessionStorage.getItem('ep_return_url')).toBeNull();
  });

  it('opens the requested page once /me answers', async () => {
    await openDeepLinkWhileMeFails();

    const retry = harness.navigateByUrl(TestBed.inject(Location).path(true));
    (await meRequest()).flush(USER);
    await retry;

    expect(text()).toBe('requested page');
    expect(TestBed.inject(Location).path(true)).toBe(DEEP_LINK);
  });

  it('still sends a visitor with a real 401 to the login page', async () => {
    const navigation = harness.navigateByUrl(DEEP_LINK);
    (await meRequest()).flush(null, { status: 401, statusText: 'Unauthorized' });
    await navigation;

    expect(text()).toBe('login');
    expect(sessionStorage.getItem('ep_return_url')).toBe(DEEP_LINK);
  });

  it('leaves the retry page for the requested URL when there is no failure to show', async () => {
    TestBed.inject(AuthService).ensureLoaded().subscribe();
    (await meRequest()).flush(USER);

    // What a reload or a step back does: the history entry names the internal route, the address bar
    // the requested one.
    TestBed.inject(Location).go(DEEP_LINK);
    await TestBed.inject(Router).navigateByUrl(`/${UNAVAILABLE_PATH}`);
    harness.detectChanges();

    expect(text()).toBe('requested page');
  });

  it('forwards to the login page like any 401 when the restored entry turns out signed out', async () => {
    TestBed.inject(Location).go(DEEP_LINK);

    // The router starts a reload with the internal route and the address bar's URL as override.
    const navigation = TestBed.inject(Router).navigateByUrl(`/${UNAVAILABLE_PATH}`, {
      browserUrl: DEEP_LINK,
    });
    (await meRequest()).flush(null, { status: 401, statusText: 'Unauthorized' });
    await navigation;
    harness.detectChanges();

    expect(text()).toBe('login');
    expect(TestBed.inject(Location).path(true)).toBe('/login');
    expect(sessionStorage.getItem('ep_return_url')).toBe(DEEP_LINK);
  });

  it('stays under the requested URL when the retried page fails for another reason', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await openDeepLinkWhileMeFails();

    await harness.navigateByUrl('/broken?q=a');

    expect(text()).toBe('retry page');
    expect(TestBed.inject(Location).path(true)).toBe('/broken?q=a');
    expect(console.error).toHaveBeenCalledWith(expect.objectContaining({ message: 'unrelated' }));
  });

  it('sends a hand-typed address of the retry page to the overview', async () => {
    TestBed.inject(Location).go(`/${UNAVAILABLE_PATH}`);

    await harness.navigateByUrl(`/${UNAVAILABLE_PATH}`);

    expect(text()).toBe('overview');
  });

  it('leaves unrelated navigation errors to the router', async () => {
    await expect(TestBed.inject(Router).navigateByUrl('/broken')).rejects.toThrow('unrelated');
  });
});
