import { AuditAction } from '../../core/audit/audit.model';

/**
 * One translation key per `AuditActions` constant. A lookup rather than a string transform
 * ("channel.join" → "channelJoin"), so a newly added action shows up as an obvious gap here instead
 * of silently producing a key that exists in neither locale file.
 *
 * The keys sit under a top-level `audit.*` namespace rather than `admin.audit.*`: the same table
 * now labels the global-admin log and a channel's own activity feed, and a broadcaster's page
 * reading its wording out of the admin namespace would be a trap for whoever reorganizes that area
 * next.
 */
export const ACTION_KEYS: Record<string, string> = {
  'channel.join': 'audit.actions.channelJoin',
  'channel.leave': 'audit.actions.channelLeave',
  'channel.purge': 'audit.actions.channelPurge',
  'channel.resync': 'audit.actions.channelResync',
  'channel.rename': 'audit.actions.channelRename',
  'channel.merge': 'audit.actions.channelMerge',
  'voteSession.create': 'audit.actions.voteSessionCreate',
  'voteSession.end': 'audit.actions.voteSessionEnd',
  'voteSession.delete': 'audit.actions.voteSessionDelete',
  'emotes.syncDeleted': 'audit.actions.emotesSyncDeleted',
  'emotes.syncRestored': 'audit.actions.emotesSyncRestored',
  'emotes.syncImported': 'audit.actions.emotesSyncImported',
  'tag.create': 'audit.actions.tagCreate',
  'tag.rename': 'audit.actions.tagRename',
  'tag.delete': 'audit.actions.tagDelete',
  'tag.playedIn': 'audit.actions.tagPlayedIn',
  'tag.removed': 'audit.actions.tagRemoved',
  'backfill.request': 'audit.actions.backfillRequest',
  'backfill.cancel': 'audit.actions.backfillCancel',
  'backfill.removeImported': 'audit.actions.backfillRemoveImported',
  'wish.create': 'audit.actions.wishCreate',
  'wish.adopt': 'audit.actions.wishAdopt',
  'wish.extend': 'audit.actions.wishExtend',
  'wish.keep': 'audit.actions.wishKeep',
  'wish.remove': 'audit.actions.wishRemove',
  'wish.close': 'audit.actions.wishClose',
  'wish.retry': 'audit.actions.wishRetry',
  'wish.readd': 'audit.actions.wishReAdd',
  'wish.delete': 'audit.actions.wishDelete',
  'wish.settings': 'audit.actions.wishSettings',
  'wish.due': 'audit.actions.wishDue',
  'wish.update': 'audit.actions.wishUpdate',
  'wish.approve': 'audit.actions.wishApprove',
  'wish.reject': 'audit.actions.wishReject',
  'wish.autoLink': 'audit.actions.wishAutoLink',
  'wish.unlink': 'audit.actions.wishUnlink',
  'wish.rewardAdd': 'audit.actions.wishRewardAdd',
  'wish.rewardChange': 'audit.actions.wishRewardChange',
  'wish.rewardRemove': 'audit.actions.wishRewardRemove',
  'wish.botActivate': 'audit.actions.wishBotActivate',
  'wish.botDeactivate': 'audit.actions.wishBotDeactivate',
  'wish.botAdd': 'audit.actions.wishBotAdd',
  'wish.botRemove': 'audit.actions.wishBotRemove',
  'wish.botRepair': 'audit.actions.wishBotRepair',
  'wish.botSuspectRemoval': 'audit.actions.wishBotSuspectRemoval',
  'wish.botSuspend': 'audit.actions.wishBotSuspend',
  'wish.botRemoveRequest': 'audit.actions.wishBotRemoveRequest',
  'wish.recheck': 'audit.actions.wishRecheck',
  'wish.botInvitationAbandoned': 'audit.actions.wishBotInvitationAbandoned',
  'wish.botInvitationUnresolved': 'audit.actions.wishBotInvitationUnresolved',
  'wish.botAcceptInvitation': 'audit.actions.wishBotAcceptInvitation',
  'botAccount.tokenSet': 'audit.actions.botAccountTokenSet',
  'botAccount.tokenDelete': 'audit.actions.botAccountTokenDelete',
  'botAccount.killSwitch': 'audit.actions.botAccountKillSwitch',
  'botAccount.tokenState': 'audit.actions.botAccountTokenState',
  'botAccount.renewed': 'audit.actions.botAccountRenewed',
  'botAccount.renewalFailed': 'audit.actions.botAccountRenewalFailed',
  'botAccount.renewRequested': 'audit.actions.botAccountRenewRequested',
  'botAccount.renewerSecretSet': 'audit.actions.botAccountRenewerSecretSet',
  'botAccount.renewerSecretDelete': 'audit.actions.botAccountRenewerSecretDelete',
  'user.revokeSessions': 'audit.actions.userRevokeSessions',
  'user.invalidateRoleCache': 'audit.actions.userInvalidateRoleCache',
  'user.delete': 'audit.actions.userDelete',
};

