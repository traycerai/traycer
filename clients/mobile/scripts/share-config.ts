import { devRelayBaseUrlFromEnv } from "../../shared/platform/dev-backend-urls";
import type { MobileEnvironment } from "./mobile-environment";
import { RELAY_BASE_URL, shippedConfig } from "./shipped-config";

/**
 * The addresses the share extension's script is built with: the page's own for
 * a shipped build, the dev run's for the dev loop.
 */
export function shareConfig(
  environment: MobileEnvironment,
  env: NodeJS.ProcessEnv,
): typeof __TRAYCER_SHARE_CONFIG__ {
  const version = env.VITE_APP_VERSION?.trim() ?? "";
  const appVersion = version.length === 0 ? null : version;
  if (environment !== "dev") {
    const { authnBaseUrl, relayBaseUrl } = shippedConfig(
      environment,
      { sentryDsn: "", sentryRelease: "", buildCommit: "" },
      "",
    );
    return { authnBaseUrl, relayBaseUrl, appVersion };
  }
  const authnBaseUrl = env.TRAYCER_DEV_AUTHN_BASE_URL?.trim() ?? "";
  if (authnBaseUrl.length === 0) {
    throw new Error("TRAYCER_DEV_AUTHN_BASE_URL is required for a dev build");
  }
  return {
    authnBaseUrl,
    relayBaseUrl: devRelayBaseUrlFromEnv(
      "dev",
      "TRAYCER_DEV_RELAY_BASE_URL",
      RELAY_BASE_URL,
      env,
    ),
    appVersion,
  };
}
