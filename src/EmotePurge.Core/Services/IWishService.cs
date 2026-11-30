namespace EmotePurge.Core.Services;

/// <summary>
/// The manager's side of wish emotes (#481): writes that create a wish or change the channel's wish
/// settings, and the reads of the list and of one wish. Every method takes the channel name as the
/// caller spelled it and normalizes it through <see cref="Entities.ChannelName.Normalize"/>.
/// <para>
/// Every write is one transaction that takes its row locks first (plan 2.3: the channel row before an insert or
/// a <c>SlotId</c> write; a command that only changes an existing wish takes just that wish's row), checks,
/// writes the row and its audit entry together, and publishes <c>wish.changed</c> after the commit. A refusal
/// writes nothing, audits nothing and publishes nothing. The handler maps
/// <see cref="WishCommandResult.Outcome"/> to a status and an error code and decides nothing itself.
/// </para>
/// <para>
/// <b>Redeemer data (K6, plan #486 2.4a).</b> Every method that answers a <see cref="WishDto"/> takes an optional
/// <see cref="WishCaptureAccess"/>, the answer of <see cref="IChannelAccessService.ResolveWishCaptureAccessAsync"/>.
/// With one, the method works on its <see cref="WishCaptureAccess.ChannelId"/> instead of resolving the name again, so
/// a rename between the check and the query cannot hit another row; the redeemer fields of a wish with source
/// <c>irc</c> (<see cref="WishDto.RequestText"/>, <see cref="WishDto.RequestedName"/>,
/// <see cref="WishDto.RequesterLogin"/>, <see cref="WishDto.RewardLabel"/>) are filled only when the caller is
/// confirmed on that row's current Twitch id. Without one (or unconfirmed) they are null. Access to the commands
/// themselves stays the K1 manager check.
/// </para>
/// </summary>
public interface IWishService
{
    /// <summary>The channel's settings, or the defaults while no row exists; null when the channel is unknown.</summary>
    Task<WishSettingsDto?> GetSettingsAsync(string channelName, CancellationToken cancellationToken = default);

    /// <summary>
    /// Upserts the settings (audited as <c>wish.settings</c>). With <see cref="UpdateWishSettingsRequest.KeepProtectionThreshold"/>
    /// the stored threshold stays as it is and no decision is superseded (plan #485 2.1a); otherwise the sent value,
    /// null switching protection off. Refusals: <see cref="WishOutcome.SettingsOutOfRange"/>,
    /// <see cref="WishOutcome.ChannelNotFound"/>, and <see cref="WishOutcome.SettingsRestricted"/> when D7 no longer lets
    /// the caller (<paramref name="actor"/>'s Twitch id, <paramref name="isGlobalAdmin"/>) change the settings, checked
    /// again behind the channel lock on the row as it is then (#487 plan 2.9).
    /// </summary>
    Task<WishCommandResult> UpdateSettingsAsync(
        string channelName,
        UpdateWishSettingsRequest request,
        AuditActor actor,
        bool isGlobalAdmin = false,
        CancellationToken cancellationToken = default);

    /// <summary>
    /// The decision behind the settings write filter: may this caller change the settings? A channel without a stored
    /// bot activation answers yes (the caller is a manager already); with one, also while suspended or fallen back
    /// (#487 [W2]), only the broadcaster, the manager who activated the bot and a global admin. An unknown channel
    /// answers yes: the handler's 404 is the better answer.
    /// </summary>
    Task<bool> CanChangeSettingsAsync(
        string channelName, string callerTwitchUserId, bool isGlobalAdmin, CancellationToken cancellationToken = default);

    /// <summary>
    /// Manual entry: creates a wish in <c>approved</c> (source <c>manual</c>). Refusals:
    /// <see cref="WishOutcome.EmoteIdInvalid"/>, <see cref="WishOutcome.DurationOutOfRange"/>,
    /// <see cref="WishOutcome.AliasInvalid"/>, <see cref="WishOutcome.RequesterInvalid"/>,
    /// <see cref="WishOutcome.ChannelNotFound"/>, <see cref="WishOutcome.EmoteAlreadyInSet"/> (with slot ids and the id
    /// of a running wish of the emote or null, checked before) and <see cref="WishOutcome.AlreadyRunning"/> (with the
    /// running wish's id).
    /// </summary>
    Task<WishCommandResult> CreateAsync(
        string channelName, CreateWishRequest request, AuditActor actor, CancellationToken cancellationToken = default);