/**
 * Actions without a channel dimension. Two consumers, opposite readings: the admin log disables its
 * channel filter while one of these is selected, and a channel-scoped feed can never contain them
 * at all — so its filter must not offer them.
 */
export const CHANNELLESS_ACTIONS: ReadonlySet<string> = new Set<AuditAction>([
  'user.revokeSessions',
  'user.invalidateRoleCache',
  'user.delete',
  'botAccount.tokenSet',
  'botAccount.tokenDelete',
  'botAccount.killSwitch',
  'botAccount.tokenState',
  'botAccount.renewed',
  'botAccount.renewalFailed',
  'botAccount.renewRequested',
  'botAccount.renewerSecretSet',
  'botAccount.renewerSecretDelete',
]);

/** The actions a single channel's log can contain — everything except the user-scoped ones. */
export const CHANNEL_SCOPED_ACTIONS: readonly string[] = Object.keys(ACTION_KEYS).filter(
  (action) => !CHANNELLESS_ACTIONS.has(action),
);

/**
 * The families the action filter groups its options by. The group of an action is its key prefix
 * (`wish.rewardAdd` -> `wish`), so a new action of a known family lands in its group without an
 * edit here; an action with a new prefix has no group and fails `audit-actions.spec.ts` until it
 * gets one.
 */
export const AUDIT_ACTION_GROUPS: readonly { id: string; labelKey: string; prefix: string }[] = [
  { id: 'channel', labelKey: 'audit.groups.channel', prefix: 'channel' },
  { id: 'votes', labelKey: 'audit.groups.votes', prefix: 'voteSession' },
  { id: 'emotes', labelKey: 'audit.groups.emotes', prefix: 'emotes' },
  { id: 'tags', labelKey: 'audit.groups.tags', prefix: 'tag' },
  { id: 'backfill', labelKey: 'audit.groups.backfill', prefix: 'backfill' },
  { id: 'wishes', labelKey: 'audit.groups.wishes', prefix: 'wish' },
  { id: 'users', labelKey: 'audit.groups.users', prefix: 'user' },
  { id: 'botAccount', labelKey: 'audit.groups.botAccount', prefix: 'botAccount' },
];

export interface AuditActionGroup {
  id: string;
  labelKey: string;
  actions: string[];
}

/**
 * An action filter taken from the URL, reduced to what this list can actually offer. A hand-typed
 * or outdated `?action=` that no option matches is treated as no filter at all: the trigger says
 * "all", so the request must not silently filter by something else.
 */
export function normalizeActionFilter(raw: string, allowed: readonly string[]): string {
  return allowed.includes(raw) ? raw : '';
}

/**
 * Splits `actions` into the families of {@link AUDIT_ACTION_GROUPS}, in that order, keeping the
 * order of `actions` inside a group. Families with no action in the list are left out, so the
 * channel feed never shows an empty "users" heading. An action whose prefix matches no family is
 * dropped here and caught by the spec instead.
 */
export function groupAuditActions(actions: readonly string[]): AuditActionGroup[] {
  return AUDIT_ACTION_GROUPS.map((group) => ({
    id: group.id,
    labelKey: group.labelKey,
    actions: actions.filter((action) => action.split('.')[0] === group.prefix),
  })).filter((group) => group.actions.length > 0);
}

