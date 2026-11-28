# Bot account renewer (#487, spec 18.6): its own image, never part of the production stack. Core and Playwright only;
# the browser is preinstalled (headless shell with its system libraries, nothing else), so nothing is downloaded at
# run time and the container runs read-only.
#
# Run it hardened (docker-compose.yml, profile `renewer`, shows the flags): non-root, read_only with a 512 MB tmpfs for
# /tmp (Chromium's shared memory lives there; 128 MB is too small, the self-check fails below 256 MB), cap_drop ALL,
# no-new-privileges, memory 1 GB, a pids limit, the cookie volume as the only writable mount, and security_opt seccomp=seccomp-chromium.json from this directory. That profile is Playwright's own plus `chroot`, which
# the Chromium sandbox needs inside its user namespace once every capability is dropped (gate G0b, DECISIONS (t)).
# Without it the sandbox does not start; `--no-sandbox` is not an option here.

FROM mcr.microsoft.com/dotnet/sdk:10.0 AS build
ARG BUILD_CONFIGURATION=Release
WORKDIR /src
COPY ["src/EmotePurge.BotAccountRenewer/EmotePurge.BotAccountRenewer.csproj", "src/EmotePurge.BotAccountRenewer/"]
COPY ["src/EmotePurge.Core/EmotePurge.Core.csproj", "src/EmotePurge.Core/"]
RUN dotnet restore "src/EmotePurge.BotAccountRenewer/EmotePurge.BotAccountRenewer.csproj"
# The two projects only: the image provably depends on nothing else under src/ (publish.yml's path filter relies on it).
COPY src/EmotePurge.Core/ src/EmotePurge.Core/
COPY src/EmotePurge.BotAccountRenewer/ src/EmotePurge.BotAccountRenewer/
WORKDIR "/src/src/EmotePurge.BotAccountRenewer"
RUN dotnet publish "EmotePurge.BotAccountRenewer.csproj" -c $BUILD_CONFIGURATION -o /app/publish /p:UseAppHost=false \
    # The package's own chmod gives the bundled node only u+x; the non-root user needs a+x. Done here, not in the final
    # stage, so the files are not copied a second time into another layer.
    && chmod -R a+rX /app/publish

# glibc base like the Playwright image (Ubuntu 24.04 noble), not Alpine (spec 18.6).
FROM mcr.microsoft.com/dotnet/runtime:10.0-noble AS final
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright
WORKDIR /app
COPY --from=build /app/publish .
# Playwright's own CLI from the package (its bundled node) installs the headless shell of exactly the pinned version
# with its system dependencies; tini reaps whatever a killed browser leaves behind when the container has no --init.
RUN apt-get update \
    && apt-get install -y --no-install-recommends tini \
    && "$(ls -d /app/.playwright/node/linux-*)/node" /app/.playwright/package/cli.js install --with-deps --only-shell chromium \
    && rm -rf /var/lib/apt/lists/* \
    && chmod -R a+rX /ms-playwright
# Fixed uid/gid as in the worker image, so the cookie volume can be chowned ahead of time.
RUN groupadd --system --gid 999 renewer && useradd --system --uid 999 --gid renewer --no-create-home renewer \
    && mkdir -p /data && chown renewer:renewer /data && chmod 700 /data
USER renewer
ENV HOME=/tmp \
    TMPDIR=/tmp \
    DOTNET_EnableDiagnostics=0 \
    BotAccountRenewer__DataDirectory=/data \
    BotAccountRenewer__HeartbeatFilePath=/tmp/alive
VOLUME ["/data"]
# The worker loop touches /tmp/alive at least every minute while idle and around every tick; a tick is bounded by the
# login budget and the lease, so ten minutes without a touch means a hung process.
HEALTHCHECK --interval=60s --timeout=5s --start-period=60s --retries=3 \
    CMD test -n "$(find /tmp/alive -mmin -10 2>/dev/null)" || exit 1
ENTRYPOINT ["tini", "--", "dotnet", "EmotePurge.BotAccountRenewer.dll"]