    /// <summary>
    /// "Take over from the set": links a slot that is already in the set, either to a new wish (<c>active</c>,
    /// source <c>adopted</c>) or, with <see cref="AdoptWishRequest.WishId"/>, to an existing one. Bound to the entry the
    /// manager picked (plan #485 2.1a): under the channel lock, right after loading the slot, a slot whose alias or
    /// <c>AddedAt</c> (as an instant at database precision, null only matching null) differs from
    /// <see cref="AdoptWishRequest.ExpectedAlias"/>/<see cref="AdoptWishRequest.ExpectedAddedAtUtc"/> is
    /// <see cref="WishOutcome.SlotNotFound"/>. Refusals: <see cref="WishOutcome.RequestInvalid"/> (no expected alias),
    /// <see cref="WishOutcome.SlotNotFound"/>, <see cref="WishOutcome.SlotAlreadyLinked"/> (with the holder's id),
    /// <see cref="WishOutcome.WishNotFound"/>, <see cref="WishOutcome.StateConflict"/>,
    /// <see cref="WishOutcome.AlreadyRunning"/>, <see cref="WishOutcome.StartsAtInvalid"/>,
    /// <see cref="WishOutcome.DurationOutOfRange"/>, <see cref="WishOutcome.ChannelNotFound"/>.
    /// </summary>
    Task<WishCommandResult> AdoptAsync(
        string channelName,
        AdoptWishRequest request,
        AuditActor actor,
        WishCaptureAccess? access = null,
        CancellationToken cancellationToken = default);

    /// <summary>
    /// PATCH: changes alias and/or duration while the wish may still be edited (<c>approved</c>, <c>failed</c>;
    /// <c>pending</c> from K6 on). Audited as <c>wish.update</c>. Refusals: <see cref="WishOutcome.DurationOutOfRange"/>,
    /// <see cref="WishOutcome.AliasInvalid"/> and the common ones of the transition commands (see <see cref="ExtendAsync"/>).
    /// An open wish without an emote takes only the duration: a sent alias is <see cref="WishOutcome.StateConflict"/>
    /// (plan #486 2.6, P3-12). A change of an open wish starts the reconcile after the commit.
    /// </summary>
    Task<WishCommandResult> UpdateAsync(
        string channelName,
        long wishId,
        UpdateWishRequest request,
        AuditActor actor,
        WishCaptureAccess? access = null,
        CancellationToken cancellationToken = default);

    /// <summary>
    /// Extends an <c>active</c> or <c>presented</c> wish by the channel's default duration (E12: from the current
    /// expiry, or from now when that has passed); a <c>presented</c> wish returns to <c>active</c>. Audited as
    /// <c>wish.extend</c> with the extension length as <c>durationDays</c>.
    /// <para>
    /// The transition commands (<see cref="UpdateAsync"/> to <see cref="RecheckAsync"/>) share their refusals:
    /// <see cref="WishOutcome.ChannelNotFound"/>, <see cref="WishOutcome.WishNotFound"/> (also for a wish of another
    /// channel) and <see cref="WishOutcome.StateConflict"/> (the state does not allow the command, also when it
    /// changed while the command waited for the row lock). A refusal writes, audits and publishes nothing; a
    /// success counts the decision (E25) and publishes <c>wish.changed</c> once.
    /// </para>
    /// </summary>
    Task<WishCommandResult> ExtendAsync(
        string channelName, long wishId, AuditActor actor, WishCaptureAccess? access = null, CancellationToken cancellationToken = default);

    /// <summary><c>active</c> or <c>presented</c> to <c>kept</c>; bot ownership ends. Audited as <c>wish.keep</c>.</summary>
    Task<WishCommandResult> KeepAsync(
        string channelName, long wishId, AuditActor actor, WishCaptureAccess? access = null, CancellationToken cancellationToken = default);

    /// <summary>
    /// <c>approved</c>, <c>failed</c>, and <c>presented</c> without a linked slot, to <c>closed</c>. Audited as
    /// <c>wish.close</c>.
    /// </summary>
    Task<WishCommandResult> CloseAsync(
        string channelName, long wishId, AuditActor actor, WishCaptureAccess? access = null, CancellationToken cancellationToken = default);

    /// <summary><c>failed</c> to <c>approved</c> with a fresh approval time. Audited as <c>wish.retry</c>.</summary>
    Task<WishCommandResult> RetryAsync(
        string channelName, long wishId, AuditActor actor, WishCaptureAccess? access = null, CancellationToken cancellationToken = default);

