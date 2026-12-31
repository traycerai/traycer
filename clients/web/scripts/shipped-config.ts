import {
  SHIPPED_BACKENDS,
  type ShippedEnvironment,
} from "../../gui-app/vite/shipped-backends";

/** Each folder site serves pages for exactly one web app origin. */
const ARTIFACT_PAGES = {
  staging: "https://*.dev.traycerusercontent.com",
  production: "https://*.traycerusercontent.com",
} as const;

/**
 * Staging's traycer-server sits behind a login wall a browser cannot pass, so
 * the web app's own address serves it at this path.
 */
const SERVER_BASE_URLS = {
  staging: `${SHIPPED_BACKENDS.staging.webAppBaseUrl}/server-api`,
  production: SHIPPED_BACKENDS.production.serverBaseUrl,
} as const;

/** A published stable host, independent of the protocol floor. */
const PRODUCTION_HOST_REPAIR_VERSION = "2.0.0";

/**
 * The build's environment from `TRAYCER_WEB_ENV`: `dev` when unset. An unknown
 * value fails the build rather than shipping a bundle for nowhere.
 */
export function resolveWebEnvironment(
  raw: string | undefined,
): "dev" | ShippedEnvironment {
  if (raw === undefined || raw.trim().length === 0 || raw === "dev") {
    return "dev";
  }
  if (raw === "staging" || raw === "production") {
    return raw;
  }
  throw new Error(
    `TRAYCER_WEB_ENV must be dev, staging or production (got "${raw}")`,
  );
}

/** What a build says of itself in a crash report. */
export type CrashReportBuild = Pick<
  TraycerWebBakedConfig,
  "sentryDsn" | "sentryRelease" | "buildCommit"
>;

/** The baked config of a shipped (staging or production) bundle. */
export function shippedConfig(
  environment: ShippedEnvironment,
  crashReports: CrashReportBuild,
): TraycerWebBakedConfig {
  const backends = SHIPPED_BACKENDS[environment];
  return {
    environment,
    authnBaseUrl: backends.authnBaseUrl,
    serverBaseUrl: SERVER_BASE_URLS[environment],
    signInUrl: new URL("/sign-in", backends.cloudUiBaseUrl).toString(),
    relayBaseUrl: backends.relayBaseUrl,
    poolBaseUrl: backends.poolBaseUrl,
    webAppOrigin: backends.webAppBaseUrl,
    hostRepairVersion:
      environment === "production" ? PRODUCTION_HOST_REPAIR_VERSION : null,
    artifactPages: ARTIFACT_PAGES[environment],
    ...crashReports,
    devHost: null,
  };
}
