using System.Text;
using EmotePurge.Core.Services;
using Microsoft.Extensions.Options;
using Microsoft.Extensions.Time.Testing;
using Xunit;
using static EmotePurge.BotAccountRenewer.Tests.SessionCookieFixtures;

namespace EmotePurge.BotAccountRenewer.Tests;

// The cookie file on the host (spec 18.2, 18.4, AK113): incoming file rules, hash-guarded atomic write-back, mode 600.
public sealed class FileBotAccountCookieStoreTests : IDisposable
{
    private readonly string _directory = Directory.CreateTempSubdirectory("renewer-store-").FullName;
    private readonly FakeTimeProvider _time = new(new DateTimeOffset(Now));
    private readonly FileBotAccountCookieStore _store;

    public FileBotAccountCookieStoreTests()
    {
        _store = new FileBotAccountCookieStore(Options.Create(new BotAccountRenewerOptions { DataDirectory = _directory }), _time);
    }

    private string Active => Path.Combine(_directory, FileBotAccountCookieStore.ActiveFileName);

    private string Incoming => Path.Combine(_directory, FileBotAccountCookieStore.IncomingFileName);

    private string Rejected => Path.Combine(_directory, FileBotAccountCookieStore.RejectedFileName);

    public void Dispose() => Directory.Delete(_directory, recursive: true);

    [Fact]
    public async Task NoFile_IsMalformed_WithoutExpiry()
    {
        var snapshot = await _store.ReadAsync();

        Assert.Equal("malformed", snapshot.SessionState);
        Assert.Equal(TwitchSessionFileProblem.Missing, snapshot.Problem);
        Assert.Null(snapshot.SessionExpiresAtUtc);
        Assert.Null(snapshot.ContentHash);
    }

    [Fact]
    public async Task InvalidFile_IsMalformed()
    {
        await File.WriteAllTextAsync(Active, "[]");

        var snapshot = await _store.ReadAsync();

        Assert.Equal("malformed", snapshot.SessionState);
        Assert.Equal(TwitchSessionFileProblem.RequiredMissing, snapshot.Problem);
    }

    [Fact]
    public async Task OversizedFile_IsMalformed_WithoutReadingItWhole()
    {
        await File.WriteAllBytesAsync(Active, new byte[TwitchSessionCookieSet.MaxFileBytes * 4]);

        Assert.Equal(TwitchSessionFileProblem.TooLarge, (await _store.ReadAsync()).Problem);
    }

    [Fact]
    public async Task ValidFile_IsValid_WithItsExpiryAndHash()
    {
        await File.WriteAllBytesAsync(Active, ValidFile());

        var snapshot = await _store.ReadAsync();

        Assert.Equal("valid", snapshot.SessionState);
        Assert.Equal(PersistentExpiry, snapshot.SessionExpiresAtUtc);
        Assert.NotNull(snapshot.ContentHash);
    }

    [Fact]
    public async Task NoIncoming_IsNone()
    {
        Assert.Equal(BotAccountIncomingOutcome.None, (await _store.AdoptIncomingAsync()).Outcome);
    }

    [Fact]
    public async Task ValidIncoming_YoungerThanAMinute_IsNotAdopted()
    {
        await DropIncomingAsync(PlainList(Persistent()), age: TimeSpan.FromSeconds(59));

        Assert.Equal(BotAccountIncomingOutcome.Waiting, (await _store.AdoptIncomingAsync()).Outcome);
        Assert.True(File.Exists(Incoming));
        Assert.False(File.Exists(Active));
    }

    [Fact]
    public async Task ValidIncoming_QuietForAMinute_IsAdopted_Normalised_Private_AndDeleted()
    {
        await File.WriteAllBytesAsync(Active, ValidFile(value: "old"));
        await DropIncomingAsync(PlainList(Persistent(value: "fresh"), Other("auth-token")), age: TimeSpan.FromMinutes(1));

        Assert.Equal(BotAccountIncomingOutcome.Adopted, (await _store.AdoptIncomingAsync()).Outcome);

        Assert.False(File.Exists(Incoming));
        var snapshot = await _store.ReadAsync();
        Assert.Equal("fresh", Assert.Single(snapshot.File!.Cookies).Value);
        Assert.DoesNotContain("auth-token", await File.ReadAllTextAsync(Active), StringComparison.Ordinal);
        AssertPrivate(Active);
        AssertNoTemporaryFiles();
    }