    /// <summary>
    /// <c>removed</c> or <c>removed_externally</c> back to <c>approved</c>, timed (duration or the channel default) or
    /// permanent; start, expiry and slot generation are cleared, <c>SlotId</c> and <c>FirstActivatedAtUtc</c> stay.
    /// Audited as <c>wish.readd</c>. Further refusals: <see cref="WishOutcome.ModeInvalid"/>,
    /// <see cref="WishOutcome.DurationOutOfRange"/>, <see cref="WishOutcome.AlreadyRunning"/> (another wish for the
    /// emote runs again, with its id).
    /// </summary>
    Task<WishCommandResult> ReAddAsync(
        string channelName,
        long wishId,
        ReAddWishRequest request,
        AuditActor actor,
        WishCaptureAccess? access = null,
        CancellationToken cancellationToken = default);

    /// <summary>
    /// The browser engine reports a removal of the entry named in <paramref name="request"/> (plan #485 2.1a, the
    /// ten-row table, the first row that applies wins). Locks the channel row, then the wish row, and reads only then,
    /// so the report stands in line with every slot writer. A request without slot, generation or set, or with an
    /// unknown evidence, is <see cref="WishOutcome.RequestInvalid"/>; a set that is not the channel's active one, or a
    /// generation that is not the wish's, is <see cref="WishOutcome.StateConflict"/>; a wish already <c>removed</c>
    /// answers success without any write (a repeated report); a replacement visible in the slot inventory is a
    /// conflict; otherwise <c>active</c>/<c>presented</c> becomes <c>removed</c> (ended now) and
    /// <c>removed_externally</c> within the adoption window becomes <c>removed</c> keeping its <c>EndedAtUtc</c>.
    /// Audited as <c>wish.remove</c> with slot, generation and set. Further refusals as for the transition commands.
    /// </summary>
    Task<WishCommandResult> CompleteRemovalAsync(
        string channelName,
        long wishId,
        CompleteWishRemovalRequest request,
        AuditActor actor,
        WishCaptureAccess? access = null,
        CancellationToken cancellationToken = default);

    /// <summary>
    /// "Check again" (#487 plan 2.9, R2-8): <c>presented</c> with reason <c>unconfirmed</c> back to <c>unconfirmed</c>,
    /// with a fresh confirmation deadline in the set of the original attempt. Locks the channel row, then the wish row.
    /// In this order: the transition (else <see cref="WishOutcome.StateConflict"/>, also for an open bot attempt), the
    /// channel's effective bot state (not <c>bot</c> → <see cref="WishOutcome.BotUnavailable"/>), the attempt's set
    /// (<c>BotSetId</c> empty or no longer the channel's active set → <see cref="WishOutcome.BotSetChanged"/>). On success
    /// <c>BotSetId</c>, <c>BotWriteAtUtc</c> (the generation anchor) and <c>BotAddAckAtUtc</c> stay, the schedule starts
    /// now (count 0, next read now, deadline now + 16 minutes) and is bound to the new decision version; audited as
    /// <c>wish.recheck</c>, the worker is nudged after the commit.
    /// </summary>
    Task<WishCommandResult> RecheckAsync(
        string channelName, long wishId, AuditActor actor, WishCaptureAccess? access = null, CancellationToken cancellationToken = default);

    /// <summary>
    /// "Have the bot remove it" (#487 plan 2.9, AK84): queues a bot removal of a <c>presented</c> wish the bot owns.
    /// Locks the wish row (a transition command). In this order: not <c>presented</c> with reason <c>protected</c>,
    /// <c>coverage_gap</c> or <c>bot_unavailable</c>, already queued, or an open bot attempt →
    /// <see cref="WishOutcome.StateConflict"/>; not bot-owned → <see cref="WishOutcome.NotBotOwned"/>; start not
    /// authoritative → <see cref="WishOutcome.StartUnconfirmed"/>; the channel's effective bot state not <c>bot</c> →
    /// <see cref="WishOutcome.BotUnavailable"/>. On success the request is a decision of its own: the decision version is
    /// counted, then the queue is bound to the new version; audited as <c>wish.botRemoveRequest</c>, the worker is nudged
    /// after the commit.
    /// </summary>
    Task<WishCommandResult> RequestBotRemovalAsync(
        string channelName, long wishId, AuditActor actor, WishCaptureAccess? access = null, CancellationToken cancellationToken = default);

