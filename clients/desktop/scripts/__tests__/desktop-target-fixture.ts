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
    // Production reads a public repo anonymously, with no credential sources
    // or authorized origins.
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
    // readClientTargetStamp expects `stable` for production.
    releaseChannel: staging ? "staging" : "stable",
    mac: {
      bundleName: staging ? "Traycer Staging" : "Traycer",
      // The helper ID derives from appId. SMAppService looks up the plist
      // by the CLI’s `<serviceLabelId>.agent` label.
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
