using System.Security.Claims;
using System.Text.Encodings.Web;
using EmotePurge.Api.Auth;
using EmotePurge.Core.Entities;
using EmotePurge.Core.Messaging;
using EmotePurge.Core.Services;
using EmotePurge.Core.SevenTv;
using EmotePurge.Core.Twitch;
using EmotePurge.Infrastructure.Logging;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using NSubstitute;
using StackExchange.Redis;

namespace EmotePurge.Api.Tests;

/// <summary>
/// Boots the real <c>Program.cs</c> pipeline — same middleware order, same <c>MapGroup</c> tree,
/// same filter registrations — with three substitutions and nothing else.
/// </summary>
/// <remarks>
/// <para>
/// The two authorization services are substituted because they are what the filters ask; the tests
/// then drive the filter matrix by deciding what those services answer. The database and Redis are
/// never resolved: every assertion below is reached by a filter short-circuiting before the handler,
/// and the one allow-path test substitutes the single service its handler uses.
/// </para>
/// <para>
/// The cookie scheme is replaced rather than driven, because it cannot be driven from a test:
/// <c>CookieSecurePolicy.Always</c> means <c>HttpClient</c> never stores the cookie over the
/// TestServer's <c>http://localhost</c> base address, and <c>OnValidatePrincipal</c> would hit
/// Postgres on every authenticated request. The replacement keeps the status codes identical —
/// a challenge is still 401 and a forbid is still 403.
/// </para>
/// </remarks>
public sealed class ApiFactory : WebApplicationFactory<Program>
{
    public IChannelAccessService ChannelAccess { get; } = Substitute.For<IChannelAccessService>();

    public IVoteEligibilityService VoteEligibility { get; } = Substitute.For<IVoteEligibilityService>();

    public IChannelService Channels { get; } = Substitute.For<IChannelService>();

    /// <summary>
    /// Substituted explicitly rather than left to the real Redis-backed implementation: the resync
    /// handler consults it, and per the note below every handler service is constructed before the
    /// filter pipeline runs — so even a 403 case would otherwise reach for a Redis that is not
    /// there. It also lets a test drive the cooldown outcome directly.
    /// </summary>
    public IChannelResyncCooldown ResyncCooldown { get; } = Substitute.For<IChannelResyncCooldown>();

    /// <summary>
    /// Substituted so the set-centric sync-deleted/sync-restored tests (restore-per-set spec 5.4,
    /// AK 14) can read back which <c>channel.synced</c> events the endpoint published. The real
    /// implementation would only meet the substituted <see cref="IConnectionMultiplexer"/> below and
    /// fail inside the endpoint's catch-all, which hides whether a publish was attempted at all.
    /// </summary>
    public IRedisPublisher RedisPublisher { get; } = Substitute.For<IRedisPublisher>();

    /// <summary>
    /// Substituted so the health tests can put the worker snapshot into any state; the real
    /// implementation reads Redis. Defaults to returning null ("no snapshot"), which is also
    /// what the substituted multiplexer would amount to.
    /// </summary>
    public IWorkerHealthReader WorkerHealth { get; } = Substitute.For<IWorkerHealthReader>();

    /// <summary>
    /// Substituted so the live-stream failure-path tests (issue #42) can drive
    /// <c>SubscribeAsync</c>'s result directly. The real <c>RedisLiveEventStream</c> would need
    /// <c>EnsureRedisSubscribedAsync</c> to succeed against the substituted
    /// <see cref="IConnectionMultiplexer"/> below, which it cannot.
    /// </summary>
    public ILiveEventStream LiveEventStream { get; } = Substitute.For<ILiveEventStream>();

    /// <summary>
    /// Substituted so the new <c>/api/seventv/...</c> group's allow-path test (any logged-in user,
    /// no role) never reaches real Twitch/7TV — the real implementation composes
    /// <c>IChannelIdentityService</c> and <c>ISevenTvApiClient</c>, both themselves typed HTTP
    /// clients this factory otherwise leaves real.
    /// </summary>
    public IForeignEmoteSetService ForeignEmoteSet { get; } = Substitute.For<IForeignEmoteSetService>();