    /// <summary>
    /// K6: decides an open wish (plan #486 2.6). Only from <c>pending</c>, else <see cref="WishOutcome.StateConflict"/>.
    /// The emote is the body's id (shape as for a manual entry, then canonical, 2.5a), else the wish's; without either
    /// <see cref="WishOutcome.EmoteRequired"/>. Then, in this order: (1) a wish of the emote runs: the open wish ends as
    /// <c>merged</c> into it and the running wish is extended exactly like <see cref="ExtendAsync"/> (both rows locked in
    /// id order behind the channel row, the running one re-read; <c>wish.approve</c> and <c>wish.extend</c> in one
    /// transaction; <see cref="WishCommandResult.ExtendedExpiresAtUtc"/> carries its new expiry), or, while the running
    /// wish has no expiry to extend, <see cref="WishOutcome.RunningNotExtendable"/> with its id and nothing written;
    /// (2) the emote is in the set already: <see cref="WishOutcome.EmoteAlreadyInSet"/>; (3) <c>approved</c> with the
    /// alias of the body, else the wish's, else the requested name, else the emote name
    /// (<see cref="WishOutcome.AliasInvalid"/> when none is valid). Further refusals:
    /// <see cref="WishOutcome.EmoteIdInvalid"/>, <see cref="WishOutcome.DurationOutOfRange"/> and the common ones.
    /// </summary>
    Task<WishCommandResult> ApproveAsync(
        string channelName,
        long wishId,
        ApproveWishRequest request,
        AuditActor actor,
        WishCaptureAccess? access = null,
        CancellationToken cancellationToken = default);

    /// <summary>K6: <c>pending</c> to <c>rejected</c>. Audited as <c>wish.reject</c>.</summary>
    Task<WishCommandResult> RejectAsync(
        string channelName, long wishId, AuditActor actor, WishCaptureAccess? access = null, CancellationToken cancellationToken = default);

    /// <summary>
    /// K6: releases an automatic capture link. Only <c>active</c> with source <c>irc</c> and link origin <c>auto</c>, else
    /// <see cref="WishOutcome.StateConflict"/> (also for <c>presented</c>: the reconcile's date correction may release
    /// that one, a manager may not). Back to <c>pending</c> through <see cref="WishUnlinkReset.ToPending"/>, the pair
    /// (wish, slot) goes into <c>WishSlotExclusions</c>, audited as <c>wish.unlink</c> (<c>wishId</c>,
    /// <c>fromStatus</c>, <c>slotId</c>), and the reconcile runs after the commit.
    /// </summary>
    Task<WishCommandResult> UnlinkAsync(
        string channelName, long wishId, AuditActor actor, WishCaptureAccess? access = null, CancellationToken cancellationToken = default);

    /// <summary>
    /// K7a: deletes an ended wish for good (spec E32, E34 to E36, E41, E44). Works on <see cref="WishCaptureAccess.ChannelId"/>
    /// of the required <paramref name="access"/> and, in one transaction: locks that channel row (gone:
    /// <see cref="WishOutcome.ChannelNotFound"/>); checks behind the lock that the caller is still confirmed on the row's
    /// current Twitch id (else <see cref="WishOutcome.AccessDenied"/>, before the wish is looked up, so a refused caller
    /// does not learn whether the id exists); locks the wish row only within that channel, waiting (missing or of
    /// another channel: <see cref="WishOutcome.WishNotFound"/>, without ever locking or waiting for a foreign row); then
    /// <see cref="WishOutcome.StateConflict"/> unless the state is one of <see cref="Entities.WishStatus.Ended"/> and the
    /// stored <c>EndedAtUtc</c> equals <paramref name="expectedEndedAtUtc"/> at database precision (the episode the
    /// confirmation showed); then <see cref="WishOutcome.StateConflict"/> for an open bot attempt (defensive) and
    /// <see cref="WishOutcome.RepairCheckOpen"/> while the wish carries an open repair phase (<c>BotRepairAtUtc</c>, #487
    /// plan 2.5a (b), K6b-12), whatever the bot mode is now; then locks the wishes merged into it, within the channel and without waiting (held by
    /// another transaction, such as the retention pass: <see cref="WishOutcome.StateConflict"/> at once, nothing written,
    /// the client may retry). On success the row is removed with a <c>wish.delete</c> audit entry; the database clears
    /// <c>MergedIntoWishId</c> of the wishes merged into it and drops its slot exclusions. Success carries neither a
    /// wish nor settings. After the commit one <c>wish.changed</c> (best effort) and, for a <c>kept</c> wish that held a
    /// slot, the reconcile, which may hand the freed entry to an open or approved wish.
    /// </summary>
    Task<WishCommandResult> DeleteAsync(
        string channelName,
        long wishId,
        DateTime expectedEndedAtUtc,
        AuditActor actor,
        WishCaptureAccess access,
        CancellationToken cancellationToken = default);

