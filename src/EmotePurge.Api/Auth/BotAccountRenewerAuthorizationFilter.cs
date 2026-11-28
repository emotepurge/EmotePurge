using EmotePurge.Core.Services;
using EmotePurge.Infrastructure.BotAccount;

namespace EmotePurge.Api.Auth;

/// <summary>
/// The machine route's own authentication (#487, spec 18.5, rule 6). First the switches: unless <c>Wishes:Enabled</c>,
/// <c>BotAccount:Enabled</c> and <c>BotAccount:Renewal:Enabled</c> are all on, 404 without a body, the same answer as a
/// route that does not exist. Then <c>Authorization: Bearer &lt;secret&gt;</c>: its SHA-256 is compared in constant time
/// with the hash in <see cref="BotAccountRenewerSecretHolder"/>; missing or wrong is 401 without a body and one log line
/// that never names the header's value, no audit entry. A session cookie counts for nothing here: a signed-in admin
/// without the header gets 401 like anyone. This is the cheap pre-check; the renewal service compares again under the
/// row lock, so a rotation or revocation also hits a request that already passed here.
/// <para>
/// The handlers behind it read their bodies themselves, after this filter: a body bound as a handler parameter would be
/// parsed before any filter runs, and a malformed one would then answer 400 to a caller this filter has not seen yet.
/// </para>
/// </summary>
public sealed class BotAccountRenewerAuthorizationFilter : IEndpointFilter
{
    // Stable, explicit category, like the rate-limit rejection's: an operator greps for it.
    internal const string LogCategory = "EmotePurge.Api.Auth.BotAccountRenewer";

    private const string PresentedHashItemKey = "BotAccountRenewer:PresentedSecretHash";

    public async ValueTask<object?> InvokeAsync(EndpointFilterInvocationContext context, EndpointFilterDelegate next)
    {
        var httpContext = context.HttpContext;
        var services = httpContext.RequestServices;
        if (!BotAccountRenewalPolicy.SwitchesOn(
                services.GetRequiredService<WishOptions>().Enabled, services.GetRequiredService<BotAccountOptions>()))
        {
            return Results.NotFound();
        }

        var authorization = httpContext.Request.Headers.Authorization;
        var presentedHash = authorization.Count == 1 ? BotAccountRenewerSecret.TryHashBearer(authorization[0]) : null;
        if (presentedHash is null || !services.GetRequiredService<BotAccountRenewerSecretHolder>().Matches(presentedHash))
        {
            services.GetRequiredService<ILoggerFactory>().CreateLogger(LogCategory).LogWarning(
                "Bot account renewer: {Method} {Path} rejected, {Reason}.",
                httpContext.Request.Method,
                httpContext.Request.Path.Value,
                presentedHash is null ? "no bearer secret" : "the bearer secret does not match");
            return Results.Unauthorized();
        }

        httpContext.Items[PresentedHashItemKey] = presentedHash;
        return await next(context);
    }

    /// <summary>The hash of the secret this filter accepted, for the check under the row lock.</summary>
    internal static byte[] PresentedSecretHash(HttpContext httpContext) =>
        httpContext.Items[PresentedHashItemKey] as byte[]
        ?? throw new InvalidOperationException("The renewer route runs behind BotAccountRenewerAuthorizationFilter.");
}