    [Fact]
    public async Task InvalidIncoming_YoungerThanTenMinutes_StaysInPlace()
    {
        await File.WriteAllBytesAsync(Active, ValidFile());
        await DropIncomingAsync(Encoding.UTF8.GetBytes("[{"), age: TimeSpan.FromMinutes(9));

        var result = await _store.AdoptIncomingAsync();

        Assert.Equal(BotAccountIncomingOutcome.InvalidWaiting, result.Outcome);
        Assert.True(File.Exists(Incoming));
    }

    [Fact]
    public async Task InvalidIncoming_AfterTenMinutes_IsRejected_AndTheActiveFileIsUntouched()
    {
        await File.WriteAllBytesAsync(Active, ValidFile());
        var before = await File.ReadAllBytesAsync(Active);
        await DropIncomingAsync(PlainList(Other("auth-token")), age: TimeSpan.FromMinutes(10));

        var result = await _store.AdoptIncomingAsync();

        Assert.Equal(BotAccountIncomingOutcome.Rejected, result.Outcome);
        Assert.Equal(TwitchSessionFileProblem.RequiredMissing, result.Problem);
        Assert.False(File.Exists(Incoming));
        Assert.True(File.Exists(Rejected));
        Assert.Equal(before, await File.ReadAllBytesAsync(Active));
    }

    [Fact]
    public async Task UnreadableActiveFile_IsMalformed_WithoutContentHash()
    {
        if (OperatingSystem.IsWindows() || CannotLockOut)
        {
            return; // a file mode cannot lock out root; skipped cleanly
        }

        await File.WriteAllBytesAsync(Active, ValidFile());
        File.SetUnixFileMode(Active, UnixFileMode.None);

        var snapshot = await _store.ReadAsync();

        Assert.Equal((TwitchSessionFileState.Malformed, TwitchSessionFileProblem.Unreadable, "malformed"), (snapshot.State, snapshot.Problem, snapshot.SessionState));
        Assert.Null(snapshot.File);
        Assert.Null(snapshot.ContentHash);
    }

    [Fact]
    public async Task UnreadableIncoming_IsTreatedAsInvalid_AndMovedAsideAfterTenMinutes()
    {
        if (OperatingSystem.IsWindows() || CannotLockOut)
        {
            return; // a file mode cannot lock out root; skipped cleanly
        }

        await File.WriteAllBytesAsync(Active, ValidFile());
        var before = await File.ReadAllBytesAsync(Active);
        await DropIncomingAsync(PlainList(Persistent()), age: TimeSpan.FromMinutes(9));
        File.SetUnixFileMode(Incoming, UnixFileMode.None);

        var young = await _store.AdoptIncomingAsync();
        Assert.Equal(BotAccountIncomingOutcome.InvalidWaiting, young.Outcome);
        Assert.Equal(TwitchSessionFileProblem.Unreadable, young.Problem);

        File.SetLastWriteTimeUtc(Incoming, Now.AddMinutes(-10));
        var old = await _store.AdoptIncomingAsync();

        Assert.Equal(BotAccountIncomingOutcome.Rejected, old.Outcome);
        Assert.Equal(TwitchSessionFileProblem.Unreadable, old.Problem);
        Assert.False(File.Exists(Incoming));
        Assert.True(File.Exists(Rejected));
        Assert.Equal(before, await File.ReadAllBytesAsync(Active));
    }

