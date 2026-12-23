import type { QueryKey } from "@tanstack/react-query";
import { z } from "zod";
import {
  createDefaultFallbackPolicy,
  fallbackPolicySchema,
} from "@traycer/protocol/host/fallback-policy";
import { environmentCloudQuery } from "@/hooks/environment/use-environment-cloud";
import {
  useConfigurationItemsQuery,
  type ConfigurationItem,
} from "./use-configuration-items-query";
import { configurationProfileValueSchema } from "./configuration-item-values";

const PAGE = "model-routing";

const valueSchema = z.object({ document: fallbackPolicySchema });

/** The key `viewerId`'s read of `environmentId`'s routing is kept under. */
export function configurationModelRoutingKey(
  environmentId: string,
  viewerId: string,
): QueryKey {
  return environmentCloudQuery(
    "environment.configuration.items",
    { environmentId },
    viewerId,
    [PAGE],
  ).queryKey;
}

export function useConfigurationModelRoutingQuery() {
  return useConfigurationItemsQuery(
    PAGE,
    (items: readonly ConfigurationItem[]) => {
      const row = items.find(
        (item) => item.kind === "fallback_policy" && item.key === "fallback",
      );
      return {
        policy:
          row === undefined
            ? createDefaultFallbackPolicy()
            : valueSchema.parse(row.value).document,
        revision: row?.revision ?? null,
        // Read with the configuration: a value that is no profile fails this read, not the page.
        profileItems: items.flatMap((item) =>
          item.kind === "managed_profile"
            ? [
                {
                  ...item,
                  profile: configurationProfileValueSchema.parse(item.value),
                },
              ]
            : [],
        ),
      };
    },
  );
}