    /// <summary>
    /// Substituted because the handler's services are resolved before the filter pipeline runs (see
    /// <see cref="ForeignEmoteSet"/>): the real membership service would need <c>AppDbContext</c>
    /// and the 7TV set list, and the tracked-channel set preview's tests only need control over its
    /// verdict.
    /// </summary>
    public ITrackedEmoteSetMembershipService TrackedEmoteSetMembership { get; } = Substitute.For<ITrackedEmoteSetMembershipService>();

    /// <summary>
    /// Substituted so the <c>/usage-stats/daily</c> wire test can read back which set scope the
    /// endpoint forwarded; the handler's services are resolved before the filter pipeline runs (see
    /// <see cref="ForeignEmoteSet"/>), and the real service would go to Postgres.
    /// </summary>
    public IUsageStatQueryService UsageStats { get; } = Substitute.For<IUsageStatQueryService>();

    /// <summary>
    /// Substituted for the same reason as <see cref="ForeignEmoteSet"/> above: the leaderboard
    /// endpoint's whole filter-matrix test suite never needs a real 7TV round trip, only control over
    /// what <c>GetLeaderboardAsync</c> answers.
    /// </summary>
    public ISevenTvLeaderboardService Leaderboard { get; } = Substitute.For<ISevenTvLeaderboardService>();

    /// <summary>Substituted like <see cref="Emotes"/>: the handlers take it before any filter runs.</summary>
    public IEmoteTagService EmoteTags { get; } = Substitute.For<IEmoteTagService>();

    /// <summary>
    /// Substituted so the sync-imported contract tests can reach the handler at all: every other
    /// case in that group is answered by a filter or a body check short-circuiting before it, but
    /// "this SourceKind is accepted" can only be shown by the call arriving at the service — and the
    /// real implementation would go to Postgres. It is also what lets a test read back the exact
    /// vocabulary and source name the endpoint forwarded (spec F5/AK 12).
    /// </summary>
    public IEmoteService Emotes { get; } = Substitute.For<IEmoteService>();

    /// <summary>
    /// Substituted so the new set-listing routes (<c>GET /emote-sets</c>, <c>GET
    /// /me/emote-set-targets</c>, the <c>?emoteSetId=</c> mode of the foreign-channel preview) never
    /// reach real 7TV — the real implementation sits behind the guard chain (cache, coalescer,
    /// breaker, budget) this factory otherwise leaves real, none of which resolves without Redis.
    /// </summary>
    public ISevenTvEmoteSetListService EmoteSetList { get; } = Substitute.For<ISevenTvEmoteSetListService>();

    /// <summary>
    /// Substituted so <c>GET /emote-sets</c>' Ok branch never reaches the real Postgres-backed
    /// implementation. Defaults to an empty map (no channel has observations unless a test
    /// configures one) rather than leaving the substitute's un-stubbed result — an
    /// <c>IReadOnlyDictionary</c> — as <c>null</c>, which the handler's <c>TryGetValue</c> call would
    /// throw on.
    /// </summary>
    public IChannelEmoteSetObservationService EmoteSetObservations { get; } = CreateDefaultObservationService();

    /// <summary>
    /// Substituted for <c>GET /emotes/set-warning</c>'s allow-path tests: the real implementation
    /// takes <c>AppDbContext</c>, <c>ISevenTvApiClient</c> and <c>IModeratedChannelsProvider</c>, and
    /// this factory has no real database behind the placeholder connection string below.
    /// </summary>
    public IEmoteSetOwnershipService EmoteSetOwnership { get; } = Substitute.For<IEmoteSetOwnershipService>();

