import type { QueryKey } from "@tanstack/react-query";
import { z } from "zod";
import {
  createDefaultFallbackPolicy,
  fallbackPolicySchema,
} from "@traycer/protocol/host/fallback-policy";
import type { ItemsPage } from "@/hooks/environment/use-environment-items-query";
import {
  configurationItemsQueryKey,
  useConfigurationItemsQuery,
  type ConfigurationItem,
} from "./use-configuration-items-query";
import { configurationProfileValueSchema } from "./configuration-item-values";

const PAGE: ItemsPage = {
  name: "model-routing",
  kinds: ["fallback_policy", "managed_profile"],
};

const valueSchema = z.object({ document: fallbackPolicySchema });

/** The key `viewerId`'s read of `environmentId`'s routing is kept under. */
export function configurationModelRoutingKey(
  environmentId: string,
  viewerId: string,
): QueryKey {
  return configurationItemsQueryKey(PAGE, environmentId, viewerId);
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
