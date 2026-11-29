import { expect, test as base } from './support/test';
import type { Locator, Page, Request } from './support/test';

import {
  AUTH_USER,
  buildWish,
  emitLive,
  installLiveStub,
  mockAuthMe,
  mockChannelPermissions,
  mockSevenTvEditor,
  mockVoteSessionList,
  mockWishBackend,
  mockWishBot,
  mockWorkerHealth,
  WISH_BOT_SEVEN_TV_USER_ID,
  WISH_OWNER_SEVEN_TV_USER_ID,
  WISH_TWITCH_CHANNEL_ID,
} from './support/mocks';
import type { MockEditorEntry } from './support/mocks';

const CHANNEL = 'sensitron';
const URL_SETTINGS = `/channels/${CHANNEL}/settings`;
const URL_WISHES = `/channels/${CHANNEL}/wishes`;

/** The manager's 7TV token: a fixed word the recorder looks for in every request of the context. */
const TOKEN = 'e2e-bot-token-Zq83Lw';

type RequestLabel =
  | 'bot-read'
  | 'bot-read-owner'
  | 'activation'
  | 'withdraw'
  | 'deactivate'
  | 'k4-activate'
  | 'editor-read'
  | 'mutation'
  | '7tv-other';

/** What the whole context sent, kept for the AK100 check after every case. */
interface Recorder {
  /** The bot-related requests in arrival order, by what they are. */
  labels(): RequestLabel[];
  /** The requests to 7TV (`7tv.io`), by label. */
  sevenTv(): RequestLabel[];
}

function labelOf(request: Request): RequestLabel | null {
  const url = new URL(request.url());
  const method = request.method();
  if (url.hostname === '7tv.io') {
    const body = request.postData() ?? '';
    if (body.includes('AddEditor')) {
      return 'mutation';
    }
    return body.includes('editorFor') ? 'editor-read' : '7tv-other';
  }
  const prefix = `/api/channels/${CHANNEL}/wishes/bot`;
  if (url.pathname === prefix) {
    if (method === 'GET') {
      return url.searchParams.get('includeOwner') === 'true' ? 'bot-read-owner' : 'bot-read';
    }
    return method === 'DELETE' ? 'deactivate' : null;
  }
  if (url.pathname === `${prefix}/activation`) {
    return 'activation';
  }
  if (url.pathname === `${prefix}/request`) {
    return 'withdraw';
  }
  return url.pathname === `${prefix}/activate` ? 'k4-activate' : null;
}

/**
 * AK100 over the whole file: every case records every request of the browser context, whatever the
 * host (the app, `/api/**`, 7tv.io, cdn.7tv.app, anything else), and after it the token must stand
 * in no request (url, any header, body) except as the `Authorization` header of the editor
 * mutation, which must carry exactly it and nowhere else. It keeps recording once a token is in
 * the session, which is the point.
 */
const test = base.extend<{ recorder: Recorder }>({
  recorder: [
    async ({ context }, use) => {
      const seen: Request[] = [];
      const onRequest = (request: Request) => {
        seen.push(request);
      };
      context.on('request', onRequest);

      await use({
        labels: () => seen.map(labelOf).filter((label): label is RequestLabel => label !== null),
        sevenTv: () =>
          seen
            .filter((request) => new URL(request.url()).hostname === '7tv.io')
            .map(labelOf)
            .filter((label): label is RequestLabel => label !== null),
      });

      context.off('request', onRequest);
      let apiRequests = 0;
      // One rule over every request the page made, whatever the host (the app itself, /api, 7tv.io,
      // cdn.7tv.app, anything else): the token stands only in the Authorization header of the
      // editor mutation to 7tv.io.
      for (const request of seen) {
        const url = new URL(request.url());
        let headers: Record<string, string>;
        try {
          headers = await request.allHeaders();
        } catch {
          headers = request.headers();
        }
        const body = request.postData() ?? '';
        if (url.pathname.startsWith('/api/')) {
          apiRequests++;
        }
        const where = `${request.method()} ${url.host}${url.pathname}`;
        if (labelOf(request) === 'mutation') {
          expect(headers['authorization'], where).toBe(`Bearer ${TOKEN}`);
          const { authorization: _sent, ...others } = headers;
          expect(JSON.stringify([request.url(), others, body]), where).not.toContain(TOKEN);
        } else {
          expect(
            JSON.stringify([request.url(), headers, body]),
            `${where} carries the token`,
          ).not.toContain(TOKEN);
        }
      }
      expect(apiRequests, 'the recorder saw no request to /api at all').toBeGreaterThan(0);
    },
    { auto: true },
  ],
});

