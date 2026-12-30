import { Routes } from '@angular/router';

import { adminGuard } from './core/auth/admin.guard';
import { UNAVAILABLE_PATH, unavailableGuard } from './core/auth/auth-unavailable';
import { authGuard } from './core/auth/auth.guard';
import { homeGuard } from './core/auth/home.guard';
import { channelManageGuard } from './core/channels/channel-manage.guard';
import { channelSettingsGuard } from './core/channels/channel-settings.guard';
import { channelWishesGuard } from './core/channels/channel-wishes.guard';
import { usageStatsAccessGuard } from './core/channels/usage-stats-access.guard';
import { voteSessionAccessGuard } from './core/voting/vote-session-access.guard';
import { LoginPage } from './features/login/login-page';
import { UnavailablePage } from './features/unavailable/unavailable-page';

export const routes: Routes = [
  {
    // Public marketing page, no guard — first stop for anonymous visitors, e.g. via a shared link.
    path: 'welcome',
    loadComponent: () => import('./features/landing/landing-page').then((m) => m.LandingPage),
  },
  { path: 'login', component: LoginPage },
  // Shown in place of a page whose guard could not reach /api/auth/me; the address bar keeps the
  // requested URL. Not lazy: its chunk would have to come from the server that is not answering.
  { path: UNAVAILABLE_PATH, component: UnavailablePage, canActivate: [unavailableGuard] },
  {
    // Operator-supplied imprint/privacy (issue #247): reachable without being logged in, outside
    // every auth guard, and outside the app shell — same reasoning as 'welcome'/'login' above.
    // `data.kind` is read by LegalPage from the route snapshot, not bound as a component input.
    path: 'imprint',
    data: { kind: 'imprint' },
    loadComponent: () => import('./features/legal/legal-page').then((m) => m.LegalPage),
  },
  {
    path: 'privacy',
    data: { kind: 'privacy' },
    loadComponent: () => import('./features/legal/legal-page').then((m) => m.LegalPage),
  },
  {
    // Contact form (docs/DECISIONS.md 2026-09-24, "contact form"): reachable without being logged
    // in, outside every auth guard and outside the app shell — same reasoning as 'imprint'/'privacy'
    // above, and the § 5 DDG requirement is explicit that it must be reachable before login.
    path: 'contact',
    loadComponent: () => import('./features/contact/contact-page').then((m) => m.ContactPage),
  },
  {
    path: '',
    loadComponent: () => import('./features/shell/app-shell').then((m) => m.AppShell),
    children: [
      {
        path: '',
        loadComponent: () =>
          import('./features/overview/overview-page').then((m) => m.OverviewPage),
        canActivate: [homeGuard],
      },
      {
        // Cross-channel — a user's voting history isn't scoped to a single channelName route value,
        // so this is a sibling of the overview route, not nested under channels/:channelName.
        path: 'my-votings',
        loadComponent: () =>
          import('./features/my-votings/my-votings-page').then((m) => m.MyVotingsPage),
        canActivate: [authGuard],
      },
      {
        // Cross-channel as well: wishes needing a decision or in probation over every managed
        // channel. A 404 `wishes_disabled` is answered by the page itself (back to the overview).
        path: 'my-wishes',
        loadComponent: () =>
          import('./features/my-wishes/my-wishes-page').then((m) => m.MyWishesPage),
        canActivate: [authGuard],
      },
      {
        // Global-admin area. The guard reads the cached /me; every endpoint behind these pages is
        // additionally protected server-side by GlobalAdminAuthorizationFilter.
        path: 'admin',
        loadComponent: () => import('./features/admin/admin-layout').then((m) => m.AdminLayout),
        canActivate: [adminGuard],
        children: [
          { path: '', redirectTo: 'monitoring', pathMatch: 'full' },
          {
            path: 'monitoring',
            loadComponent: () =>
              import('./features/admin/admin-monitoring-page').then((m) => m.AdminMonitoringPage),
          },
          {
            path: 'logs',
            loadComponent: () =>
              import('./features/admin/admin-logs-page').then((m) => m.AdminLogsPage),
          },
          {
            path: 'channels',
            loadComponent: () =>
              import('./features/admin/admin-channels-page').then((m) => m.AdminChannelsPage),
          },
          {
            // Support drilldown for one channel. Sibling of the list rather than nested under the
            // channel workspace: it is an admin view of the worker's state, not a channel page.
            path: 'channels/:channelName',
            loadComponent: () =>
              import('./features/admin/admin-channel-detail-page').then(
                (m) => m.AdminChannelDetailPage,
              ),
          },
          {
            path: 'users',
            loadComponent: () =>
              import('./features/admin/admin-users-page').then((m) => m.AdminUsersPage),
          },
          {
            path: 'bot-account',
            loadComponent: () =>
              import('./features/admin/admin-bot-account-page').then((m) => m.AdminBotAccountPage),
          },
          {
            path: 'audit-log',
            loadComponent: () =>
              import('./features/admin/admin-audit-log-page').then((m) => m.AdminAuditLogPage),
          },
        ],
      },
      {
        path: 'channels/:channelName',
        loadComponent: () =>
          import('./features/channel-workspace/channel-workspace-layout').then(
            (m) => m.ChannelWorkspaceLayout,
          ),
        children: [
          { path: '', redirectTo: 'usage-stats', pathMatch: 'full' },
          {
            // Must actually be allowed to view THIS channel's usage stats (Twitch mod/broadcaster/
            // admin OR 7TV editor — usageStatsAccessGuard), not just be logged in, unlike the
            // vote-session pages below. Loaded via loadChildren rather than loadComponent (issue
            // #264): the leave-confirmation guard (asks before leaving mid-import, R11, #72) pulls
            // in the whole 7TV import engine through SevenTvImportService, and moving it into its
            // own chunk here — see usage-stats.routes.ts — kept that ~127 kB out of the initial
            // bundle. canActivate stays here on the parent; canDeactivate moved with the guard.
            path: 'usage-stats',
            canActivate: [usageStatsAccessGuard],
            loadChildren: () =>
              import('./features/usage-stats/usage-stats.routes').then((m) => m.USAGE_STATS_ROUTES),
          },
          {
            // Same access as the usage stats (spec 9.3, E25): reading tags is usage-stats access,
            // writing them is open to the same audience. Lazy for the
            // same reason as usage-stats above — see tags.routes.ts.
            path: 'tags',
            canActivate: [usageStatsAccessGuard],
            loadChildren: () => import('./features/tags/tags.routes').then((m) => m.TAGS_ROUTES),
          },
          {
            // Requires login only — the list itself has no per-session role restriction.
            path: 'vote-sessions',
            loadComponent: () =>
              import('./features/voting/vote-session-list-page').then((m) => m.VoteSessionListPage),
            canActivate: [authGuard],
          },
          {
            // The strictest of the three channel guards: canManage, not canViewUsageStats — the
            // activity feed names which moderator did what, and the channel's 7TV editors are
            // frequently outside the mod team.
            path: 'activity',
            loadComponent: () =>
              import('./features/channel-workspace/channel-activity-page').then(
                (m) => m.ChannelActivityPage,
              ),
            canActivate: [channelManageGuard],
          },
          {
            // canManage AND the operator's backfill switch — with the switch off the tab is not
            // there and a direct visit lands on the fallback (spec 2026-10-09, D17).
            path: 'settings',
            loadComponent: () =>
              import('./features/channel-workspace/channel-settings-page').then(
                (m) => m.ChannelSettingsPage,
              ),
            canActivate: [channelSettingsGuard],
          },
          {
            // canManage AND the operator's wish switch (#485, spec E19): with the switch off the
            // page does not exist, and a direct visit lands on the vote sessions.
            path: 'wishes',
            loadComponent: () =>
              import('./features/wishes/channel-wishes-page').then((m) => m.ChannelWishesPage),
            canActivate: [channelWishesGuard],
          },
          {
            // Requires login AND being part of this specific session's target audience
            // (voteSessionAccessGuard — anonymous share-link viewing was removed, see decision log).
            path: 'vote-sessions/:sessionId',
            loadComponent: () =>
              import('./features/voting/vote-session-detail-page').then(
                (m) => m.VoteSessionDetailPage,
              ),
            canActivate: [voteSessionAccessGuard],
          },
        ],
      },
    ],
  },
  { path: '**', redirectTo: '' },
];