/**
 * One translation key per recognized detail kind. Purely a display table: the server has already
 * whitelisted the payload down to these kinds (`AuditLogQueryService.ProjectDetail`), so an
 * unfamiliar kind here means this build is older than the backend, not that something unsafe
 * arrived — it renders nothing and the row keeps its action and actor.
 */
export const DETAIL_KEYS: Record<string, string> = {
  emoteCount: 'audit.details.emoteCount',
  removedEntries: 'audit.details.removedEntries',
  title: 'audit.details.title',
  importedFromChannel: 'audit.details.importedFromChannel',
  importedFromFile: 'audit.details.importedFromFile',
  importedFromLeaderboard: 'audit.details.importedFromLeaderboard',
  importedFromTag: 'audit.details.importedFromTag',
  backfillMonths: 'audit.details.backfillMonths',
  backfillRemovedDays: 'audit.details.backfillRemovedDays',
  killSwitchOn: 'audit.details.killSwitchOn',
  killSwitchOff: 'audit.details.killSwitchOff',
  tokenInvalid: 'audit.details.tokenInvalid',
  tokenExpired: 'audit.details.tokenExpired',
};

/**
 * Translation keys for the target-set addenda (spec 8.10) — appended *after* a row's own detail
 * line, never in place of it. Deliberately not part of `DETAIL_KEYS`: `targetEmoteSet` never selects
 * a `kind` on its own, it only annotates whichever kind the row already has (mirroring the server,
 * `AuditLogQueryService.ProjectDetail`/`TryProjectImportDetail`), so it needs its own small table
 * rather than a seventh entry there. Covers the import ladder's rows and the set-scoped
 * `sync-deleted`/`sync-restored` rows alike (spec 6.6, K5) — both feed the same
 * `AuditLogDetail.targetEmoteSet` shape.
 *
 * Three keys, one per case the row can show: the plain form (a set was reported, nothing further to
 * say); the not-the-active-set form (channel-scoped endpoints — `sync-imported` or the set-scoped
 * `sync-deleted`/`sync-restored` — `isActiveSetOfChannel === false`); and the owner form (set-centric
 * `sync-imported` endpoint, which has no channel of ours to compare against at all and names its
 * owner's Twitch login instead, spec 6.7). The latter two never co-occur — a row's
 * `AuditLogTargetEmoteSet` is either channel-scoped (`isActiveSetOfChannel` three-valued,
 * `ownerLogin` always `null`) or set-centric (`isActiveSetOfChannel` always `null`, `ownerLogin`
 * set) — so a row needs at most one of the three keys, never two.
 */
export const TARGET_EMOTE_SET_KEYS = {
  plain: 'audit.details.targetEmoteSet',
  notActive: 'audit.details.targetEmoteSetNotActive',
  forOwner: 'audit.details.targetEmoteSetForOwner',
} as const;

/**
 * The legacy-body-form addendum (#273, restore-per-set spec 5.6 step 3) — a third, independent line
 * segment alongside `detail` and the target-set addendum above, shown whenever
 * `AuditLogDetail.legacyBodyForm` is `true`. Never co-occurs with a `targetEmoteSet`: the legacy
 * Guid-keyed form has no set of its own to name.
 */
export const LEGACY_BODY_FORM_KEY = 'audit.details.legacyBodyForm';

/**
 * The unresolved-expected-channel addendum (#273, restore-per-set spec 5.5 addendum N3) — a fourth,
 * independent line segment, present whenever a set-scoped `sync-deleted`/`sync-restored` paper
 * entry names a channel it expected to hit (`expectedChannelName`, spec E18) but did not. Keyed by
 * `AuditLogTargetEmoteSet.unresolvedReason` (`UnresolvedChannelReasons` on the server); an
 * unrecognized reason renders nothing, the same degradation as an unrecognized detail `kind`.
 *
 * Plain strings, not `{ one, other }` pairs: the addendum names a channel, not a quantity — the
 * count of unresolved ids is already the row's own `emoteCount` in `detail` above, and repeating it
 * here would say the same number twice rather than add information.
 */
export const UNRESOLVED_CHANNEL_KEYS = {
  notTracked: 'audit.details.unresolvedChannelNotTracked',
  activeSetDiffers: 'audit.details.unresolvedChannelActiveSetDiffers',
} as const;