const section = (page: Page) => page.locator('app-wish-bot-section');
const dialog = (page: Page) => page.getByRole('dialog');
const activateButton = (page: Page) =>
  section(page).getByRole('button', { name: 'Bot-Modus aktivieren' });

interface Setup {
  /** The bot state's fields, over {@link buildWishBotChannel}'s defaults. */
  bot?: Record<string, unknown>;
  editor?: MockEditorEntry;
  /** The token is in the session from the start (otherwise the token step asks for it). */
  token?: boolean;
  wishes?: Parameters<typeof mockWishBackend>[2];
}

async function setup(page: Page, options: Setup = {}) {
  await mockAuthMe(page, AUTH_USER);
  await mockWorkerHealth(page, 'connected');
  await installLiveStub(page);
  await mockChannelPermissions(page, CHANNEL, {
    wishesEnabled: true,
    wishBotModeAvailable: true,
    chatLogBackfillEnabled: false,
  });
  await mockVoteSessionList(page, CHANNEL, []);
  const wishes = await mockWishBackend(page, CHANNEL, options.wishes);
  const bot = await mockWishBot(page, CHANNEL, options.bot);
  const editor = await mockSevenTvEditor(page, { entry: options.editor });
  if (options.token) {
    await page.addInitScript((token) => {
      window.sessionStorage.setItem('ep_7tv_write_token', token);
    }, TOKEN);
  }
  return { wishes, bot, editor };
}

/** Opens the dialog from the section; the consent step stands. */
async function openDialog(page: Page): Promise<Locator> {
  await activateButton(page).click();
  const open = dialog(page);
  await expect(open.locator('#app-dialog-title')).toHaveText('Bot-Modus aktivieren');
  return open;
}

/** Ticks the box and confirms. */
async function confirm(open: Locator): Promise<void> {
  await open.getByRole('checkbox').check();
  await open.getByRole('button', { name: 'Bestätigen' }).click();
}

async function enterToken(open: Locator): Promise<void> {
  await open.getByPlaceholder('7TV-Token einfügen').fill(TOKEN);
  await open.getByRole('button', { name: 'Speichern' }).click();
}

/** The text a step shows stands twice (status region and its visible twin); the visible one is last. */
const says = (open: Locator, text: string | RegExp) => open.getByText(text).last();