    /// <summary>
    /// One page of the channel's wishes in a view; null when the channel is unknown. <see cref="WishListView.Open"/>
    /// lists <c>pending</c> first, oldest first, then the rest by expiry as the other views.
    /// </summary>
    Task<PagedResult<WishDto>?> ListAsync(
        string channelName,
        WishListView view,
        int page,
        int pageSize,
        WishCaptureAccess? access = null,
        CancellationToken cancellationToken = default);

    /// <summary>
    /// One wish of the channel with its usage (E4, E5, E16), evaluated now; null when the channel is unknown or the
    /// wish belongs to another channel. A wish without a start has no usage (<see cref="WishDetailDto.Usage"/> null).
    /// </summary>
    Task<WishDetailDto?> GetAsync(
        string channelName, long wishId, WishCaptureAccess? access = null, CancellationToken cancellationToken = default);

    /// <summary>
    /// The entries "take over from the set" may pick (plan #485 2.1a): the channel's slots that
    /// <see cref="AdoptAsync"/> accepts, under the one predicate it and the slot ids of
    /// <see cref="WishOutcome.EmoteAlreadyInSet"/> use, each with the conflict <see cref="AdoptAsync"/> would decide
    /// on. Optionally narrowed to one 7TV emote id; unpaginated, ordered by alias (ordinal). Null when the
    /// channel is unknown; a channel without entries answers an empty list.
    /// </summary>
    Task<IReadOnlyList<WishAdoptableSlotDto>?> ListAdoptableSlotsAsync(
        string channelName, string? sevenTvEmoteId, CancellationToken cancellationToken = default);
}

/// <summary>
/// Publishes <c>wish.changed</c> for a channel (plan 2.5): thin, no payload, after the commit that changed a
/// wish or the settings, one event per channel and commit. A failure is logged and swallowed; the change is
/// committed and clients converge on their next fetch. Wish writes and the reconcile share this one path.
/// </summary>
public interface IWishChangedPublisher
{
    Task PublishAsync(string channelName, CancellationToken cancellationToken = default);
}

/// <summary>The views of the wish list (plan finding 17).</summary>
public enum WishListView
{
    /// <summary>Needs action: <c>pending</c>, <c>failed</c>, <c>presented</c>, and <c>approved</c> while the channel runs manually.</summary>
    Open,

    /// <summary><c>active</c>, <c>unconfirmed</c> and an <c>approved</c> wish that needs no action (the bot's turn).</summary>
    Running,

    /// <summary>Every ended state.</summary>
    Ended
}

/// <summary>
/// Every way a wish command can end. The handler's mapping covers each value; a test enforces that
/// (plan 2.4). Later tasks add the outcomes of their own commands here.
/// </summary>
public enum WishOutcome
{
    Success,
    ChannelNotFound,
    WishNotFound,

    /// <summary>The 7TV emote id is empty, too long or not alphanumeric.</summary>
    EmoteIdInvalid,
    DurationOutOfRange,
    AliasInvalid,
    RequesterInvalid,
    SettingsOutOfRange,

    /// <summary>K6 <c>approve</c>: neither the body nor the open wish names an emote.</summary>
    EmoteRequired,

    /// <summary>
    /// K6 <c>approve</c>: a wish of the emote runs but has no expiry to extend (<c>approved</c>, <c>unconfirmed</c>);
    /// <see cref="WishCommandResult.ConflictingWishId"/> names it. Nothing is written, the open wish stays decidable.
    /// </summary>
    RunningNotExtendable,

    /// <summary>The start date of an adoption lies in the future or before the slot's <c>AddedAt</c>.</summary>
    StartsAtInvalid,

    /// <summary>The emote is already active in the set; <see cref="WishCommandResult.SlotIds"/> names the slots.</summary>
    EmoteAlreadyInSet,

    /// <summary>A wish for this emote is running; <see cref="WishCommandResult.ConflictingWishId"/> names it.</summary>
    AlreadyRunning,

    /// <summary>The slot does not exist, is not active, belongs to another channel or does not fit the wish.</summary>
    SlotNotFound,

    /// <summary>
    /// Another wish (<c>active</c>, <c>presented</c> or <c>kept</c>) holds the slot;
    /// <see cref="WishCommandResult.ConflictingWishId"/> names it.
    /// </summary>
    SlotAlreadyLinked,

    /// <summary>The wish is not in a state the command accepts, or changed under it, or a bot attempt on it is open.</summary>
    StateConflict,

