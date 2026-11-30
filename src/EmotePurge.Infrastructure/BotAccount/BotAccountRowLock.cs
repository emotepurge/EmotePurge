using EmotePurge.Core.Entities;
using EmotePurge.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;

namespace EmotePurge.Infrastructure.BotAccount;

/// <summary>
/// The API's lock on the one credential row (plan #487 2.2, 2.13): <c>SELECT … FOR UPDATE</c>, after an optional insert
/// with <c>ON CONFLICT DO NOTHING</c> so two first writes meet at the key. Shared by the admin writer and the renewal
/// service, which take the same lock and so run one after the other; a worker send transaction holding the row
/// <c>FOR SHARE</c> is waited for.
/// </summary>
internal static class BotAccountRowLock
{
    /// <summary>
    /// Locks the row <c>FOR UPDATE</c> and returns it tracked; <c>null</c> when it is missing and
    /// <paramref name="createIfMissing"/> is false. Needs an open transaction.
    /// </summary>
    public static async Task<BotAccountCredential?> LockBotAccountForUpdateAsync(
        this AppDbContext db, bool createIfMissing, CancellationToken cancellationToken)
    {
        if (db.Database.CurrentTransaction is null)
        {
            throw new InvalidOperationException("The bot account row lock needs an open transaction.");
        }

        if (createIfMissing)
        {
            await db.Database.ExecuteSqlInterpolatedAsync(
                $"""INSERT INTO "BotAccountCredentials" ("Id") VALUES ({BotAccountCredential.SingletonId}) ON CONFLICT ("Id") DO NOTHING""",
                cancellationToken);
        }

        // Materialised with ToListAsync and nothing composed on top, so the locking clause stays on the outermost SELECT.
        var rows = await db.BotAccountCredentials
            .FromSql($"""SELECT * FROM "BotAccountCredentials" WHERE "Id" = {BotAccountCredential.SingletonId} FOR UPDATE""")
            .ToListAsync(cancellationToken);
        return rows.SingleOrDefault();
    }
}