    /// <summary>
    /// Substituted for <c>GET /me/emote-set-targets</c>'s AK 25 cases (the "Grants Failed" case in
    /// particular): the real implementation goes through <c>IModRoleCache</c>'s Redis-backed
    /// <see cref="IConnectionMultiplexer"/>, which this factory substitutes but never answers a real
    /// grants lookup from.
    /// </summary>
    public ISevenTvEditorService EditorService { get; } = Substitute.For<ISevenTvEditorService>();

    /// <summary>
    /// Substituted for the set-centric <c>sync-imported</c>'s owner check, which reads its grants
    /// through the guarded refresh (spec 2026-09-20, section 32, second review round) rather than
    /// through <see cref="EditorService"/>. Its real implementation is pinned in the Infrastructure
    /// tests; here it would only meet the substituted multiplexer.
    /// </summary>
    public IGuardedSevenTvEditorGrantsService GuardedEditorGrants { get; } = Substitute.For<IGuardedSevenTvEditorGrantsService>();

    /// <summary>
    /// Substituted for the set-centric <c>sync-imported</c>'s owner check (spec 2026-09-20, section
    /// 32), which runs for real here: its one direct owner lookup is the only thing in this factory
    /// that would otherwise reach 7TV. The check's breaker and budget stay the real singletons.
    /// </summary>
    public ISevenTvApiClient SevenTvApi { get; } = Substitute.For<ISevenTvApiClient>();

    /// <summary>
    /// Substituted because Program.cs now runs the S3-34 migration guard at startup — the real
    /// implementation would open a connection to the placeholder database configured below.
    /// The substitute simply completes, which is the "fully migrated" answer.
    /// </summary>
    private readonly IPendingMigrationGuard _migrationGuard = Substitute.For<IPendingMigrationGuard>();

    /// <summary>
    /// Substituted so the legal-pages tests (issue #247) can drive "configured" vs. "not configured"
    /// directly, without a real ContentPath on disk. NSubstitute's own default for a Task&lt;record&gt;
    /// member is a null record, not a record of falses/nulls, so the availability default is set
    /// explicitly below — the endpoint dereferences the record's fields directly and would otherwise
    /// throw on every test that never overrides it.
    /// </summary>
    public ILegalContentService LegalContent { get; } = Substitute.For<ILegalContentService>();

    /// <summary>
    /// Substituted so the contact-form tests (docs/DECISIONS.md 2026-09-24, "contact form") can
    /// drive <c>GetAvailability</c>/<c>SubmitAsync</c> directly, without a real Turnstile call or an
    /// SMTP send — the real implementation's collaborators are a typed <c>HttpClient</c> and MailKit,
    /// neither of which belongs in this filter-matrix-style suite. Defaults to "available" with a
    /// public site key so the POST route's own tests reach <c>SubmitAsync</c> without every test
    /// having to arrange availability first; the GET /api/contact/config tests override it.
    /// </summary>
    public IContactSubmissionService Contact { get; } = Substitute.For<IContactSubmissionService>();

    /// <summary>
    /// Substituted so the admin account-deletion filter-matrix tests can reach the handler at all
    /// (the real implementation locks a Postgres row) and drive its outcome directly — the same
    /// reasoning as <see cref="Emotes"/>.
    /// </summary>
    public IAccountDeletionService AccountDeletion { get; } = Substitute.For<IAccountDeletionService>();

    /// <summary>
    /// Substituted for the self-service deletion endpoint: its handler reads the stored Twitch tokens
    /// (Postgres) before the deletion. Everything else that asks for <c>IUserService</c> only ever
    /// reaches it past a short-circuiting filter, so the substitute changes no existing case.
    /// </summary>
    public IUserService Users { get; } = Substitute.For<IUserService>();

    /// <summary>Substituted so the self-deletion tests can see which tokens get revoked, without a Twitch round trip.</summary>
    public ITwitchAuthClient TwitchAuth { get; } = Substitute.For<ITwitchAuthClient>();

