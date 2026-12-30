import { expect, Page, test } from './support/test';

import {
  AUTH_USER,
  installLiveStub,
  mockAuthMe,
  mockChannelPermissions,
  mockWorkerHealth,
} from './support/mocks';

/**
 * A reverse proxy that throttles a burst of reloads answers /api/auth/me with an HTML error page.
 * That says nothing about the session: the visitor must stay on the page they asked for, and never
 * land on /welcome or /login as if they had been signed out.
 */

const DEEP_LINK = '/channels/sensitron/vote-sessions?page=1';
const RETRY_PAGE_TITLE = 'Die Seite konnte nicht geladen werden';

interface Throttle {
  /** How many of the next /me requests are refused; Infinity until told otherwise. */
  refusals: number;
  requests: number;
}

/**
 * Refuses /api/auth/me the way nginx does and hands over to `mockAuthMe` afterwards. `retryAfter`
 * beyond the app's own budget makes it give up at once, which spares a test the real pauses.
 */
async function throttleAuthMe(
  page: Page,
  refusals: number,
  response: { status: number; retryAfter?: string },
): Promise<Throttle> {
  const throttle: Throttle = { refusals, requests: 0 };
  await page.route('**/api/auth/me', async (route) => {
    throttle.requests++;
    if (throttle.refusals <= 0) {
      await route.fallback();
      return;
    }
    throttle.refusals--;
    await route.fulfill({
      status: response.status,
      contentType: 'text/html',
      headers: response.retryAfter ? { 'Retry-After': response.retryAfter } : {},
      body: '<html><body><h1>throttled</h1></body></html>',
    });
  });
  return throttle;
}

test.describe('signed-in user while /api/auth/me is throttled', () => {
  test.beforeEach(async ({ page }) => {
    await mockAuthMe(page, AUTH_USER);
    await mockWorkerHealth(page, 'connected');
    await installLiveStub(page);
    await mockChannelPermissions(page, 'sensitron', { canManage: false, canViewUsageStats: true });
  });

  test('a short burst is bridged: the requested page opens', async ({ page }) => {
    const throttle = await throttleAuthMe(page, 1, { status: 503 });

    await page.goto(DEEP_LINK);

    await expect(page.getByRole('link', { name: 'Votings' })).toBeVisible();
    await expect(page).toHaveURL(DEEP_LINK);
    // One refused, one answered: shell, menu and guard share both.
    expect(throttle.requests).toBe(2);
  });

  test('a lasting failure shows the message under the requested URL, and retrying opens the page', async ({
    page,
  }) => {
    const throttle = await throttleAuthMe(page, Infinity, { status: 503 });

    await page.goto(DEEP_LINK);

    await expect(page.getByRole('heading', { level: 1 })).toHaveText(RETRY_PAGE_TITLE);
    await expect(page.getByRole('alert')).toContainText('Auf dem Server ist ein Fehler');
    await expect(page).toHaveURL(DEEP_LINK);
    await expect(page.getByRole('button', { name: 'Mit Twitch einloggen' })).toHaveCount(0);
    expect(throttle.requests).toBe(3);

    throttle.refusals = 0;
    await page.getByRole('button', { name: 'Erneut versuchen' }).click();

    await expect(page.getByRole('link', { name: 'Votings' })).toBeVisible();
    await expect(page).toHaveURL(DEEP_LINK);
  });

  test('a retry that fails again stays on the message, and a reload asks for the page again', async ({
    page,
  }) => {
    const throttle = await throttleAuthMe(page, Infinity, { status: 429, retryAfter: '30' });

    await page.goto(DEEP_LINK);
    await expect(page.getByRole('alert')).toContainText('Zu viele Anfragen in kurzer Zeit');

    const retry = page.getByRole('button', { name: 'Erneut versuchen' });
    await retry.click();
    await expect.poll(() => throttle.requests).toBe(2);
    await expect(retry).toBeEnabled();
    await expect(retry).toBeFocused();
    await expect(page.getByRole('alert')).toContainText('Zu viele Anfragen in kurzer Zeit');
    await expect(page).toHaveURL(DEEP_LINK);

    throttle.refusals = 0;
    await page.reload();

    await expect(page.getByRole('link', { name: 'Votings' })).toBeVisible();
    await expect(page).toHaveURL(DEEP_LINK);
  });

  test('a reload that finds the session gone is an ordinary redirect to the login', async ({
    page,
  }) => {
    await throttleAuthMe(page, 1, { status: 429, retryAfter: '30' });
    await page.goto(DEEP_LINK);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(RETRY_PAGE_TITLE);

    await page.unroute('**/api/auth/me');
    await mockAuthMe(page, null);
    await page.reload();

    await expect(page.getByRole('button', { name: 'Mit Twitch einloggen' })).toBeVisible();
    await expect(page).toHaveURL('/login');
    expect(await page.evaluate(() => sessionStorage.getItem('ep_return_url'))).toBe(DEEP_LINK);

    // The history entry must name the login page as well, not bring the retry page back.
    await page.reload();
    await expect(page.getByRole('button', { name: 'Mit Twitch einloggen' })).toBeVisible();
    await expect(page).toHaveURL('/login');
  });

  for (const recovery of ['retry', 'reload'] as const) {
    test(`a page whose code does not load on the retry can still be opened by ${recovery}`, async ({
      page,
    }) => {
      const throttle = await throttleAuthMe(page, 1, { status: 429, retryAfter: '30' });
      await page.goto(DEEP_LINK);
      const retry = page.getByRole('button', { name: 'Erneut versuchen' });
      await expect(retry).toBeVisible();

      // /me answers from here on, but the lazy chunks of the page behind it do not arrive.
      const chunks = '**/chunk-*.js';
      let blocked = 0;
      await page.route(chunks, (route) => {
        blocked++;
        return route.abort('failed');
      });
      await retry.click();

      await expect.poll(() => blocked).toBeGreaterThan(0);
      await expect(page.getByRole('alert')).toContainText('Etwas ist schiefgelaufen');
      await expect(retry).toBeEnabled();
      await expect(page).toHaveURL(DEEP_LINK);
      expect(throttle.requests).toBe(2);

      await page.unroute(chunks);
      await (recovery === 'retry' ? retry.click() : page.reload());

      await expect(page.getByRole('link', { name: 'Votings' })).toBeVisible();
      await expect(page).toHaveURL(DEEP_LINK);
    });
  }

  test('the overview does not turn into the landing page', async ({ page }) => {
    await throttleAuthMe(page, Infinity, { status: 429, retryAfter: '30' });

    await page.goto('/');

    await expect(page.getByRole('heading', { level: 1 })).toHaveText(RETRY_PAGE_TITLE);
    await expect(page).toHaveURL('/');
  });
});

test('a public page keeps working for a visitor while /api/auth/me fails', async ({ page }) => {
  await mockWorkerHealth(page);
  await throttleAuthMe(page, Infinity, { status: 503, retryAfter: '30' });

  await page.goto('/welcome');

  await expect(page.getByRole('button', { name: 'Mit Twitch einloggen' }).first()).toBeVisible();
  // Theme and language stay reachable although nobody knows who is asking.
  await page.getByRole('button', { name: 'Einstellungen' }).click();
  await expect(page.getByRole('radiogroup', { name: 'Sprache wählen' })).toBeVisible();
  await expect(page).toHaveURL('/welcome');
});
