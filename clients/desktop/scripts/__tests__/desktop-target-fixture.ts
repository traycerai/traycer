export function desktopStamp(target: "production" | "staging") {
  const staging = target === "staging";
  return {
    target,
    environment: target,
    cloud: {
      traycerServerBaseUrl: `https://api.${target}.example`,
      authnApiUrl: `https://authn.${target}.example`,
      cloudUiBaseUrl: `https://app.${target}.example`,
      relayAttachUrl: `wss://relay.${target}.example/attach`,
    },
    sentryEnvironment: target,
    cliFeedTag: staging ? "cli-manifest-staging" : "cli-manifest",
    hostDiscoveryTag: staging
      ? "released-host-versions-staging"
      : "released-host-versions",
    // The third fabrication in this fixture, and the one that mattered most:
    // `TRAYCER_RELEASE_TOKEN` is a variable that exists nowhere. Production
    // reaches a PUBLIC repository anonymously, so the generator emits `null`
    // with two empty arrays - the shape that, until now, no test presented.
    credentialEnvironmentVariable: staging
      ? "TRAYCER_STAGING_RELEASE_TOKEN"
      : null,
    credentialSources: staging ? ["environment", "github-cli"] : [],
    authorizedOrigins: staging
      ? ["https://github.com", "https://api.github.com"]
      : [],
    cliInstallRoot: staging ? "~/.traycer/cli/staging" : "~/.traycer/cli",
    windowsTaskName: staging ? "\\Traycer\\Host-Staging" : "\\Traycer\\Host",
    appId: staging ? "ai.traycer.desktop.staging" : "ai.traycer.desktop",
    productName: staging ? "Traycer Staging" : "Traycer",
    protocolScheme: staging ? "traycer-staging" : "traycer",
    // NOT `target`: the production line's channel is `stable`, and only
    // staging's channel happens to share its target's name. Spelling it
    // `production` here fabricated a stamp the generator has never emitted,
    // which is exactly what `readClientTargetStamp`'s channel check refuses.
    releaseChannel: staging ? "staging" : "stable",
    mac: {
      bundleName: staging ? "Traycer Staging" : "Traycer",
      // Same fabrication the `releaseChannel` note above describes, twice more:
      // `ai.traycer.<target>.host` interpolates the TARGET NAME into an id the
      // descriptor derives from the app id, so it matched neither row. The real
      // values are `ai.traycer.desktop[.staging].host` and, for the agent,
      // `<serviceLabelId>.agent` - which is what the CLI registers and what
      // SMAppService resolves the in-bundle plist by.
      helperBundleId: staging
        ? "ai.traycer.desktop.staging.host"
        : "ai.traycer.desktop.host",
      launchAgentLabel: staging
        ? "ai.traycer.host.staging.agent"
        : "ai.traycer.host.agent",
    },
    windows: {
      appUserModelId: staging
        ? "ai.traycer.desktop.staging"
        : "ai.traycer.desktop",
      executableName: staging ? "Traycer-Staging" : "Traycer",
      installerDisplayName: staging ? "Traycer Staging" : "Traycer",
    },
    linux: {
      deb: { packageName: staging ? "traycer-staging" : "traycer" },
      rpm: { packageName: staging ? "traycer-staging" : "Traycer" },
      executableName: staging ? "traycer-staging" : "traycer",
      // WITH the `.desktop` suffix, as the generator emits and as
      // package.json's `desktopName` carries - it is the installed filename,
      // not a stem. The config now stamps it, so a suffix-less fixture would
      // assert a launcher named `traycer-staging` that nothing installs.
      desktopEntryName: staging
        ? "traycer-staging.desktop"
        : "traycer-desktop.desktop",
    },
    updaterPackageName: staging ? "traycer-staging-desktop" : "traycer",
    updaterCacheDirName: staging
      ? "traycer-staging-updater"
      : "traycer-updater",
    updaterChannel: "latest",
    updaterChannelFiles: ["latest.yml"],
  };
}