    /// <summary>
    /// #487 plan 2.9 (D7 behind the lock): the caller may no longer change the channel's settings, because the bot mode
    /// was activated after the authorization filter decided. Nothing is written; 403 <c>wish_settings_restricted</c>.
    /// </summary>
    SettingsRestricted,

    /// <summary>
    /// #487 K6b-12: the ended wish to delete carries an open repair phase of a bot removal; the row and its evidence stay
    /// until the phase is resolved. 409 <c>wish_repair_check_open</c>.
    /// </summary>
    RepairCheckOpen,

    /// <summary>
    /// #487 plan 2.9: the command needs the bot to act for the channel right now (the account available and the channel's
    /// effective state <c>bot</c>), or <c>activate</c> found the bot account unavailable. 409 <c>wish_bot_unavailable</c>.
    /// </summary>
    BotUnavailable,

    /// <summary>#487 plan 2.9, E24: <c>activate</c> on a channel whose bot mode is active already. 409 <c>wish_bot_already_active</c>.</summary>
    BotAlreadyActive,

    /// <summary>#488 plan 2.1 (b): the guarded activation found another bot 7TV id than the browser expected. 409 <c>wish_bot_account_changed</c>.</summary>
    BotAccountChanged,

    /// <summary>#487 plan 2.9: <c>bot-remove</c> on a wish the bot does not own. 409 <c>wish_not_bot_owned</c>.</summary>
    NotBotOwned,

    /// <summary>#487 plan 2.9: <c>bot-remove</c> on a wish whose start is only provisional. 409 <c>wish_start_unconfirmed</c>.</summary>
    StartUnconfirmed,

    /// <summary>
    /// #487 plan 2.9 (R2-8): <c>recheck</c> while the attempt has no set or the channel's active set is another one.
    /// 409 <c>wish_bot_set_changed</c>.
    /// </summary>
    BotSetChanged,

    /// <summary>
    /// K7a <c>delete</c> (spec E41): behind the channel lock the caller is no longer confirmed on the row's current
    /// Twitch id (it changed after the access filter decided). Nothing is written; the handler answers 403 without a
    /// body, in the form of the manager filter.
    /// </summary>
    AccessDenied,

    /// <summary>The <c>mode</c> of a re-add is neither <c>timed</c> nor <c>permanent</c>.</summary>
    ModeInvalid,

    /// <summary>
    /// A required field of the body is missing or one has a value outside its set: the report of a removal without
    /// slot, generation or set, or with an unknown evidence; an adoption without the expected alias.
    /// </summary>
    RequestInvalid
}

/// <summary>
/// The result of a command: the outcome plus the payload that belongs to it. <see cref="Wish"/> or
/// <see cref="Settings"/> on success, <see cref="SlotIds"/> and <see cref="ConflictingWishId"/> on the
/// matching conflicts (the running wish of <see cref="WishOutcome.AlreadyRunning"/> and
/// <see cref="WishOutcome.EmoteAlreadyInSet"/>, the holder of <see cref="WishOutcome.SlotAlreadyLinked"/>),
/// <see cref="SetFull"/> as the hint of a manual entry, <see cref="ExtendedExpiresAtUtc"/> the new expiry of the running
/// wish an approval was merged into (K6), <see cref="ActivationRequestedAtUtc"/> the stored stamp of the bot activation request (#488).
/// </summary>
public sealed record WishCommandResult(
    WishOutcome Outcome,
    WishDto? Wish = null,
    WishSettingsDto? Settings = null,
    IReadOnlyList<string>? SlotIds = null,
    long? ConflictingWishId = null,
    bool SetFull = false,
    DateTime? ExtendedExpiresAtUtc = null,
    DateTime? ActivationRequestedAtUtc = null)
{
    public bool IsSuccess => Outcome == WishOutcome.Success;

    public static WishCommandResult Of(WishOutcome outcome) => new(outcome);
}

