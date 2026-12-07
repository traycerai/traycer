/**
 * Single source of truth for this CLI build's deployment config.
 *
 * Flat config object: source always holds the DEV values; the deploy script
 * (scripts/set-deploy-target.cjs) rewrites the `environment` field + the
 * literal values in place for staging/production builds, then reverts.
 * The registry and trust root are never read from `process.env`. The two
 * backend base URLs have ONE dev-gated env override (`TRAYCER_DEV_*_BASE_URL`,
 * validated loopback-only in `@traycer-clients/shared/platform/dev-backend-urls`)
 * so the internal `make dev-desktop` orchestrator can point a source run at
 * its per-slot local backend without mutating this file. Shipped builds bake
 * a non-`"dev"` environment, which makes that lookup dead code - a hostile
 * or stray runtime environment cannot repoint them, and even a dev build can
 * only be pointed at the local machine.
 */

import {
  DEV_AUTHN_BASE_URL_ENV,
  DEV_CLOUD_UI_BASE_URL_ENV,
  DEV_SERVER_BASE_URL_ENV,
  DEV_RELAY_BASE_URL_ENV,
  devRelayBaseUrlFromEnv,
  devBackendUrlFromEnv,
} from "@traycer-clients/shared/platform/dev-backend-urls";

export type Environment = string;

const bakedConfig = {
  environment: "dev" as Environment,
  // Concrete per-build identity, stamped at install time by the deploy
  // script (alongside `environment`). `0.0.0-dev` in source / after
  // `--restore`; a real install bakes `<target>.<epochMs>.<gitSha>`, shared
  // with the host + desktop built in the same install. `host ensure`
  // records this as the install version and reinstalls when the installed
  // host's stamp differs.
  version: "0.0.0-dev",
  authnBaseUrl: "https://authn.traycer.ai",
  cloudUiBaseUrl: "https://traycer.ai",
  serverBaseUrl: "https://server.traycer.ai",
  relayBaseUrl: "wss://relay.traycer.ai/attach",
  iapAudience: "",
  // GitHub owner/repo hosting released-host-versions, cli-manifest, host-v*,
  // cli-v*, and desktop-v* releases. Release workflows stamp this from
  // RELEASE_REPO so forked/relocated builds fetch from the same repo they
  // publish to.
  releaseRepo: "traycerai/traycer",
  // Exact host release this CLI installs by default when no local host
  // archive is bundled beside it. Released CLI workflows stamp this
  // to the matching host/CLI release version. Dev and dogfood bundle flows
  // keep it null so local archives or explicit `--release` remain in charge.
  supportedHostVersion: null as string | null,
  // Release builds stamp the verified authority revision; source builds have no floor.
  hostFeedFloor: null as string | null,
  cliFeedFloor: null as string | null,
  releaseCdnBaseUrl: "https://releases.traycer.ai",
  // Rolling releases are target-scoped. Staging clients must never fall back
  // to production merely because both manifests use the same asset name.
  hostDiscoveryTag: "released-host-versions",
  cliFeedTag: "cli-manifest",
  // minisign public keys trusted to verify downloaded host archive
  // signatures — this build's root of trust. The OSS build ships the
  // production host-signing public key here so a source checkout verifies
  // real releases out of the box. The ~/.traycer/cli/host-trusted-pubkeys
  // disk overlay can ADD keys (e.g. mid-rotation) without a rebuild.
  hostTrustedPubkeys: [
    // Traycer host release signing key (minisign, key id 847ef539119a1961).
    "RWSEfvU5EZoZYQTQUOVHeQFv3poThl1VM7FZLkNQr0Zu0FyL2x+u2O2l",
  ] as readonly string[],
};

// probe/rt-p1 only (never merged): a source run of the probe scripts targets
// the staging cloud, read from `scripts/native-packaging/release-targets.json`
// in the internal repo. Without the switch the probe scripts refuse to run.
if (process.env.RT_PROBE_TARGET === "staging") {
  Object.assign(bakedConfig, {
    environment: "staging",
    authnBaseUrl: "https://authn.dev.traycer.ai",
    cloudUiBaseUrl: "https://dev.traycer.ai",
    serverBaseUrl: "https://server.dev.traycer.ai",
    relayBaseUrl: "wss://relay.dev.traycer.ai/attach",
    iapAudience:
      "985975675177-9vq36tj5j8ojfki30c77rdq5gmdh25p9.apps.googleusercontent.com",
  });
}

// The dev-gated backend URL overrides resolve once, at module init, so every
// command in this process sees one consistent value.
export const config = {
  ...bakedConfig,
  get serverBaseUrl(): string {
    return devBackendUrlFromEnv(
      bakedConfig.environment,
      DEV_SERVER_BASE_URL_ENV,
      bakedConfig.serverBaseUrl,
      process.env,
    );
  },
  get relayBaseUrl(): string {
    return devRelayBaseUrlFromEnv(
      bakedConfig.environment,
      DEV_RELAY_BASE_URL_ENV,
      bakedConfig.relayBaseUrl,
      process.env,
    );
  },
  authnBaseUrl: devBackendUrlFromEnv(
    bakedConfig.environment,
    DEV_AUTHN_BASE_URL_ENV,
    bakedConfig.authnBaseUrl,
    process.env,
  ),
  cloudUiBaseUrl: devBackendUrlFromEnv(
    bakedConfig.environment,
    DEV_CLOUD_UI_BASE_URL_ENV,
    bakedConfig.cloudUiBaseUrl,
    process.env,
  ),
};

const DEFAULT_RELEASE_REPO = "traycerai/traycer";

export function configuredReleaseRepo(): string {
  const repo = config.releaseRepo.trim();
  return repo.length === 0 ? DEFAULT_RELEASE_REPO : repo;
}

export type ReleaseFeed = "host" | "cli";

export function signedFeedUrls(feed: ReleaseFeed): readonly string[] {
  const tag = feed === "host" ? config.hostDiscoveryTag : config.cliFeedTag;
  const github = `https://github.com/${configuredReleaseRepo()}/releases/download/${tag}/versions.signed.json`;
  const cdnBase = config.releaseCdnBaseUrl.replace(/\/+$/, "");
  return cdnBase.length === 0
    ? [github]
    : [`${cdnBase}/${feed}/versions.signed.json`, github];
}

export function releaseFeedTarget(): "production" | "staging" {
  return config.environment === "staging" ? "staging" : "production";
}