    /// <summary>
    /// Substituted so the paging tests can read back the page and page size an endpoint forwarded
    /// after correcting a missing or out-of-range query value; the real implementation would go to
    /// Postgres.
    /// </summary>
    public IAuditLogQueryService AuditLogQuery { get; } = Substitute.For<IAuditLogQueryService>();

    /// <summary>
    /// Substituted like <see cref="AdminUserQuery"/>; the <c>IAdminDashboardReader</c> facade in front of
    /// it stays real so the cache path runs in the contract tests.
    /// </summary>
    public IAdminDashboardQueryService AdminDashboardQuery { get; } = Substitute.For<IAdminDashboardQueryService>();

    /// <summary>Substituted for the same reason as <see cref="AuditLogQuery"/>.</summary>
    public IAdminUserQueryService AdminUserQuery { get; } = Substitute.For<IAdminUserQueryService>();

    /// <summary>
    /// Substituted for the backfill routes (#351): the handlers take it before any filter runs, and the
    /// real service sits on <c>AppDbContext</c> and 7TV. The flag is <b>on</b> in this factory (see
    /// <see cref="ConfigureWebHost"/>); <see cref="WithBackfillDisabled"/> is the off variant.
    /// </summary>
    public IChatLogBackfillService ChatLogBackfill { get; } = Substitute.For<IChatLogBackfillService>();

    /// <summary>
    /// Substituted for the admin log viewer routes (#383): the real services sit on <c>AppDbContext</c>.
    /// The route's suppression scope and concurrency gate stay real.
    /// </summary>
    public ILogQueryService LogQuery { get; } = Substitute.For<ILogQueryService>();

    /// <summary>Substituted like <see cref="LogQuery"/>; the real reader caches in front of Postgres.</summary>
    public ILogStatusReader LogStatus { get; } = Substitute.For<ILogStatusReader>();

    /// <summary>Substituted like <see cref="LogQuery"/>.</summary>
    public ILogFilterService LogFilters { get; } = Substitute.For<ILogFilterService>();

    /// <summary>Substituted for the imported-data removal route (#384) for the same reason as <see cref="ChatLogBackfill"/>.</summary>
    public IChatLogImportRemovalService ChatLogImportRemoval { get; } = Substitute.For<IChatLogImportRemovalService>();

    /// <summary>
    /// Substituted for the wish routes (#481): the handlers take it before any filter runs and the real
    /// service sits on <c>AppDbContext</c>. The switch is <b>on</b> here; <see cref="WithWishesDisabled"/> is the off variant.
    /// </summary>
    public IWishService Wishes { get; } = Substitute.For<IWishService>();

    /// <summary>Substituted like <see cref="Wishes"/>, for the cross-channel overview.</summary>
    public IWishOverviewService WishOverview { get; } = Substitute.For<IWishOverviewService>();

    /// <summary>
    /// Substituted like <see cref="Wishes"/>, for the reward routes of the chat capture (K6, #486). The capture switch is
    /// <b>on</b> here; <see cref="WithWishCaptureDisabled"/> is the off variant.
    /// </summary>
    public IWishRewardService WishRewards { get; } = Substitute.For<IWishRewardService>();

    /// <summary>
    /// Substituted for the bot account's admin routes (#487): the real service sits on <c>AppDbContext</c>. The switch
    /// <c>BotAccount:Enabled</c> is <b>off</b> here, the production default; <see cref="WithBotAccountEnabled"/> is the on
    /// variant (with a generated public key, because the Api's entry point refuses to start without one).
    /// </summary>
    public IBotAccountService BotAccount { get; } = Substitute.For<IBotAccountService>();

    /// <summary>Substituted like <see cref="BotAccount"/>, for the <c>wishes</c> numbers of the same read.</summary>
    public IWishBotService WishBot { get; } = Substitute.For<IWishBotService>();

