using EmotePurge.BotAccountRenewer;
using EmotePurge.BotAccountRenewer.Browser;
using Microsoft.Extensions.Options;

// Three entry points, one binary (plan #487 2.13):
//   (no argument)                         the renewer service (the image's entry point)
//   capture-session --out <file> [--port] the operator's helper, run via `dotnet run` on their own machine
//   self-check                            diagnostic: sandbox and budget teardown under the container's hardening
if (args.Length > 0 && args[0] == CaptureSessionCommand.ModeName)
{
    return await CaptureSessionCommand.RunAsync(args[1..], Console.Out, CdpSessionCapture.CaptureAsync, TimeProvider.System);
}

if (args.Length > 0 && args[0] == "self-check")
{
    return await BrowserSelfCheck.RunAsync(Console.Out);
}

var builder = Host.CreateApplicationBuilder(args);

// Logs go to stdout only, one line each.
builder.Logging.ClearProviders();
builder.Logging.AddSimpleConsole(options =>
{
    options.SingleLine = true;
    options.UseUtcTimestamp = true;
    options.TimestampFormat = "yyyy-MM-ddTHH:mm:ssZ ";
});
builder.Services.AddBotAccountRenewer(builder.Configuration);

using var host = builder.Build();

// Resolving the options runs the secret-file reader and the validator now; afterwards the secret is taken out of the
// process environment, so neither the Playwright driver nor the browser inherits it (spec 18.6).
_ = host.Services.GetRequiredService<IOptions<BotAccountRenewerOptions>>().Value;
Environment.SetEnvironmentVariable($"{BotAccountRenewerOptions.SectionName}__Secret", null);

await host.RunAsync();
return 0;