/// <summary>
/// The wish as the Api serves it. The requester's Twitch id is never part of it (spec 6.4); the bot and queue
/// fields exist for K4 and stay empty until then.
/// <para>
/// <see cref="SlotAddedAtUtc"/> is the slot generation the wish is bound to (<c>Wishes.SlotAddedAtUtc</c>), null
/// without a slot or while the generation is unknown; it is confirmed exactly when
/// <see cref="StartsAtAuthoritative"/> is true (plan #485 2.1a, held by a test over every way a generation is
/// bound). <see cref="ImageUrl"/> is the channel's stored image of the same 7TV emote, null when the channel never
/// had the emote in its set or the row carries no image.
/// </para>
/// <para>
/// K6 (plan #486 2.6): <see cref="SevenTvEmoteId"/>, <see cref="EmoteName"/> and <see cref="Alias"/> may be empty for an
/// open wish, meaning "not known yet" (2.8a). <see cref="RequestText"/>, <see cref="RequestedName"/>,
/// <see cref="RewardLabel"/> and, for a wish with source <c>irc</c>, <see cref="RequesterLogin"/> are redeemer data and
/// null unless the caller is confirmed on the channel's Twitch id (2.4a); <see cref="RewardLabel"/> is null as well once
/// the reward was forgotten. <see cref="MatchKind"/> is one of <c>WishMatchKind</c>, null for a wish not captured in
/// chat. <see cref="MergedIntoWishId"/> names the running wish a <c>merged</c> wish went into.
/// </para>
/// </summary>
public record WishDto(
    long Id,
    string SevenTvEmoteId,
    string EmoteName,
    string Alias,
    string Source,
    string Status,
    string? StatusReason,
    string? RequesterLogin,
    int DurationDays,
    DateTime CreatedAtUtc,
    DateTime? ApprovedAtUtc,
    DateTime? StartsAtUtc,
    bool StartsAtAuthoritative,
    DateTime? ProbationStartsAtUtc,
    DateTime? ExpiresAtUtc,
    DateTime? EndedAtUtc,
    string? SlotId,
    DateTime? SlotAddedAtUtc,
    string? ImageUrl,
    string? LinkOrigin,
    int ExtensionCount,
    bool Permanent,
    bool BotOwned,
    bool BotWritePending,
    DateTime? BotNextAttemptAtUtc,
    DateTime? RemovalQueuedAtUtc,
    string Mode,
    string? RequestText = null,
    string? RequestedName = null,
    string? MatchKind = null,
    string? RewardLabel = null,
    long? MergedIntoWishId = null);

/// <summary>
/// The detail view: the <see cref="WishDto"/> plus the usage of its window. Serialized flat, the usage as one
/// extra property (spec K1 "Formen").
/// </summary>
public sealed record WishDetailDto : WishDto
{
    public WishDetailDto(WishDto wish, WishUsageDto? usage)
        : base(wish)
    {
        Usage = usage;
    }

    /// <summary>Null for a wish without a start: there is no window to measure.</summary>
    public WishUsageDto? Usage { get; init; }
}

/// <summary>
/// Usage over the window of E4: <see cref="Total"/> is the sum over all slots of the emote on the UTC days of the
/// window, <see cref="PerDayMean"/> that sum over the window length in fractional days. <see cref="PerDayMeanWithheld"/> is true while the window is
/// shorter than 24 hours (E4): the number is still sent, so a client from before the flag keeps working, but a client
/// that knows the flag does not show it. <see cref="Rank"/> of
/// <see cref="RankOf"/> places the total among the active slots of the channel (E16, ties share the better
/// rank); both are null while the emote has no active slot to rank (an ended wish). <see cref="CoverageGap"/>
/// is the E5 rule: counting did not cover the whole window. <see cref="Daily"/> is the same sum per UTC day,
/// from the window's first day to the evaluation day in order, days without use as 0; it sums to
/// <see cref="Total"/> and has at most eight entries (plan #485 2.1a).
/// </summary>
public sealed record WishUsageDto(
    DateTime WindowFromUtc,
    DateTime WindowToUtc,
    long Total,
    decimal PerDayMean,
    bool PerDayMeanWithheld,
    int? Rank,
    int? RankOf,
    bool CoverageGap,
    IReadOnlyList<WishUsageDayDto> Daily);

/// <summary>One UTC day of <see cref="WishUsageDto.Daily"/>.</summary>
public sealed record WishUsageDayDto(DateOnly Date, long UseCount);

/// <summary>
/// One entry of <see cref="IWishService.ListAdoptableSlotsAsync"/>. <see cref="AddedAtUtc"/> is the slot's
/// <c>AddedAt</c> (null = undated), <see cref="AddedAtAuthoritative"/> whether 7TV confirmed it. The conflict, as
/// <see cref="IWishService.AdoptAsync"/> would decide it: <see cref="HeldByWishId"/> is the wish that holds this
/// slot (<c>active</c>, <c>presented</c>, <c>kept</c>); <see cref="RunningWishId"/> a running wish of the same
/// emote that does not hold it; <see cref="RunningWishAdoptable"/> whether that wish accepts "adopt with its id"
/// (the same <c>WishTransitions</c> row adopt asks), false without one.
/// </summary>
public sealed record WishAdoptableSlotDto(
    string SlotId,
    string SevenTvEmoteId,
    string Alias,
    DateTime? AddedAtUtc,
    bool AddedAtAuthoritative,
    string? ImageUrl,
    long? HeldByWishId,
    long? RunningWishId,
    bool RunningWishAdoptable);

