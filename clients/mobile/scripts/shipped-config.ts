import {
  SHIPPED_BACKENDS,
  type ShippedEnvironment,
} from "../../gui-app/vite/shipped-backends";

/**
 * Per-lane sign-in return scheme. The iOS release workflow stamps the staging
 * app into a SEPARATE identity (bundle id `ai.traycer.app.ios.staging` + this
 * URL scheme) so both lanes install side by side and the browser's sign-in
 * return reopens the right app; the baked value and the stamped scheme move
 * together - change one, change both (release-mobile-ios.yaml, "Stamp staging
 * app identity"). A staging bundle built locally in Xcode keeps the
 * checked-in `traycer` scheme, so its sign-in return cannot come back - use
 * the dev loop for local work.
 */
const SHIPPED_RETURN_SCHEMES = {
  staging: "traycer-staging",
  production: "traycer",
} as const;

/**
 * The web app's public address per lane, or `null` until it is open there.
 * Mirrors the release target's `cloud.webAppBaseUrl`: a lane gets its address
 * in the release that opens the website, never before.
 */
const SHIPPED_WEB_APP_BASE_URLS: Readonly<
  Record<ShippedEnvironment, string | null>
> = { staging: null, production: null };

/**
 * The baked config of a shipped (staging or production) bundle. `iapAudience`
 * is `shippedIapFromEnv`'s (`iap-key-asset.ts`): set only for a staging build
 * that packages the IAP key, `""` otherwise.
 */
export function shippedConfig(
  environment: ShippedEnvironment,
  crashReporting: Pick<
    TraycerMobileBakedConfig,
    "sentryDsn" | "sentryRelease" | "buildCommit"
  >,
  iapAudience: string,
): TraycerMobileBakedConfig {
  const backends = SHIPPED_BACKENDS[environment];
  return {
    environment,
    authnBaseUrl: backends.authnBaseUrl,
    serverBaseUrl: backends.serverBaseUrl,
    iapAudience,
    signInUrl: new URL("/sign-in", backends.cloudUiBaseUrl).toString(),
    webAppBaseUrl: SHIPPED_WEB_APP_BASE_URLS[environment],
    relayBaseUrl: backends.relayBaseUrl,
    poolBaseUrl: backends.poolBaseUrl,
    // Authn shows this on the device-flow approval page as who is asking.
    hostLabel: "Traycer Mobile",
    returnScheme: SHIPPED_RETURN_SCHEMES[environment],
    sentryDsn: crashReporting.sentryDsn,
    sentryRelease: crashReporting.sentryRelease,
    buildCommit: crashReporting.buildCommit,
    // No loopback host to dial: the shipped client discovers hosts through
    // the registry (`remoteFetcher={null}` → gui-app's default fetcher).
    devHost: null,
  };
}
