import { createCachedIapTokenProvider } from "@traycer-clients/shared/auth/iap-proxy-token";
import { config } from "../config";
import { createCliLogger } from "../logger";

export const cliIapProxyToken = createCachedIapTokenProvider({
  audience: config.iapAudience,
  keyFilePath:
    config.environment === "staging"
      ? async () => {
          const { getAsset } = await import("node:sea");
          return getAsset("iap-service-account.json", "utf8");
        }
      : null,
  fetch: (...args) => fetch(...args),
  now: Date.now,
  warn: (message) => createCliLogger(config.environment).warn(message, {}),
});