/// <summary>
/// The channel's wish settings; the defaults of <see cref="Entities.WishLimits"/> while no row exists.
/// <see cref="PendingExpiryDays"/> (K6) is how long a captured wish may stay <c>pending</c>.
/// </summary>
public sealed record WishSettingsDto(
    int DefaultDurationDays,
    int ProbationLeadDays,
    decimal? ProtectionThresholdPerDay,
    bool BotModeEnabled,
    string? BotSuspendedReason,
    int PendingExpiryDays = Entities.WishLimits.DefaultPendingExpiryDays);

/// <summary>Body of the manual entry; a missing duration takes the channel's default.</summary>
public sealed record CreateWishRequest(
    string SevenTvEmoteId,
    string? EmoteName,
    string? Alias,
    int? DurationDays,
    string? RequesterLogin);

/// <summary>
/// Body of "take over from the set"; without a start date the slot's <c>AddedAt</c> counts.
/// <see cref="ExpectedAlias"/> (required) and <see cref="ExpectedAddedAtUtc"/> are the alias and the
/// <c>addedAtUtc</c> of the entry the manager picked from <c>GET …/wishes/slots</c>, returned verbatim; a null
/// <see cref="ExpectedAddedAtUtc"/> means an undated entry was picked (plan #485 2.1a).
/// </summary>
public sealed record AdoptWishRequest(
    string SlotId,
    string? ExpectedAlias,
    DateTime? ExpectedAddedAtUtc,
    long? WishId,
    int? DurationDays,
    DateTime? StartsAtUtc);

/// <summary>
/// Body of <c>complete-removal</c> (plan #485 2.1a): what the client's run removed. <see cref="SlotId"/> and
/// <see cref="SlotAddedAtUtc"/> are the wish's slot and generation verbatim from the DTO, <see cref="EmoteSetId"/>
/// the set the run wrote against; all three are required. <see cref="Evidence"/> is optional and goes into the
/// audit entry only: one of <see cref="WishRemovalEvidence"/>.
/// </summary>
public sealed record CompleteWishRemovalRequest(
    string? SlotId,
    DateTime? SlotAddedAtUtc,
    string? EmoteSetId,
    string? Evidence = null);

/// <summary>The values of <see cref="CompleteWishRemovalRequest.Evidence"/>, as on the wire.</summary>
public static class WishRemovalEvidence
{
    /// <summary>7TV acknowledged the REMOVE.</summary>
    public const string Acknowledged = "acknowledged";

    /// <summary>Only the re-read found the entry missing (plan #485 R20).</summary>
    public const string Absent = "absent";
}

/// <summary>
/// Body of the K6 <c>approve</c> (plan #486 2.6): every field optional. A missing id takes the wish's, a missing duration
/// the wish's; alias and emote name are derived from each other as in a manual entry.
/// </summary>
public sealed record ApproveWishRequest(string? SevenTvEmoteId, string? EmoteName, string? Alias, int? DurationDays);

/// <summary>Body of the PATCH: a null field stays as it is.</summary>
public sealed record UpdateWishRequest(string? Alias, int? DurationDays);

/// <summary>
/// Body of the re-add: <see cref="Mode"/> is one of <see cref="WishReAddMode"/>; a timed re-add without a
/// duration takes the channel's default, a permanent one keeps the wish's duration.
/// </summary>
public sealed record ReAddWishRequest(string? Mode, int? DurationDays);

/// <summary>The values of <see cref="ReAddWishRequest.Mode"/>, as on the wire.</summary>
public static class WishReAddMode
{
    public const string Timed = "timed";
    public const string Permanent = "permanent";
}

/// <summary>
/// Body of the settings write: a null threshold switches protection off. With
/// <see cref="KeepProtectionThreshold"/> (the threshold was not sent, plan #485 2.1a) the stored threshold stays and
/// <see cref="ProtectionThresholdPerDay"/> is ignored. A null <see cref="PendingExpiryDays"/> (not sent, K6 plan #486
/// 2.8) keeps the stored value; a value must lie in 1 to 90.
/// </summary>
public sealed record UpdateWishSettingsRequest(
    int DefaultDurationDays,
    int ProbationLeadDays,
    decimal? ProtectionThresholdPerDay,
    bool KeepProtectionThreshold = false,
    int? PendingExpiryDays = null);