    /// <summary>
    /// Substituted like <see cref="BotAccount"/>, for the renewal's machine route and admin routes (#487, PR 3). The
    /// in-process secret holder stays real; a test sets it through the factory's services.
    /// <c>BotAccount:Renewal:Enabled</c> is off here; <see cref="WithBotAccountRenewalEnabled"/> is the on variant.
    /// </summary>
    public IBotAccountRenewalService BotAccountRenewal { get; } = Substitute.For<IBotAccountRenewalService>();

    // One 3072-bit key per test run, generated lazily: only the enabled variant needs it.
    private static readonly Lazy<string> BotAccountPublicKey = new(() =>
    {
        using var rsa = System.Security.Cryptography.RSA.Create(3072);
        return Convert.ToBase64String(rsa.ExportSubjectPublicKeyInfo());
    });

    public ApiFactory()
    {
        WishBot.GetAdminSummaryAsync(Arg.Any<CancellationToken>())
            .Returns(new WishBotAdminSummary(new WishBotQueueCounts(0, 0, 0), 0, 0, 0));
        BotAccount.GetAsync(Arg.Any<CancellationToken>())
            .Returns(new BotAccountStateDto(false, BotAccountStatus.None, null, null, null, null, null, false, null, BotAccountRenewalStateDto.Empty(false), []));

        LegalContent.GetAvailabilityAsync(Arg.Any<CancellationToken>())
            .Returns(new LegalDocumentAvailability(ImprintAvailable: false, PrivacyAvailable: false));

        Contact.GetAvailability()
            .Returns(new ContactAvailability(Available: true, TurnstileSiteKey: "test-site-key"));
        Contact
            .SubmitAsync(Arg.Any<ContactSubmission>(), Arg.Any<string>(), Arg.Any<string?>(), Arg.Any<CancellationToken>())
            .Returns(ContactSubmissionOutcome.Sent);
    }