test.describe('wish emotes: bot mode activation (#488)', () => {
  test('1: write path to confirmed: token step, read, mutation, activation with the target ids, section "aktiv" (AK99)', async ({
    page,
    recorder,
  }) => {
    const { bot, editor } = await setup(page);
    await page.goto(URL_SETTINGS);
    await expect(activateButton(page)).toBeVisible();

    const open = await openDialog(page);
    const before = recorder.labels().length;
    await open.getByRole('checkbox').check();
    await open.getByRole('button', { name: 'Bestätigen' }).click();

    // The editor entry is absent and no token is held: the token step of this one dialog.
    await expect(open.getByRole('heading', { name: '7TV-Token eingeben' })).toBeVisible();
    expect(editor.mutations()).toHaveLength(0);
    await enterToken(open);

    await expect(says(open, /Warte auf die Bestätigung/)).toBeVisible();
    expect(editor.mutations()).toHaveLength(1);
    expect(editor.mutations()[0].variables).toMatchObject({
      userId: WISH_OWNER_SEVEN_TV_USER_ID,
      editorId: WISH_BOT_SEVEN_TV_USER_ID,
    });
    expect(editor.mutations()[0].authorization).toBe(`Bearer ${TOKEN}`);
    // The reads of 7TV go out without the token.
    for (const read of editor.reads()) {
      expect(read.authorization).toBeNull();
    }
    expect(bot.of('activation')).toHaveLength(1);
    expect(bot.of('activation')[0].body).toEqual({
      expectedBotSevenTvUserId: WISH_BOT_SEVEN_TV_USER_ID,
      expectedTwitchChannelId: WISH_TWITCH_CHANNEL_ID,
    });

    // AK99: reads (with the owner) after the confirmation, the same once more in the preparation, the
    // check right before the send, then the mutation, and only after it the request.
    expect(recorder.labels().slice(before, before + 9)).toEqual([
      'bot-read-owner',
      'editor-read',
      'bot-read-owner',
      'editor-read',
      'bot-read',
      'editor-read',
      'mutation',
      'activation',
      'bot-read',
    ]);
    expect(recorder.labels()).not.toContain('k4-activate');

    // The Worker confirms exactly this request.
    bot.confirm();
    await emitLive(page, { type: 'wish.changed', channel: CHANNEL });
    await expect(says(open, 'Der Bot-Modus ist aktiv.')).toBeVisible();
    expect(bot.state['activatedAtUtc']).toBe(bot.stamp);
    expect(bot.state['mode']).toBe('bot');
    expect(bot.state['enabled']).toBe(true);

    await open.getByRole('button', { name: 'Schließen' }).click();
    await expect(dialog(page)).toHaveCount(0);
    await expect(section(page).getByText('Der Bot erledigt Wünsche selbst.')).toBeVisible();
    expect(recorder.labels()).not.toContain('k4-activate');
  });

  test('2: check path: a usable editor entry needs no token step and no mutation, the request goes out (AK99)', async ({
    page,
    recorder,
  }) => {
    const { bot, editor } = await setup(page, { editor: 'editor', token: true });
    await page.goto(URL_SETTINGS);
    const open = await openDialog(page);
    await confirm(open);

    await expect(says(open, /Warte auf die Bestätigung/)).toBeVisible();
    await expect(open.getByRole('heading', { name: '7TV-Token eingeben' })).toHaveCount(0);
    expect(editor.mutations()).toHaveLength(0);
    expect(bot.of('activation')).toHaveLength(1);
    expect(recorder.sevenTv()).not.toContain('mutation');
  });

  test('3: 7TV refuses the entry (LACKING_PRIVILEGES): no request, the reason in the dialog, no "Jetzt prüfen"', async ({
    page,
  }) => {
    const { bot, editor } = await setup(page, { token: true });
    editor.onMutation = () => ({
      status: 200,
      body: {
        data: null,
        errors: [
          {
            message: 'lacking privileges',
            extensions: { code: 'LACKING_PRIVILEGES', status: 403 },
          },
        ],
      },
    });
    await page.goto(URL_SETTINGS);
    const open = await openDialog(page);
    await confirm(open);

    await expect(says(open, /Neu gelesen: Der Bot ist noch nicht eingetragen/)).toBeVisible();
    await expect(
      open.getByText('7TV erlaubt dir nicht, Editoren zu verwalten.').last(),
    ).toBeVisible();
    await expect(open.getByRole('button', { name: 'Erneut lesen' })).toBeVisible();
    await expect(open.getByRole('button', { name: 'Jetzt prüfen' })).toHaveCount(0);
    expect(editor.mutations()).toHaveLength(1);
    expect(bot.of('activation')).toHaveLength(0);
  });

  test('4: an unclear write, then a usable read: "Jetzt prüfen" appears and only the click sends the request', async ({
    page,
  }) => {
    const { bot, editor } = await setup(page, { token: true });
    // The answer is lost, but the entry did get made.
    editor.onMutation = () => {
      editor.entry = 'invitation';
      return 'abort';
    };
    await page.goto(URL_SETTINGS);
    const open = await openDialog(page);
    await confirm(open);

    const checkNow = open.getByRole('button', { name: 'Jetzt prüfen' });
    await expect(checkNow).toBeVisible();
    await expect(says(open, 'Ob der Bot eingetragen wurde, ist unklar.')).toBeVisible();
    await page.waitForTimeout(400);
    expect(bot.of('activation')).toHaveLength(0);

    await checkNow.click();
    await expect(says(open, /Warte auf die Bestätigung/)).toBeVisible();
    expect(bot.of('activation')).toHaveLength(1);
    expect(editor.mutations()).toHaveLength(1);
  });

  test('5: unconfirmed after 60 s; "Erneut prüfen" only reads; the section shows the open request; withdrawing answers 409 and shows "aktiv"', async ({
    page,
  }) => {
    await page.clock.install();
    const { bot } = await setup(page, { editor: 'editor', token: true });
    await page.goto(URL_SETTINGS);
    const open = await openDialog(page);
    await confirm(open);
    await expect(says(open, /Warte auf die Bestätigung/)).toBeVisible();

    await page.clock.runFor(61_000);
    await expect(says(open, /Noch nicht bestätigt/)).toBeVisible();
    expect(bot.of('activation')).toHaveLength(1);

    const reads = bot.of('read').length;
    await open.getByRole('button', { name: 'Erneut prüfen' }).click();
    await expect.poll(() => bot.of('read').length).toBeGreaterThan(reads);
    expect(bot.of('activation')).toHaveLength(1);
    expect(bot.calls.filter((call) => call.method !== 'GET')).toHaveLength(1);

    await page.clock.runFor(61_000);
    await open.getByRole('button', { name: 'Schließen' }).click();
    await expect(dialog(page)).toHaveCount(0);
    await expect(section(page).getByText('Bestätigung steht aus.')).toBeVisible();

    // Meanwhile the Worker confirmed: the withdrawal is refused and nothing is switched off.
    bot.onCommand = (call, current) => {
      if (call.kind === 'withdraw') {
        current.confirm();
        return { status: 409, body: { errorCode: 'wish_bot_already_active' } };
      }
      return undefined;
    };
    await section(page).getByRole('button', { name: 'Anfrage zurückziehen' }).click();
    await expect(section(page).getByText('Der Bot erledigt Wünsche selbst.').first()).toBeVisible();
    await expect(
      section(page).getByText('Der Bot-Modus wurde inzwischen bestätigt.').first(),
    ).toBeVisible();
    expect(bot.of('withdraw')).toHaveLength(1);
    expect(bot.of('deactivate')).toHaveLength(0);
  });

  test('6: fallback: the wishes page says it once, the section names the fallback (AK103)', async ({
    page,
  }) => {
    await setup(page, {
      bot: {
        enabled: true,
        mode: 'fallback',
        suspendedReason: 'not_editor',
        activatedAtUtc: '2026-11-20T10:00:00.000000Z',
        activatedByLogin: 'sensitron',
      },
    });
    await page.goto(URL_WISHES);
    await expect(
      page.getByText('Der Bot ist in 7TV nicht mehr Editor des Kanals.').first(),
    ).toBeVisible();
    await expect(
      page.getByText(/Bis der Bot wieder schreibt, erledigst du Wünsche von Hand/),
    ).toHaveCount(1);

    await page.goto(URL_SETTINGS);
    await expect(
      section(page).getByText('Der Bot ist in 7TV nicht mehr Editor des Kanals.'),
    ).toBeVisible();
    await expect(
      section(page).getByText(/Der Bot pausiert gerade\. Bis er wieder schreibt/),
    ).toBeVisible();
  });

  test('7: switching off: after the confirmation DELETE …/wishes/bot, and no card says "Bot entfernt bei Ablauf" any more (AK102)', async ({
    page,
  }) => {
    const { bot, wishes } = await setup(page, {
      bot: {
        enabled: true,
        mode: 'bot',
        activatedAtUtc: '2026-11-20T10:00:00.000000Z',
        activatedByLogin: 'sensitron',
      },
      wishes: { running: [buildWish(20, { botOwned: true, mode: 'bot', alias: 'Botwunsch' })] },
    });
    // The Api turns the running bot wishes into reminders when the mode goes off.
    bot.onCommand = (call) => {
      if (call.kind === 'deactivate') {
        wishes.running = wishes.running.map((wish) => ({
          ...wish,
          botOwned: false,
          mode: 'manual',
        }));
      }
      return undefined;
    };

    await page.goto(URL_WISHES);
    await expect(
      page.locator('[data-wish-id="20"]').getByText('Bot entfernt bei Ablauf').first(),
    ).toBeVisible();

    await page.goto(URL_SETTINGS);
    await section(page).getByRole('button', { name: 'Abschalten' }).click();
    await dialog(page).getByRole('button', { name: 'Abschalten' }).click();
    await expect(
      section(page).getByText('Der Bot-Modus wurde abgeschaltet.').first(),
    ).toBeVisible();
    expect(bot.of('deactivate')).toHaveLength(1);
    expect(bot.of('withdraw')).toHaveLength(0);
    await expect(activateButton(page)).toBeVisible();

    await page.goto(URL_WISHES);
    await expect(page.locator('[data-wish-id="20"]')).toBeVisible();
    await expect(page.getByText('Bot entfernt bei Ablauf')).toHaveCount(0);
  });

  test('8: dialog contract: one dialog during the token step, an accessible name, focus back to the opener', async ({
    page,
  }) => {
    await setup(page);
    await page.goto(URL_SETTINGS);
    const open = await openDialog(page);
    await confirm(open);
    await expect(open.getByRole('heading', { name: '7TV-Token eingeben' })).toBeVisible();

    await expect(dialog(page)).toHaveCount(1);
    await expect(page.locator('#app-dialog-title')).toHaveCount(1);
    await expect(dialog(page)).toHaveAccessibleName('Bot-Modus aktivieren');

    await open.getByRole('button', { name: 'Abbrechen' }).click();
    await expect(dialog(page)).toHaveCount(0);
  });

  test('8: focus returns to the opener after the dialog closes', async ({ page }) => {
    await setup(page);
    await page.goto(URL_SETTINGS);
    const open = await openDialog(page);
    await open.getByRole('button', { name: 'Abbrechen' }).click();
    await expect(dialog(page)).toHaveCount(0);
    await expect(activateButton(page)).toBeFocused();
  });

  test.describe('on a touch device', () => {
    // A phone's context options by hand: `pointer: coarse` follows from `hasTouch` and `isMobile`.
    test.use({ viewport: { width: 393, height: 727 }, hasTouch: true, isMobile: true });

    /** A drag on the sheet's handle, far past any dismiss threshold. */
    async function dragHandle(page: Page): Promise<void> {
      const handle = page.locator('.app-dialog-panel [data-sheet-handle]').first();
      const box = (await handle.boundingBox())!;
      const x = box.x + box.width / 2;
      const y = box.y + box.height / 2;
      await page.mouse.move(x, y);
      await page.mouse.down();
      for (let step = 1; step <= 10; step++) {
        await page.mouse.move(x, y + step * 60);
      }
      await page.mouse.up();
    }

    // The write phase itself cannot be held on a phone: a coarse pointer never writes to 7TV (the
    // flow ends in guidance), so the locked step reachable here is the preparation.
    test('8: a drag on the handle while the request is being prepared does not close the dialog', async ({
      page,
    }) => {
      const { bot } = await setup(page, { editor: 'editor' });
      let release!: () => void;
      const held = new Promise<void>((resolve) => (release = resolve));
      // The preparation's own read of the channel is the one held back.
      bot.gate = async (call) => {
        if (call.kind === 'read' && call.ownerReadIndex === 1) {
          await held;
        }
      };
      await page.goto(URL_SETTINGS);
      const open = await openDialog(page);
      await confirm(open);
      await expect.poll(() => bot.of('read').filter((c) => c.ownerReadIndex === 1).length).toBe(1);

      await dragHandle(page);
      await expect(dialog(page)).toHaveCount(1);
      await expect(open.locator('#app-dialog-title')).toBeVisible();

      release();
      await expect(says(open, /Warte auf die Bestätigung/)).toBeVisible();
    });

    test('8: the same drag closes the dialog when nothing locks it (control)', async ({ page }) => {
      await setup(page, { editor: 'editor' });
      await page.goto(URL_SETTINGS);
      await openDialog(page);
      await dragHandle(page);
      await expect(dialog(page)).toHaveCount(0);
    });
  });

  for (const lost of [
    { name: 'the answer is lost', answer: 'abort' as const },
    {
      name: '500 unexpected_error',
      answer: { status: 500, body: { errorCode: 'unexpected_error' } },
    },
  ]) {
    test(`9: release gate, lost answer (${lost.name}) and a read without a request: unresolved, never a second request`, async ({
      page,
    }) => {
      const { bot } = await setup(page, { editor: 'editor', token: true });
      // Someone withdrew in the meantime: the request that went out is not there to read.
      bot.onCommand = (call) => (call.kind === 'activation' ? lost.answer : undefined);
      await page.goto(URL_SETTINGS);
      const open = await openDialog(page);
      await confirm(open);

      await expect(
        says(open, 'Unklar, ob die Anfrage ankam. Der Kanal zeigt: es liegt keine Anfrage.'),
      ).toBeVisible();
      expect(bot.of('activation')).toHaveLength(1);

      // Every action the dialog offers is listed by label and clicked in turn; none sends a second
      // request. Only a fresh consent (restart, box, confirm) may, and that is the one POST after.
      const unresolved = 'Unklar, ob die Anfrage ankam. Der Kanal zeigt: es liegt keine Anfrage.';
      const offered = async () => ({
        steps: (await open.locator('[data-step-action]').allInnerTexts()).map((t) => t.trim()),
        others: (
          await open.locator('button:not([disabled]):not([data-step-action])').allInnerTexts()
        ).map((t) => t.trim()),
      });
      expect(await offered()).toEqual({ steps: ['Neu beginnen'], others: ['Schließen'] });

      await open.getByRole('button', { name: 'Neu beginnen' }).click();
      await expect(open.getByRole('checkbox')).not.toBeChecked();
      expect(bot.of('activation')).toHaveLength(1);
      // The consent step offers no step action; "Bestätigen" without the box does nothing.
      expect(await offered()).toEqual({ steps: [], others: ['Abbrechen', 'Bestätigen'] });
      await open.getByRole('button', { name: 'Bestätigen' }).click({ force: true });
      await page.waitForTimeout(400);
      await expect(open.getByRole('checkbox')).toBeVisible();
      expect(bot.of('activation')).toHaveLength(1);

      // A fresh consent sends the second request, which is lost the same way.
      await confirm(open);
      await expect(says(open, unresolved)).toBeVisible();
      expect(bot.of('activation')).toHaveLength(2);
      expect(await offered()).toEqual({ steps: ['Neu beginnen'], others: ['Schließen'] });

      await open.getByRole('button', { name: 'Schließen' }).click();
      await expect(dialog(page)).toHaveCount(0);
      expect(bot.of('activation')).toHaveLength(2);
    });
  }

  test.describe('10: rollback with the tab open (release gate)', () => {
    test('(a) a read in the K4 form: "reload the page" in the section and in the dialog, nothing goes to 7TV', async ({
      page,
      recorder,
    }) => {
      const { bot, editor } = await setup(page, { token: true });
      // The first read (the section's) is the K5 form, every later one the K4 form: no `mode`.
      bot.onRead = (call, current) => {
        if (call.index === 0) {
          return undefined;
        }
        const { mode: _mode, ...older } = current.state;
        return { status: 200, body: older };
      };
      await page.goto(URL_SETTINGS);
      const open = await openDialog(page);
      await confirm(open);

      await expect(
        says(open, 'Diese Seite ist veraltet. Der Bot-Modus kann so nicht aktiviert werden.'),
      ).toBeVisible();
      await expect(open.getByText('Bitte lade die Seite neu.').last()).toBeVisible();

      await open.getByRole('button', { name: 'Schließen' }).click();
      await expect(dialog(page)).toHaveCount(0);
      await expect(section(page).getByText('Bitte lade die Seite neu.')).toBeVisible();
      await expect(activateButton(page)).toHaveCount(0);
      expect(editor.requests).toHaveLength(0);
      expect(recorder.sevenTv()).toHaveLength(0);
      expect(bot.of('activation')).toHaveLength(0);
    });

    test('(b) the K5 form on the read, then a 404 without a code on the request: hint with the sentence on the invitation, no K4 route', async ({
      page,
    }) => {
      const { bot } = await setup(page, { editor: 'editor', token: true });
      bot.onCommand = (call) =>
        call.kind === 'activation' ? { status: 404, body: {} } : undefined;
      await page.goto(URL_SETTINGS);
      const open = await openDialog(page);
      await confirm(open);

      await expect(
        says(open, 'Diese Seite ist veraltet. Der Bot-Modus kann so nicht aktiviert werden.'),
      ).toBeVisible();
      await expect(open.getByText('Bitte lade die Seite neu.').last()).toBeVisible();
      await expect(
        open.getByText(/Eine Einladung an den Bot kann in 7TV schon bestehen/).last(),
      ).toBeVisible();
      expect(bot.of('activation')).toHaveLength(1);
      expect(bot.of('activate')).toHaveLength(0);
    });

    test('(c) a 404 on withdrawing: hint, and never DELETE …/wishes/bot', async ({ page }) => {
      const { bot } = await setup(page, {
        bot: { activationPending: true, activationRequestedAtUtc: '2026-11-29T10:00:00.123456Z' },
      });
      bot.onCommand = (call) => (call.kind === 'withdraw' ? { status: 404, body: {} } : undefined);
      await page.goto(URL_SETTINGS);
      await section(page).getByRole('button', { name: 'Anfrage zurückziehen' }).click();

      await expect(section(page).getByText('Bitte lade die Seite neu.')).toBeVisible();
      expect(bot.of('withdraw')).toHaveLength(1);
      expect(bot.of('deactivate')).toHaveLength(0);
    });
  });

  test('11: target change across the token step: consent with a cleared box, no mutation', async ({
    page,
  }) => {
    const { bot, editor } = await setup(page);
    // The read after the token shows another channel.
    bot.onRead = (call, current) =>
      call.ownerReadIndex === 1
        ? { status: 200, body: { ...current.state, twitchChannelId: 'twitch-other' } }
        : undefined;
    await page.goto(URL_SETTINGS);
    const open = await openDialog(page);
    await confirm(open);
    await expect(open.getByRole('heading', { name: '7TV-Token eingeben' })).toBeVisible();
    await enterToken(open);

    await expect(
      says(
        open,
        'Der Kanal oder das Bot-Konto hat sich geändert. Es wurde nichts eingetragen; bestätige bitte neu.',
      ),
    ).toBeVisible();
    await expect(open.getByRole('checkbox')).not.toBeChecked();
    expect(editor.mutations()).toHaveLength(0);
    expect(bot.of('activation')).toHaveLength(0);
  });

  test.describe('12: 7TV throttles (K3b)', () => {
    test('a disguised 429 on the mutation: "7TV drosselt", exactly one mutation, no request', async ({
      page,
    }) => {
      const { bot, editor } = await setup(page, { token: true });
      editor.onMutation = () => ({
        status: 200,
        body: {
          data: null,
          errors: [
            { message: 'rate limited', extensions: { status: 429, headers: { reset: '2' } } },
          ],
        },
      });
      await page.goto(URL_SETTINGS);
      const open = await openDialog(page);
      await confirm(open);

      await expect(says(open, /7TV drosselt gerade/)).toBeVisible();
      await page.waitForTimeout(500);
      expect(editor.mutations()).toHaveLength(1);
      expect(bot.of('activation')).toHaveLength(0);
    });

    test('the read right before the send shows an invitation: no mutation, the check path', async ({
      page,
    }) => {
      const { bot, editor } = await setup(page, { token: true });
      // Reads 0 and 1 (confirmation, preparation) see nothing; read 2, the check before the send,
      // sees an invitation someone else made meanwhile.
      editor.onRead = (index) => {
        if (index >= 2) {
          editor.entry = 'invitation';
        }
        return undefined;
      };
      await page.goto(URL_SETTINGS);
      const open = await openDialog(page);
      await confirm(open);

      await expect(says(open, /Warte auf die Bestätigung/)).toBeVisible();
      expect(editor.mutations()).toHaveLength(0);
      expect(bot.of('activation')).toHaveLength(1);
    });
  });

  test('13: the request is refused with 403 wish_bot_activation_forbidden: the dialog names the reason, no "Neu beginnen" (AK105)', async ({
    page,
  }) => {
    const { bot } = await setup(page, { editor: 'editor', token: true });
    bot.onCommand = (call) =>
      call.kind === 'activation'
        ? { status: 403, body: { errorCode: 'wish_bot_activation_forbidden' } }
        : undefined;
    await page.goto(URL_SETTINGS);
    const open = await openDialog(page);
    await confirm(open);

    await expect(
      says(open, /Den Wunsch-Bot aktivieren dürfen der Broadcaster, ein globaler Admin/),
    ).toBeVisible();
    await expect(open.getByRole('button', { name: 'Neu beginnen' })).toHaveCount(0);
    await expect(open.getByRole('button', { name: 'Schließen' })).toBeEnabled();
    expect(bot.of('activation')).toHaveLength(1);
  });
});
