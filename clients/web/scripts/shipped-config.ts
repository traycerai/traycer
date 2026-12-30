import {
  SHIPPED_BACKENDS,
  type ShippedEnvironment,
} from "../../gui-app/vite/shipped-backends";

/** Where Traycer serves the web app. */
const WEB_APP_ORIGINS = {
  staging: "https://app.dev.traycer.ai",
  production: "https://app.traycer.ai",
} as const;

/**
 * Staging's traycer-server sits behind a login wall a browser cannot pass, so
 * the web app's own address serves it at this path.
 */
const SERVER_BASE_URLS = {
  staging: `${WEB_APP_ORIGINS.staging}/server-api`,
  production: SHIPPED_BACKENDS.production.serverBaseUrl,
} as const;

/** Set only once a stable host release at or above MINIMUM_HOST_VERSION is public. */
const PRODUCTION_HOST_REPAIR_VERSION: string | null = null;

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
    webAppOrigin: WEB_APP_ORIGINS[environment],
    hostRepairVersion:
      environment === "production" ? PRODUCTION_HOST_REPAIR_VERSION : null,
    artifactPages: null,
    ...crashReports,
    devHost: null,
  };
}