    protected override void ConfigureWebHost(IWebHostBuilder builder)
    {
        // "Testing" rather than the default "Development": Development would load the developer's
        // user-secrets (the API project has a UserSecretsId), which makes the suite depend on the
        // machine it runs on. Redis:ConnectionString has to be present or AddEmotePurgeInfrastructure
        // throws at startup — present, not reachable: nothing here ever opens the connection.
        builder.UseEnvironment("Testing");
        builder.UseSetting("Redis:ConnectionString", "localhost:6379");
        builder.UseSetting("ConnectionStrings:DefaultConnection", "Host=localhost;Database=none;Username=none;Password=none");
        builder.UseSetting("Auth:AdminTwitchLogins", string.Empty);
        builder.UseSetting("Auth:AdminTwitchUserIds", string.Empty);

        // No log rows from tests: the heartbeat-only mode never reaches the (nonexistent) database in a way
        // that matters, and no provider or writer competes with the console logger configured below.
        builder.UseSetting("LogCapture:Enabled", "false");

        // On, so the filter matrix reaches the backfill handlers; the off variant overrides it.
        builder.UseSetting("ChatLogBackfill:Enabled", "true");

        // Likewise for the wish routes and their chat capture (K6); the off variants override them.
        builder.UseSetting("Wishes:Enabled", "true");
        builder.UseSetting("Wishes:Capture:Enabled", "true");

        // Warnings and above still reach the console. A failing filter test reports only a status
        // code, and the difference between "the filter answered 500" and "the filter answered the
        // wrong code" is otherwise invisible — the unhandled-exception log is what tells them apart.
        builder.ConfigureLogging(logging =>
        {
            logging.ClearProviders();
            logging.AddSimpleConsole();
            logging.SetMinimumLevel(LogLevel.Warning);
        });

        builder.ConfigureTestServices(services =>
        {
            // The heartbeat stays registered (first hosted service) but must not dial Postgres.
            services.AddSingleton<ILogCaptureStore, NoOpLogCaptureStore>();
            services.AddScoped(_ => ChannelAccess);
            services.AddScoped(_ => VoteEligibility);
            services.AddScoped(_ => Channels);
            services.AddSingleton(_ => ResyncCooldown);
            services.AddSingleton(_ => RedisPublisher);
            services.AddSingleton(_ => WorkerHealth);
            services.AddSingleton(_ => LiveEventStream);
            services.AddScoped(_ => ForeignEmoteSet);
            services.AddScoped(_ => TrackedEmoteSetMembership);
            services.AddScoped(_ => Leaderboard);
            services.AddScoped(_ => UsageStats);
            services.AddScoped(_ => Emotes);
            services.AddScoped(_ => EmoteTags);
            services.AddScoped(_ => EmoteSetList);
            services.AddScoped(_ => EmoteSetObservations);
            services.AddScoped(_ => EmoteSetOwnership);
            services.AddScoped(_ => EditorService);
            services.AddScoped(_ => GuardedEditorGrants);
            services.AddScoped(_ => SevenTvApi);
            services.AddScoped(_ => _migrationGuard);
            services.AddSingleton(_ => LegalContent);
            services.AddScoped(_ => AccountDeletion);
            services.AddScoped(_ => Contact);
            services.AddScoped(_ => Users);
            services.AddScoped(_ => TwitchAuth);
            services.AddScoped(_ => AuditLogQuery);
            services.AddScoped(_ => AdminUserQuery);
            services.AddScoped(_ => AdminDashboardQuery);
            services.AddScoped(_ => ChatLogBackfill);
            services.AddScoped(_ => LogQuery);
            services.AddSingleton(_ => LogStatus);
            services.AddScoped(_ => LogFilters);
            services.AddScoped(_ => ChatLogImportRemoval);
            services.AddScoped(_ => Wishes);
            services.AddScoped(_ => WishOverview);
            services.AddScoped(_ => WishRewards);
            services.AddScoped(_ => BotAccount);
            services.AddScoped(_ => WishBot);
            services.AddScoped(_ => BotAccountRenewal);

            // Load-bearing, and not obvious: RequestDelegateFactory resolves a handler's injected
            // services *before* it runs the endpoint filter pipeline. A request the filter is about
            // to reject with 403 therefore still constructs every service that handler asks for —
            // and several of those take IConnectionMultiplexer, whose registration calls
            // ConnectionMultiplexer.Connect eagerly. Without this line the matrix spends twelve
            // seconds per case waiting for a Redis that is not there and then answers 500 instead of
            // the status code under test. Substituting the multiplexer keeps the whole suite free of
            // external infrastructure while leaving the real service graph in place.
            services.AddSingleton(Substitute.For<IConnectionMultiplexer>());

            // Registered after the cookie scheme, so this DefaultScheme assignment is the one that
            // sticks. Forbid() and the RequireAuthorization challenge both resolve to this handler.
            services.AddAuthentication(TestAuthHandler.SchemeName)
                .AddScheme<AuthenticationSchemeOptions, TestAuthHandler>(TestAuthHandler.SchemeName, _ => { });
        });
    }

    /// <summary>The same factory — same substitutes — with <c>ChatLogBackfill:Enabled</c> off, the production default.</summary>
    public WebApplicationFactory<Program> WithBackfillDisabled() =>
        WithWebHostBuilder(builder => builder.UseSetting("ChatLogBackfill:Enabled", "false"));

    /// <summary>The same factory — same substitutes — with <c>Wishes:Enabled</c> off, the production default.</summary>
    public WebApplicationFactory<Program> WithWishesDisabled() =>
        WithWebHostBuilder(builder => builder.UseSetting("Wishes:Enabled", "false"));

    /// <summary>
    /// The same factory with <c>Wishes:Enabled</c> on and <c>Wishes:Capture:Enabled</c> off (the Api hides the capture,
    /// whatever the worker does).
    /// </summary>
    public WebApplicationFactory<Program> WithWishCaptureDisabled() =>
        WithWebHostBuilder(builder => builder.UseSetting("Wishes:Capture:Enabled", "false"));

