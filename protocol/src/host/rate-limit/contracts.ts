import {
  defineDowngradePath,
  defineRpcContract,
  defineUpgradePath,
} from "@traycer/protocol/framework/index";
import {
  providersConsumeRateLimitResetCreditRequestSchema,
  providersConsumeRateLimitResetCreditResponseSchema,
  providersReadModelRoutesRequestSchema,
  providersReadModelRoutesResponseSchema,
  providersRefreshProfileStatusRequestSchema,
  providersRefreshProfileStatusResponseSchema,
  providersRefreshProfileStatusResponseSchemaV10,
  providersRefreshProfileStatusResponseSchemaV20,
  providersRefreshProfileStatusResponseSchemaV30,
  rateLimitUsageRequestSchemaV40,
  rateLimitUsageResponseSchemaV60,
  degradeProviderRateLimitsToV151,
  type ProviderRateLimits,
  type ProvidersRefreshProfileStatusResponse,
} from "@traycer/protocol/host/rate-limit/schemas";

export const providersConsumeRateLimitResetCreditV10 = defineRpcContract({
  method: "providers.consumeRateLimitResetCredit",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: providersConsumeRateLimitResetCreditRequestSchema,
  responseSchema: providersConsumeRateLimitResetCreditResponseSchema,
});

export const providersReadModelRoutesV10 = defineRpcContract({
  method: "providers.readModelRoutes",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: providersReadModelRoutesRequestSchema,
  responseSchema: providersReadModelRoutesResponseSchema,
});

export const providersRefreshProfileStatusV10 = defineRpcContract({
  method: "providers.refreshProfileStatus",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: providersRefreshProfileStatusRequestSchema,
  // Frozen: the `1.3.0` tags shipped this line. The REQUEST keeps the live
  // provider enum - a client->host slot may widen freely.
  responseSchema: providersRefreshProfileStatusResponseSchemaV10,
});

export const providersRefreshProfileStatusV20 = defineRpcContract({
  method: "providers.refreshProfileStatus",
  schemaVersion: { major: 2, minor: 0 } as const,
  requestSchema: providersRefreshProfileStatusRequestSchema,
  // Frozen: the 1.5.0 tags shipped this line.
  responseSchema: providersRefreshProfileStatusResponseSchemaV20,
});

export const providersRefreshProfileStatusV30 = defineRpcContract({
  method: "providers.refreshProfileStatus",
  schemaVersion: { major: 3, minor: 0 } as const,
  requestSchema: providersRefreshProfileStatusRequestSchema,
  // Frozen: the 1.5.1 tags shipped this line.
  responseSchema: providersRefreshProfileStatusResponseSchemaV30,
});

// The LIVE line. The moment a tag ships `4`, freeze it against a snapshot
// union and open `5`.
export const providersRefreshProfileStatusV40 = defineRpcContract({
  method: "providers.refreshProfileStatus",
  schemaVersion: { major: 4, minor: 0 } as const,
  requestSchema: providersRefreshProfileStatusRequestSchema,
  responseSchema: providersRefreshProfileStatusResponseSchema,
});

export const providersRefreshProfileStatusUpgradeV10ToV20 = defineUpgradePath<
  typeof providersRefreshProfileStatusV10,
  typeof providersRefreshProfileStatusV20
