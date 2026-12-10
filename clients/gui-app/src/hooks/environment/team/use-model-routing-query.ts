import { z } from "zod";
import {
  createDefaultFallbackPolicy,
  fallbackPolicySchema,
} from "@traycer/protocol/host/fallback-policy";
import {
  useConfigurationItemsQuery,
  type ConfigurationItem,
} from "./use-configuration-items-query";

const valueSchema = z.object({ document: fallbackPolicySchema });
export function useConfigurationModelRoutingQuery() {
  return useConfigurationItemsQuery(
    "model-routing",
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
        profileItems: items.filter((item) => item.kind === "managed_profile"),
      };
    },
  );
}