    [Fact]
    public async Task UnreadableAndUnmovableIncoming_DoesNotThrow_AndLeavesTheActiveFileAlone()
    {
        if (OperatingSystem.IsWindows() || CannotLockOut)
        {
            return; // permissions cannot lock out root; skipped cleanly
        }

        await File.WriteAllBytesAsync(Active, ValidFile());
        var before = await File.ReadAllBytesAsync(Active);
        await DropIncomingAsync(PlainList(Persistent()), age: TimeSpan.FromMinutes(10));
        File.SetUnixFileMode(Incoming, UnixFileMode.None);
        File.SetUnixFileMode(_directory, UnixFileMode.UserRead | UnixFileMode.UserExecute);
        try
        {
            var result = await _store.AdoptIncomingAsync();

            Assert.Equal(BotAccountIncomingOutcome.RejectFailed, result.Outcome);
            Assert.Equal(TwitchSessionFileProblem.Unreadable, result.Problem);
            Assert.Equal(before, await File.ReadAllBytesAsync(Active));
        }
        finally
        {
            File.SetUnixFileMode(_directory, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
        }
    }

    [Fact]
    public async Task WriteBack_UnchangedFile_WritesAtomically_WithAttributes_AndMode600()
    {
        await File.WriteAllBytesAsync(Active, ValidFile());
        var runStart = await _store.ReadAsync();
        var merged = TwitchSessionCookieSet.MergeAfterRun(runStart.File!, [Persistent(value: "rotated")], Now);

        Assert.Equal(BotAccountWriteBackResult.Written, await _store.WriteBackAsync(runStart, merged.File));

        var cookie = Assert.Single((await _store.ReadAsync()).File!.Cookies);
        Assert.Equal(("rotated", ".twitch.tv", true, true, "Lax"), (cookie.Value, cookie.Domain, cookie.HttpOnly, cookie.Secure, cookie.SameSite));
        AssertPrivate(Active);
        AssertNoTemporaryFiles();
    }

    [Fact]
    public async Task WriteBack_FileReplacedDuringTheRun_WritesNothing()
    {
        await File.WriteAllBytesAsync(Active, ValidFile());
        var runStart = await _store.ReadAsync();
        await File.WriteAllBytesAsync(Active, ValidFile(value: "replaced"));

        var result = await _store.WriteBackAsync(runStart, new TwitchSessionFile([Persistent(value: "rotated")], PersistentExpiry, null));

        Assert.Equal(BotAccountWriteBackResult.FileChanged, result);
        Assert.Equal("replaced", Assert.Single((await _store.ReadAsync()).File!.Cookies).Value);
    }

    [Fact]
    public async Task WriteBack_FileDeletedDuringTheRun_WritesNothing()
    {
        await File.WriteAllBytesAsync(Active, ValidFile());
        var runStart = await _store.ReadAsync();
        File.Delete(Active);

        Assert.Equal(BotAccountWriteBackResult.FileChanged, await _store.WriteBackAsync(runStart, runStart.File!));
        Assert.False(File.Exists(Active));
    }

    [Fact]
    public async Task WriteBack_WithAnIncomingFile_WritesNothing_AndTheNextTickAdoptsIt()
    {
        await File.WriteAllBytesAsync(Active, ValidFile(value: "old"));
        var runStart = await _store.ReadAsync();
        await DropIncomingAsync(PlainList(Persistent(value: "fresh")), age: TimeSpan.Zero);

        Assert.Equal(
            BotAccountWriteBackResult.IncomingPresent,
            await _store.WriteBackAsync(runStart, new TwitchSessionFile([Persistent(value: "rotated")], PersistentExpiry, null)));
        Assert.Equal("old", Assert.Single((await _store.ReadAsync()).File!.Cookies).Value);

        _time.Advance(TimeSpan.FromMinutes(1));
        File.SetLastWriteTimeUtc(Incoming, Now);
        Assert.Equal(BotAccountIncomingOutcome.Adopted, (await _store.AdoptIncomingAsync()).Outcome);
        Assert.Equal("fresh", Assert.Single((await _store.ReadAsync()).File!.Cookies).Value);
    }

    [Fact]
    public async Task WriteBack_OfALostSession_ReadsAsLostAfterwards()
    {
        await File.WriteAllBytesAsync(Active, ValidFile());
        var runStart = await _store.ReadAsync();
        var merged = TwitchSessionCookieSet.MergeAfterRun(runStart.File!, [], Now);

        await _store.WriteBackAsync(runStart, merged.File);

        var snapshot = await _store.ReadAsync();
        Assert.Equal("lost", snapshot.SessionState);
        Assert.Null(snapshot.SessionExpiresAtUtc);
    }

    private async Task DropIncomingAsync(byte[] content, TimeSpan age)
    {
        await File.WriteAllBytesAsync(Incoming, content);
        File.SetLastWriteTimeUtc(Incoming, Now - age);
    }

    private void AssertNoTemporaryFiles() =>
        Assert.Empty(Directory.EnumerateFiles(_directory, "*.tmp"));

    private static void AssertPrivate(string path)
    {
        if (!OperatingSystem.IsWindows())
        {
            Assert.Equal(UnixFileMode.UserRead | UnixFileMode.UserWrite, File.GetUnixFileMode(path));
        }
    }
}