>({
  from: { major: 1, minor: 0 },
  to: { major: 2, minor: 0 },
  // Request shape identical; only the response's provider enum grows.
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

export const providersRefreshProfileStatusDowngradeV20ToV10 =
  defineDowngradePath<
    typeof providersRefreshProfileStatusV20,
    typeof providersRefreshProfileStatusV10
  >({
    from: { major: 2, minor: 0 },
    to: { major: 1, minor: 0 },
    downgradeRequest: (request) => ({ ok: true, value: request }),
    downgradeResponse: (response) => {
      // One provider per response: pass through or refuse. The message names
      // no provider so it stays honest as the enum grows.
      const parsed =
        providersRefreshProfileStatusResponseSchemaV10.safeParse(response);
      if (!parsed.success) {
        return {
          ok: false,
          error: {
            code: "DOWNGRADE_UNSUPPORTED" as const,
            message:
              "Refreshing this provider's profile status requires a newer Traycer client.",
          },
        };
      }
      return { ok: true, value: parsed.data };
    },
  });

export const providersRefreshProfileStatusUpgradeV20ToV30 = defineUpgradePath<
  typeof providersRefreshProfileStatusV20,
  typeof providersRefreshProfileStatusV30
>({
  from: { major: 2, minor: 0 },
  to: { major: 3, minor: 0 },
  // Request shape identical; only the response's provider enum grows.
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

export const providersRefreshProfileStatusDowngradeV30ToV20 =
  defineDowngradePath<
    typeof providersRefreshProfileStatusV30,
    typeof providersRefreshProfileStatusV20
  >({
    from: { major: 3, minor: 0 },
    to: { major: 2, minor: 0 },
    downgradeRequest: (request) => ({ ok: true, value: request }),
    downgradeResponse: (response) => {
      // One provider per response: pass through or refuse. The message names
      // no provider so it stays honest as the enum grows.
      const parsed =
        providersRefreshProfileStatusResponseSchemaV20.safeParse(response);
      if (!parsed.success) {
        return {
          ok: false,
          error: {
            code: "DOWNGRADE_UNSUPPORTED" as const,
            message:
              "Refreshing this provider's profile status requires a newer Traycer client.",
          },
        };
      }
      return { ok: true, value: parsed.data };
    },
  });

export const providersRefreshProfileStatusDowngradeV30ToV10 =
  defineDowngradePath<
    typeof providersRefreshProfileStatusV30,
    typeof providersRefreshProfileStatusV10
  >({
    from: { major: 3, minor: 0 },
    to: { major: 1, minor: 0 },
    downgradeRequest: (request) => ({ ok: true, value: request }),
    downgradeResponse: (response) => {
      // One provider per response: pass through or refuse. The message names
      // no provider so it stays honest as the enum grows.
      const parsed =
        providersRefreshProfileStatusResponseSchemaV10.safeParse(response);
      if (!parsed.success) {
        return {
          ok: false,
          error: {
            code: "DOWNGRADE_UNSUPPORTED" as const,
            message:
              "Refreshing this provider's profile status requires a newer Traycer client.",
          },
        };
      }
      return { ok: true, value: parsed.data };
    },
  });

// Every 4.0 bridge first degrades what the live union added since 1.5.1
// (`degradeProviderRateLimitsToV151`: a Kimi-available snapshot becomes the
// `unsupported_provider` row a pre-Kimi-usage host returned, `not_signed_in`
// becomes `rate_limits_not_available`), then passes the response through or
// refuses it. The message names no provider so it stays honest as the enum
// grows.
const REFRESH_PROFILE_STATUS_REQUIRES_NEWER_CLIENT = {
  code: "DOWNGRADE_UNSUPPORTED" as const,
  message:
    "Refreshing this provider's profile status requires a newer Traycer client.",
};

function refreshDegradedToV151(
  response: ProvidersRefreshProfileStatusResponse,
): { providerRateLimits: ProviderRateLimits | null } {
  return {
    ...response,
    providerRateLimits: degradeProviderRateLimitsToV151(
      response.providerRateLimits,
    ),
  };
}

export const providersRefreshProfileStatusUpgradeV30ToV40 = defineUpgradePath<
  typeof providersRefreshProfileStatusV30,
  typeof providersRefreshProfileStatusV40
>({
  from: { major: 3, minor: 0 },
  to: { major: 4, minor: 0 },
  // Request shape identical; only the response's union grows.
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

export const providersRefreshProfileStatusDowngradeV40ToV30 =
  defineDowngradePath<
    typeof providersRefreshProfileStatusV40,
    typeof providersRefreshProfileStatusV30
  >({
    from: { major: 4, minor: 0 },
    to: { major: 3, minor: 0 },
    downgradeRequest: (request) => ({ ok: true, value: request }),
    downgradeResponse: (response) => {
      const parsed = providersRefreshProfileStatusResponseSchemaV30.safeParse(
        refreshDegradedToV151(response),
      );
      return parsed.success
        ? { ok: true, value: parsed.data }
        : { ok: false, error: REFRESH_PROFILE_STATUS_REQUIRES_NEWER_CLIENT };
    },
  });

export const providersRefreshProfileStatusDowngradeV40ToV20 =
  defineDowngradePath<
    typeof providersRefreshProfileStatusV40,
    typeof providersRefreshProfileStatusV20
  >({
    from: { major: 4, minor: 0 },
    to: { major: 2, minor: 0 },
    downgradeRequest: (request) => ({ ok: true, value: request }),
    downgradeResponse: (response) => {
      const parsed = providersRefreshProfileStatusResponseSchemaV20.safeParse(
        refreshDegradedToV151(response),
      );
      return parsed.success
        ? { ok: true, value: parsed.data }
        : { ok: false, error: REFRESH_PROFILE_STATUS_REQUIRES_NEWER_CLIENT };
    },
  });

export const providersRefreshProfileStatusDowngradeV40ToV10 =
  defineDowngradePath<
    typeof providersRefreshProfileStatusV40,
    typeof providersRefreshProfileStatusV10
  >({
    from: { major: 4, minor: 0 },
    to: { major: 1, minor: 0 },
    downgradeRequest: (request) => ({ ok: true, value: request }),
    downgradeResponse: (response) => {
      const parsed = providersRefreshProfileStatusResponseSchemaV10.safeParse(
        refreshDegradedToV151(response),
      );
      return parsed.success
        ? { ok: true, value: parsed.data }
        : { ok: false, error: REFRESH_PROFILE_STATUS_REQUIRES_NEWER_CLIENT };
    },
  });

// The line starts at 6.1, the minor every peer that passes the compatibility
// epoch speaks (Antigravity usage is read by the CLI).
export const hostGetRateLimitUsageV61 = defineRpcContract({
  method: "host.getRateLimitUsage",
  schemaVersion: { major: 6, minor: 1 } as const,
  requestSchema: rateLimitUsageRequestSchemaV40,
  responseSchema: rateLimitUsageResponseSchemaV60,
});
