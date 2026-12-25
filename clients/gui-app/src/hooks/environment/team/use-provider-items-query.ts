import type { QueryKey } from "@tanstack/react-query";
import { isAllOs } from "@traycer-clients/shared/environment/configuration-item-os";
import {
  canonicalEnvOverrideKey,
  chooseEnvOverrideRow,
} from "@traycer/protocol/host/environment/env-override-key";
import type { ItemsPage } from "@/hooks/environment/use-environment-items-query";
import {
  configurationItemsQueryKey,
  useConfigurationItemsQuery,
  type ConfigurationItem,
} from "./use-configuration-items-query";

const PROVIDERS_PAGE: ItemsPage = {
  name: "providers",
  kinds: [
    "managed_profile",
    "env_override",
    "pack_policy",
    "mcp_server",
    "provider_enabled",
    "provider_auto_judge",
    "provider_options",
    "model_provider_config",
    "skill_provider_toggle",
  ],
};

/** One item per variable and OS, under one key whichever name it is stored under. */
function projectEnvOverrides(
  items: readonly ConfigurationItem[],
): readonly ConfigurationItem[] {
  const groups = new Map<string, ConfigurationItem[]>();
  for (const item of items) {
    if (item.kind !== "env_override") continue;
    const address = JSON.stringify([
      canonicalEnvOverrideKey(item.key),
      isAllOs(item.os) ? "any" : item.os,
    ]);
    const group = groups.get(address);
    if (group === undefined) groups.set(address, [item]);
    else group.push(item);
  }
  return [...groups.values()].flatMap((group) => {
    const winner = chooseEnvOverrideRow(group, "projected");
    if (winner === null) return [];
    const key = canonicalEnvOverrideKey(winner.key);
    return key === winner.key
      ? [winner]
      : [{ ...winner, key, storedKey: winner.key }];
  });
}

function projectProviderItems(
  items: readonly ConfigurationItem[],
): ConfigurationItem[] {
  return [
    ...items.filter((item) => item.kind !== "env_override"),
    ...projectEnvOverrides(items),
  ];
}

export function useConfigurationProviderItemsQuery() {
  return useConfigurationItemsQuery(PROVIDERS_PAGE, projectProviderItems);
}

/** Where {@link useConfigurationProviderItemsQuery} keeps its items. */
export function configurationProviderItemsKey(
  environmentId: string,
  viewerId: string,
): QueryKey {
  return configurationItemsQueryKey(PROVIDERS_PAGE, environmentId, viewerId);
}