    /// <summary>
    /// The same factory with <c>BotAccount:Enabled</c> on and a valid public token key, so the Api starts with the real
    /// sealer (the substituted <see cref="BotAccount"/> service never uses it).
    /// </summary>
    public WebApplicationFactory<Program> WithBotAccountEnabled() =>
        WithWebHostBuilder(builder =>
        {
            builder.UseSetting("BotAccount:Enabled", "true");
            builder.UseSetting("BotAccount:TokenPublicKey", BotAccountPublicKey.Value);
        });

    /// <summary>
    /// The same factory with all three switches of the renewal on (<c>Wishes:Enabled</c> is on in this factory anyway),
    /// <paramref name="configure"/> applied on top, e.g. a rate-limit budget or one switch turned off again.
    /// </summary>
    public WebApplicationFactory<Program> WithBotAccountRenewalEnabled(Action<IWebHostBuilder>? configure = null) =>
        WithWebHostBuilder(builder =>
        {
            builder.UseSetting("BotAccount:Enabled", "true");
            builder.UseSetting("BotAccount:TokenPublicKey", BotAccountPublicKey.Value);
            builder.UseSetting("BotAccount:Renewal:Enabled", "true");
            configure?.Invoke(builder);
        });

    private static IChannelEmoteSetObservationService CreateDefaultObservationService()
    {
        var service = Substitute.For<IChannelEmoteSetObservationService>();
        service.ListIntervalsByChannelAsync(Arg.Any<string>(), Arg.Any<CancellationToken>())
            .Returns(new Dictionary<string, IReadOnlyList<ChannelEmoteSetObservationInterval>>());
        return service;
    }
}

/// <summary>
/// Turns two request headers into a principal. Absent header = anonymous, which is how the 401 cases
/// are driven; a user id without a login is the "authenticated but claims incomplete" case that
/// <c>TryBuildTwitchPrincipal</c> rejects, and which every filter answers with 401 rather than 403.
/// </summary>
public sealed class TestAuthHandler(
    IOptionsMonitor<AuthenticationSchemeOptions> options,
    ILoggerFactory logger,
    UrlEncoder encoder)
    : AuthenticationHandler<AuthenticationSchemeOptions>(options, logger, encoder)
{
    public const string SchemeName = "Test";
    public const string UserIdHeader = "X-Test-UserId";
    public const string LoginHeader = "X-Test-Login";

    protected override Task<AuthenticateResult> HandleAuthenticateAsync()
    {
        if (!Request.Headers.TryGetValue(UserIdHeader, out var userId))
        {
            return Task.FromResult(AuthenticateResult.NoResult());
        }

        var claims = new List<Claim> { new(ClaimTypes.NameIdentifier, userId.ToString()) };
        if (Request.Headers.TryGetValue(LoginHeader, out var login))
        {
            claims.Add(new Claim(TwitchClaimTypes.Login, login.ToString()));
        }

        var principal = new ClaimsPrincipal(new ClaimsIdentity(claims, SchemeName));
        return Task.FromResult(AuthenticateResult.Success(new AuthenticationTicket(principal, SchemeName)));
    }
}

/// <summary>Stands in for the Postgres-backed capture store so the heartbeat of the test host never dials a database.</summary>
internal sealed class NoOpLogCaptureStore : ILogCaptureStore
{
    public Task InsertAsync(IReadOnlyList<CapturedLogEntry> batch, CancellationToken ct) => Task.CompletedTask;

    public Task UpsertStatusAsync(LogCaptureStatusWrite status, CancellationToken ct) => Task.CompletedTask;

    public Task<LogCaptureStatusWrite?> ReadLatestOtherInstanceAsync(LogSource source, string ownInstanceId, CancellationToken ct) =>
        Task.FromResult<LogCaptureStatusWrite?>(null);
}
